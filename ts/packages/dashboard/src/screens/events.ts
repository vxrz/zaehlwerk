import { html, nothing } from 'lit';
import type { StatsAnswer } from '../api/types.js';
import { fitsMembers } from '../api/members.js';
import type { BarColumn, BarRow } from '../ui/bar-table.js';
import { MISSING, type Num } from '../ui/base.js';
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

interface Trend {
  current: ChartPoint[];
  previous: ChartPoint[] | undefined;
  shape: 'empty' | 'all-hidden' | 'data';
}

interface Props {
  /** One breakdown for each allow-listed prop the event has. */
  props: { prop: string; rows: BarRow[] }[];
  total: Num;
  /** Some prop was not asked: too many filters for its question. */
  skipped: boolean;
}

const COLUMNS = (tr: (k: 'events' | 'visitor_days') => string): BarColumn[] => [
  { key: 'events', label: tr('events') },
  { key: 'visitor_days', label: tr('visitor_days') },
];

/**
 * Events: the list (`kind` = `event`, by name) and the event detail, which
 * is the filter `name` = the event, with a breakdown by each allow-listed
 * prop. The props come from meta, which lists only allow-listed ones.
 */
export class ZwEvents extends ScreenElement {
  static override properties = {
    ...ScreenElement.properties,
    search: { state: true },
  };
  declare search: string;
  protected override readonly detailFilter = 'name';

  constructor() {
    super();
    this.search = '';
  }

