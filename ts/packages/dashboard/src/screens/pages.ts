import { html, nothing } from 'lit';
import { leavesOut, type StatsAnswer } from '../api/types.js';
import { fitsMembers } from '../api/members.js';
import { canGroupByModule } from '../sections.js';
import type { BarColumn, BarRow } from '../ui/bar-table.js';
import { MISSING, type Num } from '../ui/base.js';
import type { Locale } from '../i18n.js';
import type { ChartPoint } from '../ui/line-chart.js';
import {
  Cells,
  ScreenElement,
  anyHidden,
  changeCell,
  comparisonOf,
  dayList,
  define,
  kindFilters,
  periodOfView,
  question,
  type Plan,
  type ScreenContext,
} from './shared.js';

interface List {
  rows: BarRow[];
  total: Cells;
}

interface Detail {
  current: ChartPoint[];
  previous: ChartPoint[] | undefined;
  shape: 'empty' | 'all-hidden' | 'data';
}

interface Entry {
  rows: BarRow[];
  total: Num;
  hide: boolean;
  shape: 'empty' | 'all-hidden' | 'data';
}

interface Single {
  count: Num;
  share: Num;
  hide: boolean;
}

interface Devices {
  rows: BarRow[];
  total: Num;
  hide: boolean;
}

const shares = new Map<Locale, Intl.NumberFormat>();
const shareFormat = (locale: Locale): Intl.NumberFormat => {
  let f = shares.get(locale);
  if (f === undefined) {
    f = new Intl.NumberFormat(locale, {
      style: 'percent',
      maximumFractionDigits: 1,
    });
    shares.set(locale, f);
  }
  return f;
};

/**
 * Pages: the list of routes, and the route detail, which is the filter
 * `route` = the route. Back (or Esc) removes the filter.
 */
export class ZwPages extends ScreenElement {
  static override properties = {
    ...ScreenElement.properties,
    group: { state: true },
    search: { state: true },
  };
  declare group: 'route' | 'module';
  declare search: string;
  protected override readonly detailFilter = 'route';

  constructor() {
    super();
    this.group = 'route';
    this.search = '';
  }

