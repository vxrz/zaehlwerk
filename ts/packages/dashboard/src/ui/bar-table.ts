import { css, html, nothing } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import {
  UiElement,
  baseStyles,
  isSuppressed,
  visible,
  type Num,
} from './base.js';

export interface BarColumn {
  key: string;
  label: string;
  /** A column of ready-made text (a change), not a number; it is not sortable. */
  text?: boolean;
}
/** A cell of a `text` column; `hint` says why it reads "–". */
export interface BarText {
  text: string;
  hint?: string;
}
export interface BarRow {
  /** A stable key, for example the route. */
  key: string;
  label: string;
  values: Record<string, Num>;
  /** Cells of the `text` columns, by column key. */
  texts?: Record<string, BarText>;
  /** The label is a button that raises `zw-open` with the row's key. */
  open?: boolean;
}

type Dir = 'ascending' | 'descending';

/**
 * A ranked breakdown as a real `<table>` with a bar in the main column.
 * Sorting is by header button; hidden rows sort last in both directions.
 * Below 600 px of its own width only the label and the main column stay;
 * the others move into a row that expands. `total` comes from the API: the
 * table never adds up its rows.
 */
export class ZwBarTable extends UiElement {
  static override properties = {
    ...UiElement.properties,
    caption: { type: String },
    labelHeading: { type: String, attribute: 'label-heading' },
    columns: { attribute: false },
    rows: { attribute: false },
    total: { attribute: false },
    hiddenRows: { type: Boolean },
    leftOut: { type: Boolean, attribute: 'left-out' },
    sortKey: { state: true },
    dir: { state: true },
    open: { state: true },
  };
  declare caption: string;
  declare labelHeading: string;
  /** Value columns; the first is the main one and carries the bar. */
  declare columns: BarColumn[];
  declare rows: BarRow[];
  declare total: Num | undefined;
  /** Some row is hidden in the full list, though `rows` was narrowed. */
  declare hiddenRows: boolean;
  /**
   * The answer leaves out rows below k (`suppressed_rows: hide`). A left-out
   * row may be larger than every visible one, so bars are a share of the
   * API's `total`, or are not drawn.
   */
  declare leftOut: boolean;
  declare sortKey: string;
  declare dir: Dir;
  declare open: Set<string>;

