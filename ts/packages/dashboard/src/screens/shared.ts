import {
  LitElement,
  css,
  html,
  nothing,
  type ReactiveController,
  type ReactiveControllerHost,
  type TemplateResult,
} from 'lit';
import type { ApiClient } from '../api/client.js';
import { roomFor } from '../api/members.js';
import { ApiError } from '../api/errors.js';
import {
  leavesOut,
  type Annotation,
  type Meta,
  type Metric,
  type StatsAnswer,
  type StatsQuestion,
} from '../api/types.js';
import { t, type Key, type Locale } from '../i18n.js';
import { comparisonFor, resolve, type DayRange } from '../period.js';
import { styles } from '../styles.js';
import type { BarRow, BarText, ZwBarTable } from '../ui/bar-table.js';
import { MISSING, isSuppressed, type Num } from '../ui/base.js';
import type { CardState } from '../ui/card.js';
import type { ChartPoint } from '../ui/line-chart.js';
import type { ViewState } from '../view-state.js';

/** What the dashboard hands every screen. */
export interface ScreenContext {
  client: ApiClient;
  meta: Meta;
  view: ViewState;
  locale: Locale;
  /** Epoch ms; only used to resolve presets. */
  now: number;
}

/** The detail of the `zw-set-view` event: what to change in the view. */
export type ViewChange = Partial<Pick<ViewState, 'section' | 'filters'>>;

const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Questions. Every number on screen is the answer to one of these.

/** A question's period, as inclusive UTC days. */
export const periodOf = (r: DayRange) => ({ from: r.from, to: r.to });

/** Every UTC day of an inclusive range. */
export function dayList(r: DayRange): string[] {
  const out: string[] = [];
  const end = Date.parse(`${r.to}T00:00:00Z`);
  for (let at = Date.parse(`${r.from}T00:00:00Z`); at <= end; at += DAY_MS)
    out.push(new Date(at).toISOString().slice(0, 10));
  return out;
}

export const periodOfView = (ctx: ScreenContext): DayRange =>
  resolve(ctx.view.period, ctx.now);

/** The previous period, when comparison is on and available. */
export function comparisonOf(ctx: ScreenContext): DayRange | undefined {
  const c = comparisonFor(ctx.view.period, ctx.meta, ctx.now);
  return c.on && ctx.view.compare ? c.comparison.range : undefined;
}

/**
 * The filters of a question about views (`kind` = `view`) or events
 * (`kind` = `event`). A route already means views, and a question with
 * both `route` and `kind` is refused, so `kind` is left out there. Events
 * have no route: with a route filter there is no question about events
 * (`undefined`).
 */
export function kindFilters(
  filters: Record<string, string>,
  kind: 'view' | 'event',
): Record<string, string> | undefined {
  if ('route' in filters) return kind === 'view' ? { ...filters } : undefined;
  return { ...filters, kind };
}

export function question(
  metrics: Metric[],
  period: DayRange,
  options: {
    dimensions?: string[];
    filters?: Record<string, string>;
    granularity?: 'day';
  } = {},
): StatsQuestion {
  const q: StatsQuestion = { metrics, period: periodOf(period) };
  if (options.dimensions !== undefined) q.dimensions = options.dimensions;
  if (
    options.filters !== undefined &&
    Object.keys(options.filters).length > 0
  ) {
    q.filters = options.filters;
    // A route already means views: with it, `kind` would be refused.
    if ('route' in q.filters || q.dimensions?.includes('route') === true)
      q.filters = Object.fromEntries(
        Object.entries(q.filters).filter(([d]) => d !== 'kind'),
      );
  }
  if (options.granularity !== undefined) q.granularity = options.granularity;
  return q;
}

/** The measure of people over a period: one day counts visitors, more visitor-days. */
export const peopleMetric = (period: DayRange): Metric =>
  dayList(period).length === 1 ? 'visitors' : 'visitor_days';

// ---------------------------------------------------------------------------
// Answers to numbers.

const cellKey = (cell: Record<string, string>) =>
  Object.keys(cell)
    .sort()
    .map((k) => `${k}=${cell[k] ?? ''}`)
    .join('\u0000');

/**
 * Reads an answer: each row's metric as a `Num`. A `null` is hidden, with
 * the reason the answer lists for that cell; a cell the answer lists as
 * partial carries the mark. Nothing is added up.
 *
 * Under `suppressed_rows: hide` the answer leaves out every row below k, so
 * a day or row it does not have is `MISSING` ("none, or fewer than k"),
 * never 0.
 */
