import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { loadProfiles, parseProfiles } from './profiles.js';

const repoYaml = new URL('../../../../spec/profiles.yaml', import.meta.url);

/** The repository's spec/profiles.yaml, parsed in the test (dev-only yaml). */
function readRepoYaml(): unknown {
  const doc: unknown = parse(readFileSync(repoYaml, 'utf8'));
  return doc;
}

describe('parseProfiles', () => {
  it('loads the real profiles from the shipped spec/profiles.json', () => {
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
    // Decision 0007: only internal-betrvg leaves rows below k out.
    expect(p['public-site'].query.suppressed_rows).toBe('show');
    expect(p['product'].query.suppressed_rows).toBe('show');
    expect(p['internal-betrvg'].query.suppressed_rows).toBe('hide');
  });

  it('rejects an unknown or missing suppressed_rows', () => {
    const text = readFileSync(repoYaml, 'utf8');
    const wrong = text.replace(
      'query: { suppressed_rows: hide }',
      'query: { suppressed_rows: blur }',
    );
    expect(() => parseProfiles(parse(wrong))).toThrow(
      /internal-betrvg\.query\.suppressed_rows/,
    );
    const missing = text.replace('    query: { suppressed_rows: hide }\n', '');
    expect(() => parseProfiles(parse(missing))).toThrow(
      /internal-betrvg\.query/,
    );
  });

  it('keeps spec/profiles.json identical to spec/profiles.yaml', () => {
    const built: unknown = JSON.parse(
      readFileSync(new URL('../spec/profiles.json', import.meta.url), 'utf8'),
    );
    expect(built).toEqual(readRepoYaml());
  });

  it('accepts the JSON text of the document', () => {
    const json = readFileSync(
      new URL('../spec/profiles.json', import.meta.url),
      'utf8',
    );
    expect(parseProfiles(json)).toEqual(loadProfiles());
  });

  it('rejects text that is not JSON', () => {
    expect(() => parseProfiles('{ profiles: ')).toThrow(
      /profiles: document must be valid JSON/,
    );
  });

  it('loads an explicit JSON path', () => {
    const built = fileURLToPath(
      new URL('../spec/profiles.json', import.meta.url),
    );
    expect(loadProfiles(built)).toEqual(loadProfiles());
  });

  it('refuses a YAML path with a clear message', () => {
    const yamlPath = fileURLToPath(repoYaml);
    expect(() => loadProfiles(yamlPath)).toThrow(/runtime reads JSON only/);
    expect(() => loadProfiles('profiles.yml')).toThrow(/is YAML/);
  });

  it('rejects a missing field with a clear message', () => {
    const text = readFileSync(repoYaml, 'utf8');
    const broken = text.replace('    time_resolution: day\n', '');
    expect(() => parseProfiles(parse(broken))).toThrow(
      /profiles\.internal-betrvg\.time_resolution/,
    );
  });

  it('rejects a wrong value', () => {
    const text = readFileSync(repoYaml, 'utf8');
    const broken = text.replace('identity: [ip_ua]', 'identity: [cookie]');
    expect(() => parseProfiles(parse(broken))).toThrow(/identity\[0\]/);
  });

  it('rejects a missing profile and a non-mapping document', () => {
    expect(() => parseProfiles(parse('profiles: {}'))).toThrow(
      /profiles\.public-site/,
    );
    expect(() => parseProfiles(parse('- a'))).toThrow(/document/);
  });
});
