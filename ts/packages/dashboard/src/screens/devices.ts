import { css, html, nothing, type TemplateResult } from 'lit';
import type { ApiClient } from '../api/client.js';
import type { Key } from '../i18n.js';
import type { DayRange } from '../period.js';
import { baseStyles, type Num } from '../ui/base.js';
import type { CardState } from '../ui/card.js';
import type { Segment } from '../ui/segmented-bar.js';
import {
  Screen53,
  askBreakdown,
  tooManyNote,
  breakdownState,
  type Breakdown,
} from './common53.js';

const KNOWN: Record<string, Key> = {
  desktop: 'device_desktop',
  mobile: 'device_mobile',
  tablet: 'device_tablet',
};
const ORDER = ['desktop', 'mobile', 'tablet'];

/**
 * Devices: one segmented bar (not drawn when any device is hidden or the
 * answer leaves out rows below k, because the shares would not add up) and
 * a table of views and visitor-days. No share is computed here; the bar
 * scales its own widths. Two questions: the breakdown by `device` with both
 * metrics, and the total.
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
    if (value === '') return this.tr('unknown');
    const key = KNOWN[value];
    return key === undefined ? value : this.tr(key);
  }

  override exportQuestions() {
    return this.breakdownExport('device', ['events', 'visitor_days']);
  }

  protected fetchData(client: ApiClient, _meta: unknown, range: DayRange) {
    return askBreakdown(
      client,
      'device',
      ['events', 'visitor_days'],
      this.filters,
      range,
      (v) => this.#label(v),
    );
  }

  protected override leftOut(data: Breakdown): boolean | undefined {
    return data.hide;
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
    if (data.tooMany === true) return tooManyNote(this.locale);
    // A row that is none of the three (for example no device at all) is part
    // of the whole, so a bar of the three would claim shares that are not.
    // Under `hide` a device or a group without a row may exist: the parts
    // cannot be told to add up to the whole, so no bar is drawn.
    const wholeIsThree =
      data.hide !== true && data.rows.every((r) => ORDER.includes(r.key));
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
        .labelHeading=${this.tr('device_col')}
        .columns=${[
          { key: 'events', label: this.tr('views') },
          { key: 'visitor_days', label: this.tr('visitor_days') },
        ]}
        .rows=${data.rows}
        .total=${data.total}
        .leftOut=${data.hide === true}
      ></zw-bar-table> `;
  }
}

if (
  typeof customElements !== 'undefined' &&
  !customElements.get('zw-devices-screen')
)
  customElements.define('zw-devices-screen', ZwDevicesScreen);
