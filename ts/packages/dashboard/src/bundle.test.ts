import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUDGET = 60 * 1000; // 60 kB gzipped (design "Budget")

describe('bundle', () => {
  it('is one ES module under 60 kB gzipped, Lit included', async () => {
    await build({ root, logLevel: 'silent' });
    const file = readFileSync(
      join(root, 'dist', 'zaehlwerk-dashboard.js'),
      'utf8',
    );
    const size = gzipSync(file).length;
    console.info(`dashboard bundle: ${String(size)} bytes gzipped`);
    expect(file).not.toMatch(/from\s*["']lit/); // Lit is inlined
    expect(file).toContain('zaehlwerk-dashboard');
    expect(size).toBeLessThan(BUDGET);
  }, 60_000);
});
