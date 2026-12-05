/**
 * The module of a route template (spec "Query layer and API", `module`):
 * its leading segments up to `depth`, stopping at a parameter (`:id`) or
 * a wildcard (`*`); `/` when no segment is taken.
 */
export function moduleOf(route: string, depth: number): string {
  const taken: string[] = [];
  const path = route.startsWith('/') ? route.slice(1) : route;
  for (const segment of path.split('/')) {
    if (taken.length >= depth) break;
    if (segment === '' || segment.startsWith(':') || segment.startsWith('*'))
      break;
    taken.push(segment);
  }
  return `/${taken.join('/')}`;
}

/**
 * The grouping member that holds modules of this depth (`module.2`). The
 * depth is part of the member, so a question reads only module cells of
 * the depth it asks with (decision 0008).
 */
export function moduleMember(depth: number): `module.${number}` {
  return `module.${String(depth)}` as `module.${number}`;
}

export function isModuleMember(m: string): m is `module.${number}` {
  return /^module\.\d+$/.test(m);
}
