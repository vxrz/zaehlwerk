import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { ResolvedConfig } from './config.js';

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

let bundle: Asset | undefined;

/** The bundle, read once per process (on the first request for it). */
function script(): Asset {
  bundle ??= asset(
    readFileSync(BUNDLE, 'utf8'),
    'text/javascript; charset=utf-8',
  );
  return bundle;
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

const NOSCRIPT = {
  de: 'Dieses Dashboard braucht JavaScript.',
  en: 'This dashboard needs JavaScript.',
};

/** The HTML page: no inline script or style, relative URLs only. */
export function pageHtml(dashboard: ResolvedConfig['dashboard']): string {
  const locale = dashboard.locale ?? 'en';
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
export function createDashboard(cfg: ResolvedConfig) {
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
      case 'script':
        return serveAsset(request, script());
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
