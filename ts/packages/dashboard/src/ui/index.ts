import { ZwBarTable } from './bar-table.js';
import { ZwCard } from './card.js';
import { ZwLineChart } from './line-chart.js';
import { ZwSegmentedBar } from './segmented-bar.js';
import { ZwSparkline } from './sparkline.js';
import { ZwStatTile } from './stat-tile.js';

const ELEMENTS = {
  'zw-card': ZwCard,
  'zw-stat-tile': ZwStatTile,
  'zw-bar-table': ZwBarTable,
  'zw-segmented-bar': ZwSegmentedBar,
  'zw-line-chart': ZwLineChart,
  'zw-sparkline': ZwSparkline,
} as const;

/** Registers the primitives once; safe to call again. */
export function defineUi(): void {
  for (const [name, ctor] of Object.entries(ELEMENTS))
    if (!customElements.get(name)) customElements.define(name, ctor);
}

export {
  ZwBarTable,
  ZwCard,
  ZwLineChart,
  ZwSegmentedBar,
  ZwSparkline,
  ZwStatTile,
};
export type { ChartNote, ChartPoint } from './line-chart.js';
export type { BarColumn, BarRow, BarText } from './bar-table.js';
export type { CardState } from './card.js';
export type { Segment } from './segmented-bar.js';
export { visible, type Num } from './base.js';
