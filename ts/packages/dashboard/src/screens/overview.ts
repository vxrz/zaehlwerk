import { html, nothing } from 'lit';
import type { Metric, StatsAnswer, StatsQuestion } from '../api/types.js';
import type { BarRow } from '../ui/bar-table.js';
import { visible, type Num } from '../ui/base.js';
import type { ChartPoint } from '../ui/line-chart.js';
import {
  Cells,
  ScreenElement,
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

interface Totals {
  views: Num;
  events: Num | undefined;
  people: Num;
  previous: { views: Num; events: Num | undefined; people: Num } | undefined;
  empty: boolean;
}

interface Series {
  current: ChartPoint[];
  previous: ChartPoint[] | undefined;
  shape: 'empty' | 'all-hidden' | 'data';
}

interface Tops {
  pages: BarRow[];
  events: BarRow[] | undefined;
  views: Num;
  eventsTotal: Num | undefined;
}

/** Collects questions and remembers where each answer will be. */
class Asks {
  readonly list: StatsQuestion[] = [];
  add(q: StatsQuestion): number {
    const at = this.list.findIndex(
      (o) => JSON.stringify(o) === JSON.stringify(q),
    );
    if (at >= 0) return at;
    this.list.push(q);
    return this.list.length - 1;
  }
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
 * number is the answer to a question of its own; the only arithmetic is the
 * change against the previous period, in the stat tile.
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

  readonly totals = this.resource<Totals>(() => this.#totalsPlan());
  readonly series = this.resource<Record<Trend, Series>>(() =>
    this.#seriesPlan(),
  );
  readonly tops = this.resource<Tops>(() => this.#topsPlan());

  get #c(): ScreenContext {
    return this.ctx as ScreenContext;
  }

  /** Filters of the questions about views, events and people. */
  #filters() {
    const f = this.#c.view.filters;
    return {
      views: kindFilters(f, 'view'),
      events: kindFilters(f, 'event'),
      people: f,
    };
  }

  #totalsPlan(): Plan<Totals> {
    const period = periodOfView(this.#c);
    const before = comparisonOf(this.#c);
    const f = this.#filters();
    const metric = peopleMetric(period);
    const asks = new Asks();
    const set = (range: typeof period) => ({
      views: asks.add(question(['events'], range, { filters: f.views })),
      events:
        f.events === undefined
          ? undefined
          : asks.add(question(['events'], range, { filters: f.events })),
      people: asks.add(question([metric], range, { filters: f.people })),
    });
    const now = set(period);
    const prev = before === undefined ? undefined : set(before);
    return {
      questions: asks.list,
      build: (a: StatsAnswer[]): Totals => {
        const at = (i: number) => new Cells(a[i] as StatsAnswer);
        const read = (s: ReturnType<typeof set>) => ({
          views: at(s.views).total('events'),
          events:
            s.events === undefined ? undefined : at(s.events).total('events'),
          people: at(s.people).total(metric),
        });
        const shapes = [
          at(now.views).shape('events'),
          ...(now.events === undefined ? [] : [at(now.events).shape('events')]),
          at(now.people).shape(metric),
        ];
        return {
          ...read(now),
          previous: prev === undefined ? undefined : read(prev),
          empty: shapes.every((s) => s === 'empty'),
        };
      },
    };
  }

  #seriesPlan(): Plan<Record<Trend, Series>> {
    const period = periodOfView(this.#c);
    const before = comparisonOf(this.#c);
    const f = this.#filters();
    const asks = new Asks();
    const set = (range: typeof period) => ({
      views: asks.add(
        question(['events'], range, { filters: f.views, granularity: 'day' }),
      ),
      events:
        f.events === undefined
          ? undefined
          : asks.add(
              question(['events'], range, {
                filters: f.events,
                granularity: 'day',
              }),
            ),
      // One day at a time, so the metric is visitors even for a long period.
      visitors: asks.add(
        question(['visitors'], range, {
          filters: f.people,
          granularity: 'day',
        }),
      ),
    });
    const now = set(period);
    const prev = before === undefined ? undefined : set(before);
    const days = dayList(period);
    const prevDays = before === undefined ? [] : dayList(before);
    return {
      questions: asks.list,
      build: (a) => {
        const one = (
          metric: Metric,
          index: number | undefined,
          prevIndex: number | undefined,
        ): Series => {
          if (index === undefined)
            return { current: [], previous: undefined, shape: 'empty' };
          const cells = new Cells(a[index] as StatsAnswer);
          return {
            current: cells.series(metric, days),
            previous:
              prevIndex === undefined
                ? undefined
                : new Cells(a[prevIndex] as StatsAnswer).series(
                    metric,
                    prevDays,
                  ),
            shape: cells.shape(metric),
          };
        };
        return {
          views: one('events', now.views, prev?.views),
          events: one('events', now.events, prev?.events),
          visitors: one('visitors', now.visitors, prev?.visitors),
        };
      },
    };
  }

  #topsPlan(): Plan<Tops> {
    const period = periodOfView(this.#c);
    const f = this.#filters();
    const asks = new Asks();
    const pages = asks.add(
      question(['events'], period, {
        dimensions: ['route'],
        filters: f.people,
      }),
    );
    const events =
      f.events === undefined
        ? undefined
        : asks.add(
            question(['events'], period, {
              dimensions: ['name'],
              filters: f.events,
            }),
          );
    // The totals are their own questions, the same as the tiles'.
    const views = asks.add(question(['events'], period, { filters: f.views }));
    const eventsTotal =
      f.events === undefined
        ? undefined
        : asks.add(question(['events'], period, { filters: f.events }));
    const unset = this.tr('value_unset');
    return {
      questions: asks.list,
      build: (a) => ({
        pages: top(
          new Cells(a[pages] as StatsAnswer, ['route']).rows(
            'route',
            ['events'],
            unset,
          ),
          'events',
        ),
        events:
          events === undefined
            ? undefined
            : top(
                new Cells(a[events] as StatsAnswer, ['name']).rows(
                  'name',
                  ['events'],
                  unset,
                ),
                'events',
              ),
        views: new Cells(a[views] as StatsAnswer).total('events'),
        eventsTotal:
          eventsTotal === undefined
            ? undefined
            : new Cells(a[eventsTotal] as StatsAnswer).total('events'),
      }),
    };
  }

  #spark(points: ChartPoint[] | undefined, value: Num) {
    if (points === undefined || points.length < 2 || value.hidden)
      return nothing;
    return html`<zw-sparkline
      .values=${points.map((p) => p.value)}
    ></zw-sparkline>`;
  }

  #tile(
    value: Num,
    previous: Num | undefined,
    points: ChartPoint[] | undefined,
  ) {
    return html`<zw-stat-tile
      .locale=${this.loc}
      .k=${this.k}
      .value=${value}
      .previous=${previous}
      >${this.#spark(points, value)}</zw-stat-tile
    >`;
  }

  #kpis() {
    const load = this.totals;
    const s = this.series.state;
    const points = (t: Trend) =>
      s.status === 'ready' ? s.data[t].current : undefined;
    const peopleLabel =
      this.ctx !== undefined &&
      peopleMetric(periodOfView(this.ctx)) === 'visitors'
        ? this.tr('visitors')
        : this.tr('visitor_days');
    const tile = (
      heading: string,
      pick: (t: Totals) => [Num | undefined, Num | undefined],
      trend: Trend,
    ) =>
      this.card(heading, load, (t) => {
        const [value, previous] = pick(t);
        return value === undefined
          ? nothing
          : this.#tile(value, previous, points(trend));
      });
    const events =
      load.state.status === 'ready' && load.state.data.events === undefined
        ? nothing
        : tile(
            this.tr('events'),
            (t) => [t.events, t.previous?.events],
            'events',
          );
    return html`<div class="grid three">
      ${tile(this.tr('views'), (t) => [t.views, t.previous?.views], 'views')}
      ${events}
      ${tile(peopleLabel, (t) => [t.people, t.previous?.people], 'visitors')}
    </div>`;
  }

  #chart() {
    const label = this.tr(`${this.trend}_per_day`);
    const picker = html`<div
      class="segmented toolbar"
      role="group"
      aria-label=${this.tr('trend_metric')}
    >
      ${TRENDS.filter((t) => t !== 'events' || this.#hasEvents()).map(
        (t) =>
          html`<button
            type="button"
            aria-pressed=${t === this.trend ? 'true' : 'false'}
            @click=${() => {
              this.trend = t;
            }}
          >
            ${this.tr(t)}
          </button>`,
      )}
    </div>`;
    return this.card(
      label,
      this.series,
      (all) => {
        const s = all[this.trend];
        return html`<zw-line-chart
          .locale=${this.loc}
          .k=${this.k}
          label=${label}
          unit=${this.tr(`unit_${this.trend}`)}
          .series=${s.current}
          .comparison=${s.previous}
        ></zw-line-chart>`;
      },
      (all) => all[this.trend].shape,
      picker,
    );
  }

  #hasEvents(): boolean {
    return (
      this.ctx !== undefined &&
      kindFilters(this.ctx.view.filters, 'event') !== undefined
    );
  }

  #list(
    heading: string,
    rows: (t: Tops) => BarRow[] | undefined,
    total: (t: Tops) => Num | undefined,
    more: 'pages' | 'events',
    link: string,
    labelHeading: string,
  ) {
    return this.card(
      heading,
      this.tops,
      (t) => {
        const r = rows(t);
        if (r === undefined) return nothing;
        return html`<zw-bar-table
            .locale=${this.loc}
            .k=${this.k}
            caption=${heading}
            label-heading=${labelHeading}
            .columns=${[{ key: 'events', label: this.tr(more === 'pages' ? 'views' : 'events') }]}
            .rows=${r}
            .total=${total(t)}
            @zw-open=${(e: CustomEvent<string>) => {
              this.#open(more, e.detail);
            }}
          ></zw-bar-table>
          <button
            type="button"
            class="link"
            @click=${() => {
              this.setView({ section: more });
            }}
          >
            ${link} →
          </button>`;
      },
      (t) => (rows(t)?.length === 0 ? 'empty' : 'data'),
    );
  }

  /** A row opens its detail, which is a filter. */
  #open(section: 'pages' | 'events', value: string) {
    const filters = { ...this.#c.view.filters };
    filters[section === 'pages' ? 'route' : 'name'] = value;
    this.setView({ section, filters });
  }

  protected override render() {
    if (this.ctx === undefined) return nothing;
    const t = this.totals.state;
    if (t.status === 'ready' && t.data.empty)
      return html`<zw-card
        heading=${this.tr('views')}
        .locale=${this.loc}
        .k=${this.k}
        state="empty-period"
      ></zw-card>`;
    return html`${this.#kpis()}
      <div class="stack">${this.#chart()}</div>
      <div class="grid two">
        ${this.#list(
          this.tr('top_pages'),
          (x) => x.pages,
          (x) => x.views,
          'pages',
          this.tr('all_pages'),
          this.tr('col_route'),
        )}
        ${
          this.#hasEvents()
            ? this.#list(
                this.tr('top_events'),
                (x) => x.events,
                (x) => x.eventsTotal,
                'events',
                this.tr('all_events'),
                this.tr('col_event'),
              )
            : nothing
        }
      </div>`;
  }
}

define('zw-overview', ZwOverview);
declare global {
  interface HTMLElementTagNameMap {
    'zw-overview': ZwOverview;
  }
}
