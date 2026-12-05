import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateManifest, runManifestCli, writeManifest } from './manifest.js';

let tmp = '';
let app = '';
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'zw-next-'));
  app = join(tmp, 'app');
  mkdirSync(app);
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function tree(files: string[]): void {
  for (const f of files) {
    mkdirSync(dirname(join(app, f)), { recursive: true });
    writeFileSync(join(app, f), '');
  }
}

const FILES = [
  'page.tsx',
  'layout.tsx',
  'about/page.tsx',
  '(shop)/products/page.tsx',
  '(shop)/products/[id]/page.tsx',
  '(shop)/products/[id]/edit/page.jsx',
  'docs/[[...slug]]/page.mdx',
  'files/[...path]/page.ts',
  '[...rest]/page.tsx',
  '@modal/(.)products/[id]/page.tsx',
  '@modal/page.tsx',
  '_lib/page.tsx',
  'api/zw/[[...zw]]/route.ts',
  'about/page.test.tsx',
  'node_modules/dep/page.tsx',
];

describe('generateManifest', () => {
  it('lists the templates of an app tree, sorted and without duplicates', () => {
    tree(FILES);
    expect(generateManifest(app)).toEqual([
      '/',
      '/about',
      '/docs',
      '/docs/*',
      '/files/*',
      '/products',
      '/products/:id',
      '/products/:id/edit',
    ]);
  });

  it('is empty for an empty tree and takes page extensions', () => {
    expect(generateManifest(app)).toEqual([]);
    tree(['a/page.vue', 'b/page.tsx']);
    expect(generateManifest(app, { pageExtensions: ['vue'] })).toEqual(['/a']);
  });

  it('does not follow symbolic links', () => {
    tree(['a/page.tsx']);
    symlinkSync(join(app, 'a'), join(app, 'loop'));
    expect(generateManifest(app)).toEqual(['/a']);
  });

  it('fails for a missing folder', () => {
    expect(() => generateManifest(join(tmp, 'nope'))).toThrow(/ENOENT/);
  });
});

describe('writeManifest and the command', () => {
  it('writes JSON that round-trips', () => {
    tree(FILES);
    const out = join(tmp, 'zw-manifest.json');
    const list = writeManifest(app, out);
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual(list);
    expect(readFileSync(out, 'utf8').endsWith('\n')).toBe(true);
  });

  it('prints a summary and rejects a wrong call with the usage', () => {
    tree(['page.tsx', 'a/page.tsx']);
    const out = join(tmp, 'm.json');
    expect(runManifestCli([app, out])).toContain('2 route templates');
    expect(() => runManifestCli([app])).toThrow(/Usage/);
    expect(() => runManifestCli([app, out, 'extra'])).toThrow(/Usage/);
  });

  it('lists the page files that give no template', () => {
    tree(['a/page.tsx', '[user-id]/page.tsx', '_x/page.tsx', 'a/layout.tsx']);
    const text = runManifestCli([app, join(tmp, 'm.json')]);
    expect(text).toContain('1 route templates');
    expect(text.split('\n').slice(1)).toEqual([
      '2 page files have no template (give them <Pageview route> if they should count):',
      '  [user-id]/page.tsx',
      '  _x/page.tsx',
    ]);
  });

  it('runs as a process', () => {
    tree(['page.tsx', 'a/[id]/page.tsx']);
    const out = join(tmp, 'm.json');
    const cli = join(import.meta.dirname, '..', '..', 'dist', 'next', 'cli.js');
    execFileSync('node', [cli, app, out]);
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual(['/', '/a/:id']);
    expect(() => execFileSync('node', [cli], { stdio: 'pipe' })).toThrow(
      /Usage/,
    );
  });
});