  readonly list = this.resource<List>(() => this.#listPlan());
  readonly trend = this.resource<Detail>(() => this.#trendPlan());
  readonly devices = this.resource<Devices>(() => this.#devicesPlan());
  readonly entry = this.resource<Entry>(() => this.#entryPlan());
  readonly single = this.resource<Single>(() => this.#singlePlan());

  get #c(): ScreenContext {
    return this.ctx as ScreenContext;
  }

  get #route(): string | undefined {
    return this.ctx?.view.filters['route'];
  }

  get #dimension(): string {
    return this.group === 'module' && canGroupByModule(this.#c.meta)
      ? 'module'
      : 'route';
  }

  #listPlan(): Plan<List> | undefined {
    if (this.#route !== undefined) return undefined;
    const c = this.#c;
    const period = periodOfView(c);
    const before = comparisonOf(c);
    const dim = this.#dimension;
    const filters = c.view.filters;
    const questions = [
      question(['events', 'visitor_days'], period, {
        dimensions: [dim],
        filters,
      }),
      // The total is its own question, with its own k check.
      question(['events', 'visitor_days'], period, {
        filters: kindFilters(filters, 'view') ?? filters,
      }),
      ...(before === undefined
        ? []
        : [question(['events'], before, { dimensions: [dim], filters })]),
    ];
    const unset = this.tr('value_unset');
    return {
      questions,
      build: ([now, total, prev]: StatsAnswer[]) => {
        const cells = new Cells(now as StatsAnswer, [dim]);
        const rows = cells.rows(dim, ['events', 'visitor_days'], unset);
        const before = prev === undefined ? undefined : new Cells(prev, [dim]);
        const previous = before?.answer.rows.reduce(
          (m, r) => m.set(String(r[dim] ?? ''), before.num(r, 'events')),
          new Map<string, Num>(),
        );
        for (const r of rows) {
          r.open = dim === 'route';
          if (previous !== undefined)
            r.texts = {
              change: changeCell(
                this.loc,
                (k) => this.tr(k),
                r.values['events'],
                previous.get(r.key) ??
                  // Under `hide` a row missing before is not a 0.
                  (before?.hide === true
                    ? MISSING
                    : { hidden: false, value: 0 }),
              ),
            };
        }
        return { rows, total: new Cells(total as StatsAnswer) };
      },
    };
  }

  #trendPlan(): Plan<Detail> | undefined {
    if (this.#route === undefined) return undefined;
    const c = this.#c;
    const period = periodOfView(c);
    const before = comparisonOf(c);
    const filters = c.view.filters;
    const days = dayList(period);
    const prevDays = before === undefined ? [] : dayList(before);
    return {
      questions: [
        question(['events'], period, { filters, granularity: 'day' }),
        ...(before === undefined
          ? []
          : [question(['events'], before, { filters, granularity: 'day' })]),
      ],
      build: ([now, prev]) => {
        const cells = new Cells(now as StatsAnswer);
        return {
          current: cells.series('events', days),
          previous:
            prev === undefined
              ? undefined
              : new Cells(prev).series('events', prevDays),
          shape: cells.shape('events'),
        };
      },
    };
  }

  get #wantsDevices(): boolean {
    const c = this.#c;
    return (
      this.#route !== undefined &&
      c.meta.dimensions.includes('device') &&
      !('device' in c.view.filters)
    );
  }

  /**
   * Entry pages and single-page visitors are questions of their own: no
   * filter and no other dimension (spec "Entry pages and single-page
   * visitors"), so they show on the list with no filter set.
   */
  get #wantsEntry(): boolean {
    const c = this.#c;
    return (
      this.#route === undefined &&
      c.meta.dimensions.includes('entry_route') &&
      Object.keys(c.view.filters).length === 0
    );
  }

  #entryPlan(): Plan<Entry> | undefined {
    if (!this.#wantsEntry) return undefined;
    const period = periodOfView(this.#c);
    const unknown = this.tr('entry_unknown');
    return {
      questions: [
        question(['visitor_days'], period, { dimensions: ['entry_route'] }),
        question(['visitor_days'], period, {
          filters: kindFilters({}, 'view'),
        }),
      ],
      build: ([now, total]: StatsAnswer[]) => {
        const cells = new Cells(now as StatsAnswer, ['entry_route']);
        return {
          rows: cells.rows('entry_route', ['visitor_days'], unknown),
          total: new Cells(total as StatsAnswer).total('visitor_days'),
          hide: leavesOut(now as StatsAnswer),
          shape: cells.shape('visitor_days'),
        };
      },
    };
  }

  #singlePlan(): Plan<Single> | undefined {
    if (!this.#wantsEntry) return undefined;
    return {
      questions: [
        question(
          ['single_page_visitors', 'single_page_share'],
          periodOfView(this.#c),
        ),
      ],
      build: ([now]: StatsAnswer[]) => {
        const cells = new Cells(now as StatsAnswer);
        return {
          count: cells.total('single_page_visitors'),
          share: cells.total('single_page_share'),
          hide: cells.hide,
        };
      },
    };
  }

  #shareText(n: Num): string {
    if (n.hidden) return this.tr(n.reason, { k: this.k });
    return shareFormat(this.loc).format(n.value);
  }

  #renderEntry() {
    if (!this.#wantsEntry) return nothing;
    return html`<div class="grid two">
      ${this.card(
        this.tr('entry_pages'),
        this.entry,
        (d) =>
          html`<zw-bar-table
              .locale=${this.loc}
              .k=${this.k}
              caption=${this.tr('entry_pages')}
              label-heading=${this.tr('col_entry_route')}
              .columns=${[
                { key: 'visitor_days', label: this.tr('visitor_days') },
              ]}
              .rows=${d.rows}
              .total=${d.total}
              .leftOut=${d.hide}
              .hiddenRows=${anyHidden(d.rows)}
            ></zw-bar-table>
            ${this.explainLink(d.rows)}`,
        (d) => d.shape,
      )}
      ${this.card(
        this.tr('single_page'),
        this.single,
        (d) =>
          html`<zw-stat-tile
              .locale=${this.loc}
              .k=${this.k}
              label=${this.tr('single_page')}
              .value=${d.count}
            ></zw-stat-tile>
            <p class="note" data-share>
              ${this.tr('single_page_share')}: ${this.#shareText(d.share)}
            </p>
            <p class="note muted">${this.tr('single_page_hint')}</p>`,
      )}
    </div>`;
  }

  protected override mainQuestions() {
    return [
      ...(this.#listPlan()?.questions ?? []),
      ...(this.#trendPlan()?.questions ?? []),
    ];
  }

  #devicesPlan(): Plan<Devices> | undefined {
    const c = this.#c;
    if (!this.#wantsDevices) return undefined;
    const period = periodOfView(c);
    const filters = c.view.filters;
    const unset = this.tr('value_unset');
    const by = question(['events', 'visitor_days'], period, {
      dimensions: ['device'],
      filters,
    });
    // An optional card: too many filters for it is a note, not an error.
    if (!fitsMembers(by)) return undefined;
    return {
      questions: [
        by,
        question(['events', 'visitor_days'], period, { filters }),
      ],
      build: ([now, total]) => ({
        rows: new Cells(now as StatsAnswer, ['device']).rows(
          'device',
          ['events', 'visitor_days'],
          unset,
        ),
        total: new Cells(total as StatsAnswer).total('events'),
        hide: leavesOut(now as StatsAnswer),
      }),
    };
  }

  #columns(): BarColumn[] {
    const cols: BarColumn[] = [
      { key: 'events', label: this.tr('views') },
      { key: 'visitor_days', label: this.tr('visitor_days') },
    ];
    if (comparisonOf(this.#c) !== undefined)
      cols.push({ key: 'change', label: this.tr('change'), text: true });
    return cols;
  }

  #renderList() {
    const group = canGroupByModule(this.#c.meta)
      ? html`<div
          class="segmented"
          role="group"
          aria-label=${this.tr('group_by')}
        >
          <span class="muted">${this.tr('group_by')}</span>
          ${(['route', 'module'] as const).map(
            (g) =>
              html`<button
                type="button"
                aria-pressed=${this.group === g ? 'true' : 'false'}
                @click=${() => {
                  this.group = g;
                }}
              >
                ${this.tr(`group_${g}`)}
              </button>`,
          )}
        </div>`
      : nothing;
    const search = html`<label class="search"
      >${this.tr('search_routes')}
      <input
        type="search"
        .value=${this.search}
        @input=${(e: Event) => {
          this.search = (e.target as HTMLInputElement).value;
        }}
      />
    </label>`;
    const needle = this.search.trim().toLowerCase();
    return html`<div class="toolbar">${group}${search}</div>
      ${this.card(
        this.tr(this.#dimension === 'module' ? 'dim_module' : 'list_routes'),
        this.list,
        (d) => {
          const rows =
            needle === ''
              ? d.rows
              : d.rows.filter((r) => r.label.toLowerCase().includes(needle));
          return html`<zw-bar-table
              .locale=${this.loc}
              .k=${this.k}
              caption=${this.tr('pages')}
              label-heading=${this.tr(this.#dimension === 'module' ? 'col_module' : 'col_route')}
              .columns=${this.#columns()}
              .rows=${rows}
              .total=${d.total.total('events')}
              .leftOut=${d.total.hide}
              .hiddenRows=${anyHidden(d.rows)}
              @zw-open=${(e: CustomEvent<string>) => {
                this.openDetail(e.detail, e.detail);
              }}
            ></zw-bar-table>
            ${this.explainLink(d.rows)}`;
        },
        (d) => d.total.shape('events'),
      )}
      ${this.#renderEntry()}`;
  }

  #renderDetail(route: string) {
    const label = this.tr('route_views_per_day');
    return html`<div class="toolbar">
        <button
          type="button"
          @click=${() => {
            this.closeDetail();
          }}
        >
          ← ${this.tr('all_pages')}
        </button>
        <h3 tabindex="-1">${route}</h3>
      </div>
      <div class="grid two">
        ${this.card(
          label,
          this.trend,
          (d) =>
            html`<zw-line-chart
              .locale=${this.loc}
              .k=${this.k}
              label=${label}
              unit=${this.tr('unit_views')}
              .series=${d.current}
              .comparison=${d.previous}
            ></zw-line-chart>`,
          (d) => d.shape,
        )}
        ${
          !this.#wantsDevices
            ? nothing
            : this.#devicesPlan() === undefined
              ? html`<zw-card
                  part="card"
                  heading=${this.tr('by_device')}
                  .locale=${this.loc}
                  .k=${this.k}
                  ><p class="muted">${this.tr('too_many_filters')}</p></zw-card
                >`
              : this.card(
                  this.tr('by_device'),
                  this.devices,
                  (d) =>
                    html`<zw-bar-table
                        .locale=${this.loc}
                        .k=${this.k}
                        caption=${this.tr('by_device')}
                        label-heading=${this.tr('filter_device')}
                        .columns=${[
                          { key: 'events', label: this.tr('views') },
                          {
                            key: 'visitor_days',
                            label: this.tr('visitor_days'),
                          },
                        ]}
                        .rows=${d.rows}
                        .total=${d.total}
                        .leftOut=${d.hide}
                      ></zw-bar-table>
                      ${this.explainLink(d.rows)}`,
                )
        }
      </div>`;
  }

  protected override render() {
    if (this.ctx === undefined) return nothing;
    const route = this.#route;
    return route === undefined ? this.#renderList() : this.#renderDetail(route);
  }
}

define('zw-pages', ZwPages);
declare global {
  interface HTMLElementTagNameMap {
    'zw-pages': ZwPages;
  }
}
