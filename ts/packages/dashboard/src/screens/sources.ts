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
  type Breakdown,
} from './common53.js';

/** The `referrer_host` value for no referrer: direct visits and unknown ones. */
export const DIRECT = '';

export interface SourcesData {
  hosts: Breakdown;
  /** By `utm_source`, where meta lists that dimension (decision 0014). */
  campaigns?: Breakdown;
}

/**
 * Sources: the referrer hosts as a ranked bar table, with "Direct or
 * unknown" (the value `''`) as a row of its own. Two questions, both for
 * views only (`kind` = `view`): the breakdown by `referrer_host`, and the
 * total without a dimension. Where the host records the UTM source, a
 * second table ranks the campaign sources the same way, with "No
 * campaign" for views without one.
 */
export class ZwSourcesScreen extends Screen53<SourcesData> {
  protected heading() {
    return this.tr('sources');
  }

  protected async fetchData(
    client: ApiClient,
    meta: Meta,
    range: DayRange,
  ): Promise<SourcesData> {
    const [hosts, campaigns] = await Promise.all([
      askBreakdown(
        client,
        'referrer_host',
        ['events'],
        this.filters,
        range,
        (v) => (v === DIRECT ? this.tr('direct_or_unknown') : v),
      ),
      meta.dimensions.includes('utm_source')
        ? askBreakdown(
            client,
            'utm_source',
            ['events'],
            this.filters,
            range,
            (v) => (v === '' ? this.tr('no_campaign') : v),
          )
        : undefined,
    ]);
    return campaigns === undefined ? { hosts } : { hosts, campaigns };
  }

  protected override leftOut(data: SourcesData): boolean | undefined {
    return data.hosts.hide === true || data.campaigns?.hide === true
      ? true
      : data.hosts.hide;
  }

  protected override cardState(data: SourcesData): CardState {
    const hosts = breakdownState(data.hosts, 'events');
    if (data.campaigns === undefined) return hosts;
    // Ready when either table has something to show.
    return breakdownState(data.campaigns, 'events') === 'ready'
      ? 'ready'
      : hosts;
  }

  protected renderData(data: SourcesData): TemplateResult {
    const c = data.campaigns;
    if (data.hosts.tooMany === true && (c === undefined || c.tooMany === true))
      return tooManyNote(this.locale);
    const table = (b: Breakdown, caption: string, heading: string) =>
      b.tooMany === true
        ? tooManyNote(this.locale)
        : html`<zw-bar-table
            .locale=${this.locale}
            .k=${this.k}
            .caption=${caption}
            .labelHeading=${heading}
            .columns=${[{ key: 'events', label: this.tr('views') }]}
            .rows=${b.rows}
            .total=${b.total}
            .leftOut=${b.hide === true}
          ></zw-bar-table>`;
    const hosts = table(data.hosts, this.tr('sources'), this.tr('source_col'));
    if (c === undefined) return hosts;
    const campaigns = table(
      c,
      this.tr('campaign_sources'),
      this.tr('campaign_col'),
    );
    // A table with nothing to show is left out while the other has rows.
    if (c.tooMany !== true && c.rows.length === 0) return hosts;
    if (data.hosts.tooMany !== true && data.hosts.rows.length === 0)
      return campaigns;
    return html`${hosts}${campaigns}`;
  }
}

if (
  typeof customElements !== 'undefined' &&
  !customElements.get('zw-sources-screen')
)
  customElements.define('zw-sources-screen', ZwSourcesScreen);
