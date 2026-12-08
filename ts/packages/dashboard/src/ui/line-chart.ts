import { css, html, nothing, svg, type TemplateResult } from 'lit';
import { guard } from 'lit/directives/guard.js';
import {
  formatCompact,
  formatDateTime,
  formatNumber,
  formatShortDate,
  formatTime,
} from '../i18n.js';
import {
  UiElement,
  baseStyles,
  isSuppressed,
  visible,
  type Num,
} from './base.js';

/**
 * One point of a series. `at` is a UTC day ("2026-11-14") for a daily
 * series or the start of a UTC hour in milliseconds for an hourly one.
 */
export interface ChartPoint {
  at: string | number;
  value: Num;
}

/** An operator's note on a UTC day, drawn as a marker on the chart. */
export interface ChartNote {
  /** `YYYY-MM-DD`. */
  day: string;
  text: string;
}

const MARGIN = { top: 12, right: 12, bottom: 28 };
let nextId = 0;

const round = (v: number) => String(Math.round(v * 100) / 100);

/** Axis ticks from 0: about four steps of 1, 2, 5 or 10 times a power of ten. */
function niceTicks(max: number): number[] {
  const raw = Math.max(max, 1) / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  const step = Math.max(1, (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag);
  const top = Math.ceil(max / step) * step || step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + step / 1000; v += step) ticks.push(v);
  return ticks;
}

/** Runs of consecutive indices for which `pick` is true. */
function runs(n: number, pick: (i: number) => boolean): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const on = i < n && pick(i);
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      out.push([start, i - 1]);
      start = -1;
    }
  }
  return out;
}

/**
 * A line chart of one daily or hourly series, with an optional dashed
 * comparison. A hidden point is a gap in the line and a hatched band, never
 * zero and never bridged. The vertical scale comes from visible values and
 * is only geometry: no number shown is computed from the points. It
 * follows the design "Charts and tables" and "Accessibility".
 */
export class ZwLineChart extends UiElement {
  static override properties = {
    ...UiElement.properties,
    label: { type: String },
    unit: { type: String },
    series: { attribute: false },
    comparison: { attribute: false },
    annotations: { attribute: false },
    _width: { state: true },
    _cursor: { state: true },
    _shown: { state: true },
    _live: { state: true },
    _table: { state: true },
  };
  /** What the chart shows, for example "Views per day". */
  declare label: string;
  /** The noun after a value in speech, for example "views". */
  declare unit: string;
  declare series: ChartPoint[];
  /** The previous period, aligned with `series` by index. */
  declare comparison: ChartPoint[] | undefined;
  /**
   * Notes on days. Each is marked at its day's point (at the first hour of
   * the day on an hourly series); notes outside the series are left out.
   */
  declare annotations: ChartNote[] | undefined;
  declare _width: number;
  declare _cursor: number | undefined;
  declare _shown: boolean;
  declare _live: string;
  declare _table: boolean;

  readonly #id = `zw-hatch-${String(nextId++)}`;
  #resize: ResizeObserver | undefined;
  /** Esc was pressed: stay quiet until the pointer leaves or a key moves on. */
  #dismissed = false;
  #pointerType = 'mouse';

  constructor() {
    super();
    this.label = '';
    this.unit = '';
    this.series = [];
    this._width = 0;
    this._shown = false;
    this._live = '';
    this._table = false;
  }

