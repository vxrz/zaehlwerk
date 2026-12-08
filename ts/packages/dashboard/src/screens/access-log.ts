import { css, html, nothing, type PropertyValues } from 'lit';
import type { ApiClient } from '../api/client.js';
import { ApiError } from '../api/errors.js';
import type { AccessLogEntry, AccessOutcome, Meta } from '../api/types.js';
import {
  formatDateTime,
  formatList,
  t,
  type Key,
  type Locale,
} from '../i18n.js';
import { UiElement, baseStyles } from '../ui/base.js';
import type { CardState } from '../ui/card.js';
import { downloadBlob } from './common53.js';

const PAGE = 50;
const EXPORT_PAGE = 1000;
/** A cap on the pages one export follows, 50 000 entries in all. */
const EXPORT_PAGES = 50;
export const CSV_FILENAME = 'zaehlwerk-access-log.csv';
const DAY_MS = 86_400_000;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

function dimensionName(locale: Locale, dim: string): string {
  if (dim.startsWith('prop.'))
    return t(locale, 'q_dim_prop', { key: dim.slice(5) });
  const key = `q_dim_${dim}`;
  return [
    'route',
    'name',
    'referrer_host',
    'country',
    'device',
    'module',
    'goal',
  ].includes(dim)
    ? t(locale, key as Key)
    : dim;
}

function periodDays(period: unknown): number | undefined {
  if (typeof period === 'string') {
    const m = /^(\d+)d$/.exec(period);
    return m?.[1] === undefined ? undefined : Number(m[1]);
  }
  if (isObject(period)) {
    const from = Date.parse(`${String(period['from'])}T00:00:00Z`);
    const to = Date.parse(`${String(period['to'])}T00:00:00Z`);
    if (!Number.isNaN(from) && !Number.isNaN(to) && to >= from)
      return (to - from) / DAY_MS + 1;
  }
  return undefined;
}

/**
 * A question written out in plain words from its shape, for example
 * "Views by page, 30 days". Only the shape is used; an entry that does not
 * have a readable shape reads "A question that could not be read". The raw
 * text stays available next to it.
 */
export function describeQuestion(
  locale: Locale,
  action: string,
  text: string,
): string {
  let shape: unknown;
  try {
    shape = JSON.parse(text);
  } catch {
    shape = undefined;
  }
  if (action === 'access_log')
    return t(
      locale,
      isObject(shape) && shape['format'] === 'csv'
        ? 'q_export_log'
        : 'q_read_log',
    );
  if (!isObject(shape) || strings(shape['metrics']).length === 0)
    return t(locale, 'q_unreadable');
  const dims = strings(shape['dimensions']);
  const filters = isObject(shape['filters']) ? shape['filters'] : {};
  const views = dims.includes('route') || 'route' in filters;
  const metrics = strings(shape['metrics']).map((m) =>
    m === 'events'
      ? t(locale, views ? 'views' : 'events')
      : m === 'visitors'
        ? t(locale, 'visitors')
        : m === 'visitor_days'
          ? t(locale, 'visitor_days')
          : m === 'conversion'
            ? t(locale, 'q_metric_conversion')
            : m,
  );
  const what = formatList(locale, metrics);
  const parts = [
    dims.length === 0
      ? what
      : t(locale, 'q_by', {
          what,
          dims: formatList(
            locale,
            dims.map((d) => dimensionName(locale, d)),
          ),
        }),
  ];
  if (typeof shape['funnel'] === 'string')
    parts.push(t(locale, 'q_funnel', { id: shape['funnel'] }));
  const n = periodDays(shape['period']);
  if (n !== undefined) parts.push(t(locale, 'q_days', { n }));
  if (shape['granularity'] === 'day') parts.push(t(locale, 'q_per_day'));
  if (shape['granularity'] === 'hour') parts.push(t(locale, 'q_per_hour'));
  for (const [dim, value] of Object.entries(filters))
    parts.push(
      t(locale, 'q_only', {
        dim: dimensionName(locale, dim),
        value: Array.isArray(value) ? strings(value).join(', ') : String(value),
      }),
    );
  return parts.join(', ');
}

const pretty = (text: string) => {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
};

