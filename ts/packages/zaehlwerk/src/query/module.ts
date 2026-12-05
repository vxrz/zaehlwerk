/**
 * The module of a route template (spec "Query layer and API", `module`):
 * its leading segments up to `depth`, stopping at a parameter (`:id`) or
 * a wildcard (`*`); `/` when no segment is taken.
 */
export function moduleOf(route: string, depth: number): string {
  const taken: string[] = [];
  for (const segment of route.split('/').slice(1)) {
    if (taken.length >= depth) break;
    if (segment === '' || segment.startsWith(':') || segment.startsWith('*'))
      break;
    taken.push(segment);
  }
  return `/${taken.join('/')}`;
}
