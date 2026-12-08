import { html, type TemplateResult } from 'lit';
import type { ApiClient } from '../api/client.js';
import type { DayRange } from '../period.js';
import type { CardState } from '../ui/card.js';
import {
  Screen53,
  askBreakdown,
  tooManyNote,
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

  override exportQuestions() {
    return this.breakdownExport('referrer_host', ['events']);
  }

  protected fetchData(client: ApiClient, _meta: unknown, range: DayRange) {
    return askBreakdown(
      client,
      'referrer_host',
      ['events'],
      this.filters,
      range,
      (v) => (v === DIRECT ? this.tr('direct_or_unknown') : v),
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
      .caption=${this.tr('sources')}
      .labelHeading=${this.tr('source_col')}
      .columns=${[{ key: 'events', label: this.tr('views') }]}
      .rows=${data.rows}
      .total=${data.total}
      .leftOut=${data.hide === true}
    ></zw-bar-table>`;
  }
}

if (
  typeof customElements !== 'undefined' &&
  !customElements.get('zw-sources-screen')
)
  customElements.define('zw-sources-screen', ZwSourcesScreen);
