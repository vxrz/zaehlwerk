import { ZwBarTable } from './bar-table.js';
import { ZwCard } from './card.js';
import { ZwSegmentedBar } from './segmented-bar.js';
import { ZwStatTile } from './stat-tile.js';

const ELEMENTS = {
  'zw-card': ZwCard,
  'zw-stat-tile': ZwStatTile,
  'zw-bar-table': ZwBarTable,
  'zw-segmented-bar': ZwSegmentedBar,
} as const;

/** Registers the primitives once; safe to call again. */
export function defineUi(): void {
  for (const [name, ctor] of Object.entries(ELEMENTS))
    if (!customElements.get(name)) customElements.define(name, ctor);
}

export { ZwBarTable, ZwCard, ZwSegmentedBar, ZwStatTile };
export type { BarColumn, BarRow } from './bar-table.js';
export type { CardState } from './card.js';
export type { Segment } from './segmented-bar.js';
export { visible, type Num } from './base.js';
