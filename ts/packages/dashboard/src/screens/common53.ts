import { html, nothing, type PropertyValues, type TemplateResult } from 'lit';
import { ApiClient } from '../api/client.js';
import { ApiError } from '../api/errors.js';
import { fitsMembers } from '../api/members.js';
import {
  leavesOut,
  type Meta,
  type Metric,
  type StatsAnswer,
  type StatsQuestion,
} from '../api/types.js';
import type { DayRange } from '../period.js';
import { t, type Locale } from '../i18n.js';
import { announceRows } from './shared.js';
import { MISSING, UiElement, baseStyles } from '../ui/base.js';
import type { Num } from '../ui/base.js';
import type { BarRow } from '../ui/bar-table.js';
import type { CardState } from '../ui/card.js';

type Row = StatsAnswer['rows'][number];

/** The cell a row stands for: its dimension values, as text. */
export function cellOf(row: Row, dims: string[]): Record<string, string> {
  return Object.fromEntries(dims.map((d) => [d, String(row[d] ?? '')]));
}

const sameCell = (a: Record<string, string>, b: Record<string, string>) => {
  const keys = Object.keys(b);
  return (
    Object.keys(a).length === keys.length && keys.every((k) => a[k] === b[k])
  );
};

/**
 * One metric of one cell as the API gave it: a value (marked partial where
 * the answer lists the cell as partial) or hidden with its reason. A null
 * value without a suppressed entry is treated as hidden `complementary`;
 * it is never shown as zero. Under `suppressed_rows: hide` it is missing.
 */
export function numOf(
  answer: StatsAnswer,
  cell: Record<string, string>,
  value: string | number | null | undefined,
): Num {
  if (typeof value === 'number') {
    const partial = answer.partial.some((p) => sameCell(p.cell, cell));
    return partial
      ? { hidden: false, value, partial: true }
      : { hidden: false, value };
  }
  // Under `hide` there is no entry to name a reason: the answer left it out.
  if (leavesOut(answer)) return MISSING;
  const s = answer.suppressed.find((x) => sameCell(x.cell, cell));
  return { hidden: true, reason: s?.reason ?? 'complementary' };
}

/**
 * The answer to a question with no dimension: the total, from its own
 * question. `undefined` when the answer has no cell at all.
 */
export function totalOf(answer: StatsAnswer, metric: string): Num | undefined {
  const row = answer.rows[0];
  return row === undefined ? undefined : numOf(answer, {}, row[metric]);
}

/** Whether a cell was suppressed; used to tell "all hidden" from "empty". */
export const isHiddenRow = (row: Row, metric: string) =>
  typeof row[metric] !== 'number';