  static override styles = [
    baseStyles,
    css`
      .chart {
        position: relative;
      }
      .group {
        display: block;
      }
      svg {
        display: block;
        max-width: 100%;
        overflow: visible;
      }
      .grid {
        stroke: var(--zw-border);
        stroke-width: 1;
      }
      .axis {
        fill: var(--zw-text-muted);
        font-size: 12px;
        font-variant-numeric: tabular-nums;
      }
      .line,
      .area {
        stroke-linejoin: round;
        stroke-linecap: round;
      }
      .line {
        fill: none;
        stroke: var(--zw-accent);
        stroke-width: 2;
      }
      .area {
        fill: var(--zw-accent);
        fill-opacity: 0.1;
      }
      .compare {
        fill: none;
        stroke: var(--zw-compare);
        stroke-width: 2;
        stroke-dasharray: 6 4;
        stroke-linejoin: round;
      }
      .hatch-line {
        stroke: var(--zw-hatch);
        stroke-width: 2;
      }
      .dot {
        fill: var(--zw-accent);
        stroke: var(--zw-surface);
        stroke-width: 2;
      }
      .dot.compare-dot {
        fill: var(--zw-compare);
      }
      .cross {
        stroke: var(--zw-text-muted);
        stroke-width: 1;
      }
      .note-line {
        stroke: var(--zw-text-muted);
        stroke-width: 1;
        stroke-dasharray: 2 3;
      }
      .note-mark {
        fill: var(--zw-text);
        stroke: var(--zw-surface);
        stroke-width: 1;
      }
      ul.notes {
        margin: 4px 0 0;
        padding: 0;
        list-style: none;
        font-size: 0.875rem;
      }
      ul.notes li {
        display: flex;
        gap: 6px;
      }
      .tip {
        position: absolute;
        top: 0;
        left: 0;
        z-index: 1;
        min-width: 160px;
        padding: 8px 12px;
        background: var(--zw-surface);
        border: 1px solid var(--zw-border);
        border-radius: var(--zw-radius);
        font-size: 0.875rem;
      }
      .tip .date {
        font-weight: 600;
      }
      .tip .row {
        display: flex;
        justify-content: space-between;
        gap: 12px;
      }
      .note {
        margin: 4px 0 0;
        font-size: 0.875rem;
      }
      .controls {
        margin-top: 4px;
      }
      button.toggle {
        min-height: 24px;
        padding: 2px 8px;
        border: 1px solid var(--zw-border);
        border-radius: var(--zw-radius);
        font-size: 0.875rem;
      }
      button.toggle[aria-pressed='true'] {
        border-color: var(--zw-text);
        font-weight: 600;
      }
      .tablewrap {
        max-height: 320px;
        overflow: auto;
        margin-top: 8px;
      }
      table {
        border-collapse: collapse;
        width: 100%;
        font-size: 0.875rem;
      }
      caption {
        text-align: left;
        font-weight: 600;
        padding-bottom: 4px;
      }
      th,
      td {
        padding: 4px 8px;
        text-align: left;
        border-bottom: 1px solid var(--zw-border);
        font-weight: normal;
      }
      thead th {
        font-weight: 600;
      }
      [hidden] {
        display: none;
      }
      @media (forced-colors: active) {
        .line,
        .dot {
          stroke: Highlight;
        }
        .dot {
          fill: Highlight;
          stroke: Canvas;
        }
        .area {
          fill: Highlight;
        }
        .compare {
          stroke: CanvasText;
        }
        .dot.compare-dot {
          fill: CanvasText;
        }
        .hatch-line,
        .cross,
        .note-line {
          stroke: CanvasText;
        }
        .note-mark {
          fill: CanvasText;
          stroke: Canvas;
        }
        .grid {
          stroke: GrayText;
        }
        .axis {
          fill: CanvasText;
        }
      }
    `,
  ];

