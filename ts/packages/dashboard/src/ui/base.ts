import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { formatNumber, t, type Key, type Locale } from '../i18n.js';
import type { SuppressionReason } from '../api/types.js';

/**
 * Why a number is not shown. `missing` is not a suppression: under
 * `suppressed_rows: hide` the answer has no row or bucket, and nothing says
 * whether there were none or fewer than k people.
 */
export type HiddenReason = SuppressionReason | 'missing';

/**
 * A number as the API gave it: visible, or hidden with the reason. `partial`
 * is set when some days of a multi-day cell were hidden; the API does not
 * say how many.
 */
export type Num =
  | { hidden: false; value: number; partial?: boolean }
  | { hidden: true; reason: HiddenReason };

/** A number the answer leaves out (`suppressed_rows: hide`). Never 0. */
export const MISSING: Num = { hidden: true, reason: 'missing' };

/** A number that is hidden for a reason the answer names (not `missing`). */
export const isSuppressed = (n: Num | undefined): boolean =>
  n?.hidden === true && n.reason !== 'missing';

export const visible = (n: Num | undefined): n is Num & { hidden: false } =>
  n?.hidden === false;

/** Properties and helpers every primitive shares. */
export class UiElement extends LitElement {
  static override properties = {
    locale: { type: String },
    k: { type: Number },
  };
  declare locale: Locale;
  declare k: number;

  constructor() {
    super();
    this.locale = 'en';
    this.k = 5;
  }

  protected tr(key: Key, params: Record<string, string | number> = {}) {
    return t(this.locale, key, params);
  }

  /** The text of a number: formatted, `< k` or "hidden". */
  protected numText(n: Num): string {
    return n.hidden
      ? this.tr(n.reason, { k: this.k })
      : formatNumber(this.locale, n.value);
  }

  /** The "some days hidden" mark: a symbol and text, never colour alone. */
  protected partialMark(n: Num | undefined): TemplateResult | typeof nothing {
    return n?.hidden === false && n.partial
      ? html`<span class="partial"
          ><span aria-hidden="true">◐</span>
          ${this.tr('some_days_hidden')}</span
        >`
      : nothing;
  }

  /** A number with its hidden or partial marking and the explaining button. */
  protected renderNum(n: Num): TemplateResult {
    // Left out by the answer: a dash that says so, no hatching, no button.
    if (n.hidden && n.reason === 'missing')
      return html`<span class="num hidden-num" aria-hidden="true">–</span
        ><span class="vh">${this.tr('missing_long', { k: this.k })}</span>`;
    if (!n.hidden)
      return html`<span class="num">${this.numText(n)}</span>${this.partialMark(
          n,
        )}`;
    return html`<span class="num hidden-num">${this.numText(n)}</span
      ><button
        type="button"
        class="info"
        aria-label=${this.tr('why_hidden')}
        @click=${() => {
          this.dispatchEvent(
            new CustomEvent('zw-explain', { bubbles: true, composed: true }),
          );
        }}
      >
        ⓘ
      </button>`;
  }
}

/** Parts shared by the primitives. Colours come from the `--zw-*` tokens. */
export const baseStyles = css`
  :host {
    display: block;
    font-family: var(--zw-font);
    color: var(--zw-text);
  }
  *,
  *::before,
  *::after {
    box-sizing: border-box;
  }
  .num {
    font-variant-numeric: tabular-nums;
  }
  .hidden-num,
  .partial,
  .muted {
    color: var(--zw-text-muted);
  }
  .partial {
    margin-left: 6px;
    font-size: 0.8125rem;
  }
  button {
    font: inherit;
    color: var(--zw-text);
    background: transparent;
    border: 0;
    cursor: pointer;
  }
  button.info {
    min-width: 24px;
    min-height: 24px;
    padding: 0;
    color: var(--zw-text-muted);
  }
  :focus-visible {
    outline: 2px solid var(--zw-focus);
    outline-offset: 2px;
  }
  .hatch {
    background: repeating-linear-gradient(
      45deg,
      var(--zw-hatch) 0 2px,
      transparent 2px 5px
    );
  }
  .vh {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  @media (forced-colors: active) {
    .hatch {
      background: repeating-linear-gradient(
        45deg,
        CanvasText 0 1px,
        transparent 1px 5px
      );
    }
  }
`;
