import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { MAX_MEMBERS } from './api/members.js';
import { CATALOG_KEYS, t, type Key, type Locale } from './i18n.js';
import {
  question,
  periodOfView,
  type ScreenContext,
  type ViewChange,
} from './screens/shared.js';
import { styles } from './styles.js';

/** The most values the list shows at once; typing narrows it. */
const MAX_OPTIONS = 100;

type Values =
  | { status: 'loading' }
  | { status: 'ready'; values: string[] }
  | { status: 'error' };

/**
 * The filters of the filter row: one chip for each filter, and "+ Filter".
 * "+ Filter" opens a menu of the dimensions the profile allows; choosing
 * one opens a combobox of that dimension's visible values in the period.
 * A value the API hid is never offered, so a filter never names something
 * the person was not shown. Raises `zw-set-view`.
 */
export class ZwFilterBar extends LitElement {
  static override properties = {
    ctx: { attribute: false },
    room: { attribute: false },
    menu: { state: true },
    menuFocus: { state: true },
    picking: { state: true },
    values: { state: true },
    text: { state: true },
    active: { state: true },
  };
  static override styles = [
    styles,
    css`
      :host {
        display: contents;
      }
      .chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding-left: 12px;
        background: var(--zw-surface);
        border: 1px solid var(--zw-border);
        border-radius: var(--zw-radius);
        overflow-wrap: anywhere;
      }
      .chip button {
        border: 0;
        background: transparent;
        padding: 4px 8px;
      }
      [role='listbox'] {
        max-height: 240px;
        margin: 4px 0 0;
        padding: 0;
        overflow-y: auto;
        list-style: none;
      }
      [role='option'] {
        padding: 6px 12px;
        cursor: pointer;
        border-radius: var(--zw-radius);
        overflow-wrap: anywhere;
      }
      [role='option'][aria-selected='true'] {
        outline: 2px solid var(--zw-focus);
        outline-offset: -2px;
      }
      .combo {
        min-width: 260px;
      }
      .combo input {
        width: 100%;
      }
    `,
  ];
  declare ctx: ScreenContext | undefined;
  /** How many more members the screen's questions allow (see `roomFor`). */
  declare room: number;
  declare menu: boolean;
  declare menuFocus: number;
  /** The dimension whose values are being picked. */
  declare picking: string | undefined;
  declare values: Values;
  declare text: string;
  declare active: number;
  #seq = 0;

  constructor() {
    super();
    this.room = MAX_MEMBERS;
    this.menu = false;
    this.menuFocus = 0;
    this.values = { status: 'loading' };
    this.text = '';
    this.active = 0;
  }

