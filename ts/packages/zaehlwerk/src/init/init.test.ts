import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { Zaehlwerk } from '../core/zaehlwerk.js';
import { readFileSync as readText } from 'node:fs';
import { parse } from 'yaml';
import type { ProfileId } from '../profiles.js';
import { runInitCli } from './cli.js';
import { FRAMEWORKS, PROFILE_IDS, detectProject } from './init.js';

// The strictest profile (listed last in spec/profiles.yaml), whatever its
// name is: the one for tools used by employees.
const STRICT: ProfileId = PROFILE_IDS.at(-1) ?? 'product';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fixture project in a temp dir: a package.json and optional files. */
function fixture(
  pkg: Record<string, unknown> | null,
  files: Record<string, string> = {},
): string {
  const dir = mkdtempSync(join(tmpdir(), 'zw-init-'));
  dirs.push(dir);
  if (pkg) writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(dir, name), text);
  return dir;
}

const run = (dir: string, args: string[]) =>
  runInitCli(args, {
    cwd: dir,
    input: new PassThrough(),
    output: new PassThrough(),
    interactive: false,
  });

/** Runs the prompts with the given answers, one line each. */
async function ask(dir: string, args: string[], answers: string[]) {
  const input = new PassThrough();
  const output = new PassThrough();
  let transcript = '';
  output.on('data', (chunk: Buffer) => (transcript += chunk.toString()));
  const pending = runInitCli(args, {
    cwd: dir,
    input,
    output,
    interactive: true,
  });
  for (const answer of answers) {
    // One answer per question: wait for the next prompt to be written.
    const before = transcript.length;
    for (let i = 0; i < 200 && transcript.length === before; i++)
      await new Promise((r) => setTimeout(r, 5));
    input.write(`${answer}\n`);
  }
  const result = await pending;
  return { ...result, transcript };
}

const files = (dir: string) => readdirSync(dir).sort();

describe('detectProject', () => {
  it.each([
    ['fastify', 'fastify'],
    ['express', 'express'],
    ['hono', 'hono'],
    ['next', 'next'],
    ['react-router', 'react-router'],
  ])('detects %s', (dep, framework) => {
    const dir = fixture({ dependencies: { [dep]: '1.0.0' } });
    expect(detectProject(dir).framework).toBe(framework);
  });

  it('falls back to plain Node and node:sqlite', () => {
    const project = detectProject(fixture({ name: 'plain' }));
    expect(project).toMatchObject({
      framework: 'node',
      database: 'node:sqlite',
      frameworks: [],
      typescript: false,
      esm: false,
    });
  });

  it('reads devDependencies and prefers the framework that owns the server', () => {
    const project = detectProject(
      fixture({
        dependencies: { express: '5', next: '15' },
        devDependencies: { 'react-router': '8' },
      }),
    );
    expect(project.frameworks).toEqual(['next', 'react-router', 'express']);
    expect(project.framework).toBe('next');
  });

  it.each([
    [{ dependencies: { pg: '8' } }, 'pg'],
    [{ dependencies: { 'better-sqlite3': '13' } }, 'better-sqlite3'],
    [{ dependencies: { pg: '8', 'better-sqlite3': '13' } }, 'pg'],
    [{}, 'node:sqlite'],
  ])('detects the database driver %#', (pkg, database) => {
    expect(detectProject(fixture(pkg)).database).toBe(database);
  });

  it('detects TypeScript by dependency or tsconfig.json, and ESM', () => {
    expect(
      detectProject(fixture({ devDependencies: { typescript: '6' } }))
        .typescript,
    ).toBe(true);
    expect(
      detectProject(fixture({ type: 'module' }, { 'tsconfig.json': '{}' })),
    ).toMatchObject({ typescript: true, esm: true });
  });

  it('uses the package name as app only when it is valid', () => {
    expect(detectProject(fixture({ name: '@invented/steward-ui' })).app).toBe(
      'steward-ui',
    );
    expect(detectProject(fixture({ name: 'a b' })).app).toBeUndefined();
  });

  it('refuses a missing or broken package.json', () => {
    expect(() => detectProject(fixture(null))).toThrow(/no package.json/);
    const dir = fixture(null, { 'package.json': '{' });
    expect(() => detectProject(dir)).toThrow(/cannot read/);
  });
});

