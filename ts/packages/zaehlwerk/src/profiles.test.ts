import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadProfiles, parseProfiles } from './profiles.js';

describe('parseProfiles', () => {
  it('parses the real spec/profiles.yaml', () => {
    const p = loadProfiles();
    expect(Object.keys(p)).toEqual([
      'public-site',
      'product',
      'internal-betrvg',
    ]);
    expect(p['public-site'].visitor.identity).toEqual(['ip_ua']);
    expect(p['product'].visitor.identity).toEqual(['user_id', 'ip_ua']);
    expect(p['internal-betrvg'].time_resolution).toBe('day');
    expect(p['internal-betrvg'].raw_retention).toBe('day_close');
    expect(p['internal-betrvg'].k.min).toBe(5);
    expect(p['public-site'].raw_retention).toBe(30);
  });

  it('rejects a missing field with a clear message', () => {
    const text = readFileSync(
      new URL('../../../../spec/profiles.yaml', import.meta.url),
      'utf8',
    );
    const broken = text.replace('    time_resolution: day\n', '');
    expect(() => parseProfiles(broken)).toThrow(
      /profiles\.internal-betrvg\.time_resolution/,
    );
  });

  it('rejects a wrong value', () => {
    const text = readFileSync(
      new URL('../../../../spec/profiles.yaml', import.meta.url),
      'utf8',
    );
    const broken = text.replace('identity: [ip_ua]', 'identity: [cookie]');
    expect(() => parseProfiles(broken)).toThrow(/identity\[0\]/);
  });

  it('rejects a missing profile and a non-mapping document', () => {
    expect(() => parseProfiles('profiles: {}')).toThrow(
      /profiles\.public-site/,
    );
    expect(() => parseProfiles('- a')).toThrow(/document/);
  });
});
