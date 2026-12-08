import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROFILE_IDS } from '../profiles.js';
import type { ProfileId } from '../profiles.js';

/**
 * Frameworks `zaehlwerk init` knows. Koa and Nest are not here yet: add the
 * name, its detection in `FRAMEWORK_PACKAGES` and its entry in `SERVER_SETUP`.
 */
export const FRAMEWORKS = [
  'fastify',
  'express',
  'hono',
  'next',
  'react-router',
  'node',
] as const;
export type Framework = (typeof FRAMEWORKS)[number];

export const DATABASES = ['node:sqlite', 'better-sqlite3', 'pg'] as const;
export type DatabaseDriver = (typeof DATABASES)[number];

export { PROFILE_IDS };

/** What the host's package.json says. */
export interface HostProject {
  /** The package name without its scope, when it is usable as `app`. */
  app: string | undefined;
  /** Frameworks found, in the order `init` prefers them. */
  frameworks: Framework[];
  framework: Framework;
  database: DatabaseDriver;
  typescript: boolean;
  esm: boolean;
}

// The first match wins; the order puts the framework that owns the server
// first (a Next or React Router app may also list Express or Fastify).
const FRAMEWORK_PACKAGES: readonly (readonly [Framework, string])[] = [
  ['next', 'next'],
  ['react-router', 'react-router'],
  ['fastify', 'fastify'],
  ['hono', 'hono'],
  ['express', 'express'],
];

export class InitError extends Error {}

/** Reads `<dir>/package.json` and detects framework, driver and language. */
export function detectProject(dir: string): HostProject {
  const file = join(dir, 'package.json');
  if (!existsSync(file))
    throw new InitError(
      `no package.json in ${dir}: run \`zaehlwerk init\` in your project's root`,
    );
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new InitError(`cannot read ${file}: ${why}`);
  }
  const deps = new Set<string>();
  for (const key of [
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
  ]) {
    const section = pkg[key];
    if (typeof section === 'object' && section !== null)
      for (const name of Object.keys(section)) deps.add(name);
  }
  const frameworks = FRAMEWORK_PACKAGES.filter(([, name]) =>
    deps.has(name),
  ).map(([framework]) => framework);
  const database: DatabaseDriver = deps.has('pg')
    ? 'pg'
    : deps.has('better-sqlite3')
      ? 'better-sqlite3'
      : 'node:sqlite';
  const name =
    typeof pkg.name === 'string' ? pkg.name.replace(/^@[^/]+\//, '') : '';
  return {
    app: /^[A-Za-z0-9._-]{1,64}$/.test(name) ? name : undefined,
    frameworks,
    framework: frameworks[0] ?? 'node',
    database,
    typescript:
      deps.has('typescript') || existsSync(join(dir, 'tsconfig.json')),
    esm: pkg.type === 'module',
  };
}

export interface InitChoices {
  profile: ProfileId;
  framework: Framework;
  database: DatabaseDriver;
}

/** `.ts` for a TypeScript host, else `.js` for an ES module package, else `.mjs`. */
export function configFileName(project: HostProject): string {
  const ext = project.typescript ? 'ts' : project.esm ? 'js' : 'mjs';
  return `zaehlwerk.config.${ext}`;
}

const quote = (s: string) => `'${s}'`;

const DATABASE_SETUP: Record<
  DatabaseDriver,
  { imports: string; before: string; expression: string }
> = {
  'node:sqlite': {
    imports: "import { DatabaseSync } from 'node:sqlite';",
    before: '',
    expression: "new DatabaseSync('app.db')",
  },
  'better-sqlite3': {
    imports: "import Database from 'better-sqlite3';",
    before: '',
    expression: "new Database('app.db')",
  },
  pg: {
    imports: "import pg from 'pg';",
    before:
      'const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });\n\n',
    expression: 'pool',
  },
};

/** The text of the configuration file. */
export function renderConfig(
  project: HostProject,
  choices: InitChoices,
  fileName: string,
): string {
  const db = DATABASE_SETUP[choices.database];
  const lines = [
    `  profile: ${quote(choices.profile)},`,
    `  database: ${db.expression}, // ${
      choices.database === 'pg'
        ? 'set DATABASE_URL'
        : 'the file is created on first use'
    }`,
  ];
  if (project.app !== undefined) lines.push(`  app: ${quote(project.app)},`);
  lines.push(
    '  // Who may see the numbers. The default denies everyone: replace this.',
    '  authorize: () => false,',
  );
  if (choices.profile !== 'public-site')
    lines.push(
      '  // Count visitors by user id (the profile allows it):',
      '  // identify: (req) => req.user?.id,',
    );
  if (choices.framework === 'next' || choices.framework === 'react-router')
    lines.push(
      '  // The page views come from the browser. List the route templates the',
      '  // beacon may report (required where the profile requires `collector.routes`):',
      "  // collector: { routes: ['/', '/settings', '/items/:id'] },",
    );
  return [
    `// Zählwerk configuration, written by \`zaehlwerk init\`.`,
    `// Check it with: npx zaehlwerk doctor ./${fileName}`,
    `import { createZaehlwerk } from 'zaehlwerk';`,
    db.imports,
    '',
    `${db.before}export const zw = createZaehlwerk({`,
    ...lines,
    '});',
    '',
    'export default zw;',
    '',
  ].join('\n');
}

