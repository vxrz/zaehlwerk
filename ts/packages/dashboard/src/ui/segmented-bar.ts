import { css, html, nothing, svg } from 'lit';
import { UiElement, baseStyles, visible, type Num } from './base.js';

export interface Segment {
  label: string;
  value: Num;
}

const H = 24;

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
        overflow: hidden;
      }
      rect {
        stroke: var(--zw-surface);
        stroke-width: 2px;
      }
      .r0 {
        fill: var(--zw-series-1);
      }
      .r1 {
        fill: var(--zw-series-2);
      }
      .r2 {
        fill: var(--zw-series-3);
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

  /**
   * Segments are laid out in percent. The 2 px gap is a surface-coloured
   * 2 px stroke (CSS) on every rect, so it is real pixels at any width (no
   * stretched viewBox). A visible segment that is partial stays drawn; its
   * legend entry carries the "some days hidden" mark.
   */
  #bar(parts: Segment[]) {
    // The sum only scales the widths; no number is shown from it.
    const sum = parts.reduce(
      (s, p) => s + (visible(p.value) ? p.value.value : 0),
      0,
    );
    if (sum <= 0) return nothing;
    let x = 0;
    return html`<svg class="seg" height=${H} aria-hidden="true">
      ${parts.map((p, i) => {
        const w = visible(p.value) ? (p.value.value / sum) * 100 : 0;
        const rect =
          w > 0
            ? // `svg`, not `html`: a nested fragment must be parsed as SVG.
              svg`<rect
                x="${String(x)}%"
                width="${String(w)}%"
                height=${H}
                class="r${String(i)}"
              />`
            : nothing;
        x += w;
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