export class Cells {
  readonly #hidden = new Map<string, Num & { hidden: true }>();
  readonly #partial = new Set<string>();
  /** The answer leaves out rows below k. */
  readonly hide: boolean;

  constructor(
    readonly answer: StatsAnswer,
    private readonly dimensions: string[] = [],
  ) {
    this.hide = leavesOut(answer);
    for (const s of answer.suppressed)
      this.#hidden.set(cellKey(s.cell), { hidden: true, reason: s.reason });
    for (const p of answer.partial) this.#partial.add(cellKey(p.cell));
  }

  /** The cell of a row: its dimension values and, for a series, its bucket. */
  cell(row: StatsAnswer['rows'][number]): Record<string, string> {
    const cell: Record<string, string> = {};
    for (const d of this.dimensions) cell[d] = String(row[d] ?? '');
    if (typeof row['bucket'] === 'string') cell['bucket'] = row['bucket'];
    return cell;
  }

  num(row: StatsAnswer['rows'][number], metric: Metric): Num {
    const v = row[metric];
    if (typeof v === 'number') {
      const partial = this.#partial.has(cellKey(this.cell(row)));
      return partial
        ? { hidden: false, value: v, partial: true }
        : { hidden: false, value: v };
    }
    if (this.hide) return MISSING;
    return (
      this.#hidden.get(cellKey(this.cell(row))) ?? {
        hidden: true,
        reason: 'complementary',
      }
    );
  }

  /**
   * A question without dimensions or granularity has one row: the total.
   * No row means nothing was counted, which is a visible 0 and not a
   * hidden number; under `hide` it may also be fewer than k people, so it
   * is missing.
   */
  total(metric: Metric): Num {
    const row = this.answer.rows[0];
    if (row === undefined)
      return this.hide ? MISSING : { hidden: false, value: 0 };
    return this.num(row, metric);
  }

  /**
   * One point for each day of `days`, in order. A day with no row had no
   * events, or, under `hide`, none or fewer than k people: a gap.
   */
  series(metric: Metric, days: string[]): ChartPoint[] {
    const byDay = new Map<string, StatsAnswer['rows'][number]>();
    for (const row of this.answer.rows)
      if (typeof row['bucket'] === 'string')
        byDay.set(row['bucket'].slice(0, 10), row);
    return days.map((at) => {
      const row = byDay.get(at);
      return {
        at,
        value:
          row === undefined
            ? this.hide
              ? MISSING
              : { hidden: false, value: 0 }
            : this.num(row, metric),
      };
    });
  }

  /** The rows of a breakdown by one dimension. */
  rows(dimension: string, metrics: Metric[], unset: string): BarRow[] {
    return this.answer.rows.map((row) => {
      const value = String(row[dimension] ?? '');
      const values: Record<string, Num> = {};
      for (const m of metrics) values[m] = this.num(row, m);
      return { key: value, label: value === '' ? unset : value, values };
    });
  }

  /** What the rows of `metric` amount to: nothing, only hidden numbers, or data. */
  shape(metric: Metric): 'empty' | 'all-hidden' | 'data' {
    const rows = this.answer.rows;
    if (rows.length === 0) return 'empty';
    return rows.every((r) => r[metric] === null) ? 'all-hidden' : 'data';
  }
}

/** The percentage change, or `undefined` where it must read "–". */
export function changeOf(
  current: Num | undefined,
  previous: Num | undefined,
): number | undefined {
  if (
    current === undefined ||
    current.hidden ||
    previous === undefined ||
    previous.hidden ||
    current.partial ||
    previous.partial ||
    previous.value === 0
  )
    return undefined;
  return (current.value - previous.value) / previous.value;
}

/** The change cell of a table row: the percentage, or "–" and why. */
export function changeCell(
  locale: Locale,
  tr: (key: Key) => string,
  current: Num | undefined,
  previous: Num | undefined,
): BarText {
  const c = changeOf(current, previous);
  if (c !== undefined) return { text: formatChange(locale, c) };
  const missing =
    (current?.hidden === true && current.reason === 'missing') ||
    (previous?.hidden === true && previous.reason === 'missing');
  const hint = missing
    ? tr('change_missing')
    : current?.hidden === true || previous?.hidden === true
      ? tr('change_hidden')
      : current?.partial === true || previous?.partial === true
        ? tr('change_partial')
        : tr('change_zero');
  return { text: '–', hint };
}

