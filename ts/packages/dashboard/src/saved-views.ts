import { LitElement, css, html, nothing } from 'lit';
import { t, type Key, type Locale } from './i18n.js';
import {
  cleanName,
  MAX_NAME,
  MAX_VIEWS,
  SavedViews,
  type SavedView,
  type StoreError,
  type StoreResult,
} from './saved-views-store.js';
import { styles } from './styles.js';
import { defaultView, type ViewState } from './view-state.js';

const ERRORS: Record<StoreError, Key> = {
  unavailable: 'views_unavailable',
  write_failed: 'views_write_failed',
  invalid_name: 'views_name_invalid',
  taken: 'views_taken',
  full: 'views_full',
  missing: 'views_missing',
};

/**
 * Saved views: a button that opens a dialog to save the current view under
 * a name, open, rename and delete saved ones. They live in this browser's
 * `localStorage` only (see `SavedViews`). Raises `zw-apply-view` with the
 * view to show. Names are drawn as text, never as markup.
 */
export class ZwSavedViews extends LitElement {
  static override properties = {
    view: { attribute: false },
    namespace: { type: String },
    locale: { type: String },
    views: { state: true },
    renaming: { state: true },
    message: { state: true },
    failed: { state: true },
    outside: { state: true },
  };
  static override styles = [
    styles,
    css`
      :host {
        display: contents;
      }
      ul {
        margin: 8px 0;
        padding: 0;
        list-style: none;
      }
      li {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        padding: 4px 0;
      }
      .name {
        flex: 1 1 12ch;
        overflow-wrap: anywhere;
      }
      .rename {
        flex: 1 1 100%;
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .rename input {
        flex: 1 1 12ch;
      }
      .save {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: 8px;
      }
      .save .field {
        flex: 1 1 16ch;
      }
      .live {
        min-height: 1.5em;
        margin: 8px 0;
      }
      .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
    `,
  ];

  declare view: ViewState;
  /** Tells dashboards apart; the dashboard passes its `api`. */
  declare namespace: string;
  declare locale: Locale;
  declare views: SavedView[];
  /** The name being renamed, if any. */
  declare renaming: string | undefined;
  /** What the last action did, read out by the dialog's live region. */
  declare message: string;
  declare failed: boolean;
  /** An announcement after the dialog closed. */
  declare outside: string;
  /** Storage, replaceable for tests. */
  storage: (() => Storage | undefined) | undefined;

  constructor() {
    super();
    this.view = defaultView();
    this.namespace = '';
    this.locale = 'en';
    this.views = [];
    this.renaming = undefined;
    this.message = '';
    this.failed = false;
    this.outside = '';
  }

