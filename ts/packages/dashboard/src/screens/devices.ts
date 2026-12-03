import { css, html, nothing, type TemplateResult } from 'lit';
import type { ApiClient } from '../api/client.js';
import type { DayRange } from '../period.js';
import { baseStyles, type Num } from '../ui/base.js';
import type { CardState } from '../ui/card.js';
import type { Segment } from '../ui/segmented-bar.js';
import {
  Screen53,
  breakdownOf,
  breakdownState,
  type Breakdown,
} from './common53.js';
import type { Key53 } from './texts53.js';

const KNOWN: Record<string, Key53> = {
  desktop: 'device_desktop',
  mobile: 'device_mobile',
  tablet: 'device_tablet',
};
const ORDER = ['desktop', 'mobile', 'tablet'];

/**
 * Devices: one segmented bar (not drawn when any device is hidden, because
 * the shares would not add up) and a table of events and visitor-days.
 * No share is computed here; the bar scales its own widths. Two questions:
 * the breakdown by `device` with both metrics, and the total.
 */
export class ZwDevicesScreen extends Screen53<Breakdown> {
  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
      }
      zw-segmented-bar {
        margin-bottom: 16px;
      }
      .note {
        margin: 8px 0 0;
        font-size: 0.8125rem;
        color: var(--zw-text-muted);
      }
    `,
  ];

  protected heading() {
    return this.tr('devices');
  }

  #label(value: string): string {
    if (value === '') return this.t('unknown');
    const key = KNOWN[value];
    return key === undefined ? value : this.t(key);
  }

  protected async fetchData(
    client: ApiClient,
    _meta: unknown,
    range: DayRange,
  ) {
    const period = { from: range.from, to: range.to };
    const metrics = ['events', 'visitor_days'] as ('events' | 'visitor_days')[];
    const [answer, total] = await client.statsAll([
      { metrics, dimensions: ['device'], period },
      { metrics, period },
    ]);
    if (answer === undefined || total === undefined)
      throw new Error('no answer');
    return breakdownOf(answer, total, 'device', metrics, (v) => this.#label(v));
  }

  protected override cardState(data: Breakdown): CardState {
    return breakdownState(data, 'events');
  }

  /** Desktop, mobile and tablet, in that order, from the table's own rows. */
  #segments(data: Breakdown): Segment[] {
    const known = data.rows.filter((r) => ORDER.includes(r.key));
    known.sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key));
    return known.flatMap((r) => {
      const value: Num | undefined = r.values['events'];
      return value === undefined ? [] : [{ label: r.label, value }];
    });
  }

  protected renderData(data: Breakdown): TemplateResult {
    // A row that is none of the three (for example no device at all) is part
    // of the whole, so a bar of the three would claim shares that are not.
    const wholeIsThree = data.rows.every((r) => ORDER.includes(r.key));
    return html`${
        wholeIsThree
          ? html`<zw-segmented-bar
              .locale=${this.locale}
              .k=${this.k}
              .segments=${this.#segments(data)}
            ></zw-segmented-bar>`
          : nothing
      }
      <zw-bar-table
        .locale=${this.locale}
        .k=${this.k}
        .caption=${this.tr('devices')}
        .labelHeading=${this.t('device_col')}
        .columns=${[
          { key: 'events', label: this.tr('events') },
          { key: 'visitor_days', label: this.tr('visitor_days') },
        ]}
        .rows=${data.rows}
        .total=${data.total}
      ></zw-bar-table>
      <p class="note">${this.t('devices_note')}</p>`;
  }
}

if (
  typeof customElements !== 'undefined' &&
  !customElements.get('zw-devices-screen')
)
  customElements.define('zw-devices-screen', ZwDevicesScreen);