describe('zaehlwerk init, non-interactive', () => {
  it('writes one .mjs file for a CommonJS host and prints the lines to add', async () => {
    const dir = fixture({
      name: 'invented-shop',
      dependencies: { fastify: '5' },
    });
    const { output, code } = await run(dir, ['--profile', 'product', '--yes']);
    expect(code).toBe(0);
    expect(files(dir)).toEqual(['package.json', 'zaehlwerk.config.mjs']);
    const text = readFileSync(join(dir, 'zaehlwerk.config.mjs'), 'utf8');
    expect(text).toContain("profile: 'product'");
    expect(text).toContain("app: 'invented-shop'");
    expect(text).toContain("import { DatabaseSync } from 'node:sqlite';");
    expect(output).toContain('Wrote zaehlwerk.config.mjs');
    expect(output).toContain("from './zaehlwerk.config.mjs'");
    expect(output).toContain('app.register(zaehlwerk, { zw })');
    expect(output).toContain('npx zaehlwerk doctor ./zaehlwerk.config.mjs');
  });

  it.each([
    [{ type: 'module' }, 'zaehlwerk.config.js'],
    [
      { type: 'module', devDependencies: { typescript: '6' } },
      'zaehlwerk.config.ts',
    ],
    [{ devDependencies: { typescript: '6' } }, 'zaehlwerk.config.ts'],
  ])('names the file by the host language %#', async (pkg, name) => {
    const dir = fixture(pkg);
    const { code } = await run(dir, ['--profile=public-site', '--yes']);
    expect(code).toBe(0);
    expect(existsSync(join(dir, name))).toBe(true);
  });

  it.each([
    ['fastify', 'zaehlwerk/fastify'],
    ['express', 'zaehlwerkExpress(zw)'],
    ['hono', 'zaehlwerkHono(zw'],
    ['next', 'zaehlwerkNext(zw'],
    ['react-router', '<Pageview routes={routes} />'],
    ['node', 'zaehlwerkNode(zw)'],
  ])('prints the setup for %s', async (framework, expected) => {
    const dir = fixture({});
    const { output } = await run(dir, [
      '--profile',
      'product',
      '--framework',
      framework,
      '--yes',
    ]);
    expect(output).toContain(expected);
  });

  it('covers every framework it can detect', () => {
    expect([...FRAMEWORKS].sort()).toEqual([
      'express',
      'fastify',
      'hono',
      'next',
      'node',
      'react-router',
    ]);
  });

  it('knows exactly the profiles of spec/profiles.yaml', () => {
    // The keys under `profiles:`, not `loadProfiles()`, which may add aliases.
    const spec = parse(
      readText(
        fileURLToPath(
          new URL('../../../../../spec/profiles.yaml', import.meta.url),
        ),
        'utf8',
      ),
    ) as { profiles: Record<string, unknown> };
    expect([...PROFILE_IDS].sort()).toEqual(Object.keys(spec.profiles).sort());
  });

  it.each([
    ['node:sqlite', "new DatabaseSync('app.db')"],
    ['better-sqlite3', "new Database('app.db')"],
    ['pg', 'new pg.Pool({ connectionString: process.env.DATABASE_URL })'],
  ])('writes the %s driver', async (database, expected) => {
    const dir = fixture({ type: 'module' });
    await run(dir, ['--profile', 'product', '--database', database]);
    expect(readFileSync(join(dir, 'zaehlwerk.config.js'), 'utf8')).toContain(
      expected,
    );
  });

  it('takes detected values for what no flag names', async () => {
    const dir = fixture({
      type: 'module',
      dependencies: { hono: '4', pg: '8' },
    });
    const { output } = await run(dir, ['--profile', STRICT, '--yes']);
    expect(output).toContain('Add to your hono setup');
    expect(output).toContain(`profile ${STRICT}, pg`);
  });

  it('offers identify only where the profile allows user ids', async () => {
    const pub = fixture({ type: 'module' });
    await run(pub, ['--profile', 'public-site']);
    expect(
      readFileSync(join(pub, 'zaehlwerk.config.js'), 'utf8'),
    ).not.toContain('identify');
    const internal = fixture({ type: 'module' });
    await run(internal, ['--profile', STRICT]);
    expect(
      readFileSync(join(internal, 'zaehlwerk.config.js'), 'utf8'),
    ).toContain('// identify:');
  });

  it('never guesses the profile', async () => {
    for (const args of [['--yes'], []]) {
      const dir = fixture({});
      const { output, code } = await run(dir, args);
      expect(code).toBe(1);
      expect(output).toContain('--profile is required');
      expect(files(dir)).toEqual(['package.json']);
    }
  });

  it('refuses unknown values and arguments', async () => {
    const dir = fixture({});
    for (const [args, message] of [
      [['--profile', 'internal', '--yes'], "unknown profile 'internal'"],
      [
        ['--profile', 'product', '--framework', 'koa'],
        "unknown framework 'koa'",
      ],
      [
        ['--profile', 'product', '--database', 'mysql'],
        "unknown database 'mysql'",
      ],
      [['--profile'], '--profile needs a value'],
      [['--force'], 'unknown argument --force'],
    ] as const) {
      const { output, code } = await run(dir, [...args]);
      expect(code).toBe(1);
      expect(output).toContain(message);
    }
    expect(files(dir)).toEqual(['package.json']);
  });

  it('refuses a directory without package.json', async () => {
    const dir = fixture(null);
    const { output, code } = await run(dir, ['--profile', 'product', '--yes']);
    expect(code).toBe(1);
    expect(output).toContain('no package.json');
  });
});

