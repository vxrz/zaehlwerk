import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { ifDefined } from 'lit/directives/if-defined.js';
import { ApiClient, type FetchLike } from './api/client.js';
import { ApiError } from './api/errors.js';
import type { Meta, StatsQuestion, SuppressedRows } from './api/types.js';
import {
  PRESETS,
  comparisonFor,
  customProblem,
  days,
  isEmpty,
  isPreset,
  resolve,
  type DayRange,
  type PeriodSpec,
} from './period.js';
import {
  formatDateTime,
  formatList,
  formatRange,
  formatShortDate,
  pickLocale,
  t,
  type Key,
  type Locale,
} from './i18n.js';
import { allowedSections, canView, hasAnyRight } from './sections.js';
import { CATALOG_KEYS } from './i18n.js';
import { MAX_MEMBERS, roomFor } from './api/members.js';
import { breakdownShape } from './screens/common53.js';
import { NO_EXPORT, downloadAnswers } from './screens/export.js';
import type { ScreenContext, ViewChange } from './screens/shared.js';
import { styles, tokens } from './styles.js';
import './screens/sources.js';
import './screens/devices.js';
import './screens/countries.js';
import './screens/unused.js';
import './screens/access-log.js';
import {
  SECTIONS,
  defaultView,
  formatFragment,
  parseFragment,
  type Section,
  type ViewState,
} from './view-state.js';

export interface ViewDetail {
  section: Section;
  filters: Record<string, string>;
  period: PeriodSpec;
  compare: boolean;
}

type Load =
  | { status: 'loading' }
  | { status: 'ready'; meta: Meta }
  | { status: 'failed'; error: ApiError };

/**
 * The day-close job closes a day this long after midnight UTC. Copied from
 * `ROLLUP_GRACE_MS` in `ts/packages/zaehlwerk/src/jobs/keys.ts`, because the
 * bundle cannot import from the core. Keep the two in step.
 */
const GRACE_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
/** The design's breakpoint for the component's own width. */
const NARROW_PX = 600;

/** The one dimension each breakdown screen groups by. */
const BREAKDOWN_DIMENSION: Partial<Record<Section, string>> = {
  sources: 'referrer_host',
  devices: 'device',
  countries: 'country',
};

/** Sections whose screens ignore the filter row, so it is not shown. */
const NO_FILTER_ROW: ReadonlySet<Section> = new Set(['unused', 'access-log']);

/**
 * `<zaehlwerk-dashboard>`: the frame (header, filter row, sections and page
 * states). The section bodies are placeholders until the screens land.
 *
 * Events: `zw-error` (detail: the `ApiError`) and `zw-view` (detail: the
 * section, filters, period and comparison), both bubbling and composed.
 */
export class ZaehlwerkDashboard extends LitElement {
  static override properties = {
    api: { type: String },
    locale: { type: String },
    theme: { type: String, reflect: true },
    heading: { type: String },
    noHeading: { type: Boolean, attribute: 'no-heading' },
    hostLabelledBy: { type: String, attribute: 'aria-labelledby' },
    hostLabel: { type: String, attribute: 'aria-label' },
    sections: { type: String },
    period: { type: String },
    funnel: { type: String },
    syncUrl: { type: Boolean, attribute: 'sync-url' },
    fetch: { attribute: false },
    view: { state: true },
    load: { state: true },
    narrow: { state: true },
    menuOpen: { state: true },
    menuFocus: { state: true },
    customError: { state: true },
    room: { state: true },
    rows: { state: true },
    exportState: { state: true },
  };

  static override styles = [tokens, styles];

  declare api: string;
  declare locale: string;
  declare theme: string;
  declare heading: string;
  /** Draw no heading; the landmark is then named by the host's label. */
  declare noHeading: boolean;
  /** The host's `aria-labelledby` and `aria-label`, observed, not reflected. */
  declare hostLabelledBy: string | null;
  declare hostLabel: string | null;
  declare sections: string;
  declare period: string;
  declare funnel: string;
  declare syncUrl: boolean;
  /** The host's own `fetch`, for bearer tokens or CSRF headers. */
  declare fetch: FetchLike | undefined;
  declare view: ViewState;
  declare load: Load;
  declare narrow: boolean;
  declare menuOpen: boolean;
  declare menuFocus: number;
  declare customError: string;
  /** How many more filters the screen's questions allow. */
  declare room: number;
  /**
   * What the answers seen so far do with rows below k (`zw-rows`), or
   * `undefined` before any answer: the explanation then says nothing
   * about totals.
   */
  declare rows: SuppressedRows | undefined;
  /** The CSV download of a section: running, or what went wrong. */
  declare exportState: { section: Section; error: string } | 'busy' | undefined;
  /** The clock. For tests only: they replace it to fix "now". */
  now: () => number = () => Date.now();

