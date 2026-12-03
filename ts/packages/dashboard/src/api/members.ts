import type { StatsQuestion } from './types.js';

/** The most dimensions (grouped and filtered together) a question may use. */
export const MAX_GROUPED = 4;

/**
 * How many grouped members a question has, counted like the core's planner
 * (`plan.ts`): the union of its dimensions and filtered dimensions, where
 * `route` stands for `kind` and `name`. The core refuses more than
 * `MAX_GROUPED`, so a screen does not send such a question.
 */
export function memberCount(
  q: Pick<StatsQuestion, 'dimensions' | 'filters'>,
): number {
  const members = new Set<string>();
  const add = (dim: string) => {
    if (dim === 'route') {
      members.add('kind');
      members.add('name');
    } else members.add(dim);
  };
  for (const d of q.dimensions ?? []) add(d);
  for (const d of Object.keys(q.filters ?? {})) add(d);
  return members.size;
}
