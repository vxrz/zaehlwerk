import {
  css,
  html,
  nothing,
  type PropertyValues,
  type TemplateResult,
} from 'lit';
import type { ApiClient } from '../api/client.js';
import { ApiError } from '../api/errors.js';
import { leavesOut, type Meta, type StatsAnswer } from '../api/types.js';
import { formatPercent } from '../i18n.js';
import type { DayRange } from '../period.js';
import { baseStyles, visible, type Num } from '../ui/base.js';
import type { BarRow } from '../ui/bar-table.js';
import { Screen53, numOf } from './common53.js';
import { dayList } from './shared.js';

/** One step of a funnel as the API answered it. */
interface Step {
  step: string;
  people: Num;
  /** `undefined`: the answer has no share for this step. */
  share: Num | undefined;
}

type FunnelResult =
  | { id: string; refused: false; steps: Step[]; hide: boolean }
  | { id: string; refused: true; code: string; detail: string };

export interface GoalsData {
  /** The measure the columns hold: `visitors` for one day, else `visitor_days`. */
  metric: 'visitors' | 'visitor_days';
  goals: BarRow[];
  /** The goal answer leaves out rows below k. */
  goalsHide: boolean;
  funnels: FunnelResult[];
}

/** The configured funnel ids the host named in the `funnels` attribute. */
export const funnelIds = (attribute: string): string[] => [
  ...new Set(attribute.split(/\s+/).filter((id) => id !== '')),
];

/**
 * Goals and funnels (decision 0015). Each goal is one row of the goal
 * question, as the API answers it; each funnel the host names in the
 * `funnels` attribute is its own question. Only what the API answers is shown:
 * a step that is hidden has no number, and its share is hidden with it.
 * Nothing is added up or divided here, and a goal is never compared with
 * another number on screen.
 *
 * The API does not list the configured funnels, so the host names them. A
 * funnel the API refuses (a profile that does not allow funnels, or an id
 * that is not configured) is explained where its chart would be.
 */
export class ZwGoalsScreen extends Screen53<GoalsData> {
  static override properties = {
    ...Screen53.properties,
    funnels: { type: String },
  };
  /** Space-separated ids of the configured funnels to show. */
  declare funnels: string;