  constructor() {
    super();
    this.caption = '';
    this.labelHeading = '';
    this.columns = [];
    this.rows = [];
    this.hiddenRows = false;
    this.leftOut = false;
    this.sortKey = '';
    this.dir = 'descending';
    this.open = new Set();
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        container-type: inline-size;
        overflow-x: auto;
      }
      table {
        width: 100%;
        border-collapse: collapse;
      }
      th,
      td {
        padding: 6px 8px;
        text-align: left;
        border-bottom: 1px solid var(--zw-border);
      }
      th.n,
      td.n {
        text-align: right;
      }
      th button {
        min-height: 24px;
        padding: 0;
        font-weight: 600;
      }
      tbody tr:hover {
        background: var(--zw-page);
      }
      .cell {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .track {
        flex: 1;
        min-width: 40px;
      }
      .bar {
        display: block;
        width: 100%;
        height: 12px;
        fill: var(--zw-accent);
      }
      .stub {
        display: block;
        width: 24px;
        height: 12px;
      }
      button.rowlink {
        min-height: 24px;
        padding: 0;
        color: var(--zw-text);
        text-decoration: underline;
        text-align: left;
        overflow-wrap: anywhere;
      }
      .exp,
      .detail {
        display: none;
      }
      .expander {
        min-height: 24px;
        min-width: 24px;
      }
      .detail dl {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 4px 12px;
        margin: 0;
      }
      .detail dd {
        margin: 0;
      }
      .foot {
        margin: 8px 0 0;
        font-size: 0.8125rem;
        color: var(--zw-text-muted);
      }
      @container (max-width: 599px) {
        .extra {
          display: none;
        }
        .exp {
          display: table-cell;
          width: 32px;
          text-align: right;
        }
        .detail.open {
          display: table-row;
        }
      }
      @media (pointer: coarse) {
        td,
        th {
          height: 44px;
        }
      }
      @media (forced-colors: active) {
        .bar {
          fill: Highlight;
        }
      }
    `,
  ];

  // Below 600 px only the label and the main column are visible, so only
  // they can be sorted there; the other columns' sort buttons are hidden.
  #uid = `zw${Math.random().toString(36).slice(2, 8)}`;

  #sorted(): BarRow[] {
    const key = this.sortKey || this.columns[0]?.key || '';
    const sign = this.dir === 'ascending' ? 1 : -1;
    const isLabel = key === '$label';
    return [...this.rows].sort((a, b) => {
      if (isLabel) return sign * a.label.localeCompare(b.label, this.locale);
      const x = a.values[key];
      const y = b.values[key];
      if (!visible(x) || !visible(y))
        return Number(!visible(x)) - Number(!visible(y)); // hidden last
      return sign * (x.value - y.value);
    });
  }

  #sort(key: string) {
    if ((this.sortKey || this.columns[0]?.key) === key)
      this.dir = this.dir === 'ascending' ? 'descending' : 'ascending';
    else {
      this.sortKey = key;
      this.dir = key === '$label' ? 'ascending' : 'descending';
    }
  }

  #toggle(key: string) {
    const next = new Set(this.open);
    if (!next.delete(key)) next.add(key);
    this.open = next;
  }

  #th(
    key: string,
    label: string,
    numeric: boolean,
    extra: boolean,
    text = false,
  ) {
    if (text) return html`<th scope="col" class="n extra">${label}</th>`;
    const active = (this.sortKey || this.columns[0]?.key) === key;
    return html`<th
      scope="col"
      class="${numeric ? 'n' : ''} ${extra ? 'extra' : ''}"
      aria-sort=${active ? this.dir : 'none'}
    >
      <button
        type="button"
        aria-label=${this.tr('sort_by', { column: label })}
        @click=${() => {
          this.#sort(key);
        }}
      >
        ${label}<span aria-hidden="true"
          >${active ? (this.dir === 'ascending' ? ' ▲' : ' ▼') : ''}</span
        >
      </button>
    </th>`;
  }

  /**
   * What the bars are a share of. A hidden row may be the largest, so
   * scaling to the largest visible value would let the top visible bar claim
   * 100%. With no hidden row: the largest visible value. With hidden rows:
   * the API's `total`, so each bar is a share of the whole; with no usable
   * total, no bars at all. Left-out rows (`hide`) count as hidden ones (the numbers and the hatched stubs remain). This
   * is geometry only, never shown as a number.
   */
  #scale(key: string): number | undefined {
    const hidden =
      this.leftOut || this.rows.some((r) => isSuppressed(r.values[key]));
    if (hidden) {
      const t = this.total;
      return t?.hidden === false && t.value > 0 ? t.value : undefined;
    }
    let max = 0;
    for (const r of this.rows) {
      const v = r.values[key];
      if (visible(v) && v.value > max) max = v.value;
    }
    return max > 0 ? max : undefined;
  }

  #text(cell: BarText | undefined) {
    if (cell === undefined) return html`<span aria-hidden="true">–</span>`;
    return cell.hint === undefined
      ? html`${cell.text}`
      : html`<span aria-hidden="true">${cell.text}</span
          ><span class="vh">${cell.hint}</span>`;
  }

  #label(row: BarRow) {
    if (row.open !== true) return row.label;
    return html`<button
      type="button"
      class="rowlink"
      data-key=${row.key}
      @click=${() => {
        this.dispatchEvent(
          new CustomEvent('zw-open', {
            detail: row.key,
            bubbles: true,
            composed: true,
          }),
        );
      }}
    >
      ${row.label}
    </button>`;
  }

  #mainCell(row: BarRow, key: string, scale: number | undefined) {
    const v = row.values[key];
    if (v === undefined) return html`<td class="n"></td>`;
    // SVG, not a style attribute: the core's CSP blocks those, and
    // `styleMap` writes one on its first render. The inner svg clips a
    // rounded rect, so the end is round (4 px) and the baseline square.
    let bar: unknown = nothing;
    if (isSuppressed(v)) bar = html`<span class="stub hatch"></span>`;
    else if (visible(v) && scale !== undefined)
      bar = html`<svg class="bar" height="12" aria-hidden="true">
        <svg
          width="${String(Math.min(100, (v.value / scale) * 100))}%"
          height="12"
        >
          <rect width="100%" height="12" rx="4" />
          <rect width="4" height="12" />
        </svg>
      </svg>`;
    return html`<td class="n">
      <div class="cell">
        <span class="track" aria-hidden="true">${bar}</span>
        <span>${this.renderNum(v)}</span>
      </div>
    </td>`;
  }

  protected override render() {
    const [main, ...others] = this.columns;
    if (main === undefined) return nothing;
    const scale = this.#scale(main.key);
    const rows = this.#sorted();
    // A left-out number (`missing`) is no hidden row: the card says so once.
    const anyHidden = this.rows.some((r) =>
      Object.values(r.values).some(isSuppressed),
    );
    return html`<table>
        <caption class="vh">
          ${this.caption || this.tr('table')}
        </caption>
        <thead>
          <tr>
            ${this.#th('$label', this.labelHeading || this.tr('name_col'), false, false)}
            ${this.#th(main.key, main.label, true, false)}
            ${others.map((c) => this.#th(c.key, c.label, true, true, c.text === true))}
            ${
              others.length > 0
                ? html`<th scope="col" class="exp">
                    <span class="vh">${this.tr('details')}</span>
                  </th>`
                : nothing
            }
          </tr>
        </thead>
        <tbody>
          ${repeat(
            rows,
            (r) => r.key,
            (r) => {
              const isOpen = this.open.has(r.key);
              const detailId = `${this.#uid}-d${String(this.rows.indexOf(r))}`;
              const extra = (c: BarColumn) =>
                c.text === true
                  ? this.#text(r.texts?.[c.key])
                  : r.values[c.key] === undefined
                    ? nothing
                    : this.renderNum(r.values[c.key] as Num);
              return html`<tr>
                  <th scope="row">${this.#label(r)}</th>
                  ${this.#mainCell(r, main.key, scale)}
                  ${others.map((c) => html`<td class="n extra">${extra(c)}</td>`)}
                  ${
                    others.length > 0
                      ? html`<td class="exp">
                          <button
                            type="button"
                            class="expander"
                            aria-expanded=${isOpen ? 'true' : 'false'}
                            aria-controls=${detailId}
                            aria-label=${this.tr('show_details', { row: r.label })}
                            @click=${() => {
                              this.#toggle(r.key);
                            }}
                          >
                            <span aria-hidden="true"
                              >${isOpen ? '▾' : '▸'}</span
                            >
                          </button>
                        </td>`
                      : nothing
                  }
                </tr>
                <tr id=${detailId} class="detail ${isOpen ? 'open' : ''}">
                  <td colspan="3">
                    <dl>
                      ${others.map(
                        (c) =>
                          html`<dt>${c.label}</dt>
                            <dd>${extra(c)}</dd>`,
                      )}
                    </dl>
                  </td>
                </tr>`;
            },
          )}
        </tbody>
        ${
          this.total === undefined
            ? nothing
            : html`<tfoot>
                <tr>
                  <th scope="row">${this.tr('total')}</th>
                  <td class="n">${this.renderNum(this.total)}</td>
                  ${others.map(() => html`<td class="extra"></td>`)}
                </tr>
              </tfoot>`
        }
      </table>
      ${
        (anyHidden || this.hiddenRows) && this.total !== undefined
          ? html`<p class="foot">${this.tr('totals_include_hidden')}</p>`
          : nothing
      }`;
  }
}