/** Whether any number of any row is hidden (a left-out number is not). */
export const anyHidden = (rows: BarRow[]) =>
  rows.some((r) => Object.values(r.values).some(isSuppressed));

const percent = new Map<Locale, Intl.NumberFormat>();
/** "↑ +18 %" for a change; the arrow follows the rounded value. */
export function formatChange(locale: Locale, change: number): string {
  let f = percent.get(locale);
  if (f === undefined) {
    f = new Intl.NumberFormat(locale, {
      style: 'percent',
      maximumFractionDigits: 0,
      signDisplay: 'exceptZero',
    });
    percent.set(locale, f);
  }
  const r = Math.round(change * 100);
  return `${r > 0 ? '↑ ' : r < 0 ? '↓ ' : ''}${f.format(change)}`;
}

/**
 * Tells the dashboard what the answers just seen do with rows below k, so
 * its explanation can say the right thing about totals (`zw-rows`).
 */
export function announceRows(host: unknown, hide: boolean): void {
  if (host instanceof EventTarget)
    host.dispatchEvent(
      new CustomEvent<'show' | 'hide'>('zw-rows', {
        detail: hide ? 'hide' : 'show',
        bubbles: true,
        composed: true,
      }),
    );
}

// ---------------------------------------------------------------------------
// Loading.

export type Loaded<T> =
  | { status: 'loading' }
  /** `hide`: the answers leave out rows below k (`suppressed_rows: hide`). */
  | { status: 'ready'; data: T; busy: boolean; hide: boolean }
  | { status: 'error'; error: ApiError };

export interface Plan<T> {
  questions: StatsQuestion[];
  build: (answers: StatsAnswer[]) => T;
}

/**
 * Asks a screen's questions when they change and keeps the previous data
 * on screen while the next arrives. The questions are the key: the same
 * questions are never asked twice, and an answer that arrives late for an
 * older question is dropped.
 */
export class Resource<T> implements ReactiveController {
  state: Loaded<T> = { status: 'loading' };
  #key = '';
  #client: ApiClient | undefined;
  #seq = 0;

  constructor(
    private readonly host: ReactiveControllerHost,
    private readonly plan: () => Plan<T> | undefined,
  ) {
    host.addController(this);
  }

