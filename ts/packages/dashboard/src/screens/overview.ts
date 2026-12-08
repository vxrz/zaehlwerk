import { html, nothing } from 'lit';
import { leavesOut, type Metric, type StatsAnswer } from '../api/types.js';
import type { BarRow } from '../ui/bar-table.js';
import { visible, type Num } from '../ui/base.js';
import type { ChartPoint } from '../ui/line-chart.js';
import {
  Cells,
  ScreenElement,
  anyHidden,
  comparisonOf,
  dayList,
  define,
  kindFilters,
  peopleMetric,
  periodOfView,
  question,
  type Plan,
  type ScreenContext,
} from './shared.js';

type Trend = 'views' | 'events' | 'visitors';
const TRENDS: Trend[] = ['views', 'events', 'visitors'];
const TOP = 5;

interface Total {
  value: Num;
  previous: Num | undefined;
  shape: 'empty' | 'all-hidden' | 'data';
}

interface Series {
  current: ChartPoint[];
  previous: ChartPoint[] | undefined;
  shape: 'empty' | 'all-hidden' | 'data';
}

interface Top {
  rows: BarRow[];
  total: Num;
  /** The answers leave out rows below k. */
  hide: boolean;
}

/** The best five by their main number; hidden rows come after the visible ones. */
function top(rows: BarRow[], metric: Metric): BarRow[] {
  const value = (r: BarRow) => {
    const n = r.values[metric];
    return visible(n) ? n.value : -1;
  };
  return [...rows]
    .sort((a, b) => value(b) - value(a))
    .slice(0, TOP)
    .map((r) => ({ ...r, open: true }));
}

/**
 * The overview: three KPI tiles, the trend chart and the top lists. Every
 * number is the answer to a question of its own, and each tile, series and
 * list loads (and fails) on its own. The only arithmetic is the change
 * against the previous period, in the stat tile.
 */
export class ZwOverview extends ScreenElement {
  static override properties = {
    ...ScreenElement.properties,
    trend: { state: true },
  };
  declare trend: Trend;

  constructor() {
    super();
    this.trend = 'views';
  }

  readonly totals: Record<Trend, ReturnType<typeof this.total>> = {
    views: this.total('views'),
    events: this.total('events'),
    visitors: this.total('visitors'),
  };
  readonly series: Record<Trend, ReturnType<typeof this.line>> = {
    views: this.line('views'),
    events: this.line('events'),
    visitors: this.line('visitors'),
  };
  readonly pages = this.list('pages');
  readonly events = this.list('events');

