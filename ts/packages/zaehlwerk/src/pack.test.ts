import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const pkgDir = fileURLToPath(new URL('..', import.meta.url));

/** A consumer script: runs only against what the tarball ships. */
const CONSUMER = `
import { DatabaseSync } from 'node:sqlite';
import {
  createQuery, createZaehlwerk, ingest, loadMigrations, loadProfiles,
  sqliteStore, toExecutor,
} from 'zaehlwerk';
import * as fastify from 'zaehlwerk/fastify';
import { zaehlwerkExpress } from 'zaehlwerk/express';
import { laufzettel } from 'zaehlwerk/laufzettel';
import * as next from 'zaehlwerk/next';
import { zaehlwerkNode } from 'zaehlwerk/node';
import { withZaehlwerk } from 'zaehlwerk/web';

// React is not installed here: the entry fails alone, the main entry is fine.
const reactRouter = await import('zaehlwerk/react-router').then(() => 'loaded', (e) => e.code);
const nextClient = await import('zaehlwerk/next/client').then(() => 'loaded', (e) => e.code);

const honoEntry = await import('zaehlwerk/hono').then(() => 'loaded', (e) => e.code);
// The route handlers need neither React nor Next.
const nextEntry = Object.keys(next).sort();

const executor = toExecutor(new DatabaseSync(':memory:'));
const store = sqliteStore(executor);
const migrated = await store.migrate();

const profile = loadProfiles()['internal-betrvg'];
const row = await ingest(
  { kind: 'view', route: '/home', ip: '203.0.113.7', userAgent: 'Mozilla/5.0',
    userId: 'u1', at: Date.UTC(2026, 11, 1, 10) },
  { profile, app: 'demo', props: {}, salts: store.salts },
);
await store.insertEvent(row);
executor.run(
  "INSERT INTO zw_rollup_day (day, app, grouping, kind, name, events, visitors) VALUES (?, ?, 'kind,name', 'view', ?, ?, ?)",
  ['2026-12-01', 'demo', '/home', 9, 9],
);
const query = createQuery({
  profileId: 'internal-betrvg', profile, app: 'demo', store, props: {},
});
const answer = await query.ask('admin', {
  metrics: ['events'], dimensions: ['route'],
  period: { from: '2026-12-01', to: '2026-12-01' },
});
// The dashboard is served from the files the tarball ships.
const zw = createZaehlwerk({
  profile: 'product', database: new DatabaseSync(':memory:'), jobs: 'manual',
  authorize: () => true, onWarning: () => {},
});
const page = await zw.handler(new Request('http://localhost/zw/'));
const script = await zw.handler(new Request('http://localhost/zw/dashboard.js'));
const dashboard = [
  page.status, script.status,
  (await script.text()).includes('zaehlwerk-dashboard'),
];
// The node and web entries run from the tarball, with no framework installed.
const wrapped = withZaehlwerk(zw, { route: () => '/p/:id' }, () => new Response('ok'));
const viaWeb = (await wrapped(new Request('http://localhost/zw/api/v1/meta'))).status;
const nodeApi = Object.keys(zaehlwerkNode(zw));
const expressApi = typeof zaehlwerkExpress(zw);
// The Laufzettel entry loads without Laufzettel installed.
const lzDriver = typeof laufzettel({ workflow() {}, start() {} }).bind;

await zw.close();

console.log(JSON.stringify({
  dashboard,
  migrated,
  migrations: loadMigrations('postgres').map((m) => m.name),
  stored: executor.all('SELECT COUNT(*) AS n FROM zw_events')[0].n,
  rows: answer.rows,
  fastify: Object.keys(fastify),
  nextEntry,
  nextClient,
  viaWeb,
  nodeApi,
  expressApi,
  honoEntry,
  lzDriver,
  reactRouter,
  main: import.meta.resolve('zaehlwerk'),
}));
`;