  static override styles = [
    baseStyles,
    css`
      p {
        margin: 0 0 8px;
      }
      h4 {
        margin: 20px 0 4px;
        font-size: 1rem;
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
      .refused {
        border: 1px solid var(--zw-border);
        border-radius: var(--zw-radius);
        padding: 8px 12px;
      }
      .refused p:last-child {
        margin-bottom: 0;
      }
      @media (forced-colors: active) {
        .bar {
          fill: Highlight;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.funnels = '';
  }

  protected heading() {
    return this.tr('goals');
  }

  protected override leftOut(data: GoalsData): boolean | undefined {
    return (
      data.goalsHide ||
      data.funnels.some((f) => !f.refused && f.hide) ||
      undefined
    );
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    super.willUpdate(changed);
    // The base class asks again for a new client, meta, range or filters;
    // a changed list of funnels needs its own questions.
    if (
      changed.has('funnels') &&
      changed.get('funnels') !== undefined &&
      !changed.has('client') &&
      !changed.has('meta') &&
      !changed.has('range') &&
      !changed.has('filters')
    )
      this.reload();
  }

  protected async fetchData(
    client: ApiClient,
    meta: Meta,
    range: DayRange,
  ): Promise<GoalsData> {
    const metric = dayList(range).length === 1 ? 'visitors' : 'visitor_days';
    const period = { from: range.from, to: range.to };
    const ask = async (id: string): Promise<FunnelResult> => {
      try {
        const answer = await client.stats({
          metrics: [metric, 'conversion'],
          funnel: id,
          period,
        });
        return {
          id,
          refused: false,
          steps: stepsOf(answer, metric),
          hide: leavesOut(answer),
        };
      } catch (e) {
        // A refusal is an answer to show; any other failure is the card's.
        if (e instanceof ApiError && e.state === 'refused')
          return { id, refused: true, code: e.code, detail: e.message };
        throw e;
      }
    };
    const goalAnswer = meta.dimensions.includes('goal')
      ? client.stats({ metrics: [metric], dimensions: ['goal'], period })
      : Promise.resolve(undefined);
    const [goals, ...funnels] = await Promise.all([
      goalAnswer,
      ...funnelIds(this.funnels).map(ask),
    ]);
    return {
      metric,
      goals:
        goals === undefined
          ? []
          : goals.rows.map((r): BarRow => {
              const id = String(r['goal'] ?? '');
              return {
                key: id,
                label: id,
                values: { [metric]: numOf(goals, { goal: id }, r[metric]) },
              };
            }),
      goalsHide: goals !== undefined && leavesOut(goals),
      funnels,
    };
  }

  /**
   * The bar of a share: drawn only from the API's `conversion`, never from
   * the people counts, and not at all where the API gives no share.
   */
  #bar(share: number) {
    return html`<svg class="bar" height="12" aria-hidden="true">
      <svg
        width="${String(Math.min(100, Math.max(0, share * 100)))}%"
        height="12"
      >
        <rect width="100%" height="12" rx="4" />
        <rect width="4" height="12" />
      </svg>
    </svg>`;
  }

  /** The share cell: a percentage, or a dash that says why there is none. */
  #share(step: Step) {
    const s = step.share;
    if (s !== undefined && visible(s))
      return html`<div class="cell">
        <span class="track">${this.#bar(s.value)}</span>
        <span
          ><span class="num">${formatPercent(this.locale, s.value)}</span
          >${this.partialMark(s)}</span
        >
      </div>`;
    // Hidden with its step, left out, or the API gave none: never a number.
    const why =
      s?.hidden === true
        ? this.tr(s.reason === 'missing' ? 'missing_long' : 'complementary', {
            k: this.k,
          })
        : this.tr('funnel_no_share');
    return html`<span class="hidden-num" aria-hidden="true">–</span
      ><span class="vh">${why}</span>`;
  }

  #funnel(f: FunnelResult, metric: GoalsData['metric']) {
    const title = this.tr('funnel_heading', { id: f.id });
    if (f.refused)
      return html`<h4>${title}</h4>
        <div class="refused">
          ${
            f.code === 'not_allowed_by_profile'
              ? html`<p>
                    ${this.tr('funnel_refused', {
                      id: f.id,
                      profile: this.meta?.profile ?? '',
                    })}
                  </p>
                  <p>${this.tr('funnel_refused_why')}</p>`
              : html`<p>${this.tr('funnel_unavailable', { id: f.id })}</p>
                  <p>${this.tr('funnel_unavailable_why')}</p>`
          }
          <p class="muted">${this.tr('funnel_answer', { detail: f.detail })}</p>
        </div>`;
    if (f.steps.length === 0)
      return html`<h4>${title}</h4>
        <p>
          ${this.tr(f.hide ? 'funnel_none_hide' : 'funnel_none', { k: this.k })}
        </p>`;
    return html`<h4>${title}</h4>
      <table>
        <caption class="vh">
          ${this.tr('funnel_caption', { id: f.id })}
        </caption>
        <thead>
          <tr>
            <th scope="col">${this.tr('step_col')}</th>
            <th scope="col" class="n">
              ${this.tr(metric === 'visitors' ? 'visitors' : 'visitor_days')}
            </th>
            <th scope="col" class="n">${this.tr('share_col')}</th>
          </tr>
        </thead>
        <tbody>
          ${f.steps.map(
            (s) =>
              html`<tr>
                <th scope="row">${s.step}</th>
                <td class="n">
                  <div class="cell">
                    ${
                      s.people.hidden
                        ? html`<span
                            class="stub hatch"
                            aria-hidden="true"
                          ></span>`
                        : nothing
                    }
                    <span>${this.renderNum(s.people)}</span>
                  </div>
                </td>
                <td class="n">${this.#share(s)}</td>
              </tr>`,
          )}
        </tbody>
      </table>`;
  }

  protected renderData(data: GoalsData): TemplateResult {
    const hide = data.goalsHide;
    const goals =
      data.goals.length === 0
        ? html`<p>
            ${this.tr(hide ? 'goals_none_hide' : 'goals_none', { k: this.k })}
          </p>`
        : html`<p class="muted">${this.tr('goals_help')}</p>
            <zw-bar-table
              .locale=${this.locale}
              .k=${this.k}
              .caption=${this.tr('goals')}
              .labelHeading=${this.tr('goal_col')}
              .columns=${[
                {
                  key: data.metric,
                  label: this.tr(
                    data.metric === 'visitors' ? 'visitors' : 'visitor_days',
                  ),
                },
              ]}
              .rows=${data.goals}
              .leftOut=${hide}
            ></zw-bar-table>`;
    return html`${goals}
    ${
      data.funnels.length === 0
        ? nothing
        : html`<p class="muted">${this.tr('funnel_help', { k: this.k })}</p>
            ${data.funnels.map((f) => this.#funnel(f, data.metric))}`
    }`;
  }
}

/** The steps of a funnel answer, in the order the API gave them. */
function stepsOf(answer: StatsAnswer, metric: string): Step[] {
  return answer.rows.map((r) => {
    const step = String(r['step'] ?? '');
    const cell = { step };
    const people = numOf(answer, cell, r[metric]);
    const conversion = r['conversion'];
    // A share the answer withholds for a shown step has no reason to name.
    const share =
      typeof conversion !== 'number' && !people.hidden
        ? undefined
        : numOf(answer, cell, conversion);
    return { step, people, share };
  });
}

if (
  typeof customElements !== 'undefined' &&
  !customElements.get('zw-goals-screen')
)
  customElements.define('zw-goals-screen', ZwGoalsScreen);