/** A region name for an ISO code, in the locale; the code if unknown. */
const regionNames = new Map<Locale, Intl.DisplayNames>();
export function regionName(locale: Locale, code: string): string {
  let names = regionNames.get(locale);
  if (names === undefined) {
    names = new Intl.DisplayNames(locale, { type: 'region' });
    regionNames.set(locale, names);
  }
  try {
    return names.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/** Views only: `kind` is allowed with `referrer_host`, `device` and `country`. */
export const VIEWS = { kind: 'view' };

export const REVOKE_DELAY_MS = 1000;

/**
 * Saves `blob` as `filename`: a temporary `<a download>` pointing at an
 * object URL, which is revoked afterwards. It is a navigation of the
 * browser, not a load, so no `data:` URL and no CSP source is involved.
 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, REVOKE_DELAY_MS);
}

type Load<D> =
  | { status: 'loading' }
  | { status: 'ready'; data: D; refetching: boolean }
  | { status: 'failed'; error: ApiError };

/**
 * A screen that asks the API for one period. It fetches when the client or
 * the period changes, keeps the previous render while it refetches, and
 * puts every state into the card. Subclasses say what to ask and how to
 * show the answer; they never compute numbers from visible rows.
 */
export abstract class Screen53<D> extends UiElement {
  static override properties = {
    ...UiElement.properties,
    client: { attribute: false },
    meta: { attribute: false },
    range: { attribute: false },
    filters: { attribute: false },
    load: { state: true },
  };
  static override styles = [baseStyles];
  declare client: ApiClient | undefined;
  declare meta: Meta | undefined;
  declare range: DayRange | undefined;
  /** The filter row's one-value filters; `kind` is never taken from them. */
  declare filters: Record<string, string>;
  declare load: Load<D>;

  #key = '';
  #seq = 0;

  constructor() {
    super();
    this.load = { status: 'loading' };
    this.filters = {};
  }

  protected abstract heading(): string;
  /**
   * The questions whose answers the screen's CSV download holds; none where
   * the screen shows no answer.
   */
  exportQuestions(): StatsQuestion[] {
    return [];
  }
  /** A views-only breakdown by `dim` and its total, for the download. */
  protected breakdownExport(dim: string, metrics: Metric[]): StatsQuestion[] {
    const { range } = this;
    if (range === undefined) return [];
    return breakdownQuestions(dim, metrics, this.filters, range) ?? [];
  }
  protected abstract fetchData(
    client: ApiClient,
    meta: Meta,
    range: DayRange,
  ): Promise<D>;
  protected abstract renderData(data: D): TemplateResult;
  /**
   * Whether the data's answers leave out rows below k (`suppressed_rows:
   * hide`); `undefined` where no answer was seen.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected leftOut(_data: D): boolean | undefined {
    return undefined;
  }
  /** `empty-period` or `all-hidden` where the data has nothing to show. */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected cardState(_data: D): CardState {
    return 'ready';
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (
      !changed.has('client') &&
      !changed.has('range') &&
      !changed.has('meta') &&
      !changed.has('filters')
    )
      return;
    const { client, meta, range } = this;
    if (client === undefined || meta === undefined || range === undefined)
      return;
    const key = `${range.from}..${range.to}|${JSON.stringify(this.filters)}`;
    if (changed.has('client') || changed.has('meta') || key !== this.#key) {
      this.#key = key;
      void this.#run(client, meta, range);
    }
  }

  reload(): void {
    const { client, meta, range } = this;
    if (client !== undefined && meta !== undefined && range !== undefined)
      void this.#run(client, meta, range);
  }

  async #run(client: ApiClient, meta: Meta, range: DayRange): Promise<void> {
    const seq = ++this.#seq;
    const prev = this.load;
    this.load =
      prev.status === 'ready'
        ? { status: 'ready', data: prev.data, refetching: true }
        : { status: 'loading' };
    try {
      const data = await this.fetchData(client, meta, range);
      if (seq === this.#seq) {
        this.load = { status: 'ready', data, refetching: false };
        const rows = this.leftOut(data);
        if (rows !== undefined) announceRows(this, rows);
      }
    } catch (e) {
      if (seq !== this.#seq) return;
      const error =
        e instanceof ApiError
          ? e
          : new ApiError('network', 0, 'Unexpected failure', { cause: e });
      this.load = { status: 'failed', error };
    }
  }

  protected override render() {
    const load = this.load;
    let state: CardState = 'loading';
    let message = '';
    let body: unknown = nothing;
    let leftOut = false;
    switch (load.status) {
      case 'ready':
        state = load.refetching ? 'refetching' : this.cardState(load.data);
        leftOut = this.leftOut(load.data) === true;
        if (load.refetching || state === 'ready')
          body = this.renderData(load.data);
        break;
      case 'failed':
        state = load.error.state;
        message = load.error.message;
    }
    return html`<zw-card
      .heading=${this.heading()}
      .state=${state}
      .message=${message}
      .leftOut=${leftOut}
      .locale=${this.locale}
      .k=${this.k}
      @zw-retry=${() => {
        this.reload();
      }}
      >${body}</zw-card
    >`;
  }
}

export interface Breakdown {
  /** The question would group by more than the core allows; not asked. */
  tooMany?: boolean;
  rows: BarRow[];
  /** The total, from its own question; `undefined` when it has no cell. */
  total: Num | undefined;
  /** The answers leave out rows below k (`suppressed_rows: hide`). */
  hide?: boolean;
}

/**
 * Rows for a bar table from a breakdown answer and the answer to the same
 * question without the dimension (the total). Nothing is added up here.
 */
export function breakdownOf(
  answer: StatsAnswer,
  totalAnswer: StatsAnswer,
  dim: string,
  metrics: string[],
  label: (value: string) => string,
): Breakdown {
  const rows = answer.rows.map((r): BarRow => {
    const value = String(r[dim] ?? '');
    const cell = { [dim]: value };
    return {
      key: value,
      label: label(value),
      values: Object.fromEntries(
        metrics.map((m) => [m, numOf(answer, cell, r[m])]),
      ),
    };
  });
  return {
    rows,
    total: totalOf(totalAnswer, metrics[0] ?? ''),
    hide: leavesOut(answer) || leavesOut(totalAnswer),
  };
}

/** `empty-period`, `all-hidden` or `ready` for a breakdown's main column. */
export function breakdownState(b: Breakdown, main: string): CardState {
  if (b.tooMany === true) return 'ready';
  // Left out, "no use" and "too few people" cannot be told apart.
  if (b.rows.length === 0)
    return b.hide === true ? 'empty-hide' : 'empty-period';
  if (!b.rows.every((r) => r.values[main]?.hidden)) return 'ready';
  return b.hide === true ? 'empty-hide' : 'all-hidden';
}

/** The filter row's filters without `kind`: the screens set `kind` themselves. */
export function userFilters(filters: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(filters).filter(([dim]) => dim !== 'kind'),
  );
}

/**
 * The grouping of a views-only breakdown by `dim` under the user's filters:
 * what is asked, and what the filter row counts its room from.
 */
export function breakdownShape(
  dim: string,
  userFilter: Record<string, string>,
): { dimensions: string[]; filters: Record<string, string> } {
  const user = userFilters(userFilter);
  // `route` already means kind = view; the core refuses the two together.
  const filters = 'route' in user ? user : { ...user, kind: 'view' };
  return { dimensions: [dim], filters };
}

/**
 * The two questions of a views-only breakdown: by `dim`, and the total.
 * `undefined` where the grouping is more than the core allows.
 */
export function breakdownQuestions(
  dim: string,
  metrics: Metric[],
  userFilter: Record<string, string>,
  range: DayRange,
): [StatsQuestion, StatsQuestion] | undefined {
  const { filters } = breakdownShape(dim, userFilter);
  const period = { from: range.from, to: range.to };
  const breakdown = { metrics, dimensions: [dim], filters, period };
  if (!fitsMembers(breakdown)) return undefined;
  return [breakdown, { metrics, filters, period }];
}

/**
 * A views-only breakdown by `dim` and its total, under the user's filters.
 * A question with more grouped members than the core allows is not sent.
 */
export async function askBreakdown(
  client: ApiClient,
  dim: string,
  metrics: Metric[],
  userFilter: Record<string, string>,
  range: DayRange,
  label: (value: string) => string,
): Promise<Breakdown> {
  const questions = breakdownQuestions(dim, metrics, userFilter, range);
  if (questions === undefined)
    return { tooMany: true, rows: [], total: undefined };
  const [answer, total] = await client.statsAll(questions);
  if (answer === undefined || total === undefined) throw new Error('no answer');
  return breakdownOf(answer, total, dim, metrics, label);
}

/** The note a card shows instead of numbers when there are too many filters. */
export function tooManyNote(locale: Locale) {
  return html`<p class="muted">${t(locale, 'too_many_filters_view')}</p>`;
}
