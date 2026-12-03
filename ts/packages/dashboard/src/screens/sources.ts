import { html, type TemplateResult } from 'lit';
import type { ApiClient } from '../api/client.js';
import type { DayRange } from '../period.js';
import type { CardState } from '../ui/card.js';
import {
  Screen53,
  VIEWS,
  breakdownOf,
  breakdownState,
  type Breakdown,
} from './common53.js';

/** The `referrer_host` value for no referrer: direct visits and unknown ones. */
export const DIRECT = '';

/**
 * Sources: the referrer hosts as a ranked bar table, with "Direct or
 * unknown" (the value `''`) as a row of its own. Two questions, both for
 * views only (`kind` = `view`): the breakdown by `referrer_host`, and the
 * total without a dimension.
 */
export class ZwSourcesScreen extends Screen53<Breakdown> {
  protected heading() {
    return this.tr('sources');
  }

  protected async fetchData(
    client: ApiClient,
    _meta: unknown,
    range: DayRange,
  ) {
    const period = { from: range.from, to: range.to };
    const [answer, total] = await client.statsAll([
      {
        metrics: ['events'],
        dimensions: ['referrer_host'],
        filters: VIEWS,
        period,
      },
      { metrics: ['events'], filters: VIEWS, period },
    ]);
    if (answer === undefined || total === undefined)
      throw new Error('no answer');
    return breakdownOf(answer, total, 'referrer_host', ['events'], (v) =>
      v === DIRECT ? this.tr('direct_or_unknown') : v,
    );
  }

  protected override cardState(data: Breakdown): CardState {
    return breakdownState(data, 'events');
  }

  protected renderData(data: Breakdown): TemplateResult {
    return html`<zw-bar-table
      .locale=${this.locale}
      .k=${this.k}
      .caption=${this.tr('sources')}
      .labelHeading=${this.tr('source_col')}
      .columns=${[{ key: 'events', label: this.tr('views') }]}
      .rows=${data.rows}
      .total=${data.total}
    ></zw-bar-table>`;
  }
}

if (
  typeof customElements !== 'undefined' &&
  !customElements.get('zw-sources-screen')
)
  customElements.define('zw-sources-screen', ZwSourcesScreen);
