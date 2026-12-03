import { html, type TemplateResult } from 'lit';
import type { ApiClient } from '../api/client.js';
import type { Meta } from '../api/types.js';
import type { DayRange } from '../period.js';
import type { CardState } from '../ui/card.js';
import {
  Screen53,
  VIEWS,
  breakdownOf,
  breakdownState,
  regionName,
  type Breakdown,
} from './common53.js';

/**
 * Countries: a ranked bar table, no map. Shown only where meta lists the
 * `country` dimension (the section list guards that; a profile that does
 * not allow it answers `not_allowed_by_profile`, which the card shows).
 */
export class ZwCountriesScreen extends Screen53<Breakdown> {
  protected heading() {
    return this.tr('countries');
  }

  protected async fetchData(client: ApiClient, meta: Meta, range: DayRange) {
    if (!meta.dimensions.includes('country'))
      return { rows: [], total: undefined };
    const period = { from: range.from, to: range.to };
    const [answer, total] = await client.statsAll([
      {
        metrics: ['events'],
        dimensions: ['country'],
        filters: VIEWS,
        period,
      },
      { metrics: ['events'], filters: VIEWS, period },
    ]);
    if (answer === undefined || total === undefined)
      throw new Error('no answer');
    return breakdownOf(answer, total, 'country', ['events'], (v) =>
      v === '' ? this.tr('unknown') : regionName(this.locale, v),
    );
  }

  protected override cardState(data: Breakdown): CardState {
    return breakdownState(data, 'events');
  }

  protected renderData(data: Breakdown): TemplateResult {
    return html`<zw-bar-table
      .locale=${this.locale}
      .k=${this.k}
      .caption=${this.tr('countries')}
      .labelHeading=${this.tr('country_col')}
      .columns=${[{ key: 'events', label: this.tr('views') }]}
      .rows=${data.rows}
      .total=${data.total}
    ></zw-bar-table>`;
  }
}

if (
  typeof customElements !== 'undefined' &&
  !customElements.get('zw-countries-screen')
)
  customElements.define('zw-countries-screen', ZwCountriesScreen);