/**
 * Lines to add to the host's server setup, per framework. `file` is how a
 * Node-run server imports the configuration, `bundler` how a bundled one
 * does (no extension).
 */
const SERVER_SETUP: Record<
  Framework,
  (file: string, bundler: string) => string
> = {
  fastify: (file) =>
    `import { zw } from '${file}';
import { zaehlwerk } from 'zaehlwerk/fastify';

await zw.ready;
await app.register(zaehlwerk, { zw }); // records views, serves /zw/`,
  express: (file) =>
    `import { zw } from '${file}';
import { zaehlwerkExpress } from 'zaehlwerk/express';

await zw.ready;
app.use(zaehlwerkExpress(zw)); // first: before body parsers and routes`,
  hono: (file) =>
    `import { getConnInfo } from 'hono/conninfo'; // the import differs per runtime
import { zw } from '${file}';
import { zaehlwerkHono } from 'zaehlwerk/hono';

await zw.ready;
app.use(
  zaehlwerkHono(zw, {
    clientAddress: (c) => getConnInfo(c).remote.address,
  }),
);`,
  next: (_file, bundler) =>
    `// app/zw/[[...zw]]/route.ts
import { zaehlwerkNext } from 'zaehlwerk/next';
import { zw } from '${bundler}';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const { GET, POST, OPTIONS } = zaehlwerkNext(zw, {
  // The address your platform sets itself, never a header a client can choose.
  clientAddress: (request) => request.headers.get('x-real-ip') ?? undefined,
});

// In your root layout, once (a client component):
//   import { Pageview } from 'zaehlwerk/next/client';
//   <Pageview manifest={manifest} />
// Generate the manifest with: npx zaehlwerk next-manifest <appDir> <outFile>
// Then list the templates under \`collector.routes\` in the configuration.`,
  'react-router': (_file, bundler) =>
    `// In your root route component, next to <Outlet />:
import { Pageview } from 'zaehlwerk/react-router';
<Pageview routes={routes} /> // the same route array you give the router

// On the server that serves the app, answer /zw/* with the handler:
import { zw } from '${bundler}';
await zw.ready;
// zw.handler(request, { remoteAddress }) takes a web Request; with
// node:http use zaehlwerkNode(zw) from 'zaehlwerk/node'.
// List the route templates under \`collector.routes\` in the configuration.`,
  node: (file) =>
    `import { createServer } from 'node:http';
import { zw } from '${file}';
import { zaehlwerkNode } from 'zaehlwerk/node';

await zw.ready;
const zwNode = zaehlwerkNode(zw);
createServer(async (req, res) => {
  if (await zwNode.handle(req, res)) return; // under /zw: answered
  const route = match(req.url); // your router: '/items/:id' or null
  zwNode.record(req, res, route); // recorded when \`res\` finishes
  // ... your response
});`,
};

export function serverSetup(framework: Framework, fileName: string): string {
  const bundler = `./${fileName.replace(/\.[^.]+$/, '')}`;
  return SERVER_SETUP[framework](`./${fileName}`, bundler);
}

/**
 * Writes the configuration file into `dir`. It never overwrites: an
 * existing `zaehlwerk.config.*` of any extension is refused.
 */
export function writeConfig(
  dir: string,
  project: HostProject,
  choices: InitChoices,
): { fileName: string; setup: string } {
  const fileName = configFileName(project);
  for (const ext of ['ts', 'js', 'mjs', 'cjs', 'mts', 'cts']) {
    const existing = `zaehlwerk.config.${ext}`;
    if (existsSync(join(dir, existing)))
      throw new InitError(
        `${existing} already exists: nothing was written. Move it away or edit it yourself.`,
      );
  }
  try {
    writeFileSync(
      join(dir, fileName),
      renderConfig(project, choices, fileName),
      { flag: 'wx' },
    );
  } catch (error) {
    if ((error as { code?: string }).code === 'EEXIST')
      throw new InitError(
        `${fileName} already exists: nothing was written. Move it away or edit it yourself.`,
      );
    throw error;
  }
  return { fileName, setup: serverSetup(choices.framework, fileName) };
}
