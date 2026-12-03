// Copies the dashboard bundle, built by ts/packages/dashboard (vite), into
// ./dashboard so it ships in the npm package and the handler serves it from
// src/ and dist/ alike. Output is not committed.
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { URL } from 'node:url';

const from = new URL(
  '../../dashboard/dist/zaehlwerk-dashboard.js',
  import.meta.url,
);
const to = new URL('../dashboard/', import.meta.url);
if (!existsSync(from))
  throw new Error(
    `copy-dashboard: ${from.pathname} is missing; build ts/packages/dashboard first`,
  );
rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
copyFileSync(from, new URL('zaehlwerk-dashboard.js', to));