  readonly list = this.resource<List>(() => this.#listPlan());
  readonly trend = this.resource<Trend>(() => this.#trendPlan());
  readonly marks = this.notes();
  readonly props = this.resource<Props>(() => this.#propsPlan());

  get #c(): ScreenContext {
    return this.ctx as ScreenContext;
  }

  get #name(): string | undefined {
    return this.ctx?.view.filters['name'];
  }

  /** Events have no route; with a route filter there is nothing to ask. */
  get #filters(): Record<string, string> | undefined {
    return kindFilters(this.#c.view.filters, 'event');
  }

  protected override mainQuestions() {
    return [
      ...(this.#listPlan()?.questions ?? []),
      ...(this.#trendPlan()?.questions ?? []),
      // The total of the props card is a main question of the detail.
      ...(this.#propsPlan()?.questions.slice(0, 1) ?? []),
    ];
  }

  #listPlan(): Plan<List> | undefined {
    const filters = this.#filters;
    if (this.#name !== undefined || filters === undefined) return undefined;
    const c = this.#c;
    const period = periodOfView(c);
    const before = comparisonOf(c);
    const unset = this.tr('value_unset');
    return {
      questions: [
        question(['events', 'visitor_days'], period, {
          dimensions: ['name'],
          filters,
        }),
        question(['events', 'visitor_days'], period, { filters }),
        ...(before === undefined
          ? []
          : [question(['events'], before, { dimensions: ['name'], filters })]),
      ],
      build: ([now, total, prev]: StatsAnswer[]) => {
        const rows = new Cells(now as StatsAnswer, ['name']).rows(
          'name',
          ['events', 'visitor_days'],
          unset,
        );
        const before =
          prev === undefined ? undefined : new Cells(prev, ['name']);
        const previous = before?.answer.rows.reduce(
          (m, r) => m.set(String(r['name'] ?? ''), before.num(r, 'events')),
          new Map<string, Num>(),
        );
        for (const r of rows) {
          r.open = true;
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

  #trendPlan(): Plan<Trend> | undefined {
    const filters = this.#filters;
    if (this.#name === undefined || filters === undefined) return undefined;
    const c = this.#c;
    const period = periodOfView(c);
    const before = comparisonOf(c);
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

  /** The prop dimensions meta lists, minus any the person already filtered. */
  get #propDimensions(): string[] {
    const filters = this.#c.view.filters;
    return this.#c.meta.dimensions.filter(
      (d) => d.startsWith('prop.') && !(d in filters),
    );
  }

  #propsPlan(): Plan<Props> | undefined {
    const filters = this.#filters;
    if (this.#name === undefined || filters === undefined) return undefined;
    const period = periodOfView(this.#c);
    const all = this.#propDimensions;
    const by = (d: string) =>
      question(['events', 'visitor_days'], period, {
        dimensions: [d],
        filters,
      });
    // Optional cards: a prop that does not fit the filters is a note, not an error.
    const dims = all.filter((d) => fitsMembers(by(d)));
    const unset = this.tr('value_unset');
    return {
      questions: [
        question(['events', 'visitor_days'], period, { filters }),
        ...dims.map(by),
      ],
      build: ([total, ...answers]) => ({
        skipped: dims.length < all.length,
        total: new Cells(total as StatsAnswer).total('events'),
        props: dims
          .map((d, i) => ({
            prop: d.slice('prop.'.length),
            rows: new Cells(answers[i] as StatsAnswer, [d]).rows(
              d,
              ['events', 'visitor_days'],
              unset,
            ),
          }))
          // An event without the prop has one row, with no value: nothing to break down.
          .filter((p) => p.rows.some((r) => r.key !== '')),
      }),
    };
  }

  #renderList() {
    if (this.#filters === undefined)
      return html`<zw-card
        heading=${this.tr('list_events')}
        .locale=${this.loc}
        .k=${this.k}
        ><p>${this.tr('events_no_route')}</p></zw-card
      >`;
    const columns = [
      ...COLUMNS((k) => this.tr(k)),
      ...(comparisonOf(this.#c) === undefined
        ? []
        : [{ key: 'change', label: this.tr('change'), text: true }]),
    ];
    const needle = this.search.trim().toLowerCase();
    return html`<div class="toolbar">
        <label class="search"
          >${this.tr('search_events')}
          <input
            type="search"
            .value=${this.search}
            @input=${(e: Event) => {
              this.search = (e.target as HTMLInputElement).value;
            }}
          />
        </label>
      </div>
      ${this.card(
        this.tr('list_events'),
        this.list,
        (d) => {
          const rows =
            needle === ''
              ? d.rows
              : d.rows.filter((r) => r.label.toLowerCase().includes(needle));
          return html`<zw-bar-table
              .locale=${this.loc}
              .k=${this.k}
              caption=${this.tr('events')}
              label-heading=${this.tr('col_event')}
              .columns=${columns}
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
      )}`;
  }

  #renderDetail(name: string) {
    const label = this.tr('event_per_day');
    return html`<div class="toolbar">
        <button
          type="button"
          @click=${() => {
            this.closeDetail();
          }}
        >
          ← ${this.tr('all_events')}
        </button>
        <h3 tabindex="-1">${name}</h3>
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
              unit=${this.tr('unit_events')}
              .series=${d.current}
              .comparison=${d.previous}
              .annotations=${this.marks.list}
            ></zw-line-chart>`,
          (d) => d.shape,
        )}
        ${this.#renderProps()}
      </div>`;
  }

  #renderProps() {
    const s = this.props.state;
    if (s.status === 'ready') {
      const cards = s.data.props.map((p) => {
        const heading = this.tr('by_prop', { prop: p.prop });
        return html`<zw-card
          heading=${heading}
          .locale=${this.loc}
          .k=${this.k}
          .state=${s.busy ? 'refetching' : 'ready'}
          .leftOut=${s.hide}
          ><zw-bar-table
            .locale=${this.loc}
            .k=${this.k}
            caption=${heading}
            label-heading=${p.prop}
            .columns=${COLUMNS((k) => this.tr(k))}
            .rows=${p.rows}
            .total=${s.data.total}
            .leftOut=${s.hide}
          ></zw-bar-table
          >${this.explainLink(p.rows)}</zw-card
        >`;
      });
      return s.data.skipped
        ? [
            ...cards,
            html`<zw-card
              part="card"
              heading=${this.tr('by_prop', { prop: '…' })}
              .locale=${this.loc}
              .k=${this.k}
              ><p class="muted">${this.tr('too_many_filters')}</p></zw-card
            >`,
          ]
        : cards;
    }
    if (this.#propDimensions.length === 0) return nothing;
    return this.card(
      this.tr('by_prop', { prop: '…' }),
      this.props,
      () => nothing,
    );
  }

  protected override render() {
    if (this.ctx === undefined) return nothing;
    const name = this.#name;
    return name === undefined || this.#filters === undefined
      ? this.#renderList()
      : this.#renderDetail(name);
  }
}

define('zw-events', ZwEvents);
declare global {
  interface HTMLElementTagNameMap {
    'zw-events': ZwEvents;
  }
}
