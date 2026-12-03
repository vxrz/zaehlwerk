import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { ApiClient, type FetchLike } from './api/client.js';
import { ApiError } from './api/errors.js';
import type { Meta } from './api/types.js';
import { isPreset, type PeriodSpec } from './period.js';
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
 * `<zaehlwerk-dashboard>`. This is the pipeline's smoke element: it fetches
 * meta through the client and shows the profile name. The screens follow.
 *
 * Events: `zw-error` (detail: the `ApiError`) and `zw-view` (detail: the
 * section, filters, period and comparison), both bubbling and composed.
 */
export class ZaehlwerkDashboard extends LitElement {
  static override properties = {
    api: { type: String },
    locale: { type: String },
    theme: { type: String },
    heading: { type: String },
    sections: { type: String },
    period: { type: String },
    funnel: { type: String },
    syncUrl: { type: Boolean, attribute: 'sync-url' },
    fetch: { attribute: false },
    view: { state: true },
    load: { state: true },
  };

  declare api: string;
  declare locale: string;
  declare theme: string;
  declare heading: string;
  declare sections: string;
  declare period: string;
  declare funnel: string;
  declare syncUrl: boolean;
  /** The host's own `fetch`, for bearer tokens or CSRF headers. */
  declare fetch: FetchLike | undefined;
  declare view: ViewState;
  declare load: Load;

  #push = false;
  #client: ApiClient | undefined;
  #clientKey = '';

  constructor() {
    super();
    this.api = '/zw/api/v1';
    this.locale = '';
    this.theme = 'auto';
    this.heading = 'Analytics';
    this.sections = '';
    this.period = '30d';
    this.funnel = '';
    this.syncUrl = false;
    this.fetch = undefined;
    this.view = defaultView();
    this.load = { status: 'loading' };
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

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('hashchange', this.#onHash);
    window.addEventListener('popstate', this.#onHash);
  }

  override disconnectedCallback(): void {
    window.removeEventListener('hashchange', this.#onHash);
    window.removeEventListener('popstate', this.#onHash);
    super.disconnectedCallback();
  }

  readonly #onHash = () => {
    if (!this.syncUrl) return;
    const next = parseFragment(window.location.hash, this.#initialView());
    if (formatFragment(next) !== formatFragment(this.view)) this.view = next;
  };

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

  override render() {
    const load = this.load;
    return html`<main aria-busy=${load.status === 'loading' ? 'true' : 'false'}>
      <h1>${this.heading}</h1>
      ${
        load.status === 'ready'
          ? html`<h2>Profile: ${load.meta.profile}</h2>`
          : nothing
      }
      ${load.status === 'loading' ? html`<p role="status">Loading…</p>` : nothing}
      ${load.status === 'failed' ? this.#renderFailure(load.error) : nothing}
    </main>`;
  }

  #renderFailure(error: ApiError) {
    if (error.state === 'no-rights')
      return html`<p role="alert">You do not have access to analytics.</p>`;
    return html`<p role="alert">Could not load the numbers.</p>
      <button type="button" @click=${() => void this.#loadMeta()}>
        Try again
      </button>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'zaehlwerk-dashboard': ZaehlwerkDashboard;
  }
}
