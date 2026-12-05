import { css, html, nothing, type TemplateResult } from 'lit';
import type { ApiClient } from '../api/client.js';
import { leavesOut, type Meta } from '../api/types.js';
import { formatRange, type Key } from '../i18n.js';
import type { DayRange } from '../period.js';
import { baseStyles } from '../ui/base.js';
import { Screen53 } from './common53.js';

type Kind = 'pages' | 'events';

/** The known names that were not used; `undefined` where they cannot be listed. */
export interface UnusedData {
  pages: string[] | undefined;
  events: string[] | undefined;
  /**
   * The answers leave out rows below k: a name without a row is unused or
   * used by fewer than k people on each day, so the screen says that.
   */
  hide?: boolean;
}

/**
 * Unused: the routes and event names meta knows from configuration that
 * have no events at all in the period. The period's names come from the
 * API (a breakdown by `route` or `name`); a row that is hidden still means
 * the name was used, so it is not listed. Nothing is counted, and there are
 * no "known since" dates: nothing is stored for the names.
 *
 * Under `suppressed_rows: hide` a missing row is no longer a true 0 (it may
 * be a name used by fewer than k people), so the screen is titled "Not
 * listed" and says so.
 */
export class ZwUnusedScreen extends Screen53<UnusedData> {
  static override properties = {
    ...Screen53.properties,
    lastDays: { type: Number, attribute: false },
    kind: { state: true },
  };
  /** The number of days when the period is "the last N days". */
  declare lastDays: number | undefined;
  declare kind: Kind;

  static override styles = [
    baseStyles,
    css`
      .toggle {
        display: inline-flex;
        gap: 4px;
        margin: 4px 0 12px;
      }
      .toggle button {
        min-height: 32px;
        padding: 4px 12px;
        border: 1px solid var(--zw-border);
        border-radius: var(--zw-radius);
        background: var(--zw-surface);
      }
      .toggle button[aria-pressed='true'] {
        font-weight: 600;
        border-color: var(--zw-accent);
        border-width: 2px;
      }
      ul.names {
        margin: 0;
        padding: 0;
        list-style: none;
        border: 1px solid var(--zw-border);
        border-radius: var(--zw-radius);
      }
      ul.names li {
        padding: 6px 12px;
        border-bottom: 1px solid var(--zw-border);
        font-family: ui-monospace, monospace;
        overflow-wrap: anywhere;
      }
      ul.names li:last-child {
        border-bottom: 0;
      }
      p {
        margin: 0 0 8px;
      }
    `,
  ];

  constructor() {
    super();
    this.kind = 'pages';
    this.lastDays = undefined;
  }

  /** Whether the data on screen came from answers that leave out rows. */
  #hide(): boolean {
    const load = this.load;
    return load.status === 'ready' && load.data.hide === true;
  }

  protected heading() {
    const { range, lastDays } = this;
    const hide = this.#hide() ? '_hide' : '';
    if (lastDays !== undefined)
      return this.tr(`unused_title${hide}` as Key, { n: lastDays });
    return range === undefined
      ? this.tr('unused')
      : this.tr(`unused_title_range${hide}` as Key, {
          range: formatRange(this.locale, range.from, range.to),
        });
  }

  protected override leftOut(data: UnusedData): boolean | undefined {
    return data.hide;
  }

  protected async fetchData(
    client: ApiClient,
    meta: Meta,
    range: DayRange,
  ): Promise<UnusedData> {
    const period = { from: range.from, to: range.to };
    let hide = false;
    const used = async (dim: 'route' | 'name', known: string[]) => {
      if (known.length === 0) return undefined;
      // `route` already means views; an event name must not match a view
      // of a page with the same name, so events are asked as kind = event.
      const answer = await client.stats({
        metrics: ['events'],
        dimensions: [dim],
        ...(dim === 'name' ? { filters: { kind: 'event' } } : {}),
        period,
      });
      hide ||= leavesOut(answer);
      const seen = new Set(answer.rows.map((r) => String(r[dim] ?? '')));
      return known.filter((name) => !seen.has(name));
    };
    const [pages, events] = await Promise.all([
      used('route', meta.routes),
      used('name', meta.events),
    ]);
    return { pages, events, hide };
  }

  #button(kind: Kind, label: string) {
    return html`<button
      type="button"
      aria-pressed=${this.kind === kind ? 'true' : 'false'}
      @click=${() => {
        this.kind = kind;
      }}
    >
      ${label}
    </button>`;
  }

  protected renderData(data: UnusedData): TemplateResult {
    const pages = this.kind === 'pages';
    const names = pages ? data.pages : data.events;
    const hide = data.hide === true ? '_hide' : '';
    let body: unknown;
    if (names === undefined)
      body = html`<p>
        ${this.tr(pages ? 'unused_no_routes' : 'unused_no_events')}
      </p>`;
    else if (names.length === 0)
      body = html`<p>
        ${this.tr(
          `${pages ? 'unused_none_pages' : 'unused_none_events'}${hide}` as Key,
        )}
      </p>`;
    else
      body = html`<ul class="names">
        ${names.map((n) => html`<li>${n}</li>`)}
      </ul>`;
    return html`<div
        class="toggle"
        role="group"
        aria-label=${this.tr('unused_kind')}
      >
        ${this.#button('pages', this.tr('pages'))}
        ${this.#button('events', this.tr('events'))}
      </div>
      ${
        names === undefined
          ? nothing
          : html`<p class="muted">
              ${this.tr(
                `${pages ? 'unused_pages_help' : 'unused_events_help'}${hide}` as Key,
                { k: this.k },
              )}
            </p>`
      }
      ${body}`;
  }
}

if (
  typeof customElements !== 'undefined' &&
  !customElements.get('zw-unused-screen')
)
  customElements.define('zw-unused-screen', ZwUnusedScreen);