const EXPORT_TEXT = {
  failed: 'al_export_failed',
  large: 'al_export_large',
  rights: 'no_access',
} as const;

type Outcome = '' | AccessOutcome;
const OUTCOMES: [Outcome, Key][] = [
  ['', 'al_all'],
  ['answered', 'outcome_answered'],
  ['not_allowed_by_profile', 'outcome_not_allowed'],
  ['invalid_question', 'outcome_invalid'],
];

type Phase =
  | { status: 'loading' }
  | { status: 'ready' }
  | { status: 'failed'; error: ApiError };

/**
 * Access log: who asked which question, newest first, never the answer.
 * Pages through `next` with "Load more". The actor and outcome filters are
 * sent to the API (exact matches) and restart paging; the CSV export passes
 * the same filters, taken once when it starts. CSV export only where meta
 * says the log is exportable.
 */
export class ZwAccessLogScreen extends UiElement {
  static override properties = {
    ...UiElement.properties,
    client: { attribute: false },
    meta: { attribute: false },
    phase: { state: true },
    entries: { state: true },
    next: { state: true },
    moreBusy: { state: true },
    moreError: { state: true },
    loadedNote: { state: true },
    exporting: { state: true },
    exportError: { state: true },
    actor: { state: true },
    outcome: { state: true },
  };
  declare client: ApiClient | undefined;
  declare meta: Meta | undefined;
  declare phase: Phase;
  declare entries: AccessLogEntry[];
  declare next: string | null;
  declare moreBusy: boolean;
  declare moreError: boolean;
  declare loadedNote: string;
  declare exporting: boolean;
  declare exportError: '' | 'failed' | 'large' | 'rights';
  declare actor: string;
  declare outcome: Outcome;
  #seq = 0;
  #focusFrom = -1;

