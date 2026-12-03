import { css, html, nothing } from 'lit';
import { UiElement, baseStyles, visible, type Num } from './base.js';

export interface Segment {
  label: string;
  value: Num;
}

const W = 600;
const H = 24;
const GAP = 2;
const SERIES = [
  'var(--zw-series-1)',
  'var(--zw-series-2)',
  'var(--zw-series-3)',
];

/**
 * One whole in up to three parts. It is not drawn when any part is hidden,
 * because the visible parts would then look like the whole. The legend
 * names every part with its number; the bar itself is decorative.
 */
export class ZwSegmentedBar extends UiElement {
  static override properties = {
    ...UiElement.properties,
    segments: { attribute: false },
  };
  declare segments: Segment[];

  constructor() {
    super();
    this.segments = [];
  }

  static override styles = [
    baseStyles,
    css`
      svg {
        display: block;
        width: 100%;
        height: 24px;
      }
      ul {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 16px;
        margin: 8px 0 0;
        padding: 0;
        list-style: none;
      }
      .swatch {
        display: inline-block;
        width: 12px;
        height: 12px;
        margin-right: 6px;
        border-radius: 2px;
      }
      .s0 {
        background: var(--zw-series-1);
      }
      .s1 {
        background: var(--zw-series-2);
      }
      .s2 {
        background: var(--zw-series-3);
      }
      @media (forced-colors: active) {
        .swatch {
          border: 1px solid CanvasText;
        }
      }
    `,
  ];

  #bar(parts: Segment[]) {
    // The sum only scales the widths; no number is shown from it.
    const sum = parts.reduce(
      (s, p) => s + (visible(p.value) ? p.value.value : 0),
      0,
    );
    if (sum <= 0) return nothing;
    const room = W - GAP * (parts.length - 1);
    let x = 0;
    return html`<svg
      viewBox="0 0 ${W} ${H}"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      ${parts.map((p, i) => {
        const w = (visible(p.value) ? p.value.value / sum : 0) * room;
        const rect = html`<rect
          x=${x}
          y="0"
          width=${w}
          height=${H}
          fill=${SERIES[i] ?? SERIES[0] ?? ''}
        />`;
        x += w + GAP;
        return rect;
      })}
    </svg>`;
  }

  protected override render() {
    const parts = this.segments.slice(0, 3);
    const anyHidden = parts.some((p) => p.value.hidden);
    return html`${
        anyHidden
          ? html`<p class="muted" role="status">
              ${this.tr('segments_hidden')}
            </p>`
          : this.#bar(parts)
      }
      <ul>
        ${parts.map(
          (p, i) =>
            html`<li>
              ${
                anyHidden
                  ? nothing
                  : html`<span class="swatch s${i}" aria-hidden="true"></span>`
              }${p.label}:
              ${this.renderNum(p.value)}
            </li>`,
        )}
      </ul>`;
  }
}
