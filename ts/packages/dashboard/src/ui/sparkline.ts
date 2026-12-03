import { LitElement, css, svg } from 'lit';
import { visible, type Num } from './base.js';

const W = 100;
const H = 28;
const PAD = 3;

/**
 * A small decorative trend for a stat tile. It is hidden from assistive
 * technology: the tile states the value and the change in text. A hidden
 * point is a gap, never zero and never bridged. The vertical scale runs
 * from the lowest to the highest visible value and is only geometry.
 */
export class ZwSparkline extends LitElement {
  static override properties = { values: { attribute: false } };
  declare values: Num[];

  constructor() {
    super();
    this.values = [];
  }

  static override styles = css`
    :host {
      display: block;
      width: 100%;
    }
    svg {
      display: block;
      width: 100%;
      height: 32px;
    }
    path {
      fill: none;
      stroke: var(--zw-accent);
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    @media (forced-colors: active) {
      path {
        stroke: Highlight;
      }
    }
  `;

  override connectedCallback() {
    super.connectedCallback();
    this.setAttribute('aria-hidden', 'true');
  }

  /** One `M…L…` subpath for each run of visible points. */
  #path(): string {
    const n = this.values.length;
    const vals = this.values.filter(visible).map((p) => p.value);
    if (vals.length === 0) return '';
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const x = (i: number) => (n > 1 ? (i * W) / (n - 1) : W / 2);
    const y = (v: number) =>
      hi === lo ? H / 2 : H - PAD - ((v - lo) / (hi - lo)) * (H - 2 * PAD);
    const r = (v: number) => String(Math.round(v * 100) / 100);
    let d = '';
    let open = false;
    this.values.forEach((p, i) => {
      if (!visible(p)) {
        open = false;
        return;
      }
      const at = `${r(x(i))} ${r(y(p.value))}`;
      if (open) d += `L${at}`;
      else {
        d += `M${at}`;
        // A lone point still draws, as a very short stroke with round caps.
        if (!visible(this.values[i + 1])) d += 'l0.01 0';
        open = true;
      }
    });
    return d;
  }

  protected override render() {
    return svg`<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
      <path d=${this.#path()} vector-effect="non-scaling-stroke"></path>
    </svg>`;
  }
}
