import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));

/** The host: opens an instance, records a view and serves the dashboard. */
const HOST = `
import { DatabaseSync } from 'node:sqlite';
import { createZaehlwerk } from './zaehlwerk.mjs';

const database = new DatabaseSync(':memory:');
const zw = createZaehlwerk({
  profile: 'product',
  database,
  jobs: 'manual',
  authorize: () => true,
  onWarning: () => {},
});
const recorded = await zw.record({
  method: 'GET',
  route: '/home',
  status: 200,
  contentType: 'text/html',
  headers: { 'user-agent': 'Mozilla/5.0' },
  remoteAddress: '203.0.113.7',
  at: Date.UTC(2026, 11, 1, 9),
});
const script = await zw.handler(new Request('http://localhost/zw/dashboard.js'));
const body = await script.text();
const stored = database.prepare('SELECT COUNT(*) AS n FROM zw_events').get().n;
await zw.close();
console.log(JSON.stringify({
  recorded,
  stored,
  status: script.status,
  type: script.headers.get('content-type'),
  hasComponent: body.includes('zaehlwerk-dashboard'),
}));
`;

// Needs the built package (`npm test` builds it first): the dashboard script
// is embedded by the build, and this test proves it ends up in the bundle.
describe('bundled package', () => {
  let tmp = '';

  beforeAll(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), 'zw-bundle-')));
  });
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it('runs from one file with no spec/ or dashboard/ beside it', async () => {
    expect(existsSync(entry)).toBe(true);
    const outfile = join(tmp, 'zaehlwerk.mjs');
    await build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      external: ['pg'],
      logLevel: 'silent',
    });
    const bundled = readFileSync(outfile, 'utf8');
    // Nothing locates package files: no `import.meta.url`, and the only
    // `readFileSync` left is the `loadProfiles(path)` override, which reads
    // a file the host names.
    expect(bundled).not.toContain('import.meta.url');
    expect(bundled).not.toMatch(/readFileSync\((?!path\b)/);
    expect(bundled).not.toMatch(/readdirSync/);
    // The embedded data is in the file.
    expect(bundled).toContain('CREATE TABLE');

    writeFileSync(join(tmp, 'host.mjs'), HOST);
    const out = execFileSync('node', ['host.mjs'], {
      cwd: tmp,
      encoding: 'utf8',
    });
    expect(existsSync(join(tmp, 'spec'))).toBe(false);
    expect(existsSync(join(tmp, 'dashboard'))).toBe(false);
    expect(JSON.parse(out)).toEqual({
      recorded: { recorded: true },
      stored: 1,
      status: 200,
      type: 'text/javascript; charset=utf-8',
      hasComponent: true,
    });
  }, 60_000);
});