  get #loc(): Locale {
    return this.ctx?.locale ?? 'en';
  }

  #t(key: Key, params: Record<string, string | number> = {}): string {
    return t(this.#loc, key, params);
  }

  /** A dimension as a name: "Route", or the key of a prop. */
  #name(dim: string): string {
    const key = `filter_${dim}`;
    return key in CATALOG_KEYS
      ? this.#t(key as Key)
      : dim.replace(/^prop\./, '');
  }

  /** The dimensions "+ Filter" offers: the profile's, not yet filtered. */
  get #dimensions(): string[] {
    const c = this.ctx;
    if (c === undefined) return [];
    // The screens own `kind`; a route costs two members (`kind` and `name`).
    return c.meta.dimensions.filter(
      (d) =>
        d !== 'module' &&
        d !== 'kind' &&
        !(d in c.view.filters) &&
        !(d === 'route' && this.room < 2),
    );
  }

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener('pointerdown', this.#onOutside);
  }

  override disconnectedCallback(): void {
    document.removeEventListener('pointerdown', this.#onOutside);
    super.disconnectedCallback();
  }

  readonly #onOutside = (e: PointerEvent) => {
    if (
      (this.menu || this.picking !== undefined) &&
      !e.composedPath().includes(this)
    ) {
      this.menu = false;
      this.picking = undefined;
    }
  };

  #set(change: ViewChange): void {
    this.dispatchEvent(
      new CustomEvent('zw-set-view', {
        detail: change,
        bubbles: true,
        composed: true,
      }),
    );
  }

  #remove(dim: string): void {
    const filters = Object.fromEntries(
      Object.entries(this.ctx?.view.filters ?? {}).filter(([d]) => d !== dim),
    );
    this.#set({ filters });
    void this.#focusAdd();
  }

  async #focusAdd(): Promise<void> {
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>('#add-filter')?.focus();
  }

  async #openMenu(): Promise<void> {
    if (this.room <= 0) return;
    this.picking = undefined;
    this.menu = true;
    this.menuFocus = 0;
    await this.updateComplete;
    this.#items[0]?.focus();
  }

  get #items(): HTMLButtonElement[] {
    return [
      ...this.renderRoot.querySelectorAll<HTMLButtonElement>(
        '#filter-menu button',
      ),
    ];
  }

  readonly #onMenuKey = (e: KeyboardEvent) => {
    const n = this.#items.length;
    const move = (to: number) => {
      e.preventDefault();
      this.menuFocus = (to + n) % n;
      this.#items[this.menuFocus]?.focus();
    };
    switch (e.key) {
      case 'ArrowDown':
        move(this.menuFocus + 1);
        return;
      case 'ArrowUp':
        move(this.menuFocus - 1);
        return;
      case 'Home':
        move(0);
        return;
      case 'End':
        move(n - 1);
        return;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        this.menu = false;
        return void this.#focusAdd();
      case 'Tab':
        this.menu = false;
    }
  };

  async #pick(dim: string): Promise<void> {
    const c = this.ctx;
    if (c === undefined) return;
    this.menu = false;
    this.picking = dim;
    this.text = '';
    this.active = 0;
    this.values = { status: 'loading' };
    const seq = ++this.#seq;
    // Events only for their names; a route is a view by itself.
    const q = question(['events'], periodOfView(c), {
      dimensions: [dim],
      ...(dim === 'name' ? { filters: { kind: 'event' } } : {}),
    });
    try {
      const answer = await c.client.stats(q);
      if (seq !== this.#seq) return;
      const rows = answer.rows
        .filter(
          (r) => typeof r['events'] === 'number' && String(r[dim] ?? '') !== '',
        )
        .sort(
          (a, b) =>
            Number(b['events']) - Number(a['events']) ||
            String(a[dim]).localeCompare(String(b[dim])),
        );
      this.values = {
        status: 'ready',
        values: rows.map((r) => String(r[dim])),
      };
    } catch {
      if (seq !== this.#seq) return;
      this.values = { status: 'error' };
    }
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>('#filter-combo')?.focus();
  }

  get #options(): string[] {
    if (this.values.status !== 'ready') return [];
    const needle = this.text.trim().toLowerCase();
    return this.values.values
      .filter((v) => needle === '' || v.toLowerCase().includes(needle))
      .slice(0, MAX_OPTIONS);
  }

  #choose(value: string): void {
    const dim = this.picking;
    if (dim === undefined) return;
    this.picking = undefined;
    this.#set({ filters: { ...this.ctx?.view.filters, [dim]: value } });
    void this.#focusAdd();
  }

  readonly #onComboKey = (e: KeyboardEvent) => {
    const options = this.#options;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        this.active = Math.min(this.active + 1, options.length - 1);
        return;
      case 'ArrowUp':
        e.preventDefault();
        this.active = Math.max(this.active - 1, 0);
        return;
      case 'Enter': {
        e.preventDefault();
        const value = options[this.active];
        if (value !== undefined) this.#choose(value);
        return;
      }
      case 'Home':
        e.preventDefault();
        this.active = 0;
        return;
      case 'End':
        e.preventDefault();
        this.active = Math.max(options.length - 1, 0);
        return;
      case 'Tab':
        this.picking = undefined;
        return;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        this.picking = undefined;
        void this.#focusAdd();
    }
  };

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has('active'))
      this.renderRoot
        .querySelector('[role=option][aria-selected=true]')
        ?.scrollIntoView({ block: 'nearest' });
  }

  #chips() {
    const c = this.ctx;
    if (c === undefined) return nothing;
    return Object.entries(c.view.filters).map(([dim, value]) => {
      const chip = this.#t('filter_chip', { name: this.#name(dim), value });
      return html`<span class="chip" part="chip"
        ><span>${chip}</span
        ><button
          type="button"
          aria-label=${this.#t('remove_filter', { chip })}
          @click=${() => {
            this.#remove(dim);
          }}
        >
          <span aria-hidden="true">✕</span>
        </button></span
      >`;
    });
  }

  #combo(dim: string) {
    const options = this.#options;
    const name = this.#name(dim);
    // The listbox exists, and the combobox is expanded, only with options.
    const shown = options.length > 0;
    return html`<div class="popup combo">
      <label for="filter-combo">${this.#t('filter_values', { name })}</label>
      <input
        id="filter-combo"
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded=${shown ? 'true' : 'false'}
        aria-controls=${shown ? 'filter-list' : nothing}
        aria-activedescendant=${shown ? `opt-${String(this.active)}` : nothing}
        autocomplete="off"
        .value=${this.text}
        @input=${(e: Event) => {
          this.text = (e.target as HTMLInputElement).value;
          this.active = 0;
        }}
        @keydown=${this.#onComboKey}
      />
      ${
        this.values.status === 'loading'
          ? html`<p role="status" class="muted">${this.#t('loading')}</p>`
          : this.values.status === 'error'
            ? html`<p role="alert">${this.#t('load_failed')}</p>`
            : shown
              ? nothing
              : html`<p role="status" class="muted">
                  ${this.#t('filter_none')}
                </p>`
      }
      ${
        shown
          ? html`<ul id="filter-list" role="listbox" aria-label=${name}>
              ${options.map(
                (v, i) =>
                  html`<li
                    id="opt-${i}"
                    role="option"
                    aria-selected=${i === this.active ? 'true' : 'false'}
                    @click=${() => {
                      this.#choose(v);
                    }}
                  >
                    ${v}
                  </li>`,
              )}
            </ul>`
          : nothing
      }
    </div>`;
  }

  protected override render() {
    if (this.ctx === undefined) return nothing;
    const dims = this.#dimensions;
    return html`${this.#chips()}
    ${
      dims.length === 0 && this.picking === undefined
        ? nothing
        : html`<div class="menu-wrap">
            <button
              type="button"
              id="add-filter"
              aria-haspopup="menu"
              aria-expanded=${this.menu ? 'true' : 'false'}
              aria-controls="filter-menu"
              aria-disabled=${this.room <= 0 ? 'true' : nothing}
              aria-describedby=${this.room <= 0 ? 'filter-limit' : nothing}
              @click=${() => void (this.menu ? (this.menu = false) : this.#openMenu())}
            >
              ${this.#t('add_filter')}
            </button>
            ${
              this.room <= 0
                ? html`<span id="filter-limit" class="muted"
                    >${this.#t('filter_limit')}</span
                  >`
                : nothing
            }
            <div class="popup" ?hidden=${!this.menu}>
              <div
                id="filter-menu"
                role="menu"
                aria-label=${this.#t('filter_by')}
                @keydown=${this.#onMenuKey}
              >
                ${dims.map(
                  (d, i) =>
                    html`<button
                      type="button"
                      role="menuitem"
                      tabindex=${this.menuFocus === i ? 0 : -1}
                      @click=${() => void this.#pick(d)}
                    >
                      ${this.#name(d)}
                    </button>`,
                )}
              </div>
            </div>
            ${this.picking === undefined ? nothing : this.#combo(this.picking)}
          </div>`
    }`;
  }
}

if (!customElements.get('zw-filter-bar'))
  customElements.define('zw-filter-bar', ZwFilterBar);
declare global {
  interface HTMLElementTagNameMap {
    'zw-filter-bar': ZwFilterBar;
  }
}
