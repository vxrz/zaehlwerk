import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUDGET = 70 * 1000; // 70 kB gzipped (design "Budget")

describe('bundle', () => {
  it('is one ES module under 70 kB gzipped, Lit included', async () => {
    // Its own output directory: the core's build writes dist/ meanwhile.
    const outDir = mkdtempSync(join(tmpdir(), 'zw-bundle-'));
    let file: string;
    try {
      await build({
        root,
        logLevel: 'silent',
        build: { outDir, emptyOutDir: true },
      });
      file = readFileSync(join(outDir, 'zaehlwerk-dashboard.js'), 'utf8');
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
    const size = gzipSync(file).length;
    console.info(`dashboard bundle: ${String(size)} bytes gzipped`);
    expect(file).not.toMatch(/from\s*["']lit/); // Lit is inlined
    expect(file).toContain('zaehlwerk-dashboard');
    expect(file).toContain('zaehlwerk-chart'); // embeddable charts, same file
    expect(size).toBeLessThan(BUDGET);
  }, 60_000);
});