  static override styles = [
    baseStyles,
    css`
      .bar {
        display: flex;
        flex-wrap: wrap;
        align-items: end;
        gap: 8px 16px;
        margin-bottom: 12px;
      }
      .bar label {
        display: grid;
        gap: 2px;
        font-size: 0.875rem;
      }
      select,
      .btn {
        font: inherit;
        color: var(--zw-text);
        background: var(--zw-surface);
        border: 1px solid var(--zw-border);
        border-radius: var(--zw-radius);
        min-height: 32px;
        padding: 4px 12px;
        cursor: pointer;
      }
      .btn[disabled] {
        cursor: default;
        color: var(--zw-text-muted);
      }
      .spacer {
        flex: 1;
      }
      .scroll {
        overflow-x: auto;
      }
      table {
        width: 100%;
        border-collapse: collapse;
      }
      th,
      td {
        padding: 6px 8px;
        text-align: left;
        vertical-align: top;
        border-bottom: 1px solid var(--zw-border);
      }
      th[scope='col'] {
        font-weight: 600;
      }
      td.when {
        white-space: nowrap;
      }
      details {
        margin-top: 4px;
      }
      summary {
        cursor: pointer;
        color: var(--zw-text-muted);
        font-size: 0.8125rem;
      }
      pre {
        margin: 4px 0 0;
        padding: 8px;
        overflow-x: auto;
        font-size: 0.8125rem;
        background: var(--zw-page);
        border-radius: var(--zw-radius);
      }
      .foot {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px 16px;
        margin-top: 12px;
      }
      .foot p,
      p {
        margin: 0;
      }
      @media (pointer: coarse) {
        td,
        th {
          height: 44px;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.phase = { status: 'loading' };
    this.entries = [];
    this.next = null;
    this.moreBusy = false;
    this.moreError = false;
    this.loadedNote = '';
    this.exporting = false;
    this.exportError = '';
    this.actor = '';
    this.outcome = '';
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('client') && this.client !== undefined) void this.#first();
  }

  protected override updated(): void {
    if (this.#focusFrom < 0) return;
    const at = this.#focusFrom;
    this.#focusFrom = -1;
    this.renderRoot
      .querySelector<HTMLElement>(`[data-first-new="${String(at)}"]`)
      ?.focus();
  }

  /** The filters the API takes, as the person set them. */
  #filters(): { actor?: string; outcome?: AccessOutcome } {
    return {
      ...(this.actor === '' ? {} : { actor: this.actor }),
      ...(this.outcome === '' ? {} : { outcome: this.outcome }),
    };
  }

  /**
   * Loads the first page. A change of filter restarts paging and keeps the
   * toolbar (and its focus) on screen; the first load shows the card's
   * loading state.
   */
  async #first(initial = true): Promise<void> {
    const client = this.client;
    if (client === undefined) return;
    const seq = ++this.#seq;
    this.moreBusy = false;
    if (initial) this.phase = { status: 'loading' };
    try {
      const page = await client.accessLog({ limit: PAGE, ...this.#filters() });
      if (seq !== this.#seq) return;
      if (!Array.isArray(page.entries))
        throw new ApiError('server', 200, 'Unreadable answer');
      this.entries = page.entries;
      this.next = page.next;
      this.moreError = false;
      this.loadedNote = '';
      this.phase = { status: 'ready' };
    } catch (e) {
      if (seq !== this.#seq) return;
      this.phase = {
        status: 'failed',
        error:
          e instanceof ApiError
            ? e
            : new ApiError('network', 0, 'Unexpected failure', { cause: e }),
      };
    }
  }

  async #more(): Promise<void> {
    const client = this.client;
    const before = this.next;
    if (client === undefined || before === null || this.moreBusy) return;
    const seq = this.#seq;
    this.moreBusy = true;
    this.moreError = false;
    try {
      const page = await client.accessLog({
        limit: PAGE,
        before,
        ...this.#filters(),
      });
      if (seq !== this.#seq) return;
      if (!Array.isArray(page.entries))
        throw new ApiError('server', 200, 'Unreadable answer');
      this.#focusFrom = this.entries.length;
      this.entries = [...this.entries, ...page.entries];
      this.next = page.next;
      this.loadedNote = this.tr('al_loaded', { n: page.entries.length });
    } catch {
      this.moreError = true;
    } finally {
      this.moreBusy = false;
    }
  }

  async #export(): Promise<void> {
    const client = this.client;
    if (client === undefined || this.exporting) return;
    this.exporting = true;
    this.exportError = '';
    // Taken once: a filter changed meanwhile must not mix into the file.
    const filters = this.#filters();
    try {
      let csv = '';
      let before: string | undefined;
      let pages = 0;
      do {
        const page = await client.accessLogCsv({
          limit: EXPORT_PAGE,
          before,
          ...filters,
        });
        let text = page.csv;
        if (pages > 0) text = text.slice(text.indexOf('\n') + 1); // the header row
        if (csv !== '' && !csv.endsWith('\n')) csv += '\n';
        csv += text;
        before = page.next ?? undefined;
        pages++;
      } while (before !== undefined && pages < EXPORT_PAGES);
      if (before !== undefined) {
        this.exportError = 'large';
        return;
      }
      downloadBlob(
        new Blob([csv], { type: 'text/csv;charset=utf-8' }),
        CSV_FILENAME,
      );
    } catch (e) {
      this.exportError =
        e instanceof ApiError && e.state === 'no-rights' ? 'rights' : 'failed';
    } finally {
      this.exporting = false;
    }
  }

  #outcomeCell(e: AccessLogEntry) {
    const o = e.outcome;
    if (o === 'answered')
      return html`<span aria-hidden="true">✓</span>
        ${this.tr('outcome_answered')}`;
    if (o === undefined || o === null)
      return html`<span aria-hidden="true">–</span>
        ${this.tr('outcome_unknown')}`;
    return html`<span aria-hidden="true">⊘</span>
      ${this.tr('outcome_refused')}`;
  }

  #setFilter(change: { actor?: string; outcome?: Outcome }): void {
    this.actor = change.actor ?? this.actor;
    this.outcome = change.outcome ?? this.outcome;
    this.loadedNote = '';
    void this.#first(false);
  }

  #toolbar(exportable: boolean) {
    return html`<div class="bar">
      <label>
        ${this.tr('al_actor')}
        <input
          type="search"
          .value=${this.actor}
          placeholder=${this.tr('al_actor_hint')}
          @change=${(e: Event) => {
            this.#setFilter({
              actor: (e.target as HTMLInputElement).value.trim(),
            });
          }}
        />
      </label>
      <label>
        ${this.tr('al_outcome')}
        <select
          @change=${(e: Event) => {
            this.#setFilter({
              outcome: (e.target as HTMLSelectElement).value as Outcome,
            });
          }}
        >
          ${OUTCOMES.map(
            ([value, key]) =>
              html`<option value=${value} ?selected=${this.outcome === value}>
                ${this.tr(key)}
              </option>`,
          )}
        </select>
      </label>
      <span class="spacer"></span>
      ${
        exportable
          ? html`<button
              type="button"
              class="btn"
              ?disabled=${this.exporting}
              @click=${() => void this.#export()}
            >
              <span aria-hidden="true">⤓</span>
              ${this.tr(this.exporting ? 'al_exporting' : 'al_export')}
            </button>`
          : nothing
      }
    </div>`;
  }

  #table(rows: AccessLogEntry[]) {
    const firstNew = this.#focusFrom;
    return html`<div
      class="scroll"
      role="group"
      tabindex="0"
      aria-label=${this.tr('al_table')}
    >
      <table>
        <caption class="vh">
          ${this.tr('al_table')}
        </caption>
        <thead>
          <tr>
            <th scope="col">${this.tr('al_when')}</th>
            <th scope="col">${this.tr('al_actor')}</th>
            <th scope="col">${this.tr('al_question')}</th>
            <th scope="col">${this.tr('al_outcome')}</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map((e) => {
            const at = this.entries.indexOf(e);
            return html`<tr>
              <td
                class="when"
                tabindex=${at === firstNew ? '-1' : nothing}
                data-first-new=${at === firstNew ? String(at) : nothing}
              >
                ${formatDateTime(this.locale, e.at)}
              </td>
              <td>${e.actor}</td>
              <td>
                ${describeQuestion(this.locale, e.action, e.question)}
                <details>
                  <summary>${this.tr('al_raw')}</summary>
                  <pre>${pretty(e.question)}</pre>
                </details>
              </td>
              <td>${this.#outcomeCell(e)}</td>
            </tr>`;
          })}
        </tbody>
      </table>
    </div>`;
  }

  protected override render() {
    const phase = this.phase;
    const heading = this.tr('access_log');
    if (phase.status !== 'ready') {
      const state: CardState =
        phase.status === 'loading' ? 'loading' : phase.error.state;
      return html`<zw-card
        .heading=${heading}
        .state=${state}
        .message=${phase.status === 'failed' ? phase.error.message : ''}
        .locale=${this.locale}
        .k=${this.k}
        @zw-retry=${() => void this.#first()}
      ></zw-card>`;
    }
    const exportable = this.meta?.access_log_exportable === true;
    const filtering = this.actor !== '' || this.outcome !== '';
    const body = html`${this.#toolbar(exportable)}
    ${
      this.entries.length === 0
        ? html`<p>${this.tr(filtering ? 'al_no_match' : 'al_empty')}</p>`
        : this.#table(this.entries)
    }`;
    return html`<zw-card
      .heading=${heading}
      .state=${'ready'}
      .locale=${this.locale}
      .k=${this.k}
    >
      ${body}
      <div class="foot">
        <p class="muted">
          ${this.tr('al_help')}
          ${exportable && filtering ? this.tr('al_export_note') : nothing}
        </p>
        ${
          this.next === null
            ? nothing
            : html`<button
                type="button"
                class="btn"
                ?disabled=${this.moreBusy}
                @click=${() => void this.#more()}
              >
                ${this.moreBusy ? this.tr('loading') : this.tr('al_more')}
              </button>`
        }
      </div>
      ${
        this.moreError
          ? html`<p role="alert">${this.tr('al_more_failed')}</p>`
          : nothing
      }
      ${
        this.exportError === ''
          ? nothing
          : html`<p role="alert">${this.tr(EXPORT_TEXT[this.exportError])}</p>`
      }
      <p class="vh" role="status">${this.loadedNote}</p>
    </zw-card>`;
  }
}

if (
  typeof customElements !== 'undefined' &&
  !customElements.get('zw-access-log-screen')
)
  customElements.define('zw-access-log-screen', ZwAccessLogScreen);