  get #store(): SavedViews {
    return new SavedViews(this.namespace, this.storage);
  }

  #t(key: Key, params?: Record<string, string | number>): string {
    return t(this.locale, key, params);
  }

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
  #q<T extends HTMLElement>(selector: string): T | null {
    return this.renderRoot.querySelector<T>(selector);
  }

  #focus(selector: string): void {
    void this.updateComplete.then(() => this.#q(selector)?.focus());
  }

  #open(): void {
    this.views = this.#store.list();
    this.renaming = undefined;
    this.message = this.#store.available ? '' : this.#t('views_unavailable');
    this.failed = !this.#store.available;
    this.outside = '';
    this.#q<HTMLDialogElement>('dialog')?.showModal();
  }

  /** Shows the outcome of a change; true when it worked. */
  #done(result: StoreResult, said: Key, name: string): boolean {
    this.views = result.views;
    this.failed = !result.ok;
    this.message = result.ok
      ? this.#t(said, { name })
      : this.#t(ERRORS[result.error], { n: MAX_VIEWS, max: MAX_NAME, name });
    return result.ok;
  }

  #save(e: SubmitEvent): void {
    e.preventDefault();
    const input = this.#q<HTMLInputElement>('#view-name');
    if (input === null) return;
    const name = cleanName(input.value) ?? input.value;
    if (this.#done(this.#store.save(name, this.view), 'views_saved', name))
      input.value = '';
    input.focus();
  }

  #startRename(name: string): void {
    this.renaming = name;
    this.message = '';
    this.failed = false;
    this.#focus('#rename-input');
  }

  #rename(e: SubmitEvent, from: string): void {
    e.preventDefault();
    const raw = this.#q<HTMLInputElement>('#rename-input')?.value ?? '';
    const name = cleanName(raw) ?? raw;
    if (this.#done(this.#store.rename(from, name), 'views_renamed', name)) {
      this.renaming = undefined;
      this.#focus(`[data-rename="${String(this.#indexOf(name))}"]`);
    } else {
      this.#focus('#rename-input');
    }
  }

  #cancelRename(): void {
    const at = this.views.findIndex((v) => v.name === this.renaming);
    this.renaming = undefined;
    this.#focus(`[data-rename="${String(at)}"]`);
  }

  #indexOf(name: string): number {
    return this.views.findIndex((v) => v.name === name);
  }

  #delete(name: string): void {
    const at = this.#indexOf(name);
    if (!this.#done(this.#store.remove(name), 'views_deleted', name)) {
      // Nothing was deleted, or the row is gone: focus must not be lost.
      const row = Math.min(at < 0 ? 0 : at, this.views.length - 1);
      this.#focus(row < 0 ? '#view-name' : `[data-delete="${String(row)}"]`);
      return;
    }
    // Focus moves to the next row, else the previous, else the name field.
    const to = Math.min(at, this.views.length - 1);
    this.#focus(to < 0 ? '#view-name' : `[data-open="${String(to)}"]`);
  }

  #apply(view: SavedView): void {
    this.#q<HTMLDialogElement>('dialog')?.close();
    this.outside = this.#t('views_opened', { name: view.name });
    this.dispatchEvent(
      new CustomEvent('zw-apply-view', {
        detail: view.fragment,
        bubbles: true,
        composed: true,
      }),
    );
  }

  override render() {
    const store = this.#store;
    return html`<button
        type="button"
        id="views-button"
        aria-haspopup="dialog"
        @click=${() => {
          this.#open();
        }}
      >
        ${this.#t('views_button')}
      </button>
      <span class="sr-only" role="status">${this.outside}</span>
      <dialog
        part="dialog"
        aria-labelledby="views-title"
        @close=${() => {
          this.#q('#views-button')?.focus();
        }}
      >
        <h3 id="views-title">${this.#t('views_title')}</h3>
        ${
          store.available
            ? html`${this.#renderSave()}${this.#renderList()}`
            : nothing
        }
        <p class="live ${this.failed ? 'error' : ''}" role="status">
          ${this.message}
        </p>
        <p class="muted note">${this.#t('views_note')}</p>
        <div class="actions">
          <button
            type="button"
            @click=${() => this.#q<HTMLDialogElement>('dialog')?.close()}
          >
            ${this.#t('close')}
          </button>
        </div>
      </dialog>`;
  }

  #renderSave() {
    return html`<form
      class="save"
      @submit=${(e: SubmitEvent) => {
        this.#save(e);
      }}
    >
      <div class="field">
        <label for="view-name">${this.#t('views_name')}</label>
        <input
          id="view-name"
          type="text"
          autocomplete="off"
          maxlength=${MAX_NAME}
        />
      </div>
      <button type="submit">${this.#t('views_save')}</button>
    </form>`;
  }

  #renderList() {
    if (this.views.length === 0)
      return html`<p class="muted">${this.#t('views_empty')}</p>`;
    return html`<ul aria-label=${this.#t('views_list')}>
      ${this.views.map((v, i) => this.#renderItem(v, i))}
    </ul>`;
  }

  #renderItem(v: SavedView, i: number) {
    const nameId = `name-${String(i)}`;
    return html`<li>
      <span class="name" id=${nameId}>${v.name}</span>
      ${
        this.renaming === v.name
          ? html`<form
              class="rename"
              @submit=${(e: SubmitEvent) => {
                this.#rename(e, v.name);
              }}
              @keydown=${(e: KeyboardEvent) => {
                if (e.key !== 'Escape') return;
                // Escape ends the rename, not the dialog.
                e.preventDefault();
                e.stopPropagation();
                this.#cancelRename();
              }}
            >
              <label class="sr-only" for="rename-input"
                >${this.#t('views_new_name')}</label
              >
              <input
                id="rename-input"
                type="text"
                autocomplete="off"
                maxlength=${MAX_NAME}
                .value=${v.name}
              />
              <button type="submit">${this.#t('views_rename')}</button>
              <button
                type="button"
                @click=${() => {
                  this.#cancelRename();
                }}
              >
                ${this.#t('cancel')}
              </button>
            </form>`
          : html`<button
                type="button"
                data-open=${String(i)}
                aria-labelledby=${`open-${String(i)} ${nameId}`}
                id=${`open-${String(i)}`}
                @click=${() => {
                  this.#apply(v);
                }}
              >
                ${this.#t('views_open')}
              </button>
              <button
                type="button"
                data-rename=${String(i)}
                id=${`rename-${String(i)}`}
                aria-labelledby=${`rename-${String(i)} ${nameId}`}
                @click=${() => {
                  this.#startRename(v.name);
                }}
              >
                ${this.#t('views_rename')}
              </button>
              <button
                type="button"
                data-delete=${String(i)}
                id=${`delete-${String(i)}`}
                aria-labelledby=${`delete-${String(i)} ${nameId}`}
                @click=${() => {
                  this.#delete(v.name);
                }}
              >
                ${this.#t('views_delete')}
              </button>`
      }
    </li>`;
  }
}

if (!customElements.get('zw-saved-views'))
  customElements.define('zw-saved-views', ZwSavedViews);

declare global {
  interface HTMLElementTagNameMap {
    'zw-saved-views': ZwSavedViews;
  }
}