  override connectedCallback() {
    super.connectedCallback();
    this.#resize = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect.width ?? 0);
      if (w > 0 && w !== this._width) this._width = w;
    });
    this.#resize.observe(this);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.#resize?.disconnect();
    this.#resize = undefined;
    // Nothing keeps listening on the document, and no tooltip is left
    // open for a reattached chart.
    this.#unlisten();
    this._shown = false;
    this.#dismissed = false;
  }

  // ---- text ---------------------------------------------------------

  get #hourly() {
    return typeof this.series[0]?.at === 'number';
  }

  #dateText(at: string | number) {
    return typeof at === 'number'
      ? formatDateTime(this.locale, at)
      : formatShortDate(this.locale, at);
  }

  /**
   * An x-axis label. An hourly label is the time, with the date added for
   * the first label and wherever the UTC day changes, so a span over
   * midnight never shows a bare "00:00".
   */
  #axisText(at: string | number, previous: string | number | undefined) {
    if (typeof at !== 'number') return formatShortDate(this.locale, at);
    const time = formatTime(this.locale, at);
    const newDay =
      typeof previous !== 'number' ||
      Math.floor(previous / 86_400_000) !== Math.floor(at / 86_400_000);
    return newDay ? `${formatShortDate(this.locale, at)}, ${time}` : time;
  }

  /**
   * The notes of each point, by index: a note belongs to the point of its
   * UTC day, on an hourly series to the first hour of that day.
   */
  #notes(): Map<number, ChartNote[]> {
    const memo = this.#noteMemo;
    if (memo?.series === this.series && memo.notes === this.annotations)
      return memo.index;
    const byDay = new Map<string, number>();
    this.series.forEach((p, i) => {
      const day =
        typeof p.at === 'number'
          ? new Date(p.at).toISOString().slice(0, 10)
          : p.at.slice(0, 10);
      if (!byDay.has(day)) byDay.set(day, i);
    });
    const index = new Map<number, ChartNote[]>();
    for (const note of this.annotations ?? []) {
      const i = byDay.get(note.day);
      if (i === undefined) continue;
      index.set(i, [...(index.get(i) ?? []), note]);
    }
    this.#noteMemo = { series: this.series, notes: this.annotations, index };
    return index;
  }

  #noteMemo:
    | {
        series: ChartPoint[];
        notes: ChartNote[] | undefined;
        index: Map<number, ChartNote[]>;
      }
    | undefined;

  /** "Note on 14 Nov: Release 2.4": the label of a marker. */
  #noteText(n: ChartNote) {
    return this.tr('note_marker', {
      date: formatShortDate(this.locale, n.day),
      text: n.text,
    });
  }

  #longReason(n: Num & { hidden: true }) {
    return this.tr(
      n.reason === 'missing'
        ? 'missing_long'
        : n.reason === 'below_k'
          ? 'hidden_below_k_long'
          : 'hidden_complementary_long',
      { k: this.k },
    );
  }

  /** A value as speech: "312 views", or why it is hidden. */
  #spoken(n: Num, withUnit: boolean) {
    if (n.hidden) return this.#longReason(n);
    const base = formatNumber(this.locale, n.value);
    const text = withUnit && this.unit ? `${base} ${this.unit}` : base;
    return n.partial
      ? `${text} (${this.tr(this.#hourly ? 'some_hours_hidden' : 'some_days_hidden')})`
      : text;
  }

  /** "2 days hidden (< 5, hidden)": what is hidden, so a gap is never the only signal. */
  #hiddenNote(): string {
    const hidden = this.series.filter((p) => isSuppressed(p.value));
    if (hidden.length === 0) return '';
    const reasons = [
      ...new Set(hidden.map((p) => (p.value.hidden ? p.value.reason : 'x'))),
    ].map((r) => (r === 'x' ? '' : this.tr(r, { k: this.k })));
    return this.tr(this.#hourly ? 'hours_hidden' : 'days_hidden', {
      n: hidden.length,
      reasons: reasons.join(', '),
    });
  }

  /**
   * "2 days without a number": days the answer leaves out. They are a gap in
   * the line, not a hatched band, because nothing says why they are missing.
   */
  #missingNote(): string {
    const n = this.series.filter(
      (p) => p.value.hidden && p.value.reason === 'missing',
    ).length;
    return n === 0
      ? ''
      : this.tr(this.#hourly ? 'hours_missing' : 'days_missing', {
          n,
          k: this.k,
        });
  }

  /** "1 day of the previous period hidden": the comparison line breaks there too. */
  #previousNote(): string {
    const n = this.comparison?.filter((p) => isSuppressed(p.value)).length ?? 0;
    return n === 0
      ? ''
      : this.tr(
          this.#hourly ? 'previous_hours_hidden' : 'previous_days_hidden',
          {
            n,
          },
        );
  }

  #summary(): string {
    const first = this.series[0];
    const last = this.series.at(-1);
    if (!first || !last) return this.label;
    const base = this.tr('chart_summary', {
      label: this.label,
      from: this.#dateText(first.at),
      to: this.#dateText(last.at),
    });
    const count = [...this.#notes().values()].reduce((a, n) => a + n.length, 0);
    const notes = count === 0 ? '' : `${this.tr('notes')}: ${String(count)}`;
    return [
      base,
      this.#hiddenNote(),
      this.#missingNote(),
      this.#previousNote(),
      notes,
    ]
      .filter(Boolean)
      .reduce((a, b, i) => (i === 0 ? b : `${a} ${b}.`), '');
  }

  #announce(i: number): string {
    const p = this.series[i];
    if (!p) return '';
    let text = `${this.#dateText(p.at)}: ${this.#spoken(p.value, true)}.`;
    const c = this.comparison?.[i];
    if (c)
      text += ` ${this.tr('previous_live', {
        date: this.#dateText(c.at),
        text: this.#spoken(c.value, false),
      })}`;
    for (const n of this.#notes().get(i) ?? [])
      text += ` ${this.tr('note')}: ${n.text}.`;
    return text;
  }

  // ---- interaction --------------------------------------------------

  #show(i: number, announce: boolean) {
    this.#dismissed = false;
    this._cursor = i;
    this._shown = true;
    if (announce) this._live = this.#announce(i);
  }

  #hide() {
    this._shown = false;
  }

  #dismiss = () => {
    this.#dismissed = true;
    this.#hide();
  };

  #onKey(e: KeyboardEvent) {
    const n = this.series.length;
    if (n === 0) return;
    if (e.key === 'Escape') {
      if (this._shown) {
        e.stopPropagation();
        this.#dismiss();
      }
      return;
    }
    const last = n - 1;
    const cur = this._cursor;
    let next: number | undefined;
    if (e.key === 'ArrowLeft')
      next = cur === undefined ? last : Math.max(0, cur - 1);
    else if (e.key === 'ArrowRight')
      next = cur === undefined ? last : Math.min(last, cur + 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = last;
    if (next === undefined) return;
    e.preventDefault();
    this.#show(next, true);
  }

  #onFocusOut(e: FocusEvent) {
    const wrap = this.renderRoot.querySelector('.chart');
    if (e.relatedTarget instanceof Node && wrap?.contains(e.relatedTarget))
      return;
    this.#hide();
    this._live = '';
  }

  #onPointerMove(e: PointerEvent, g: Geometry) {
    this.#pointerType = e.pointerType;
    if (this.#dismissed) return;
    const svgEl = (e.currentTarget as SVGElement).ownerSVGElement;
    if (!svgEl) return;
    const box = svgEl.getBoundingClientRect();
    const px = ((e.clientX - box.left) * g.width) / (box.width || 1);
    const n = this.series.length;
    const i = n > 1 ? Math.round((px - g.left) / g.step) : 0;
    this.#show(Math.min(n - 1, Math.max(0, i)), false);
  }

  #onPointerLeave() {
    this.#dismissed = false;
    // A touch has no hover: the details stay until Esc or a press elsewhere.
    if (this.#pointerType !== 'touch' && !this.#hasFocus()) this.#hide();
  }

  #hasFocus() {
    return this.renderRoot.querySelector('.chart :focus-visible') !== null;
  }

  // Capture phase, so it runs before handlers further down the page; the
  // Esc that dismisses the details is marked handled, and a dashboard that
  // skips handled keys does not also close a detail with it.
  #onDocKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !this._shown) return;
    e.preventDefault();
    this.#dismiss();
  };

  #onDocDown = (e: PointerEvent) => {
    if (!e.composedPath().includes(this)) this.#hide();
  };

  #listening = false;
  #unlisten() {
    if (!this.#listening) return;
    this.#listening = false;
    document.removeEventListener('keydown', this.#onDocKey, true);
    document.removeEventListener('pointerdown', this.#onDocDown);
  }

  protected override updated() {
    if (this._shown && !this.#listening) {
      this.#listening = true;
      document.addEventListener('keydown', this.#onDocKey, true);
      document.addEventListener('pointerdown', this.#onDocDown);
    } else if (!this._shown) this.#unlisten();
    this.#placeTip();
  }

  /**
   * Places the tooltip just below the plot, centred on the crosshair. The
   * strict policy blocks `style` attributes, so the position is set through
   * the CSSOM. Below the plot, the pointer reaches it by moving straight
   * down, without crossing other points, so it stays hoverable.
   */
  #placeTip() {
    const tip = this.renderRoot.querySelector<HTMLElement>('.tip');
    const i = this._cursor;
    if (!tip || i === undefined) return;
    const g = this.#layout().g;
    const left = Math.min(
      Math.max(0, g.x(i) - tip.offsetWidth / 2),
      Math.max(0, g.width - tip.offsetWidth),
    );
    tip.style.setProperty(
      'transform',
      `translate(${round(left)}px, ${round(g.height)}px)`,
    );
  }

  // ---- geometry -----------------------------------------------------

  #geometry(): Geometry {
    const n = this.series.length;
    const width = this._width || 600;
    const height = width < 480 ? 180 : 220;
    const seen = [...this.series, ...(this.comparison ?? [])]
      .filter((p) => visible(p.value))
      .map((p) => (p.value.hidden ? 0 : p.value.value));
    const ticks = niceTicks(Math.max(0, ...seen));
    const top = ticks[ticks.length - 1] ?? 1;
    const labels = ticks.map((v) => formatCompact(this.locale, v));
    const left = Math.max(...labels.map((l) => l.length)) * 7 + 16;
    const plotW = Math.max(width - left - MARGIN.right, 10);
    const plotH = height - MARGIN.top - MARGIN.bottom;
    const step = n > 1 ? plotW / (n - 1) : 0;
    return {
      width,
      height,
      left,
      plotW,
      plotH,
      step,
      ticks,
      labels,
      x: (i) => (n > 1 ? left + i * step : left + plotW / 2),
      y: (v) => MARGIN.top + plotH * (1 - v / top),
    };
  }

  /** `M…L…` for each run of two or more visible points; the area closes to the baseline. */
  #paths(points: ChartPoint[], g: Geometry) {
    const ok = (i: number) => visible(points[i]?.value);
    const lines: string[] = [];
    const areas: string[] = [];
    const lone: number[] = [];
    for (const [a, b] of runs(points.length, ok)) {
      if (a === b) {
        lone.push(a);
        continue;
      }
      let d = '';
      for (let i = a; i <= b; i++) {
        const v = points[i]?.value;
        if (!v || v.hidden) continue;
        d += `${i === a ? 'M' : 'L'}${round(g.x(i))} ${round(g.y(v.value))}`;
      }
      lines.push(d);
      const base = round(g.y(0));
      areas.push(`${d}L${round(g.x(b))} ${base}L${round(g.x(a))} ${base}Z`);
    }
    return { d: lines.join(''), area: areas.join(''), lone };
  }

  /** Everything that depends only on the data, the width and the locale. */
  #layout(): Layout {
    const width = this._width || 600;
    const c = this.#memo;
    if (
      c?.series === this.series &&
      c.comparison === this.comparison &&
      c.width === width &&
      c.locale === this.locale
    )
      return c.layout;
    const g = this.#geometry();
    const n = this.series.length;
    const every = Math.max(
      1,
      Math.ceil(n / Math.max(1, Math.floor(g.plotW / 90))),
    );
    const idx: number[] = [];
    for (let i = 0; i < n; i += every) idx.push(i);
    const lastTick = idx[idx.length - 1] ?? 0;
    if (n > 1 && lastTick !== n - 1 && n - 1 - lastTick >= every / 2)
      idx.push(n - 1);
    const xTicks = idx.map((i, k) => ({
      x: g.x(i),
      anchor:
        n < 2 ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle',
      text: this.#axisText(
        this.series[i]?.at ?? '',
        k === 0 ? undefined : this.series[idx[k - 1] ?? 0]?.at,
      ),
    }));
    const layout: Layout = {
      g,
      own: this.#paths(this.series, g),
      cmp: this.comparison ? this.#paths(this.comparison, g) : undefined,
      bands: runs(n, (i) => isSuppressed(this.series[i]?.value)),
      xTicks,
    };
    this.#memo = {
      series: this.series,
      comparison: this.comparison,
      width,
      locale: this.locale,
      layout,
    };
    return layout;
  }

  #memo:
    | {
        series: ChartPoint[];
        comparison: ChartPoint[] | undefined;
        width: number;
        locale: string;
        layout: Layout;
      }
    | undefined;

  /** A dot on a visible point; none for a hidden or missing one. */
  #dot(
    points: ChartPoint[] | undefined,
    i: number,
    g: Geometry,
    cls: string,
    r: number,
  ) {
    const v = points?.[i]?.value;
    if (!v || v.hidden) return nothing;
    return svg`<circle class=${cls} r=${r} cx=${round(g.x(i))} cy=${round(g.y(v.value))}></circle>`;
  }

  /** Grid, labels, bands and lines: the same for every cursor position. */
  #plot(L: Layout) {
    const { g, own, cmp, bands, xTicks } = L;
    const half = this.series.length > 1 ? g.step / 2 : g.plotW / 2;
    return svg`
      <defs>
        <pattern id=${this.#id} patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(45)">
          <line class="hatch-line" x1="0" y1="0" x2="0" y2="6"></line>
        </pattern>
      </defs>
      ${g.ticks.map(
        (
          v,
          i,
        ) => svg`<line class="grid" x1=${g.left} x2=${g.left + g.plotW} y1=${round(g.y(v))} y2=${round(g.y(v))}></line>
          <text class="axis" x=${g.left - 8} y=${round(g.y(v) + 4)} text-anchor="end">${g.labels[i]}</text>`,
      )}
      ${xTicks.map(
        (t) =>
          svg`<text class="axis" x=${round(t.x)} y=${g.height - 8} text-anchor=${t.anchor}>${t.text}</text>`,
      )}
      ${bands.map(([a, b]) => {
        const x0 = Math.max(g.left, g.x(a) - half);
        const x1 = Math.min(g.left + g.plotW, g.x(b) + half);
        return svg`<rect class="band" x=${round(x0)} y=${MARGIN.top} width=${round(x1 - x0)} height=${g.plotH} fill=${`url(#${this.#id})`}></rect>`;
      })}
      ${cmp ? svg`<path class="compare" d=${cmp.d}></path>${cmp.lone.map((i) => this.#dot(this.comparison, i, g, 'dot compare-dot', 3))}` : nothing}
      ${cmp ? nothing : svg`<path class="area" d=${own.area}></path>`}
      <path class="line" d=${own.d}></path>
      ${own.lone.map((i) => this.#dot(this.series, i, g, 'dot', 4))}`;
  }

  /** A dashed line and a diamond at each noted point; shape, not colour, marks it. */
  #markers(g: Geometry) {
    const top = MARGIN.top / 2;
    return [...this.#notes()].map(([i, notes]) => {
      const x = round(g.x(i));
      return svg`<g class="note-group">
        <title>${notes.map((n) => this.#noteText(n)).join(' ')}</title>
        <line class="note-line" x1=${x} x2=${x} y1=${MARGIN.top} y2=${MARGIN.top + g.plotH}></line>
        <path class="note-mark" d=${`M${x} ${round(top - 5)}L${round(g.x(i) + 5)} ${round(top)}L${x} ${round(top + 5)}L${round(g.x(i) - 5)} ${round(top)}Z`}></path>
      </g>`;
    });
  }

  #chart(L: Layout): TemplateResult {
    const { g, own } = L;
    const lastIdx = this.series.length - 1;
    const cur = this._shown ? this._cursor : undefined;
    return html`<svg
      width=${g.width}
      height=${g.height}
      viewBox="0 0 ${g.width} ${g.height}"
      aria-hidden="true"
    >
      ${guard([L, this.#id], () => this.#plot(L))} ${this.#markers(g)}
      ${
        cur === undefined
          ? // The end point, unless a lone last point has been drawn already.
            own.lone.includes(lastIdx)
            ? nothing
            : this.#dot(this.series, lastIdx, g, 'dot', 4)
          : svg`
        <line class="cross" x1=${round(g.x(cur))} x2=${round(g.x(cur))} y1=${MARGIN.top} y2=${MARGIN.top + g.plotH}></line>
        ${this.#dot(this.comparison, cur, g, 'dot compare-dot', 4)}
        ${this.#dot(this.series, cur, g, 'dot', 4)}`
      }
      <rect
        class="overlay"
        x=${g.left}
        y=${MARGIN.top}
        width=${g.plotW}
        height=${g.plotH}
        fill="transparent"
        @pointermove=${(e: PointerEvent) => {
          this.#onPointerMove(e, g);
        }}
      ></rect>
    </svg>`;
  }

  #tip(): TemplateResult | typeof nothing {
    const i = this._cursor;
    const p = i === undefined ? undefined : this.series[i];
    if (!this._shown || !p || i === undefined) return nothing;
    const c = this.comparison?.[i];
    return html`<div class="tip">
      <div class="date">${this.#dateText(p.at)}</div>
      <div class="row">
        <span>${this.unit || this.label}</span
        ><span>${this.renderNum(p.value)}</span>
      </div>
      ${(this.#notes().get(i) ?? []).map(
        (n) =>
          html`<div class="row">
            <span>${this.tr('note')}</span><span>${n.text}</span>
          </div>`,
      )}
      ${
        c
          ? html`<div class="row muted">
              <span>${this.tr('previous_period')}, ${this.#dateText(c.at)}</span
              ><span>${this.renderNum(c.value)}</span>
            </div>`
          : nothing
      }
    </div>`;
  }

  #cell(n: Num): TemplateResult {
    if (n.hidden && n.reason === 'missing')
      return html`${this.tr('missing_long', { k: this.k })}`;
    // Hidden from view, the table has no buttons that Tab could land on.
    if (this._table) return this.renderNum(n);
    return html`<span class="num">${this.numText(n)}</span
      >${!n.hidden && n.partial ? ` (${this.tr(this.#hourly ? 'some_hours_hidden' : 'some_days_hidden')})` : ''}`;
  }

  #tableView(): TemplateResult {
    const shown = this._table;
    return html`<div
      class=${shown ? 'tablewrap' : 'vh'}
      role=${shown ? 'region' : nothing}
      aria-label=${shown ? this.label : nothing}
      tabindex=${shown ? '0' : nothing}
    >
      <table>
        <caption>
          ${this.label}
        </caption>
        <thead>
          <tr>
            <th scope="col">
              ${this.tr(this.#hourly ? 'table_time' : 'table_date')}
            </th>
            <th scope="col">${this.unit || this.label}</th>
            ${
              this.comparison
                ? html`<th scope="col">${this.tr('previous_period')}</th>`
                : nothing
            }
          </tr>
        </thead>
        <tbody>
          ${this.series.map((p, i) => {
            const c = this.comparison?.[i];
            return html`<tr>
              <th scope="row">${this.#dateText(p.at)}</th>
              <td>${this.#cell(p.value)}</td>
              ${
                this.comparison
                  ? html`<td>
                      ${
                        c
                          ? html`${this.#dateText(c.at)}: ${this.#cell(c.value)}`
                          : nothing
                      }
                    </td>`
                  : nothing
              }
            </tr>`;
          })}
        </tbody>
      </table>
    </div>`;
  }

  /** The notes as text: reachable for a screen reader and on touch, where there is no hover. */
  #noteList(): TemplateResult | typeof nothing {
    const all = [...this.#notes().values()].flat();
    if (all.length === 0) return nothing;
    return html`<ul class="notes" aria-label=${this.tr('notes')}>
      ${all.map(
        (n) =>
          html`<li><span aria-hidden="true">◆</span>${this.#noteText(n)}</li>`,
      )}
    </ul>`;
  }

  protected override render() {
    const L = this.#layout();
    const note = this.#hiddenNote();
    const prev = this.#previousNote();
    const missing = this.#missingNote();
    return html`<div lang=${this.locale}>
      <div
        class="chart"
        ?hidden=${this._table}
        @pointerleave=${() => {
          this.#onPointerLeave();
        }}
      >
        <div
          class="group"
          role="group"
          aria-roledescription="chart"
          aria-label=${this.#summary()}
          aria-describedby="hint"
          tabindex="0"
          @keydown=${(e: KeyboardEvent) => {
            this.#onKey(e);
          }}
          @focusout=${(e: FocusEvent) => {
            this.#onFocusOut(e);
          }}
        >
          ${this.#chart(L)}
        </div>
        ${this.#tip()}
      </div>
      <span id="hint" class="vh">${this.tr('chart_keys_hint')}</span>
      <div class="vh" role="status" aria-live="polite">${this._live}</div>
      ${note ? html`<p class="note muted">${note}</p>` : nothing}
      ${missing ? html`<p class="note muted">${missing}</p>` : nothing}
      ${prev ? html`<p class="note muted">${prev}</p>` : nothing}
      ${this.#noteList()}
      <div class="controls">
        <button
          type="button"
          class="toggle"
          aria-pressed=${this._table ? 'true' : 'false'}
          @click=${() => {
            this._table = !this._table;
            this.#hide();
          }}
        >
          ${this.tr('show_as_table')}
        </button>
      </div>
      ${guard(
        [
          this.series,
          this.comparison,
          this.locale,
          this.k,
          this._table,
          this.label,
          this.unit,
        ],
        () => this.#tableView(),
      )}
    </div>`;
  }
}

interface Layout {
  g: Geometry;
  own: { d: string; area: string; lone: number[] };
  cmp: { d: string; area: string; lone: number[] } | undefined;
  bands: [number, number][];
  xTicks: { x: number; anchor: string; text: string }[];
}

interface Geometry {
  width: number;
  height: number;
  left: number;
  plotW: number;
  plotH: number;
  step: number;
  ticks: number[];
  labels: string[];
  x: (i: number) => number;
  y: (v: number) => number;
}
