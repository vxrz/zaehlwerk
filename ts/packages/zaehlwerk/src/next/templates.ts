// Route templates for the Next.js App Router (spec "SDK integration"). Pure
// functions with no Node or React imports, so the client entry can bundle
// them: a file path under `app/` becomes a template (`templatesFromFile`),
// and a pathname is matched against a list of templates (`matchTemplate`).
// A template is never built from the URL.

/** The extensions Next accepts for a page file by default. */
export const PAGE_EXTENSIONS: readonly string[] = [
  'js',
  'jsx',
  'ts',
  'tsx',
  'mjs',
  'cjs',
  'md',
  'mdx',
];

const PARAM = /^[A-Za-z_][A-Za-z0-9_]*$/;
const GROUP = /^\([^()]+\)$/;
const INTERCEPT = /^\(\.{1,3}\)/;

/**
 * The templates of an App Router page file, `file` being its path relative
 * to `app/` with `/` or `\` separators, for example
 * `(shop)/products/[id]/page.tsx`. Empty when the file is not a page or the
 * route is not worth recording:
 *
 * - only `page.<ext>` files are pages (`route.ts`, `layout.tsx`, `page.test.ts` are not);
 * - `[id]` is `:id`; a name that is not a valid parameter name is skipped;
 * - `[...slug]` is `/prefix/*`, and nothing at the root, where it would say
 *   nothing about the page;
 * - `[[...slug]]` is `/prefix` and `/prefix/*` (`/` at the root, which the
 *   optional catch-all also answers);
 * - route groups `(group)` and parallel-route slots `@slot` are not part of
 *   the URL and are dropped;
 * - intercepting routes `(.)x`, `(..)x`, `(...)x` and `(..)(..)x` are skipped:
 *   they show a route that has its own page file elsewhere, and that file
 *   gives the template;
 * - private folders `_x` are not routes and are skipped;
 * - a static segment with `:` or `*` in it is skipped, as it would read as a
 *   parameter or a catch-all.
 */
export function templatesFromFile(
  file: string,
  extensions: readonly string[] = PAGE_EXTENSIONS,
): string[] {
  const parts = file.split(/[\\/]/).filter((p) => p !== '' && p !== '.');
  const name = parts.pop() ?? '';
  const dot = name.indexOf('.');
  if (dot < 0 || name.slice(0, dot) !== 'page') return [];
  if (!extensions.includes(name.slice(dot + 1))) return [];

  const segments: string[] = [];
  let catchAll: 'required' | 'optional' | undefined;
  for (const part of parts) {
    if (catchAll !== undefined) return []; // a catch-all must be last
    if (part.startsWith('_')) return [];
    if (INTERCEPT.test(part)) return [];
    if (part.startsWith('@') || GROUP.test(part)) continue;
    const optional = /^\[\[\.\.\.([^\]]+)\]\]$/.exec(part);
    const required = /^\[\.\.\.([^\]]+)\]$/.exec(part);
    const dynamic = /^\[([^\]]+)\]$/.exec(part);
    const param = (optional ?? required ?? dynamic)?.[1];
    if (param !== undefined) {
      if (!PARAM.test(param)) return [];
      if (optional !== null) catchAll = 'optional';
      else if (required !== null) catchAll = 'required';
      else segments.push(`:${param}`);
      continue;
    }
    if (/[[\]:*]/.test(part)) return [];
    segments.push(part);
  }

  const prefix = segments.length === 0 ? '' : `/${segments.join('/')}`;
  if (catchAll === undefined) return [prefix === '' ? '/' : prefix];
  const rest = prefix === '' ? [] : [`${prefix}/*`];
  return catchAll === 'optional'
    ? [prefix === '' ? '/' : prefix, ...rest]
    : rest;
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Per segment: 0 static, 1 dynamic, 2 catch-all; `null` when no match. */
function rank(template: string, path: readonly string[]): number[] | null {
  const parts = template === '/' ? [] : template.slice(1).split('/');
  const ranks: number[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i] as string;
    if (part === '*') {
      if (i !== parts.length - 1 || path.length <= i) return null;
      ranks.push(2);
      return ranks;
    }
    const segment = path[i];
    if (segment === undefined) return null;
    if (part.startsWith(':')) ranks.push(1);
    else if (part === segment || part === decode(segment)) ranks.push(0);
    else return null;
  }
  return path.length === parts.length ? ranks : null;
}

/**
 * The template for a concrete pathname, or `null` when none matches. As in
 * Next, a static segment wins over a dynamic one and a dynamic one over a
 * catch-all, compared from the first segment on. `pathname` is the path
 * `usePathname()` returns (without Next's own `basePath`); a query or
 * fragment, if present, is ignored. Nothing but a template of `manifest` is
 * ever returned.
 */
export function matchTemplate(
  manifest: readonly string[],
  pathname: string,
): string | null {
  const path = (pathname.split(/[?#]/)[0] ?? '')
    .split('/')
    .filter((s) => s !== '');
  let best: { template: string; ranks: number[] } | null = null;
  for (const template of manifest) {
    if (typeof template !== 'string' || !template.startsWith('/')) continue;
    const ranks = rank(template, path);
    if (ranks === null) continue;
    if (best === null || before(ranks, best.ranks)) best = { template, ranks };
  }
  return best?.template ?? null;
}

function before(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i] !== b[i]) return (a[i] as number) < (b[i] as number);
  }
  return a.length < b.length;
}
