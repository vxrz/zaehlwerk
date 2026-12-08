import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DashboardLocale, ResolvedConfig } from './config.js';

/**
 * The dashboard's own paths under `basePath` (spec "Dashboard"): the page,
 * the prebuilt bundle, the theme and the redirect to the page. Public static
 * files: the data stays behind the API's `authorize`.
 */
export type DashboardFile = 'page' | 'script' | 'theme' | 'redirect';

interface Asset {
  body: string;
  type: string;
  etag: string;
}

/** `<package>/dashboard/`, copied from `ts/packages/dashboard` at build time. */
const BUNDLE = new URL(
  '../../dashboard/zaehlwerk-dashboard.js',
  import.meta.url,
);

const bundles = new Map<string, Asset>();

/**
 * The bundle, read once per process (on the first request for it), or
 * `undefined` when the package was not built (a source checkout).
 */
function script(file: URL): Asset | undefined {
  let found = bundles.get(file.href);
  if (found === undefined) {
    let body: string;
    try {
      body = readFileSync(file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
    found = asset(body, 'text/javascript; charset=utf-8');
    bundles.set(file.href, found);
  }
  return found;
}

function asset(body: string, type: string): Asset {
  const hash = createHash('sha256').update(body).digest('base64url');
  return { body, type, etag: `"${hash.slice(0, 32)}"` };
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escapes text for HTML content and double-quoted attribute values. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "img-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join('; ');

const NOSCRIPT: Record<DashboardLocale, string> = {
  de: 'Dieses Dashboard braucht JavaScript.',
  en: 'This dashboard needs JavaScript.',
  fr: 'Ce tableau de bord a besoin de JavaScript.',
  es: 'Este panel necesita JavaScript.',
  it: 'Questo pannello richiede JavaScript.',
  nl: 'Dit dashboard heeft JavaScript nodig.',
};

/** The HTML page: no inline script or style, relative URLs only. */
export function pageHtml(dashboard: ResolvedConfig['dashboard']): string {
  const locale: DashboardLocale = dashboard.locale ?? 'en';
  const title = escapeHtml(dashboard.title ?? 'Analytics');
  const theme =
    dashboard.theme !== undefined && Object.keys(dashboard.theme).length > 0;
  return [
    '<!doctype html>',
    `<html lang="${locale}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light dark">',
    `<title>${title}</title>`,
    ...(theme ? ['<link rel="stylesheet" href="theme.css">'] : []),
    '<script type="module" src="dashboard.js"></script>',
    '</head>',
    '<body>',
    `<zaehlwerk-dashboard api="api/v1" heading="${title}" locale="${locale}" sync-url></zaehlwerk-dashboard>`,
    `<noscript>${NOSCRIPT[locale]}</noscript>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

/** `dashboard.theme` as custom properties; values were checked at startup. */
export function themeCss(theme: Record<string, string>): string {
  const lines = Object.entries(theme).map(([k, v]) => `  ${k}: ${v};`);
  return `zaehlwerk-dashboard {\n${lines.join('\n')}\n}\n`;
}

/** `If-None-Match` names `etag` (weak comparison, RFC 9110 13.1.2). */
function matches(header: string | null, etag: string): boolean {
  if (header === null) return false;
  return header
    .split(',')
    .map((t) => t.trim().replace(/^W\//, ''))
    .some((t) => t === '*' || t === etag);
}

function serveAsset(request: Request, file: Asset): Response {
  const headers = {
    etag: file.etag,
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
  };
  if (matches(request.headers.get('if-none-match'), file.etag))
    return new Response(null, { status: 304, headers });
  return new Response(file.body, {
    headers: { 'content-type': file.type, ...headers },
  });
}

/**
 * The dashboard's paths for this configuration, and how to answer them.
 * The handler applies the method and `close()` rules before `serve`.
 */
export function createDashboard(cfg: ResolvedConfig, bundle: URL = BUNDLE) {
  const prefix = cfg.basePath === '/' ? '' : cfg.basePath;
  const theme =
    cfg.dashboard.theme !== undefined &&
    Object.keys(cfg.dashboard.theme).length > 0
      ? asset(themeCss(cfg.dashboard.theme), 'text/css; charset=utf-8')
      : undefined;
  const page = pageHtml(cfg.dashboard);
  const paths = new Map<string, DashboardFile>([
    [`${prefix}/`, 'page'],
    [`${prefix}/dashboard.js`, 'script'],
  ]);
  if (theme !== undefined) paths.set(`${prefix}/theme.css`, 'theme');
  if (prefix !== '') paths.set(prefix, 'redirect');

  function serve(file: DashboardFile, request: Request): Response {
    switch (file) {
      case 'page':
        return new Response(page, {
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-cache',
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'no-referrer',
            'content-security-policy': CSP,
          },
        });
      case 'script': {
        const file = script(bundle);
        if (file !== undefined) return serveAsset(request, file);
        return new Response(JSON.stringify({ error: 'dashboard_missing' }), {
          status: 500,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          },
        });
      }
      case 'theme':
        // Only in `paths` when a theme is configured.
        return serveAsset(request, theme as Asset);
      case 'redirect':
        return new Response(null, {
          status: 308,
          headers: { location: `${prefix}/${new URL(request.url).search}` },
        });
    }
  }

  return { match: (path: string) => paths.get(path), serve };
}
