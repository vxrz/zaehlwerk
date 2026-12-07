import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The build (npm test builds first) writes dist/browser/integrity.json.
const pkgDir = new URL('../../', import.meta.url);

describe('beacon integrity', () => {
  it('is the sha384 of the built beacon', () => {
    const meta = JSON.parse(
      readFileSync(
        fileURLToPath(new URL('dist/browser/integrity.json', pkgDir)),
        'utf8',
      ),
    ) as { file: string; integrity: string };
    expect(meta.file).toBe('dist/browser/index.js');
    const built = readFileSync(fileURLToPath(new URL(meta.file, pkgDir)));
    expect(meta.integrity).toBe(
      `sha384-${createHash('sha384').update(built).digest('base64')}`,
    );
    expect(meta.integrity).toMatch(/^sha384-[A-Za-z0-9+/]{64}$/);
  });

  it('is exported as zaehlwerk/browser/integrity.json', () => {
    const pkg = JSON.parse(
      readFileSync(fileURLToPath(new URL('package.json', pkgDir)), 'utf8'),
    ) as { exports: Record<string, unknown> };
    expect(pkg.exports['./browser/integrity.json']).toBe(
      './dist/browser/integrity.json',
    );
  });
});
