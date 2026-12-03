import { css, html, nothing, type PropertyValues } from 'lit';
import type { ApiClient } from '../api/client.js';
import { ApiError } from '../api/errors.js';
import type { AccessLogEntry, Meta } from '../api/types.js';
import { formatDateTime, formatList, t, type Locale } from '../i18n.js';
import { UiElement, baseStyles } from '../ui/base.js';
import type { CardState } from '../ui/card.js';
import { downloadBlob } from './common53.js';
import { t53, type Key53 } from './texts53.js';

const PAGE = 50;
const EXPORT_PAGE = 1000;
/** A cap on the pages one export follows, 200 000 entries in all. */
const EXPORT_PAGES = 200;
export const CSV_FILENAME = 'zaehlwerk-access-log.csv';
const DAY_MS = 86_400_000;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

function dimensionName(locale: Locale, dim: string): string {
  if (dim.startsWith('prop.'))
    return t53(locale, 'q_dim_prop', { key: dim.slice(5) });
  const key = `q_dim_${dim}`;
  return [
    'route',
    'name',
    'referrer_host',
    'country',
    'device',
    'module',
  ].includes(dim)
    ? t53(locale, key as Key53)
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
    return t53(
      locale,
      isObject(shape) && shape['format'] === 'csv'
        ? 'q_export_log'
        : 'q_read_log',
    );
  if (!isObject(shape) || strings(shape['metrics']).length === 0)
    return t53(locale, 'q_unreadable');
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
          : m,
  );
  const what = formatList(locale, metrics);
  const parts = [
    dims.length === 0
      ? what
      : t53(locale, 'q_by', {
          what,
          dims: formatList(
            locale,
            dims.map((d) => dimensionName(locale, d)),
          ),
        }),
  ];
  const n = periodDays(shape['period']);
  if (n !== undefined) parts.push(t53(locale, 'q_days', { n }));
  if (shape['granularity'] === 'day') parts.push(t53(locale, 'q_per_day'));
  if (shape['granularity'] === 'hour') parts.push(t53(locale, 'q_per_hour'));
  for (const [dim, value] of Object.entries(filters))
    parts.push(
      t53(locale, 'q_only', {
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

type Outcome = '' | 'answered' | 'refused';
const outcomeOf = (e: AccessLogEntry): Outcome =>
  e.outcome === undefined
    ? ''
    : e.outcome === 'answered'
      ? 'answered'
      : 'refused';

type Phase =
  | { status: 'loading' }
  | { status: 'ready' }
  | { status: 'failed'; error: ApiError };

/**
 * Access log: who asked which question, newest first, never the answer.
 * Pages through `next` with "Load more". The actor and outcome filters
 * narrow the entries loaded so far (the API takes no filter; spec "Query
 * layer and API"). CSV export only where meta says the log is exportable.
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
  declare exportError: '' | 'failed' | 'large';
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

  protected t(key: Key53, params: Record<string, string | number> = {}) {
    return t53(this.locale, key, params);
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

  async #first(): Promise<void> {
    const client = this.client;
    if (client === undefined) return;
    const seq = ++this.#seq;
    this.phase = { status: 'loading' };
    try {
      const page = await client.accessLog({ limit: PAGE });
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
      const page = await client.accessLog({ limit: PAGE, before });
      if (seq !== this.#seq) return;
      if (!Array.isArray(page.entries))
        throw new ApiError('server', 200, 'Unreadable answer');
      this.#focusFrom = this.entries.length;
      this.entries = [...this.entries, ...page.entries];
      this.next = page.next;
      this.loadedNote = this.t('al_loaded', { n: page.entries.length });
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
    try {
      let csv = '';
      let before: string | undefined;
      let pages = 0;
      do {
        const page = await client.accessLogCsv({ limit: EXPORT_PAGE, before });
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
    } catch {
      this.exportError = 'failed';
    } finally {
      this.exporting = false;
    }
  }

  #filtered(): AccessLogEntry[] {
    return this.entries.filter(
      (e) =>
        (this.actor === '' || e.actor === this.actor) &&
        (this.outcome === '' || outcomeOf(e) === this.outcome),
    );
  }

  #outcomeCell(e: AccessLogEntry) {
    const o = outcomeOf(e);
    if (o === 'answered')
      return html`<span aria-hidden="true">✓</span>
        ${this.t('outcome_answered')}`;
    if (o === 'refused')
      return html`<span aria-hidden="true">⊘</span>
        ${this.t('outcome_refused')}`;
    return html`<span aria-hidden="true">–</span> ${this.t('outcome_unknown')}`;
  }

  #toolbar(actors: string[], showOutcome: boolean, exportable: boolean) {
    return html`<div class="bar">
      <label>
        ${this.t('al_actor')}
        <select
          @change=${(e: Event) => {
            this.actor = (e.target as HTMLSelectElement).value;
          }}
        >
          <option value="" ?selected=${this.actor === ''}>
            ${this.t('al_all')}
          </option>
          ${actors.map(
            (a) =>
              html`<option value=${a} ?selected=${this.actor === a}>
                ${a}
              </option>`,
          )}
        </select>
      </label>
      ${
        showOutcome
          ? html`<label>
              ${this.t('al_outcome')}
              <select
                @change=${(e: Event) => {
                  this.outcome = (e.target as HTMLSelectElement)
                    .value as Outcome;
                }}
              >
                <option value="" ?selected=${this.outcome === ''}>
                  ${this.t('al_all')}
                </option>
                <option
                  value="answered"
                  ?selected=${this.outcome === 'answered'}
                >
                  ${this.t('outcome_answered')}
                </option>
                <option value="refused" ?selected=${this.outcome === 'refused'}>
                  ${this.t('outcome_refused')}
                </option>
              </select>
            </label>`
          : nothing
      }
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
              ${this.t(this.exporting ? 'al_exporting' : 'al_export')}
            </button>`
          : nothing
      }
    </div>`;
  }

  #table(rows: AccessLogEntry[], showOutcome: boolean) {
    const firstNew = this.#focusFrom;
    return html`<div
      class="scroll"
      role="group"
      tabindex="0"
      aria-label=${this.t('al_table')}
    >
      <table>
        <caption class="vh">
          ${this.t('al_table')}
        </caption>
        <thead>
          <tr>
            <th scope="col">${this.t('al_when')}</th>
            <th scope="col">${this.t('al_actor')}</th>
            <th scope="col">${this.t('al_question')}</th>
            ${
              showOutcome
                ? html`<th scope="col">${this.t('al_outcome')}</th>`
                : nothing
            }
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
                  <summary>${this.t('al_raw')}</summary>
                  <pre>${pretty(e.question)}</pre>
                </details>
              </td>
              ${showOutcome ? html`<td>${this.#outcomeCell(e)}</td>` : nothing}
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
    const actors = [...new Set(this.entries.map((e) => e.actor))].sort((a, b) =>
      a.localeCompare(b, this.locale),
    );
    const showOutcome = this.entries.some((e) => e.outcome !== undefined);
    const rows = this.#filtered();
    const filtering = this.actor !== '' || this.outcome !== '';
    let body: unknown;
    if (this.entries.length === 0) body = html`<p>${this.t('al_empty')}</p>`;
    else {
      body = html`${this.#toolbar(actors, showOutcome, exportable)}
      ${
        rows.length === 0
          ? html`<p>${this.t('al_no_match')}</p>`
          : this.#table(rows, showOutcome)
      }`;
    }
    return html`<zw-card
      .heading=${heading}
      .state=${'ready'}
      .locale=${this.locale}
      .k=${this.k}
    >
      ${body}
      <div class="foot">
        <p class="muted">
          ${this.t('al_help')} ${filtering ? this.t('al_filter_note') : nothing}
          ${exportable && filtering ? this.t('al_export_note') : nothing}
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
                ${this.moreBusy ? this.tr('loading') : this.t('al_more')}
              </button>`
        }
      </div>
      ${
        this.moreError
          ? html`<p role="alert">${this.t('al_more_failed')}</p>`
          : nothing
      }
      ${
        this.exportError === ''
          ? nothing
          : html`<p role="alert">
              ${this.t(this.exportError === 'large' ? 'al_export_large' : 'al_export_failed')}
            </p>`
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
