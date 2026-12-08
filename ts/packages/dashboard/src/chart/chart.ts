import {
  LitElement,
  html,
  nothing,
  type PropertyValues,
  type TemplateResult,
} from 'lit';
import { ApiClient, type FetchLike } from '../api/client.js';
import { ApiError } from '../api/errors.js';
import type {
  Meta,
  Metric,
  StatsAnswer,
  StatsQuestion,
  SuppressedRows,
} from '../api/types.js';
import { pickLocale, t, type Key, type Locale } from '../i18n.js';
import {
  Cells,
  Resource,
  anyHidden,
  cardStateOf,
  dayList,
  screenStyles,
  type Plan,
} from '../screens/shared.js';
import { regionName } from '../screens/common53.js';
import { styles, tokens } from '../styles.js';
import type { BarRow } from '../ui/bar-table.js';
import type { Num } from '../ui/base.js';
import type { CardState } from '../ui/card.js';
import type { ChartPoint } from '../ui/line-chart.js';
import type { Segment } from '../ui/segmented-bar.js';
import { parseChart, type ChartSpec } from './question.js';

type Shape = 'empty' | 'all-hidden' | 'data';

/** What a chart draws, by form. */
type Data =
  | { type: 'number'; value: Num; shape: Shape }
  | { type: 'line'; points: ChartPoint[]; shape: Shape }
  | {
      type: 'bars' | 'segments';
      rows: BarRow[];
      total: Num;
      hide: boolean;
      shape: Shape;
    };

/** The label column's heading for a dimension. */
const DIMENSION_HEADING: Record<string, Key> = {
  route: 'col_route',
  name: 'name_col',
  module: 'col_module',
  referrer_host: 'source_col',
  country: 'country_col',
  device: 'device_col',
};
const METRIC_LABEL: Record<Metric, Key> = {
  events: 'events',
  visitors: 'visitors',
  visitor_days: 'visitor_days',
};
const SEGMENTS_MAX = 3;

/**
 * `<zaehlwerk-chart>`: one chart of the dashboard in a page of the host.
 *
 * - `type`: `number`, `line`, `bars` or `segments`.
 * - `question`: JSON of an `ask` question (`metrics`, `dimensions`,
 *   `filters`, `period`, `granularity`); the period may also be `"30d"`.
 * - `api`, `locale`, `theme`, `heading` and the `fetch` property work as
 *   on `<zaehlwerk-dashboard>`.
 *
 * It asks the same HTTP API as the dashboard, so the host's `authorize`,
 * the profile's k and the suppression apply unchanged; a hidden number
 * reads `< k` or "hidden", never 0, and every one explains itself.
 * Events: `zw-error` (detail: the `ApiError`), bubbling and composed.
 */
export class ZaehlwerkChart extends LitElement {
  static override properties = {
    api: { type: String },
    type: { type: String },
    question: { attribute: 'question' },
    heading: { type: String },
    locale: { type: String },
    theme: { type: String, reflect: true },
    fetch: { attribute: false },
    meta: { state: true },
    rows: { state: true },
  };
  static override styles = [tokens, styles, screenStyles];

  declare api: string;
  declare type: string;
  /** The question as JSON text, or as an object when set as a property. */
  declare question: unknown;
  declare heading: string;
  declare locale: string;
  declare theme: string;
  /** The host's own `fetch`, for bearer tokens or CSRF headers. */
  declare fetch: FetchLike | undefined;
  declare meta:
    | { status: 'loading' }
    | { status: 'ready'; meta: Meta }
    | { status: 'failed'; error: ApiError };
  /** What the answers do with rows below k (`zw-rows`). */
  declare rows: SuppressedRows | undefined;
  /** @internal The clock. For tests only: they replace it to fix "now". */
  now: () => number = () => Date.now();

  #client: ApiClient | undefined;
  #clientKey = '';
  #spec: ChartSpec | undefined;
  #metaAsked = false;
  #reported: unknown;
  #opener: HTMLElement | null = null;

  readonly #data = new Resource<Data>(this, () => this.#plan());

  constructor() {
    super();
    this.api = '/zw/api/v1';
    this.type = '';
    this.question = '';
    this.heading = '';
    this.locale = '';
    this.theme = 'auto';
    this.fetch = undefined;
    this.meta = { status: 'loading' };
    this.rows = undefined;
    this.#data.client = () => this.#apiClient;
  }

