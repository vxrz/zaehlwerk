import { css, html, nothing } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import { UiElement, baseStyles, visible, type Num } from './base.js';

export interface BarColumn {
  key: string;
  label: string;
}
export interface BarRow {
  /** A stable key, for example the route. */
  key: string;
  label: string;
  values: Record<string, Num>;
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
  declare sortKey: string;
  declare dir: Dir;
  declare open: Set<string>;

  constructor() {
    super();
    this.caption = '';
    this.labelHeading = '';
    this.columns = [];
    this.rows = [];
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
      .expander,
      .detail {
        display: none;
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
        .expander {
          display: inline-block;
          min-height: 24px;
          min-width: 24px;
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

  #th(key: string, label: string, numeric: boolean, extra: boolean) {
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

  #maxVisible(key: string): number {
    let max = 0; // geometry only: scales the bars, never shown
    for (const r of this.rows) {
      const v = r.values[key];
      if (visible(v) && v.value > max) max = v.value;
    }
    return max;
  }

  #mainCell(row: BarRow, key: string, max: number) {
    const v = row.values[key];
    if (v === undefined) return html`<td class="n"></td>`;
    // An SVG rect, not a style attribute: the core's CSP blocks those, and
    // `styleMap` writes one on its first render.
    const bar = visible(v)
      ? html`<svg class="bar" height="12" aria-hidden="true">
          <rect
            width="${String(max > 0 ? (v.value / max) * 100 : 0)}%"
            height="12"
            rx="3"
          />
        </svg>`
      : html`<span class="stub hatch"></span>`;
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
    const max = this.#maxVisible(main.key);
    const rows = this.#sorted();
    const anyHidden = this.rows.some((r) =>
      Object.values(r.values).some((v) => v.hidden),
    );
    return html`<table>
        <caption class="vh">
          ${this.caption}
        </caption>
        <thead>
          <tr>
            ${this.#th('$label', this.labelHeading, false, false)}
            ${this.#th(main.key, main.label, true, false)}
            ${others.map((c) => this.#th(c.key, c.label, true, true))}
          </tr>
        </thead>
        <tbody>
          ${repeat(
            rows,
            (r) => r.key,
            (r) => {
              const isOpen = this.open.has(r.key);
              return html`<tr>
                  <th scope="row">
                    ${
                      others.length > 0
                        ? html`<button
                            type="button"
                            class="expander"
                            aria-expanded=${isOpen ? 'true' : 'false'}
                            aria-label=${this.tr('show_details', { row: r.label })}
                            @click=${() => {
                              this.#toggle(r.key);
                            }}
                          >
                            <span aria-hidden="true"
                              >${isOpen ? '▾' : '▸'}</span
                            >
                          </button>`
                        : nothing
                    }
                    ${r.label}
                  </th>
                  ${this.#mainCell(r, main.key, max)}
                  ${others.map(
                    (c) =>
                      html`<td class="n extra">
                        ${
                          r.values[c.key] === undefined
                            ? nothing
                            : this.renderNum(r.values[c.key] as Num)
                        }
                      </td>`,
                  )}
                </tr>
                <tr class="detail ${isOpen ? 'open' : ''}">
                  <td colspan="2">
                    <dl>
                      ${others.map(
                        (c) =>
                          html`<dt>${c.label}</dt>
                            <dd>
                              ${
                                r.values[c.key] === undefined
                                  ? nothing
                                  : this.renderNum(r.values[c.key] as Num)
                              }
                            </dd>`,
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
        anyHidden
          ? html`<p class="foot">${this.tr('totals_include_hidden')}</p>`
          : nothing
      }`;
  }
}