describe('zaehlwerk init never overwrites', () => {
  it.each([
    'zaehlwerk.config.mjs',
    'zaehlwerk.config.ts',
    'zaehlwerk.config.cjs',
  ])('refuses when %s exists', async (name) => {
    const dir = fixture({}, { [name]: 'mine' });
    const { output, code } = await run(dir, ['--profile', 'product', '--yes']);
    expect(code).toBe(1);
    expect(output).toContain(`${name} already exists`);
    expect(readFileSync(join(dir, name), 'utf8')).toBe('mine');
    expect(files(dir)).toEqual(['package.json', name]);
  });

  it('refuses a second run', async () => {
    const dir = fixture({ type: 'module' });
    expect((await run(dir, ['--profile', 'product'])).code).toBe(0);
    const before = readFileSync(join(dir, 'zaehlwerk.config.js'), 'utf8');
    const second = await run(dir, ['--profile', 'public-site']);
    expect(second.code).toBe(1);
    expect(readFileSync(join(dir, 'zaehlwerk.config.js'), 'utf8')).toBe(before);
  });
});

describe('zaehlwerk init, interactive', () => {
  it('asks for profile, framework and database, defaulting to the detected ones', async () => {
    const dir = fixture({
      type: 'module',
      dependencies: { express: '5', 'better-sqlite3': '13' },
    });
    const { code, output, transcript } = await ask(
      dir,
      [],
      [String(PROFILE_IDS.indexOf(STRICT) + 1), '', ''],
    );
    expect(code).toBe(0);
    expect(transcript).toContain('Detected: express, better-sqlite3.');
    expect(transcript).toContain(STRICT);
    expect(transcript).toContain('Tools used by employees');
    expect(output).toContain(`profile ${STRICT}, better-sqlite3`);
    expect(output).toContain('Add to your express setup');
  });

  it('takes names, asks again on a bad answer and skips what a flag gave', async () => {
    const dir = fixture({ type: 'module' });
    const { code, output, transcript } = await ask(
      dir,
      ['--framework', 'hono'],
      ['nonsense', 'product', 'pg'],
    );
    expect(code).toBe(0);
    expect(transcript.match(/Profile:/g)?.length).toBeGreaterThan(1);
    expect(transcript).not.toContain('Framework:');
    expect(output).toContain('profile product, pg');
    expect(output).toContain('Add to your hono setup');
  });

  it('writes nothing when the input ends', async () => {
    const dir = fixture({});
    const input = new PassThrough();
    const pending = runInitCli([], {
      cwd: dir,
      input,
      output: new PassThrough(),
      interactive: true,
    });
    input.end();
    const { code, output } = await pending;
    expect(code).toBe(1);
    expect(output).toContain('input ended');
    expect(files(dir)).toEqual(['package.json']);
  });
});

describe('the written configuration', () => {
  // The package is not installed in a temp dir: point its import at the source.
  const indexUrl = pathToFileURL(
    fileURLToPath(new URL('../index.ts', import.meta.url)),
  ).href;

  it.each(PROFILE_IDS)('is a valid configuration under %s', async (profile) => {
    const dir = fixture({ type: 'module', name: 'invented-app' });
    const { code } = await run(dir, [
      '--profile',
      profile,
      '--database',
      'node:sqlite',
    ]);
    expect(code).toBe(0);
    const file = join(dir, 'zaehlwerk.config.js');
    writeFileSync(
      file,
      readFileSync(file, 'utf8')
        .replace("from 'zaehlwerk'", `from '${indexUrl}'`)
        .replace("'app.db'", "':memory:'"),
    );
    const module = (await import(
      /* @vite-ignore */ pathToFileURL(file).href
    )) as {
      zw: Zaehlwerk;
      default: Zaehlwerk;
    };
    expect(module.default).toBe(module.zw);
    await module.zw.ready;
    const findings = await module.zw.doctor();
    expect(findings.filter((f) => f.severity === 'error')).toEqual([]);
    await module.zw.close();
  });
});
