// Route ids written with brackets, as SvelteKit (`/blog/[slug]`) and Astro
// (`/blog/[slug]`, `/docs/[...path]`) report the matched route. Pure and
// shared by both adapters; a template is never built from the URL.

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const GROUP = /^\([^()]*\)$/;
// One whole-segment parameter: [id], [id=matcher], [[id]], [...rest],
// [[...rest]].
const PARAM = /^(\[\[?)(\.\.\.)?([^\]=[]+)(?:=[^\]]*)?(\]\]?)$/;

/**
 * The spec's template for a bracket route id, or null when the id is not
 * worth recording or cannot be written as a template:
 *
 * - `[id]`, `[id=matcher]` and `[[id]]` (optional) are `:id`;
 * - `[...rest]` and `[[...rest]]` are `*`, so `/docs/[...path]` is `/docs/*`
 *   (the core drops a template that is only a catch-all);
 * - route groups `(group)` are not part of the URL and are dropped;
 * - a segment that mixes text and a parameter (`post-[id]`, `[a]-[b]`) has no
 *   template in the spec's syntax, so the route is not recorded.
 */
export function bracketTemplate(id: string | null | undefined): string | null {
  if (typeof id !== 'string' || !id.startsWith('/')) return null;
  const out: string[] = [];
  for (const segment of id.split('/')) {
    if (segment === '' || GROUP.test(segment)) continue;
    if (!segment.includes('[') && !segment.includes(']')) {
      out.push(segment);
      continue;
    }
    const m = PARAM.exec(segment);
    const name = m?.[3];
    // The brackets must pair up: `[[id]` and `[id]]` are not parameters.
    if (m === null || name === undefined || !NAME.test(name)) return null;
    if (m[1]?.length !== m[4]?.length) return null;
    out.push(m[2] === undefined ? `:${name}` : '*');
  }
  const star = out.indexOf('*');
  if (star >= 0 && star !== out.length - 1) return null;
  return `/${out.join('/')}`;
}
