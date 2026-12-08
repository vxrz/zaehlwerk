import { css, html, nothing, type PropertyValues } from 'lit';
import { formatDateTime } from '../i18n.js';
import { UiElement, baseStyles } from './base.js';

export type CardState =
  | 'ready'
  | 'loading'
  | 'refetching'
  | 'empty-install'
  | 'empty-period'
  | 'all-hidden'
  | 'empty-hide'
  | 'refused'
  | 'no-rights'
  | 'error';

const UPDATING_AFTER_MS = 1000;

/**
 * The card around every chart and table (design "States"). It owns the
 * heading and every state; the content goes in the default slot and shows
 * only in `ready` and `refetching`. Buttons raise `zw-retry`,
 * `zw-last-data`, `zw-reset` and `zw-explain`.
 */
export class ZwCard extends UiElement {
  static override properties = {
    ...UiElement.properties,
    heading: { type: String },
    state: { type: String },
    message: { type: String },
    nextClose: { type: Number, attribute: 'next-close' },
    canJump: { type: Boolean, attribute: 'can-jump' },
    today: { type: Boolean },
    leftOut: { type: Boolean, attribute: 'left-out' },
    resettable: { type: Boolean },
    showUpdating: { state: true },
  };
  declare heading: string;
  declare state: CardState;
  /** The text of a `refused` state, as the API worded it. */
  declare message: string;
  /** The next day close, in epoch ms, for `empty-install`. */
  declare nextClose: number | undefined;
  /** Whether a period with data exists to jump to, for `empty-period`. */
  declare canJump: boolean;
  /** The period includes today, so the footnote shows. */
  declare today: boolean;
  /**
   * The answer leaves out rows below k (`suppressed_rows: hide`): the card
   * says so once, under its content.
   */
  declare leftOut: boolean;
  /** A refused question offers "reset" (the dashboard's filters); a lone chart has none. */
  declare resettable: boolean;
  declare showUpdating: boolean;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #hadFocus = false;

  constructor() {
    super();
    this.heading = '';
    this.state = 'ready';
    this.message = '';
    this.canJump = false;
    this.today = false;
    this.leftOut = false;
    this.resettable = true;
    this.showUpdating = false;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        position: relative;
        padding: 16px;
        overflow: hidden;
        background: var(--zw-surface);
        border: 1px solid var(--zw-border);
        border-radius: var(--zw-radius);
        min-height: var(--zw-card-min, 0);
      }
      h3 {
        display: flex;
        justify-content: space-between;
        margin: 0 0 8px;
        font-size: 1rem;
      }
      .updating {
        font-weight: normal;
        color: var(--zw-text-muted);
      }
      .progress {
        position: absolute;
        inset: 0 0 auto 0;
        height: 2px;
        background: var(--zw-accent);
        animation: run 1.2s linear infinite;
        transform-origin: left;
      }
      @keyframes run {
        from {
          transform: scaleX(0);
        }
        to {
          transform: scaleX(1);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .progress {
          animation: none;
        }
      }
      p {
        margin: 0 0 8px;
      }
      .actions button,
      .state button {
        min-height: 32px;
        padding: 4px 12px;
        border: 1px solid var(--zw-border);
        border-radius: var(--zw-radius);
        background: var(--zw-surface);
      }
      .foot {
        margin: 8px 0 0;
        font-size: 0.8125rem;
        color: var(--zw-text-muted);
      }
      @media (forced-colors: active) {
        :host,
        .state button {
          border-color: CanvasText;
        }
        .progress {
          background: Highlight;
        }
      }
    `,
  ];

  #arm() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.state === 'refetching' && !this.showUpdating)
      this.#timer = setTimeout(() => {
        this.showUpdating = true;
      }, UPDATING_AFTER_MS);
  }

  protected override willUpdate(changed: PropertyValues<this>) {
    if (!changed.has('state')) return;
    this.#hadFocus = this.matches(':focus-within');
    this.showUpdating = false;
    this.#arm();
  }

  /**
   * A button that changes the state is removed with it, which would drop
   * focus to the body. Focus goes to the heading instead.
   */
  protected override updated(changed: PropertyValues<this>) {
    if (!changed.has('state') || !this.#hadFocus) return;
    this.#hadFocus = false;
    if (!this.matches(':focus-within'))
      this.shadowRoot?.querySelector<HTMLElement>('h3')?.focus();
  }

  override connectedCallback() {
    super.connectedCallback();
    if (this.hasUpdated) this.#arm();
  }

  override disconnectedCallback() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    super.disconnectedCallback();
  }

  #fire(name: string) {
    this.dispatchEvent(
      new CustomEvent(name, { bubbles: true, composed: true }),
    );
  }

  #button(label: string, event: string) {
    return html`<button
      type="button"
      @click=${() => {
        this.#fire(event);
      }}
    >
      ${label}
    </button>`;
  }

  #body() {
    switch (this.state) {
      case 'ready':
      case 'refetching':
        return html`<slot></slot>${
            this.leftOut
              ? html`<p class="foot">${this.tr('left_out', { k: this.k })}</p>`
              : nothing
          }${
            this.today
              ? html`<p class="foot">${this.tr('today_later')}</p>`
              : nothing
          }`;
      case 'loading':
        return html`<p role="status" class="muted">${this.tr('loading')}</p>`;
      case 'empty-install':
        return html`<div class="state">
          <p>${this.tr('empty_install')}</p>
          ${
            this.nextClose === undefined
              ? nothing
              : html`<p class="muted">
                  ${this.tr('next_close', {
                    time: formatDateTime(this.locale, this.nextClose),
                  })}
                </p>`
          }
        </div>`;
      case 'empty-period':
        return html`<div class="state">
          <p>${this.tr('no_views_period')}</p>
          ${
            this.canJump
              ? this.#button(this.tr('last_period_with_data'), 'zw-last-data')
              : nothing
          }
        </div>`;
      case 'empty-hide':
        // Without the hidden rows nothing tells "no use" from "too few people".
        return html`<div class="state">
          <p>${this.tr('empty_hide', { k: this.k })}</p>
        </div>`;
      case 'all-hidden':
        return html`<div class="state">
          <p>${this.tr('all_hidden', { k: this.k })}</p>
          ${this.#button(this.tr('why_hidden'), 'zw-explain')}
        </div>`;
      case 'refused':
        return html`<div class="state">
          <p role="alert">${this.message}</p>
          ${
            this.resettable
              ? this.#button(this.tr('reset_question'), 'zw-reset')
              : nothing
          }
        </div>`;
      case 'no-rights':
        return html`<p role="alert">${this.tr('no_access')}</p>`;
      case 'error':
        return html`<div class="state">
          <p role="alert">${this.tr('load_failed')}</p>
          ${this.#button(this.tr('retry'), 'zw-retry')}
        </div>`;
    }
  }

  protected override render() {
    const busy = this.state === 'loading' || this.state === 'refetching';
    return html`${
        this.state === 'refetching'
          ? html`<div class="progress" aria-hidden="true"></div>`
          : nothing
      }
      <section aria-busy=${busy ? 'true' : 'false'} aria-label=${this.heading}>
        <h3 tabindex="-1">
          <span>${this.heading}</span>${
            this.showUpdating
              ? html`<span class="updating" role="status"
                  >${this.tr('updating')}</span
                >`
              : nothing
          }
        </h3>
        ${this.#body()}
      </section>`;
  }
}
