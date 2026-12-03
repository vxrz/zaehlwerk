import type { StatsQuestion } from './types.js';

/**
 * The most day-cell members one question may group by: its dimensions plus
 * every filtered dimension, where `route` stands for `kind` and `name`.
 * Spec "Query layer and API", "Day-cells" (at most four); meta does not
 * list it. Copied from `MAX_GROUPED` in
 * `ts/packages/zaehlwerk/src/query/plan.ts`: keep the two in step.
 */
export const MAX_MEMBERS = 4;

const membersOf = (dim: string): string[] =>
  dim === 'route' ? ['kind', 'name'] : [dim];

/** The members a question groups by, counted the way the core does. */
export function memberCount(
  q: Pick<StatsQuestion, 'dimensions' | 'filters'>,
): number {
  const members = new Set<string>();
  for (const d of q.dimensions ?? [])
    for (const m of membersOf(d)) members.add(m);
  for (const d of Object.keys(q.filters ?? {}))
    for (const m of membersOf(d)) members.add(m);
  return members.size;
}

/** Whether the core would accept the question's grouping. */
export const fitsMembers = (
  q: Pick<StatsQuestion, 'dimensions' | 'filters'>,
): boolean => memberCount(q) <= MAX_MEMBERS;

/**
 * How many members more a screen's main questions allow: the limit less the
 * widest of them. Zero or less means no filter can be added.
 */
export const roomFor = (
  questions: Pick<StatsQuestion, 'dimensions' | 'filters'>[],
): number => MAX_MEMBERS - Math.max(0, ...questions.map(memberCount));