  get #apiClient(): ApiClient {
    if (this.#client === undefined || this.#clientKey !== this.api) {
      this.#client = new ApiClient({ api: this.api, fetch: () => this.fetch });
      this.#clientKey = this.api;
    }
    return this.#client;
  }

  get #loc(): Locale {
    return pickLocale(this.locale, document.documentElement.lang);
  }

  #t(key: Key, params?: Record<string, string | number>): string {
    return t(this.#loc, key, params);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.addEventListener('zw-explain', this.#onExplain);
    this.addEventListener('zw-rows', this.#onRows);
  }

  override disconnectedCallback(): void {
    this.removeEventListener('zw-explain', this.#onExplain);
    this.removeEventListener('zw-rows', this.#onRows);
    super.disconnectedCallback();
  }

  readonly #onExplain = (e: Event) => {
    const from = e.composedPath()[0];
    this.#opener = from instanceof HTMLElement ? from : null;
    this.renderRoot.querySelector<HTMLDialogElement>('#explain')?.showModal();
  };

  readonly #onRows = (e: Event) => {
    this.rows = (e as CustomEvent<SuppressedRows>).detail;
  };

  override willUpdate(changed: PropertyValues<this>): void {
    if (!this.hasUpdated || changed.has('type') || changed.has('question'))
      this.#spec = parseChart(this.type, this.question, this.now());
    if (!this.hasUpdated || changed.has('api')) {
      this.rows = undefined;
      this.#metaAsked = false;
      this.meta = { status: 'loading' };
    }
    // An invalid chart asks nothing, meta included; it asks once valid.
    if (this.#spec !== undefined && !this.#metaAsked) {
      this.#metaAsked = true;
      void this.#loadMeta();
    }
    // A failed question is reported once, not on every render.
    const load = this.#data.state;
    if (load.status === 'error' && load.error !== this.#reported) {
      this.#reported = load.error;
      this.#emit(load.error);
    }
  }

  async #loadMeta(): Promise<void> {
    this.meta = { status: 'loading' };
    const client = this.#apiClient;
    try {
      const meta = await client.meta();
      if (client === this.#client) this.meta = { status: 'ready', meta };
    } catch (e) {
      if (client !== this.#client) return;
      const error =
        e instanceof ApiError
          ? e
          : new ApiError('network', 0, 'Unexpected failure', { cause: e });
      this.meta = { status: 'failed', error };
      this.#emit(error);
    }
  }

  #emit(error: ApiError): void {
    this.dispatchEvent(
      new CustomEvent('zw-error', {
        detail: error,
        bubbles: true,
        composed: true,
      }),
    );
  }

  /** The questions of the chart, once meta and a valid spec are there. */
  #plan(): Plan<Data> | undefined {
    if (this.#spec === undefined || this.meta.status !== 'ready')
      return undefined;
    // Resolved again on every plan, so a relative period such as "30d" is
    // the current window after a retry or a change, not the one of page load.
    const spec = parseChart(this.type, this.question, this.now());
    if (spec === undefined) return undefined;
    const q = spec.question;
    const metric = q.metrics[0] as Metric;
    const dim = q.dimensions?.[0] ?? '';
    const unset = this.#t('value_unset');
    const loc = this.#loc;
    const label = (value: string) =>
      dim === 'country' && value !== '' ? regionName(loc, value) : value;
    switch (spec.type) {
      case 'number':
        return {
          questions: [q],
          build: ([a]) => {
            const cells = new Cells(a as StatsAnswer);
            return {
              type: 'number',
              value: cells.total(metric),
              shape: cells.shape(metric),
            };
          },
        };
      case 'line':
        return {
          questions: [q],
          build: ([a]) => {
            const cells = new Cells(a as StatsAnswer);
            return {
              type: 'line',
              points: cells.series(metric, dayList(q.period)),
              shape: cells.shape(metric),
            };
          },
        };
      case 'bars':
      case 'segments': {
        // The total is its own question, as in the dashboard: hidden rows
        // are part of it, so it is never the sum of the rows.
        const whole: StatsQuestion = { metrics: [metric], period: q.period };
        if (q.filters !== undefined) whole.filters = q.filters;
        return {
          questions: [q, whole],
          build: ([a, total]) => {
            const cells = new Cells(a as StatsAnswer, [dim]);
            return {
              type: spec.type === 'bars' ? 'bars' : 'segments',
              rows: cells
                .rows(dim, q.metrics, unset)
                .map((r) => ({ ...r, label: label(r.key) || unset })),
              total: new Cells(total as StatsAnswer).total(metric),
              hide: cells.hide,
              shape: cells.shape(metric),
            };
          },
        };
      }
    }
  }

  #defaultHeading(): string {
    const metric = this.#spec?.question.metrics[0];
    return this.#t(metric === undefined ? 'analytics' : METRIC_LABEL[metric]);
  }

  #cardState(): { state: CardState; message: string } {
    if (this.meta.status === 'failed')
      return {
        state: this.meta.error.state,
        message: this.meta.error.message,
      };
    if (this.meta.status === 'loading' || this.#spec === undefined)
      return { state: 'loading', message: '' };
    const load = this.#data.state;
    return {
      state: cardStateOf(load, (d) => d.shape),
      message: load.status === 'error' ? load.error.message : '',
    };
  }

  #explainLink(rows: BarRow[]) {
    return anyHidden(rows)
      ? html`<p class="note">
          <button
            type="button"
            class="link"
            @click=${(e: Event) => {
              this.#opener = e.currentTarget as HTMLElement;
              this.renderRoot
                .querySelector<HTMLDialogElement>('#explain')
                ?.showModal();
            }}
          >
            ⓘ ${this.#t('why_hidden')}
          </button>
        </p>`
      : nothing;
  }

  #chart(heading: string, data: Data): TemplateResult {
    const loc = this.#loc;
    const k = this.meta.status === 'ready' ? this.meta.meta.k : 0;
    const spec = this.#spec as ChartSpec;
    const metrics = spec.question.metrics;
    switch (data.type) {
      case 'number':
        return html`<zw-stat-tile
          .locale=${loc}
          .k=${k}
          .value=${data.value}
        ></zw-stat-tile>`;
      case 'line':
        return html`<zw-line-chart
          .locale=${loc}
          .k=${k}
          label=${heading}
          unit=${this.#t(metrics[0] === 'visitors' ? 'unit_visitors' : 'unit_events')}
          .series=${data.points}
        ></zw-line-chart>`;
      case 'bars':
      case 'segments': {
        const dim = spec.question.dimensions?.[0] ?? '';
        const known = DIMENSION_HEADING[dim];
        // The parts are drawn as a whole only when the answer holds every
        // part: under `hide` a left-out group would make the bar lie.
        const bar =
          data.type === 'segments' &&
          !data.hide &&
          data.rows.length <= SEGMENTS_MAX
            ? html`<zw-segmented-bar
                .locale=${loc}
                .k=${k}
                .segments=${data.rows.flatMap((r): Segment[] => {
                  const value = r.values[metrics[0] as string];
                  return value === undefined ? [] : [{ label: r.label, value }];
                })}
              ></zw-segmented-bar>`
            : nothing;
        return html`${bar}
          <zw-bar-table
            .locale=${loc}
            .k=${k}
            caption=${heading}
            label-heading=${known === undefined ? dim : this.#t(known)}
            .columns=${metrics.map((m) => ({
              key: m,
              label: this.#t(METRIC_LABEL[m]),
            }))}
            .rows=${data.rows}
            .total=${data.total}
            .leftOut=${data.hide}
            .hiddenRows=${anyHidden(data.rows)}
          ></zw-bar-table>
          ${this.#explainLink(data.rows)}`;
      }
    }
  }

  #renderExplanation() {
    if (this.meta.status !== 'ready') return nothing;
    const { profile, k } = this.meta.meta;
    return html`<dialog
      id="explain"
      part="dialog"
      aria-labelledby="explain-title"
      @close=${() => {
        this.#opener?.focus();
        this.#opener = null;
      }}
    >
      <h3 id="explain-title">${this.#t('explain_title')}</h3>
      <p>
        ${this.#t('explain_body', { profile, k })}${
          this.rows === undefined
            ? nothing
            : ` ${this.#t(this.rows === 'hide' ? 'explain_totals_hide' : 'explain_totals', { k })}`
        }
      </p>
      <p>${this.#t('explain_never')}</p>
      <div class="actions">
        <button
          type="button"
          @click=${(e: Event) =>
            (e.target as HTMLElement).closest('dialog')?.close()}
        >
          ${this.#t('close')}
        </button>
      </div>
    </dialog>`;
  }

  protected override render() {
    const spec = this.#spec;
    const heading = this.heading || this.#defaultHeading();
    const loc = this.#loc;
    if (spec === undefined)
      return html`<zw-card
        part="card"
        lang=${loc}
        heading=${heading}
        .locale=${loc}
        .state=${'ready'}
        ><p role="alert">${this.#t('chart_invalid')}</p></zw-card
      >`;
    const { state, message } = this.#cardState();
    const load = this.#data.state;
    const ready = load.status === 'ready' && this.meta.status === 'ready';
    return html`<zw-card
        part="card"
        lang=${loc}
        heading=${heading}
        .locale=${loc}
        .k=${this.meta.status === 'ready' ? this.meta.meta.k : 0}
        .state=${state}
        .message=${message}
        .resettable=${false}
        .leftOut=${ready && load.hide}
        @zw-retry=${() => {
          if (this.meta.status === 'failed') void this.#loadMeta();
          else this.#data.retry();
        }}
        >${ready ? this.#chart(heading, load.data) : nothing}</zw-card
      >${this.#renderExplanation()}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'zaehlwerk-chart': ZaehlwerkChart;
  }
}