  get #c(): ScreenContext {
    return this.ctx as ScreenContext;
  }

  /** The filters of the questions about a trend; none for events under a route filter. */
  #filters(t: Trend): Record<string, string> | undefined {
    const f = this.#c.view.filters;
    return t === 'views'
      ? kindFilters(f, 'view')
      : t === 'events'
        ? kindFilters(f, 'event')
        : f;
  }

  protected override mainQuestions() {
    return [
      ...TRENDS.flatMap((t) => this.#totalPlan(t)?.questions ?? []),
      ...TRENDS.flatMap((t) => this.#linePlan(t)?.questions ?? []),
      ...(this.#listPlan('pages')?.questions ?? []),
      ...(this.#listPlan('events')?.questions ?? []),
    ];
  }

  total(t: Trend) {
    return this.resource<Total>(() => this.#totalPlan(t));
  }
  line(t: Trend) {
    return this.resource<Series>(() => this.#linePlan(t));
  }
  list(l: 'pages' | 'events') {
    return this.resource<Top>(() => this.#listPlan(l));
  }

  #totalPlan(t: Trend): Plan<Total> | undefined {
    const filters = this.#filters(t);
    if (filters === undefined) return undefined;
    const period = periodOfView(this.#c);
    const before = comparisonOf(this.#c);
    const metric: Metric = t === 'visitors' ? peopleMetric(period) : 'events';
    return {
      questions: [
        question([metric], period, { filters }),
        ...(before === undefined
          ? []
          : [question([metric], before, { filters })]),
      ],
      build: ([now, prev]) => {
        const cells = new Cells(now as StatsAnswer);
        return {
          value: cells.total(metric),
          previous:
            prev === undefined ? undefined : new Cells(prev).total(metric),
          shape: cells.shape(metric),
        };
      },
    };
  }

  /** Today is one partial day: no trend to draw, so none is asked. */
  get #today(): boolean {
    return this.#c.view.period.preset === 'today';
  }

  #linePlan(t: Trend): Plan<Series> | undefined {
    const filters = this.#filters(t);
    if (filters === undefined || this.#today) return undefined;
    const period = periodOfView(this.#c);
    const before = comparisonOf(this.#c);
    // One day at a time, so the metric is visitors even for a long period.
    const metric: Metric = t === 'visitors' ? 'visitors' : 'events';
    const days = dayList(period);
    const prevDays = before === undefined ? [] : dayList(before);
    const ask = (range: typeof period) =>
      question([metric], range, { filters, granularity: 'day' });
    return {
      questions: [ask(period), ...(before === undefined ? [] : [ask(before)])],
      build: ([now, prev]) => {
        const cells = new Cells(now as StatsAnswer);
        return {
          current: cells.series(metric, days),
          previous:
            prev === undefined
              ? undefined
              : new Cells(prev).series(metric, prevDays),
          shape: cells.shape(metric),
        };
      },
    };
  }

  #listPlan(l: 'pages' | 'events'): Plan<Top> | undefined {
    const filters = this.#filters(l === 'pages' ? 'views' : 'events');
    if (filters === undefined) return undefined;
    const period = periodOfView(this.#c);
    const dim = l === 'pages' ? 'route' : 'name';
    const unset = this.tr('value_unset');
    return {
      questions: [
        question(['events'], period, { dimensions: [dim], filters }),
        // The total is its own question, the same as the tile's.
        question(['events'], period, { filters }),
      ],
      build: ([rows, total]) => ({
        rows: top(
          new Cells(rows as StatsAnswer, [dim]).rows(dim, ['events'], unset),
          'events',
        ),
        total: new Cells(total as StatsAnswer).total('events'),
        hide: leavesOut(rows as StatsAnswer),
      }),
    };
  }

  #kpis() {
    const points = (t: Trend) => {
      const s = this.series[t].state;
      return s.status === 'ready' ? s.data.current : undefined;
    };
    const people =
      peopleMetric(periodOfView(this.#c)) === 'visitors'
        ? this.tr('visitors')
        : this.tr('visitor_days');
    const tile = (t: Trend, heading: string) =>
      this.#filters(t) === undefined
        ? nothing
        : this.card(
            heading,
            this.totals[t],
            (d) => {
              const spark = points(t);
              return html`<zw-stat-tile
                .locale=${this.loc}
                .k=${this.k}
                .value=${d.value}
                .previous=${d.previous}
                >${
                  spark === undefined || spark.length < 2 || d.value.hidden
                    ? nothing
                    : html`<zw-sparkline
                        .values=${spark.map((p) => p.value)}
                      ></zw-sparkline>`
                }</zw-stat-tile
              >`;
            },
            undefined,
            undefined,
            // One note under the three tiles, not one in each.
            false,
          );
    return html`<div class="grid three">
        ${tile('views', this.tr('views'))} ${tile('events', this.tr('events'))}
        ${tile('visitors', people)}
      </div>
      ${this.#leftOutNote()}`;
  }

  /** Under `hide` the tiles' numbers leave out groups and days below k. */
  #leftOutNote() {
    const hide = TRENDS.some((t) => {
      const s = this.totals[t].state;
      return s.status === 'ready' && s.hide;
    });
    return hide
      ? html`<p class="note">${this.tr('left_out', { k: this.k })}</p>`
      : nothing;
  }

  #chart() {
    const t = this.trend;
    const label = this.tr(`${t}_per_day`);
    const picker = html`<div
      class="segmented toolbar"
      role="group"
      aria-label=${this.tr('trend_metric')}
    >
      ${TRENDS.filter((x) => this.#filters(x) !== undefined).map(
        (x) =>
          html`<button
            type="button"
            aria-pressed=${x === t ? 'true' : 'false'}
            @click=${() => {
              this.trend = x;
            }}
          >
            ${this.tr(x)}
          </button>`,
      )}
    </div>`;
    return this.card(
      label,
      this.series[t],
      (s) =>
        html`<zw-line-chart
          .locale=${this.loc}
          .k=${this.k}
          label=${label}
          unit=${this.tr(`unit_${t}`)}
          .series=${s.current}
          .comparison=${s.previous}
        ></zw-line-chart>`,
      (s) => s.shape,
      picker,
    );
  }

  #top(l: 'pages' | 'events') {
    const heading = this.tr(l === 'pages' ? 'top_pages' : 'top_events');
    return this.card(
      heading,
      this[l],
      (d) =>
        html`<zw-bar-table
            .locale=${this.loc}
            .k=${this.k}
            caption=${heading}
            label-heading=${this.tr(l === 'pages' ? 'col_route' : 'col_event')}
            .columns=${[
              {
                key: 'events',
                label: this.tr(l === 'pages' ? 'views' : 'events'),
              },
            ]}
            .rows=${d.rows}
            .total=${d.total}
            .leftOut=${d.hide}
            .hiddenRows=${anyHidden(d.rows)}
            @zw-open=${(e: CustomEvent<string>) => {
              this.#open(l, e.detail);
            }}
          ></zw-bar-table>
          <button
            type="button"
            class="link"
            @click=${() => {
              this.setView({ section: l });
            }}
          >
            ${this.tr(l === 'pages' ? 'all_pages' : 'all_events')} →
          </button>`,
      (d) => (d.rows.length === 0 ? 'empty' : 'data'),
    );
  }

  /** A row opens its detail, which is a filter. */
  #open(l: 'pages' | 'events', value: string) {
    this.setView({
      section: l,
      filters: {
        ...this.#c.view.filters,
        [l === 'pages' ? 'route' : 'name']: value,
      },
    });
  }

  protected override render() {
    if (this.ctx === undefined) return nothing;
    // No day has data in any of the totals: one empty state, not many.
    const states = TRENDS.filter((t) => this.#filters(t) !== undefined).map(
      (t) => this.totals[t].state,
    );
    if (states.every((s) => s.status === 'ready' && s.data.shape === 'empty'))
      return html`<zw-card
        part="card"
        heading=${this.tr('views')}
        .locale=${this.loc}
        .k=${this.k}
        .state=${
          TRENDS.some((t) => {
            const s = this.totals[t].state;
            return s.status === 'ready' && s.hide;
          })
            ? 'empty-hide'
            : 'empty-period'
        }
      ></zw-card>`;
    return html`${this.#kpis()}
      ${this.#today ? nothing : html`<div class="stack">${this.#chart()}</div>`}
      <div class="grid two">
        ${this.#top('pages')}
        ${this.#filters('events') === undefined ? nothing : this.#top('events')}
      </div>`;
  }
}

define('zw-overview', ZwOverview);
declare global {
  interface HTMLElementTagNameMap {
    'zw-overview': ZwOverview;
  }
}
