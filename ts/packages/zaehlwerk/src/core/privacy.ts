import { describeResolved } from '../compliance/describe.js';
import { renderPrivacyPage } from '../compliance/privacy-page.js';
import type { ResolvedConfig } from './config.js';
import { CSP } from './dashboard.js';

/**
 * The privacy page's path and how to answer it (spec "Privacy page"), or
 * `undefined` when the host did not opt in. The page is rendered once from
 * the compliance description; it holds no data. The handler applies the
 * method and `close()` rules before `serve`.
 */
export function createPrivacyPage(cfg: ResolvedConfig) {
  if (cfg.privacy === false) return undefined;
  const prefix = cfg.basePath === '/' ? '' : cfg.basePath;
  const html = renderPrivacyPage(describeResolved(cfg), cfg.privacy);
  return {
    path: `${prefix}/privacy`,
    serve: (): Response =>
      new Response(html, {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'content-security-policy': CSP,
        },
      }),
  };
}
