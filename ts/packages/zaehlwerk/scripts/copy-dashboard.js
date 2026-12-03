// Copies the dashboard bundle, built by ts/packages/dashboard (vite), into
// ./dashboard so it ships in the npm package and the handler serves it from
// src/ and dist/ alike. Output is not committed.
import { copyFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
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
// Copy, then rename: a reader never sees a missing or half-written file.
mkdirSync(to, { recursive: true });
const tmp = new URL(`zaehlwerk-dashboard.js.${randomUUID()}.tmp`, to);
copyFileSync(from, tmp);
renameSync(tmp, new URL('zaehlwerk-dashboard.js', to));