  hostUpdate(): void {
    const plan = this.plan();
    if (plan === undefined) return;
    const client = this.client();
    const key = JSON.stringify(plan.questions);
    if (key === this.#key && client === this.#client) return;
    this.#key = key;
    this.#client = client;
    void this.#run(plan, client);
  }

  /** Set by the screen: the client to ask. */
  client: () => ApiClient = () => {
    throw new Error('no client');
  };

  retry(): void {
    this.#key = '';
    this.host.requestUpdate();
  }

  async #run(plan: Plan<T>, client: ApiClient): Promise<void> {
    const seq = ++this.#seq;
    const prev = this.state;
    this.state =
      prev.status === 'ready'
        ? { status: 'ready', data: prev.data, busy: true, hide: prev.hide }
        : { status: 'loading' };
    try {
      const answers = await client.statsAll(plan.questions);
      if (seq !== this.#seq) return;
      const hide = answers.some(leavesOut);
      this.state = {
        status: 'ready',
        data: plan.build(answers),
        busy: false,
        hide,
      };
      announceRows(this.host, hide);
    } catch (e) {
      if (seq !== this.#seq) return;
      this.state = {
        status: 'error',
        error:
          e instanceof ApiError
            ? e
            : new ApiError('server', 0, 'Unexpected failure', { cause: e }),
      };
    }
    this.host.requestUpdate();
  }
}

/**
 * The operator's notes on the days of the screen's period, for its charts.
 * They are an extra: while loading, after a failure and from a server that
 * has no such endpoint the list is empty, and the charts are drawn without
 * markers. Not statistics, so they are not tied to the questions' keys.
 */
export class Notes implements ReactiveController {
  list: Annotation[] = [];
  #key = '';
  #client: ApiClient | undefined;
  #seq = 0;

  constructor(
    private readonly host: ReactiveControllerHost,
    private readonly period: () => DayRange | undefined,
    private readonly client: () => ApiClient,
  ) {
    host.addController(this);
  }

  hostUpdate(): void {
    const period = this.period();
    if (period === undefined) return;
    const client = this.client();
    const key = `${period.from}..${period.to}`;
    if (key === this.#key && client === this.#client) return;
    this.#key = key;
    this.#client = client;
    const seq = ++this.#seq;
    client
      .annotations(periodOf(period))
      .catch((): Annotation[] => [])
      .then(
        (list) => {
          if (seq !== this.#seq) return;
          this.list = list;
          this.host.requestUpdate();
        },
        () => undefined,
      );
  }
}

// ---------------------------------------------------------------------------
// The screen base.

export const screenStyles = css`
  :host {
    display: block;
    background: transparent;
  }
  .grid {
    display: grid;
    gap: 12px;
    margin-bottom: 12px;
  }
  .grid.three {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
  }
  .grid.two {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr));
  }
  .stack > * {
    margin-bottom: 12px;
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
    margin-bottom: 12px;
  }
  .segmented {
    display: inline-flex;
    gap: 4px;
  }
  .segmented button[aria-pressed='true'] {
    font-weight: 600;
    border-color: var(--zw-accent);
  }
  button.link {
    color: var(--zw-text);
    background: transparent;
    border: 0;
    padding: 0;
    min-height: 24px;
    text-decoration: underline;
    cursor: pointer;
  }
  .note {
    margin: 8px 0 0;
    font-size: 0.8125rem;
    color: var(--zw-text-muted);
  }
  label.search {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  @media (forced-colors: active) {
    .segmented button[aria-pressed='true'] {
      border-color: Highlight;
    }
  }
`;

/** Common parts of the screens. Each is its own element in its own file. */
export abstract class ScreenElement extends LitElement {
  static override properties = { ctx: { attribute: false } };
  static override styles = [styles, screenStyles];
  declare ctx: ScreenContext | undefined;

  /** Where `Esc` closes a detail: the filter that is the detail. */
  protected readonly detailFilter: string | undefined = undefined;
  #host: EventTarget | undefined;
  #focusDetail = false;
  #restore = false;
  #opened: string | undefined;
  // Unset until first sent: any room, -1 included, is a change from it.
  #room: number | undefined;

  /** The questions that make the screen; they limit how many filters fit. */
  protected mainQuestions(): StatsQuestion[] {
    return [];
  }

  override connectedCallback(): void {
    super.connectedCallback();
    // `Esc` works from anywhere in the dashboard, the filter row included.
    const root = this.getRootNode();
    this.#host = root instanceof ShadowRoot ? root.host : undefined;
    this.#host?.addEventListener('keydown', this.#onKey as EventListener);
  }

  override disconnectedCallback(): void {
    this.#host?.removeEventListener('keydown', this.#onKey as EventListener);
    super.disconnectedCallback();
  }

  readonly #onKey = (e: KeyboardEvent) => {
    const d = this.detailFilter;
    if (
      e.key !== 'Escape' ||
      e.defaultPrevented ||
      d === undefined ||
      this.ctx?.view.filters[d] === undefined ||
      (this.#host as Element | undefined)?.shadowRoot?.querySelector(
        'dialog[open]',
      ) != null
    )
      return;
    e.preventDefault();
    this.closeDetail();
  };

  /** A row opens its detail, which is a filter; focus moves to its heading. */
  protected openDetail(key: string, value: string): void {
    const d = this.detailFilter;
    if (d === undefined || this.ctx === undefined) return;
    this.#opened = key;
    this.#focusDetail = true;
    this.setView({ filters: { ...this.ctx.view.filters, [d]: value } });
  }

  /** Removes the detail filter; focus goes back to the row that opened it. */
  protected closeDetail(): void {
    const d = this.detailFilter;
    if (d === undefined || this.ctx === undefined) return;
    this.#restore = true;
    this.setView({
      filters: Object.fromEntries(
        Object.entries(this.ctx.view.filters).filter(([f]) => f !== d),
      ),
    });
  }

  protected override updated(): void {
    const room = roomFor(this.mainQuestions());
    if (this.mainQuestions().length > 0 && room !== this.#room) {
      this.#room = room;
      this.dispatchEvent(
        new CustomEvent('zw-room', {
          detail: room,
          bubbles: true,
          composed: true,
        }),
      );
    }
    const d = this.detailFilter;
    if (d === undefined) return;
    const open = this.ctx?.view.filters[d] !== undefined;
    if (open && this.#focusDetail) {
      this.#focusDetail = false;
      this.renderRoot.querySelector<HTMLElement>('h3[tabindex="-1"]')?.focus();
    } else if (!open && this.#restore) {
      this.#restore = false;
      void this.#focusRow();
    }
  }

  async #focusRow(): Promise<void> {
    await this.updateComplete;
    for (const table of this.renderRoot.querySelectorAll<ZwBarTable>(
      'zw-bar-table',
    )) {
      await table.updateComplete;
      const rows =
        table.shadowRoot?.querySelectorAll<HTMLElement>('button.rowlink');
      const row = [...(rows ?? [])].find(
        (b) => b.dataset['key'] === this.#opened,
      );
      if (row !== undefined) {
        row.focus();
        return;
      }
    }
  }

  protected tr(key: Key, params: Record<string, string | number> = {}): string {
    return t(this.loc, key, params);
  }

  protected get loc(): Locale {
    return this.ctx?.locale ?? 'en';
  }

  protected get k(): number {
    return this.ctx?.meta.k ?? 5;
  }

  /** A resource that asks through this screen's client. */
  protected resource<T>(plan: () => Plan<T> | undefined): Resource<T> {
    const r = new Resource<T>(this, () =>
      this.ctx === undefined ? undefined : plan(),
    );
    r.client = () => (this.ctx as ScreenContext).client;
    return r;
  }

  /** The notes on the days of the period, for a screen with a chart. */
  protected notes(): Notes {
    return new Notes(
      this,
      () => (this.ctx === undefined ? undefined : periodOfView(this.ctx)),
      () => (this.ctx as ScreenContext).client,
    );
  }

  /** Asks the dashboard to change the view (a filter, the section). */
  protected setView(change: ViewChange): void {
    this.dispatchEvent(
      new CustomEvent('zw-set-view', {
        detail: change,
        bubbles: true,
        composed: true,
      }),
    );
  }

  /** The card state a load gives before the data says anything. */
  protected cardState<T>(
    load: Loaded<T>,
    shape?: (data: T) => 'empty' | 'all-hidden' | 'data',
  ): CardState {
    switch (load.status) {
      case 'loading':
        return 'loading';
      case 'error':
        return load.error.state;
      case 'ready': {
        const s = shape?.(load.data) ?? 'data';
        // Left out, "no use" and "too few people" cannot be told apart.
        if (load.hide && s !== 'data') return 'empty-hide';
        if (s === 'empty') return 'empty-period';
        if (s === 'all-hidden') return 'all-hidden';
        return load.busy ? 'refetching' : 'ready';
      }
    }
  }

  protected message(load: Loaded<unknown>): string {
    return load.status === 'error' ? load.error.message : '';
  }

  /** The "Why are numbers hidden?" link under a table that has hidden rows. */
  protected explainLink(rows: BarRow[]): TemplateResult | typeof nothing {
    return anyHidden(rows)
      ? html`<p class="note">
          <button
            type="button"
            class="link"
            @click=${() => {
              this.dispatchEvent(
                new CustomEvent('zw-explain', {
                  bubbles: true,
                  composed: true,
                }),
              );
            }}
          >
            ⓘ ${this.tr('why_hidden')}
          </button>
        </p>`
      : nothing;
  }

  /** Clears every filter: "the nearest allowed question". */
  protected reset(): void {
    this.setView({ filters: {} });
  }

  /** A card around `content`, with every state wired up. */
  protected card<T>(
    heading: string,
    load: Resource<T>,
    content: (data: T) => TemplateResult | typeof nothing,
    shape?: (data: T) => 'empty' | 'all-hidden' | 'data',
    extra?: TemplateResult | typeof nothing,
    /** Say "left out" in the card; false where one note serves several cards. */
    note = true,
  ): TemplateResult {
    const s = load.state;
    return html`<zw-card
      part="card"
      heading=${heading}
      .locale=${this.loc}
      .k=${this.k}
      .state=${this.cardState(s, shape)}
      .leftOut=${note && s.status === 'ready' && s.hide}
      .message=${this.message(s)}
      @zw-retry=${() => {
        load.retry();
      }}
      @zw-reset=${() => {
        this.reset();
      }}
      >${extra ?? nothing}${s.status === 'ready' ? content(s.data) : nothing}</zw-card
    >`;
  }
}

export function define(name: string, ctor: CustomElementConstructor): void {
  if (!customElements.get(name)) customElements.define(name, ctor);
}
