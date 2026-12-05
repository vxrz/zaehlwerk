import { css, html, nothing } from 'lit';
import { ifDefined } from 'lit/directives/if-defined.js';
import { UiElement, baseStyles, type Num } from './base.js';

/**
 * A headline number and its change. The change shows only when both
 * numbers are visible and neither is partial; otherwise it reads "–". The
 * default slot takes a sparkline.
 */
export class ZwStatTile extends UiElement {
  static override properties = {
    ...UiElement.properties,
    label: { type: String },
    value: { attribute: false },
    previous: { attribute: false },
  };
  declare label: string;
  declare value: Num | undefined;
  /** The same number for the previous period; omit when comparison is off. */
  declare previous: Num | undefined;

  constructor() {
    super();
    this.label = '';
  }

  static override styles = [
    baseStyles,
    css`
      .label {
        color: var(--zw-text-muted);
        font-size: 0.875rem;
      }
      .value {
        font-size: 1.75rem;
        font-weight: 600;
      }
      .change {
        font-size: 0.875rem;
      }
      ::slotted(zw-sparkline) {
        margin-top: 8px;
      }
    `,
  ];

  /** Percent change, or `undefined` where it must read "–". */
  #change(): number | undefined {
    const a = this.value;
    const b = this.previous;
    if (
      a === undefined ||
      a.hidden ||
      b?.hidden !== false ||
      a.partial ||
      b.partial
    )
      return undefined;
    return b.value === 0 ? undefined : (a.value - b.value) / b.value;
  }

  #changeText() {
    if (this.previous === undefined) return nothing;
    const c = this.#change();
    if (c === undefined) {
      // A period the answer left out has no number: say why it is a dash.
      const missing =
        this.previous.hidden && this.previous.reason === 'missing';
      const hint = missing ? this.tr('change_missing') : '–';
      return html`<span
        class="change"
        title=${ifDefined(missing ? hint : undefined)}
        ><span aria-hidden="true">–</span
        ><span class="vh">${this.tr('vs_previous')}: ${hint}</span></span
      >`;
    }
    // The arrow follows the rounded value: 0.2 % shows as 0 % with no arrow.
    const r = Math.round(c * 100);
    const pct = new Intl.NumberFormat(this.locale, {
      style: 'percent',
      maximumFractionDigits: 0,
      signDisplay: 'exceptZero',
    }).format(c);
    const arrow = r > 0 ? '↑' : r < 0 ? '↓' : '';
    return html`<span class="change"
      ><span aria-hidden="true">${arrow}</span> ${pct}
      ${this.tr('vs_previous')}</span
    >`;
  }

  protected override render() {
    return html`<div class="label">${this.label}</div>
      <div class="value">
        ${
          this.value === undefined
            ? html`<span
                class="muted"
                role="img"
                aria-label=${this.tr('loading')}
                >–</span
              >`
            : this.renderNum(this.value)
        }
      </div>
      <div>${this.value === undefined ? nothing : this.#changeText()}</div>
      <slot></slot>`;
  }
}