describe('packed package', () => {
  let tmp = '';

  beforeAll(() => {
    // Resolve through the temp dir's own symlinks (macOS /var -> /private/var).
    tmp = realpathSync(mkdtempSync(join(tmpdir(), 'zw-pack-')));
  });
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it('installs outside the checkout and runs migrate, ingest and a query', () => {
    const packOut = execFileSync(
      'npm',
      // npm test has just built; skip prepack so its output stays out of the JSON.
      ['pack', '--json', '--ignore-scripts', '--pack-destination', tmp],
      { cwd: pkgDir, encoding: 'utf8' },
    );
    const [info] = JSON.parse(packOut) as [
      { filename: string; files: { path: string }[] },
    ];
    const paths = info.files.map((f) => f.path);
    expect(paths).toContain('dist/index.js');
    expect(paths).toContain('dist/index.d.ts');
    expect(paths).toContain('dist/fastify/index.js');
    expect(paths).toContain('dist/fastify/index.d.ts');
    expect(paths).toContain('dist/laufzettel/index.js');
    expect(paths).toContain('dist/laufzettel/index.d.ts');
    expect(paths).toContain('dist/react-router/index.js');
    expect(paths).toContain('dist/react-router/index.d.ts');
    expect(paths).toContain('dist/next/index.js');
    expect(paths).toContain('dist/next/index.d.ts');
    expect(paths).toContain('dist/next/cli.js');
    expect(paths).toContain('dist/next/client.js');
    expect(paths).toContain('dist/next/client.d.ts');
    expect(paths).toContain('dist/node/index.js');
    expect(paths).toContain('dist/node/index.d.ts');
    expect(paths).toContain('dist/web/index.js');
    expect(paths).toContain('dist/web/index.d.ts');
    expect(paths).toContain('dist/express/index.js');
    expect(paths).toContain('dist/express/index.d.ts');
    expect(paths).toContain('dist/hono/index.js');
    expect(paths).toContain('dist/hono/index.d.ts');
    expect(paths).toContain('dist/browser/index.js');
    expect(paths).toContain('dist/browser/index.d.ts');
    expect(paths).toContain('dashboard/zaehlwerk-dashboard.js');
    expect(paths).toContain('spec/profiles.json');
    expect(paths).not.toContain('spec/profiles.yaml');
    expect(paths).toContain('spec/schema/sqlite/0001_zw_init.sql');
    expect(paths).toContain('spec/schema/postgres/0001_zw_init.sql');
    expect(paths).toContain(
      'spec/schema/sqlite/0002_zw_access_log_outcome.sql',
    );
    expect(paths).toContain(
      'spec/schema/postgres/0002_zw_access_log_outcome.sql',
    );
    expect(paths.filter((p) => /\.test\./.test(p))).toEqual([]);
    expect(paths.filter((p) => p.startsWith('src/'))).toEqual([]);
    // The npm page and the licence come with every release.
    expect(paths).toContain('README.md');
    expect(paths).toContain('LICENSE');
    expect(paths.filter((p) => /\.fixture\./.test(p))).toEqual([]);

    // Install: extract the tarball into node_modules; nothing else is
    // linked, because the package has no runtime dependencies.
    const nm = join(tmp, 'project', 'node_modules');
    mkdirSync(nm, { recursive: true });
    execFileSync('tar', ['-xzf', join(tmp, info.filename), '-C', tmp]);
    renameSync(join(tmp, 'package'), join(nm, 'zaehlwerk'));
    const project = join(tmp, 'project');
    writeFileSync(
      join(project, 'package.json'),
      '{"name":"consumer","type":"module","private":true}',
    );
    writeFileSync(join(project, 'consumer.mjs'), CONSUMER);

    const out = execFileSync('node', ['consumer.mjs'], {
      cwd: project,
      encoding: 'utf8',
    });
    const result = JSON.parse(out) as {
      dashboard: unknown[];
      migrated: string[];
      migrations: string[];
      stored: number;
      rows: unknown[];
      reactRouter: string;
      nextEntry: string[];
      nextClient: string;
      viaWeb: number;
      nodeApi: string[];
      expressApi: string;
      honoEntry: string;
      lzDriver: string;
      main: string;
    };

    // No runtime dependencies at all (optional peerDependencies are fine).
    const shipped = JSON.parse(
      readFileSync(join(nm, 'zaehlwerk', 'package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string> };
    expect(Object.keys(shipped.dependencies ?? {})).toEqual([]);

    // Provenance is only accepted when the repository matches the one the
    // release workflow runs in (docs/RELEASING.md).
    expect(shipped).toMatchObject({
      license: 'Apache-2.0',
      engines: { node: '>=24' },
      repository: {
        type: 'git',
        url: 'git+https://github.com/vxrz/zaehlwerk.git',
        directory: 'ts/packages/zaehlwerk',
      },
      publishConfig: { access: 'public', provenance: true },
    });
    expect(readFileSync(join(nm, 'zaehlwerk', 'LICENSE'), 'utf8')).toContain(
      'Apache License',
    );

    // The installed copy ran, not the checkout.
    expect(result.main.startsWith(`file://${nm}/zaehlwerk/dist/`)).toBe(true);
    expect(existsSync(join(nm, 'zaehlwerk', 'src'))).toBe(false);
    expect(result.viaWeb).toBe(200);
    expect(result.nodeApi).toEqual(['handle', 'record']);
    // Express is only imported as types; Hono's route helper is a peer.
    expect(result.expressApi).toBe('function');
    expect(result.honoEntry).toBe('ERR_MODULE_NOT_FOUND');
    expect(result.lzDriver).toBe('function');
    expect(result.reactRouter).toBe('ERR_MODULE_NOT_FOUND');
    // The client entry needs React and Next, and says so alone.
    expect(result.nextClient).toBe('ERR_MODULE_NOT_FOUND');
    // Its directive survives the build: Next reads it from the first line.
    expect(
      readFileSync(
        join(nm, 'zaehlwerk', 'dist', 'next', 'client.js'),
        'utf8',
      ).split('\n')[0],
    ).toBe("'use client';");
    expect(result.nextEntry).toEqual([
      'PAGE_EXTENSIONS',
      'generateManifest',
      'matchTemplate',
      'templatesFromFile',
      'writeManifest',
      'zaehlwerkNext',
    ]);

    // The manifest command runs from the installed package.
    mkdirSync(join(project, 'app', 'orders', '[id]'), { recursive: true });
    writeFileSync(join(project, 'app', 'orders', '[id]', 'page.tsx'), '');
    const bin = join(nm, 'zaehlwerk', 'dist', 'next', 'cli.js');
    execFileSync('node', [bin, 'app', 'zw-manifest.json'], { cwd: project });
    expect(
      JSON.parse(readFileSync(join(project, 'zw-manifest.json'), 'utf8')),
    ).toEqual(['/orders/:id']);
    // The `zaehlwerk` bin runs `init`, `doctor` and `next-manifest`.
    const zw = join(nm, 'zaehlwerk', 'dist', 'cli.js');
    writeFileSync(
      join(project, 'zw.config.mjs'),
      `import { DatabaseSync } from 'node:sqlite';
import { createZaehlwerk } from 'zaehlwerk';
export default createZaehlwerk({ profile: 'public-site', database: new DatabaseSync(':memory:'), jobs: 'manual' });`,
    );
    writeFileSync(
      join(project, 'zw.bad.mjs'),
      "export default { profile: 'internal-betrvg', collector: true };",
    );
    expect(
      execFileSync('node', [zw, 'doctor', 'zw.config.mjs'], {
        cwd: project,
        encoding: 'utf8',
      }),
    ).toContain('warning access-log-off');
    const bad = spawnSync('node', [zw, 'doctor', 'zw.bad.mjs'], {
      cwd: project,
      encoding: 'utf8',
    });
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain('error collector-without-routes');
    // `init` writes a configuration that `doctor` can load from the tarball.
    const host = join(project, 'initialised');
    mkdirSync(host);
    writeFileSync(
      join(host, 'package.json'),
      '{"name":"demo-host","type":"module","dependencies":{"fastify":"^5.0.0"}}',
    );
    const init = execFileSync(
      'node',
      [zw, 'init', '--profile', 'product', '--yes'],
      { cwd: host, encoding: 'utf8' },
    );
    expect(init).toContain('Wrote zaehlwerk.config.js');
    expect(init).toContain('zaehlwerk/fastify');
    const checked = spawnSync('node', [zw, 'doctor', 'zaehlwerk.config.js'], {
      cwd: host,
      encoding: 'utf8',
    });
    expect(checked.status).toBe(0);
    execFileSync('node', [zw, 'next-manifest', 'app', 'zw-manifest2.json'], {
      cwd: project,
    });
    expect(
      JSON.parse(readFileSync(join(project, 'zw-manifest2.json'), 'utf8')),
    ).toEqual(['/orders/:id']);
    expect(spawnSync('node', [zw, 'bogus']).status).toBe(2);
    expect(shipped).toMatchObject({
      bin: {
        zaehlwerk: './dist/cli.js',
        'zaehlwerk-next-manifest': './dist/next/cli.js',
      },
    });
    const all = ['0001_zw_init', '0002_zw_access_log_outcome'];
    expect(result.migrated).toEqual(all);
    expect(result.migrations).toEqual(all);
    expect(result.dashboard).toEqual([200, 200, true]);
    expect(result.stored).toBe(1);
    expect(result.rows).toEqual([{ route: '/home', events: 9 }]);
    expect(
      readFileSync(join(nm, 'zaehlwerk', 'spec', 'profiles.json'), 'utf8'),
    ).toContain('internal-betrvg');
  }, 60_000);
});
