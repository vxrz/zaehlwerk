import { html, type TemplateResult } from 'lit';
import type { ApiClient } from '../api/client.js';
import type { Meta } from '../api/types.js';
import type { DayRange } from '../period.js';
import type { CardState } from '../ui/card.js';
import {
  Screen53,
  askBreakdown,
  tooManyNote,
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

  override exportQuestions() {
    return this.meta?.dimensions.includes('country') === true
      ? this.breakdownExport('country', ['events'])
      : [];
  }

  protected fetchData(client: ApiClient, meta: Meta, range: DayRange) {
    if (!meta.dimensions.includes('country'))
      return Promise.resolve({ rows: [], total: undefined });
    return askBreakdown(
      client,
      'country',
      ['events'],
      this.filters,
      range,
      (v) => (v === '' ? this.tr('unknown') : regionName(this.locale, v)),
    );
  }

  protected override leftOut(data: Breakdown): boolean | undefined {
    return data.hide;
  }

  protected override cardState(data: Breakdown): CardState {
    return breakdownState(data, 'events');
  }

  protected renderData(data: Breakdown): TemplateResult {
    if (data.tooMany === true) return tooManyNote(this.locale);
    return html`<zw-bar-table
      .locale=${this.locale}
      .k=${this.k}
      .caption=${this.tr('countries')}
      .labelHeading=${this.tr('country_col')}
      .columns=${[{ key: 'events', label: this.tr('views') }]}
      .rows=${data.rows}
      .total=${data.total}
      .leftOut=${data.hide === true}
    ></zw-bar-table>`;
  }
}

if (
  typeof customElements !== 'undefined' &&
  !customElements.get('zw-countries-screen')
)
  customElements.define('zw-countries-screen', ZwCountriesScreen);