  #push = false;
  #client: ApiClient | undefined;
  #clientKey = '';

  constructor() {
    super();
    this.api = '/zw/api/v1';
    this.locale = '';
    this.theme = 'auto';
    this.heading = '';
    this.noHeading = false;
    this.hostLabelledBy = null;
    this.hostLabel = null;
    this.sections = '';
    this.period = '30d';
    this.funnel = '';
    this.syncUrl = false;
    this.fetch = undefined;
    this.view = defaultView();
    this.load = { status: 'loading' };
    this.narrow = false;
    this.menuOpen = false;
    this.menuFocus = 0;
    this.customError = '';
    this.room = MAX_MEMBERS;
    this.rows = undefined;
    this.exportState = undefined;
  }

  /** The sections the host listed, in order; empty means "all allowed". */
  get listedSections(): Section[] {
    return this.sections
      .split(/\s+/)
      .filter((s): s is Section => (SECTIONS as readonly string[]).includes(s));
  }

  /** The current view; setting it keeps the URL fragment in step. */
  get currentView(): ViewState {
    return this.view;
  }

  /** A change the person made: with `sync-url` it adds a history entry. */
  setView(next: Partial<ViewState>): void {
    this.#push = true;
    this.view = { ...this.view, ...next };
  }

  #observer: ResizeObserver | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    // The component answers to its own width, not the viewport's.
    this.#observer = new ResizeObserver(() => {
      this.narrow = this.clientWidth < NARROW_PX;
    });
    this.#observer.observe(this);
    window.addEventListener('hashchange', this.#onHash);
    window.addEventListener('popstate', this.#onHash);
    // From the screens and the filter row: a change of view, an explanation.
    this.addEventListener('zw-set-view', this.#onSetView);
    this.addEventListener('zw-explain', this.#onExplain);
    this.addEventListener('zw-room', this.#onRoom);
    this.addEventListener('zw-rows', this.#onRows);
  }

  override disconnectedCallback(): void {
    this.#observer?.disconnect();
    document.removeEventListener('pointerdown', this.#onOutsidePointer);
    window.removeEventListener('hashchange', this.#onHash);
    window.removeEventListener('popstate', this.#onHash);
    this.removeEventListener('zw-set-view', this.#onSetView);
    this.removeEventListener('zw-explain', this.#onExplain);
    this.removeEventListener('zw-room', this.#onRoom);
    this.removeEventListener('zw-rows', this.#onRows);
    super.disconnectedCallback();
  }

  readonly #onHash = () => {
    if (!this.syncUrl) return;
    const next = parseFragment(window.location.hash, this.#initialView());
    if (formatFragment(next) !== formatFragment(this.view)) this.view = next;
  };

  readonly #onSetView = (e: Event) => {
    const change = (e as CustomEvent<ViewChange>).detail;
    this.setView({ ...change });
  };

  readonly #onExplain = (e: Event) => {
    const from = e.composedPath()[0];
    this.showExplanation(from instanceof HTMLElement ? from : undefined);
  };

  readonly #onRows = (e: Event) => {
    this.rows = (e as CustomEvent<SuppressedRows>).detail;
  };

  readonly #onRoom = (e: Event) => {
    this.room = (e as CustomEvent<number>).detail;
  };

  /** What the screens and the filter row need to ask their questions. */
  #screenContext(meta: Meta): ScreenContext {
    return {
      client: this.client,
      meta,
      // The screens own `kind`: a `kind` filter from the URL never reaches them.
      view: {
        ...this.view,
        filters: Object.fromEntries(
          Object.entries(this.view.filters).filter(([d]) => d !== 'kind'),
        ),
      },
      locale: this.#loc,
      now: this.now(),
    };
  }

  #initialView(): ViewState {
    const period: PeriodSpec = isPreset(this.period)
      ? { preset: this.period }
      : { preset: '30d' };
    return defaultView(period);
  }

  /** The client for the current `api` and `fetch`; meta is fetched once. */
  get client(): ApiClient {
    const key = this.api;
    if (this.#client === undefined || this.#clientKey !== key) {
      this.#client = new ApiClient({ api: this.api, fetch: () => this.fetch });
      this.#clientKey = key;
    }
    return this.#client;
  }

  override willUpdate(changed: PropertyValues<this>): void {
    // A new client asks new questions: what the old answers said is stale.
    if (this.hasUpdated && changed.has('api')) this.rows = undefined;
    if (!this.hasUpdated || changed.has('syncUrl')) {
      const base = this.#initialView();
      this.view =
        this.syncUrl && window.location.hash !== ''
          ? parseFragment(window.location.hash, base)
          : base;
    } else if (changed.has('period')) {
      // Only the period; the section and filters stay.
      const { period } = this.#initialView();
      this.view = { ...this.view, period };
    }
  }

  override updated(changed: PropertyValues<this>): void {
    if (changed.has('menuOpen')) {
      document.removeEventListener('pointerdown', this.#onOutsidePointer);
      if (this.menuOpen)
        document.addEventListener('pointerdown', this.#onOutsidePointer);
    }
    if (changed.has('api')) void this.#loadMeta();
    if (changed.has('view')) {
      if (this.syncUrl) {
        const fragment = formatFragment(this.view);
        if (window.location.hash !== fragment) {
          // Only the person's own changes add a history entry; loading and
          // changes that came from the URL replace the current one.
          if (this.#push) window.history.pushState(null, '', fragment);
          else window.history.replaceState(null, '', fragment);
        }
      }
      this.#push = false;
      const { section, filters, period, compare } = this.view;
      this.#emit('zw-view', { section, filters, period, compare });
    }
  }

  async #loadMeta(): Promise<void> {
    this.load = { status: 'loading' };
    const client = this.client;
    try {
      const meta = await client.meta();
      if (client === this.#client) this.load = { status: 'ready', meta };
    } catch (e) {
      if (client !== this.#client) return;
      const error =
        e instanceof ApiError
          ? e
          : new ApiError('network', 0, 'Unexpected failure', { cause: e });
      this.load = { status: 'failed', error };
      this.#emit('zw-error', error);
    }
  }

  #emit(name: string, detail: unknown): void {
    this.dispatchEvent(
      new CustomEvent(name, { detail, bubbles: true, composed: true }),
    );
  }

  get #loc(): Locale {
    return pickLocale(this.locale, document.documentElement.lang);
  }

  #t(key: Key, params?: Record<string, string | number>): string {
    return t(this.#loc, key, params);
  }

  #q(selector: string): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(selector);
  }

  #dialog(selector: string): HTMLDialogElement | null {
    return this.renderRoot.querySelector<HTMLDialogElement>(selector);
  }

  override render() {
    const load = this.load;
    const body = (() => {
      switch (load.status) {
        case 'loading':
          return html`${this.#renderHeader()}
            <p role="status">${this.#t('loading')}</p>`;
        case 'failed':
          return this.#renderFailure(load.error);
        case 'ready':
          return hasAnyRight(load.meta)
            ? this.#renderReady(load.meta)
            : this.#noRights();
      }
    })();
    return html`<main
      lang=${this.#loc}
      aria-label=${ifDefined(this.#landmarkName())}
      aria-busy=${load.status === 'loading' ? 'true' : 'false'}
    >
      ${body}
    </main>`;
  }

  /**
   * Without a heading the landmark still needs a name. `aria-label` and
   * `aria-labelledby` on the host cannot reach into the shadow root, so
   * the host's label (its `aria-label`, else the text of the elements
   * `aria-labelledby` names in the host's tree) is copied; the localised
   * default is the fallback.
   */
  #landmarkName(): string | undefined {
    if (!this.noHeading) return undefined;
    const root = this.getRootNode() as Document | ShadowRoot;
    const ids = (this.hostLabelledBy ?? '')
      .split(/\s+/)
      .filter((id) => id !== '');
    const labelled = ids
      .map((id) => root.getElementById(id)?.textContent.trim() ?? '')
      .filter((text) => text !== '')
      .join(' ');
    return labelled || this.hostLabel?.trim() || this.#t('analytics');
  }

  #noRights() {
    return html`<p role="alert">${this.#t('no_access')}</p>`;
  }

  #renderFailure(error: ApiError) {
    if (error.state === 'no-rights') return this.#noRights();
    return html`${this.#renderHeader()}
      <p role="alert">${this.#t('load_failed')}</p>
      <button type="button" @click=${() => void this.#loadMeta()}>
        ${this.#t('retry')}
      </button>`;
  }

  #renderHeader(meta?: Meta) {
    const loc = this.#loc;
    let status: unknown = nothing;
    if (meta !== undefined) {
      const text = meta.day_close_overdue
        ? `⚠ ${this.#t('day_close_overdue_status')}`
        : meta.last_day_close === null
          ? this.#t('day_close_none')
          : `✓ ${this.#t('day_close_ok', { date: formatShortDate(loc, meta.last_day_close) })}`;
      status = html`<span part="status" class="status">${text}</span>`;
    }
    const title = this.heading === '' ? this.#t('analytics') : this.heading;
    return html`<header part="header">
      ${this.noHeading ? nothing : html`<h2>${title}</h2>`}
      ${
        meta === undefined
          ? nothing
          : html`<button
              type="button"
              part="profile"
              aria-haspopup="dialog"
              @click=${(e: Event) => {
                this.showExplanation(e.currentTarget as HTMLElement);
              }}
            >
              ${meta.profile} · k ${meta.k} <span aria-hidden="true">ⓘ</span>
            </button>`
      }
      ${status}
    </header>`;
  }

  /**
   * Opens the explanation dialog (the profile badge and every ⓘ use it).
   * `opener` is the control that gets focus back when the dialog closes;
   * pass the click's `currentTarget`, since Safari does not focus buttons
   * on click.
   */
  showExplanation(opener?: HTMLElement): void {
    this.#open('#explain', opener);
  }

  #opener: HTMLElement | null = null;

  #open(selector: string, opener?: HTMLElement): void {
    const active = this.shadowRoot?.activeElement;
    this.#opener = opener ?? (active instanceof HTMLElement ? active : null);
    this.#dialog(selector)?.showModal();
  }

  /** Esc and the close buttons end here: focus goes back to the opener. */
  readonly #onDialogClose = () => {
    this.#opener?.focus();
    this.#opener = null;
  };

  #renderReady(meta: Meta) {
    const loc = this.#loc;
    const now = this.now();
    const overdue = meta.day_close_overdue
      ? html`<div class="banner" part="banner">
          <span class="icon" aria-hidden="true">⚠</span>
          <span
            >${
              meta.last_day_close === null
                ? this.#t('day_close_overdue_never')
                : this.#t('day_close_overdue', {
                    time: formatDateTime(loc, meta.last_day_close),
                  })
            }</span
          >
        </div>`
      : nothing;
    let content: unknown;
    if (!canView(meta)) {
      // Audit or admin only: the access log, but no period or numbers.
      content = this.#renderSections(meta);
    } else if (meta.last_day_close === null) {
      const next = Math.floor(now / DAY_MS) * DAY_MS + DAY_MS + GRACE_MS;
      content = html`<div class="card" part="card">
        <p>${this.#t('empty_install')}</p>
        <p class="muted">
          ${this.#t('next_close', { time: formatDateTime(loc, next) })}
        </p>
      </div>`;
    } else {
      content = html`${this.#renderFilters(meta, now)}
      ${this.#renderSections(meta)}`;
    }
    return html`${this.#renderHeader(meta)}${overdue}${content}
    ${this.#renderExplanation(meta)}${this.#renderCustom()}`;
  }

  // Filter row: period menu, compare toggle.

  #periodLabel(): string {
    const p = this.view.period;
    return p.preset !== undefined
      ? this.#t(`period_${p.preset.replace('-', '_')}` as Key)
      : formatRange(this.#loc, p.from, p.to);
  }

  #renderFilters(meta: Meta, now: number) {
    const loc = this.#loc;
    const range = resolve(this.view.period, now);
    const cmp = comparisonFor(this.view.period, meta, now);
    const month = this.view.period.preset?.endsWith('month') === true;
    const compareLabel = month
      ? this.#t('compare_month')
      : this.#t('compare', { n: Math.max(days(range), 0) });
    const hint = cmp.on
      ? undefined
      : this.#t(
          cmp.reason === 'retention' ? 'compare_retention' : 'compare_no_days',
        );
    const items: { label: string; period?: PeriodSpec }[] = PRESETS.map(
      (p) => ({
        label: this.#t(`period_${p.replace('-', '_')}` as Key),
        period: { preset: p },
      }),
    );
    return html`<div class="filters" part="filters">
      <div class="menu-wrap">
        <button
          type="button"
          id="period-button"
          aria-haspopup="menu"
          aria-expanded=${this.menuOpen ? 'true' : 'false'}
          aria-controls="period-menu"
          @click=${() => void this.#setMenu(!this.menuOpen)}
          @keydown=${this.#onButtonKey}
        >
          ${this.#periodLabel()} <span aria-hidden="true">▾</span>
        </button>
        <div class="popup" ?hidden=${!this.menuOpen}>
          <div
            id="period-menu"
            role="menu"
            aria-label=${this.#t('period')}
            @keydown=${this.#onMenuKey}
          >
            ${items.map(
              (item, i) =>
                html`<button
                  type="button"
                  role="menuitemradio"
                  aria-checked=${
                    this.view.period.preset === item.period?.preset
                      ? 'true'
                      : 'false'
                  }
                  tabindex=${this.menuFocus === i ? 0 : -1}
                  @click=${() => {
                    this.#choose(item.period);
                  }}
                >
                  ${item.label}
                </button>`,
            )}
            <button
              type="button"
              role="menuitem"
              aria-haspopup="dialog"
              tabindex=${this.menuFocus === items.length ? 0 : -1}
              @click=${() => {
                this.#openCustom();
              }}
            >
              ${this.#t('period_custom')}
            </button>
          </div>
          <div class="menu-foot">${this.#t('utc_days')}</div>
        </div>
      </div>
      <label>
        <input
          type="checkbox"
          .checked=${cmp.on && this.view.compare}
          ?disabled=${!cmp.on}
          aria-describedby=${ifDefined(hint === undefined ? undefined : 'compare-hint')}
          @change=${(e: Event) => {
            this.setView({ compare: (e.target as HTMLInputElement).checked });
          }}
        />
        ${compareLabel}
      </label>
      ${
        hint === undefined
          ? nothing
          : html`<span id="compare-hint" class="muted">${hint}</span>`
      }
      ${
        // Unused and the access log take no filters: no row that does nothing.
        NO_FILTER_ROW.has(this.#active(meta) ?? 'overview')
          ? nothing
          : html`<zw-filter-bar
              .ctx=${this.#screenContext(meta)}
              .room=${this.#filterRoom(meta)}
            ></zw-filter-bar>`
      }
      ${
        isEmpty(range)
          ? nothing
          : html`<span class="muted"
              >${formatRange(loc, range.from, range.to)} ·
              ${this.#t('utc_days')}</span
            >`
      }
    </div>`;
  }

  /** The menu has the presets, then "Custom range…". */
  get #menuItems(): HTMLButtonElement[] {
    return [
      ...this.renderRoot.querySelectorAll<HTMLButtonElement>(
        '#period-menu button',
      ),
    ];
  }

  async #setMenu(open: boolean, focusButton = false): Promise<void> {
    this.menuOpen = open;
    if (open) {
      const items = this.#menuItems;
      const checked = items.findIndex(
        (b) => b.getAttribute('aria-checked') === 'true',
      );
      this.menuFocus = Math.max(checked, 0);
      await this.updateComplete;
      this.#menuItems[this.menuFocus]?.focus();
    } else if (focusButton) {
      this.#q('#period-button')?.focus();
    }
  }

  readonly #onButtonKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      void this.#setMenu(true);
    }
  };

  readonly #onMenuKey = (e: KeyboardEvent) => {
    const count = this.#menuItems.length;
    const move = (to: number) => {
      e.preventDefault();
      this.menuFocus = (to + count) % count;
      void this.updateComplete.then(() =>
        this.#menuItems[this.menuFocus]?.focus(),
      );
    };
    switch (e.key) {
      case 'ArrowDown': {
        move(this.menuFocus + 1);
        return;
      }
      case 'ArrowUp': {
        move(this.menuFocus - 1);
        return;
      }
      case 'Home': {
        move(0);
        return;
      }
      case 'End': {
        move(count - 1);
        return;
      }
      case 'Escape':
        e.preventDefault();
        return void this.#setMenu(false, true);
      case 'Tab':
        return void this.#setMenu(false);
    }
  };

  /** A press outside the menu closes it (clicks may not move focus in Safari). */
  readonly #onOutsidePointer = (e: PointerEvent) => {
    const wrap = this.#q('.menu-wrap');
    if (wrap !== null && !e.composedPath().includes(wrap))
      this.menuOpen = false;
  };

  #choose(period: PeriodSpec | undefined): void {
    if (period === undefined) return;
    this.setView({ period });
    void this.#setMenu(false, true);
  }

  #openCustom(): void {
    this.customError = '';
    this.menuOpen = false;
    const active = this.#q('#period-button');
    this.#opener = active;
    this.#dialog('#custom')?.showModal();
  }

  // Sections: a tablist from 600 px, a select below.

  #sections(meta: Meta): Section[] {
    return allowedSections(meta, this.listedSections);
  }

  #active(meta: Meta): Section | undefined {
    const all = this.#sections(meta);
    return all.includes(this.view.section) ? this.view.section : all[0];
  }

  #label(s: Section): string {
    return this.#t(s.replace('-', '_') as Key);
  }

  #renderSections(meta: Meta) {
    const all = this.#sections(meta);
    const active = this.#active(meta);
    if (active === undefined)
      return html`<p class="muted">${this.#t('no_sections')}</p>`;
    const nav = this.narrow
      ? html`<div class="select-row" part="sections">
          <label for="section-select">${this.#t('section')}</label>
          <select
            id="section-select"
            @change=${(e: Event) => {
              this.setView({
                section: (e.target as HTMLSelectElement).value as Section,
              });
            }}
          >
            ${all.map(
              (s) =>
                html`<option value=${s} ?selected=${s === active}>
                  ${this.#label(s)}
                </option>`,
            )}
          </select>
        </div>`
      : html`<div
          class="tabs"
          role="tablist"
          part="sections"
          aria-label=${this.#t('section')}
          @keydown=${(e: KeyboardEvent) => {
            this.#onTabKey(e, all, active);
          }}
        >
          ${all.map(
            (s) =>
              html`<button
                type="button"
                role="tab"
                id="tab-${s}"
                aria-selected=${s === active ? 'true' : 'false'}
                aria-controls="panel"
                tabindex=${s === active ? 0 : -1}
                @click=${() => {
                  this.setView({ section: s });
                }}
              >
                ${this.#label(s)}
              </button>`,
          )}
        </div>`;
    return html`${nav}${this.#renderExport(active)}
      <div
        id="panel"
        role=${this.narrow ? 'group' : 'tabpanel'}
        aria-labelledby=${this.narrow ? 'section-select' : `tab-${active}`}
      >
        ${this.#renderScreen(meta, active)}
      </div>`;
  }

  /**
   * The download button of a screen: one file with the answers the screen
   * shows. The button stays focusable while it works (`aria-disabled`).
   */
  #renderExport(active: Section) {
    if (NO_EXPORT.has(active)) return nothing;
    const busy = this.exportState === 'busy';
    const failed =
      typeof this.exportState === 'object' &&
      this.exportState.section === active
        ? this.exportState.error
        : '';
    const done =
      typeof this.exportState === 'object' &&
      this.exportState.section === active &&
      this.exportState.error === '';
    return html`<div class="export-row">
      <button
        type="button"
        class="export"
        aria-label=${this.#t('export_csv_for', { section: this.#label(active) })}
        aria-disabled=${busy ? 'true' : 'false'}
        @click=${() => void this.#export(active)}
      >
        <span aria-hidden="true">⤓</span>
        ${this.#t(busy ? 'export_busy' : 'export_csv')}
      </button>
      ${failed === '' ? nothing : html`<p role="alert">${failed}</p>`}
      <p class="vh" role="status">${done ? this.#t('export_done') : ''}</p>
    </div>`;
  }

  async #export(section: Section): Promise<void> {
    const client = this.client;
    if (this.exportState === 'busy') return;
    // Taken once: a filter or period changed meanwhile must not mix in.
    const screen = this.#q('#panel > *') as {
      exportQuestions?: () => StatsQuestion[];
    } | null;
    const questions = screen?.exportQuestions?.() ?? [];
    this.exportState = 'busy';
    try {
      await downloadAnswers(client, section, questions);
      this.exportState = { section, error: '' };
    } catch (e) {
      this.exportState = {
        section,
        error: this.#t(
          e instanceof ApiError && e.state === 'no-rights'
            ? 'no_access'
            : 'al_export_failed',
        ),
      };
    }
  }

  /** The sections whose screens take their props directly. */
  #renderBody(meta: Meta, active: Section) {
    switch (active) {
      case 'sources':
        return html`<zw-sources-screen
          .client=${this.client}
          .meta=${meta}
          .range=${this.#range()}
          .filters=${this.view.filters}
          .locale=${this.#loc}
          .k=${meta.k}
          @zw-explain=${this.#onExplain53}
          @zw-reset=${() => {
            this.#reset53(meta);
          }}
        ></zw-sources-screen>`;
      case 'devices':
        return html`<zw-devices-screen
          .client=${this.client}
          .meta=${meta}
          .range=${this.#range()}
          .filters=${this.view.filters}
          .locale=${this.#loc}
          .k=${meta.k}
          @zw-explain=${this.#onExplain53}
          @zw-reset=${() => {
            this.#reset53(meta);
          }}
        ></zw-devices-screen>`;
      case 'countries':
        return html`<zw-countries-screen
          .client=${this.client}
          .meta=${meta}
          .range=${this.#range()}
          .filters=${this.view.filters}
          .locale=${this.#loc}
          .k=${meta.k}
          @zw-explain=${this.#onExplain53}
          @zw-reset=${() => {
            this.#reset53(meta);
          }}
        ></zw-countries-screen>`;
      case 'unused': {
        const { period, lastDays } = this.#unusedPeriod();
        return html`<zw-unused-screen
          .client=${this.client}
          .meta=${meta}
          .range=${resolve(period, this.now())}
          .lastDays=${lastDays}
          .locale=${this.#loc}
          .k=${meta.k}
          @zw-explain=${this.#onExplain53}
          @zw-reset=${() => {
            this.#reset53(meta);
          }}
        ></zw-unused-screen>`;
      }
      case 'access-log':
        return html`<zw-access-log-screen
          .client=${this.client}
          .meta=${meta}
          .locale=${this.#loc}
          .k=${meta.k}
          @zw-explain=${this.#onExplain53}
        ></zw-access-log-screen>`;
      default:
        return html`<div class="card" part="card">
          <h3>${this.#label(active)}</h3>
          <p class="muted">${this.#t('section_placeholder')}</p>
        </div>`;
    }
  }

  #range(): DayRange {
    return resolve(this.view.period, this.now());
  }

  /**
   * Unused looks back 90 days while the period is still the default one;
   * once the person picks another, it follows the filter row. This compares
   * with the host's initial period because the view state has no
   * chosen-period flag: picking the default preset again still reads as
   * "default" and shows 90 days. The title names the days used.
   */
  #unusedPeriod(): { period: PeriodSpec; lastDays: number | undefined } {
    const chosen = this.view.period;
    const initial = this.#initialView().period;
    const period: PeriodSpec =
      chosen.preset !== undefined && chosen.preset === initial.preset
        ? { preset: '90d' }
        : chosen;
    const m = /^(\d+)d$/.exec(period.preset ?? '');
    return {
      period,
      lastDays: m?.[1] === undefined ? undefined : Number(m[1]),
    };
  }

  readonly #onExplain53 = (e: Event) => {
    const from = e.composedPath()[0];
    this.showExplanation(from instanceof HTMLElement ? from : undefined);
  };

  /** "Reset to the nearest allowed question": back to the first section. */
  #reset53(meta: Meta): void {
    const first = this.#sections(meta)[0];
    if (first !== undefined && first !== this.view.section)
      this.setView({ section: first });
  }

  /**
   * How many more grouped members the filter row may add. The Overview,
   * Pages and Events screens report it (`zw-room`); the breakdown screens
   * ask one question whose shape is known here.
   */
  #filterRoom(meta: Meta): number {
    const section = this.#active(meta);
    const dim =
      section === undefined ? undefined : BREAKDOWN_DIMENSION[section];
    if (dim !== undefined)
      return roomFor([breakdownShape(dim, this.view.filters)]);
    return section === 'overview' || section === 'pages' || section === 'events'
      ? this.room
      : MAX_MEMBERS;
  }

  /** The body of a section: one element for each screen. */
  #renderScreen(meta: Meta, section: Section) {
    const ctx = this.#screenContext(meta);
    switch (section) {
      case 'overview':
        return html`<zw-overview .ctx=${ctx} exportparts="card"></zw-overview>`;
      case 'pages':
        return html`<zw-pages .ctx=${ctx} exportparts="card"></zw-pages>`;
      case 'events':
        return html`<zw-events .ctx=${ctx} exportparts="card"></zw-events>`;
      default:
        return this.#renderBody(meta, section);
    }
  }

  #onTabKey(e: KeyboardEvent, all: Section[], active: Section): void {
    const at = all.indexOf(active);
    const to =
      e.key === 'ArrowRight'
        ? at + 1
        : e.key === 'ArrowLeft'
          ? at - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? all.length - 1
              : undefined;
    if (to === undefined) return;
    e.preventDefault();
    const next = all[(to + all.length) % all.length];
    if (next === undefined) return;
    this.setView({ section: next });
    void this.updateComplete.then(() => this.#q(`#tab-${next}`)?.focus());
  }

  // Dialogs.

  /** A dimension id as a human name; a host's own props stay as they are. */
  #dimension(id: string): string {
    const known = `dim_${id}`;
    return known in CATALOG_KEYS ? this.#t(known as Key) : id;
  }

  #renderExplanation(meta: Meta) {
    const loc = this.#loc;
    return html`<dialog
      id="explain"
      part="dialog"
      aria-labelledby="explain-title"
      @close=${this.#onDialogClose}
    >
      <h3 id="explain-title">${this.#t('explain_title')}</h3>
      <p>
        ${this.#t('explain_body', { profile: meta.profile, k: meta.k })}${
          this.rows === undefined
            ? nothing
            : ` ${this.#t(this.rows === 'hide' ? 'explain_totals_hide' : 'explain_totals', { k: meta.k })}`
        }
      </p>
      <p>
        ${this.#t('explain_collects', {
          list: formatList(
            loc,
            meta.dimensions.map((d) => this.#dimension(d)),
          ),
        })}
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

  #renderCustom() {
    const load = this.load;
    if (load.status !== 'ready') return nothing;
    const meta = load.meta;
    const yesterday = new Date(this.now() - DAY_MS).toISOString().slice(0, 10);
    const range = resolve(this.view.period, this.now());
    return html`<dialog
      id="custom"
      part="dialog"
      aria-labelledby="custom-title"
      @close=${this.#onDialogClose}
    >
      <form
        @submit=${(e: SubmitEvent) => {
          this.#applyCustom(e, meta);
        }}
      >
        <h3 id="custom-title">${this.#t('custom_title')}</h3>
        <div class="field">
          <label for="custom-from">${this.#t('custom_from')}</label>
          <input
            id="custom-from"
            name="from"
            type="date"
            max=${yesterday}
            .value=${range.from}
          />
        </div>
        <div class="field">
          <label for="custom-to">${this.#t('custom_to')}</label>
          <input
            id="custom-to"
            name="to"
            type="date"
            max=${yesterday}
            .value=${range.to}
          />
        </div>
        <p class="muted">${this.#t('utc_days')}</p>
        ${
          this.customError === ''
            ? nothing
            : html`<p class="error" role="alert">${this.customError}</p>`
        }
        <div class="actions">
          <button
            type="button"
            @click=${() => this.#dialog('#custom')?.close()}
          >
            ${this.#t('cancel')}
          </button>
          <button type="submit">${this.#t('apply')}</button>
        </div>
      </form>
    </dialog>`;
  }

  #applyCustom(e: SubmitEvent, meta: Meta): void {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const value = (name: string) =>
      (form.elements.namedItem(name) as HTMLInputElement).value;
    const range: DayRange = { from: value('from'), to: value('to') };
    const problem = customProblem(range, meta, this.now());
    if (problem !== undefined) {
      this.customError =
        problem.code === 'long'
          ? this.#t('custom_long', { n: problem.max })
          : this.#t(
              (
                {
                  'not-a-date': 'custom_not_a_date',
                  order: 'custom_order',
                  today: 'custom_today',
                  retention: 'custom_retention',
                } as const
              )[problem.code],
            );
      return;
    }
    this.setView({ period: range });
    this.#dialog('#custom')?.close();
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'zaehlwerk-dashboard': ZaehlwerkDashboard;
  }
}
