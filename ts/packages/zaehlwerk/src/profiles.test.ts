import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  PROFILE_FIELDS,
  ProfileError,
  customProfile,
  loadProfiles,
  parseProfiles,
} from './profiles.js';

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

  it('reads the Web Vitals rule and refuses a floor below 2', () => {
    const text = readFileSync(repoYaml, 'utf8');
    const p = parseProfiles(parse(text));
    expect(p['public-site'].collector.web_vitals).toEqual({
      allowed: true,
      min_k: 5,
    });
    expect(p['internal-betrvg'].collector.web_vitals.allowed).toBe(false);
    const low = text.replace(
      'web_vitals: { allowed: true, min_k: 5 }',
      'web_vitals: { allowed: true, min_k: 1 }',
    );
    expect(() => parseProfiles(parse(low))).toThrow(
      /profiles\.public-site\.collector\.web_vitals\.min_k/,
    );
  });

  it('rejects a missing profile and a non-mapping document', () => {
    expect(() => parseProfiles(parse('profiles: {}'))).toThrow(
      /profiles\.public-site/,
    );
    expect(() => parseProfiles(parse('- a'))).toThrow(/document/);
  });
});

describe('customProfile', () => {
  const builtIn = loadProfiles();
  const path = (input: unknown) => {
    try {
      customProfile(input, builtIn);
    } catch (e) {
      if (e instanceof ProfileError) return e.path;
      throw e;
    }
    return undefined;
  };
  const base = { id: 'ops', for: 'Operations console' };

  it('fills every field not given from the profile it extends', () => {
    const c = customProfile(
      {
        ...base,
        extends: 'internal-betrvg',
        k: { default: 3, min: 3 },
        query: { suppressed_rows: 'show' },
      },
      builtIn,
    );
    expect(c.id).toBe('ops');
    expect(c.extends).toBe('internal-betrvg');
    expect(c.profile).toEqual({
      ...builtIn['internal-betrvg'],
      for: 'Operations console',
      k: { default: 3, min: 3 },
      query: { suppressed_rows: 'show' },
    });
  });

  it('merges nested fields key by key and replaces lists', () => {
    const c = customProfile(
      { ...base, extends: 'product', visitor: { identity: ['ip_ua'] } },
      builtIn,
    );
    expect(c.profile.visitor).toEqual({
      identity: ['ip_ua'],
      hash_kept: 'with_raw_events',
    });
  });

  it('accepts a full profile without extends, with the guarantees filled in', () => {
    const full = { ...builtIn['public-site'] } as Record<string, unknown>;
    delete full.device_storage;
    delete full.per_person_views;
    const c = customProfile({ ...full, ...base }, builtIn);
    expect(c.extends).toBeUndefined();
    expect(c.profile).toEqual({ ...builtIn['public-site'], for: base.for });
  });

  it('requires every field without extends', () => {
    expect(path(base)).toBe('profile.visitor');
  });

  it('refuses an id that is a built-in profile or not a plain name', () => {
    expect(path({ ...base, id: 'product', extends: 'product' })).toBe(
      'profile.id',
    );
    expect(path({ ...base, id: 'Ops Tool', extends: 'product' })).toBe(
      'profile.id',
    );
    expect(path({ ...base, for: ' ', extends: 'product' })).toBe('profile.for');
    expect(path({ ...base, extends: 'intranet' })).toBe('profile.extends');
  });

  it('refuses unknown fields, also nested ones', () => {
    expect(path({ ...base, extends: 'product', kk: 1 })).toBe('profile.kk');
    expect(path({ ...base, extends: 'product', k: { minimum: 2 } })).toBe(
      'profile.k.minimum',
    );
  });

  it('keeps the technical guarantees', () => {
    const p = { ...base, extends: 'public-site' };
    expect(path({ ...p, per_person_views: true })).toBe(
      'profile.per_person_views',
    );
    expect(path({ ...p, device_storage: 'local' })).toBe(
      'profile.device_storage',
    );
    expect(path({ ...p, k: { default: 0, min: 0 } })).toBe('profile.k.min');
  });

  it('refuses fields that disagree with each other', () => {
    const p = { ...base, extends: 'product' };
    expect(path({ ...p, k: { default: 2, min: 3 } })).toBe('profile.k.default');
    expect(path({ ...p, time_resolution: 'day' })).toBe(
      'profile.rollups.hour.enabled',
    );
    expect(path({ ...p, rollups: { day: { enabled: false } } })).toBe(
      'profile.rollups.day.enabled',
    );
    expect(path({ ...p, rollups: { day: { retention_months: 0 } } })).toBe(
      'profile.rollups.day.retention_months',
    );
    expect(path({ ...p, raw_retention: 0 })).toBe('profile.raw_retention');
    expect(path({ ...p, country: { allowed: false, default: true } })).toBe(
      'profile.country.default',
    );
    expect(path({ ...p, access_log: { enabled: false } })).toBe(
      'profile.access_log.enabled',
    );
    expect(path({ ...p, visitor: { identity: [] } })).toBe(
      'profile.visitor.identity',
    );
  });

  it('refuses keys that could reach a prototype, top-level and nested', () => {
    const p = '"id":"ops","for":"Ops","extends":"product"';
    expect(path(JSON.parse(`{${p},"__proto__":{"k":{"min":0}}}`))).toBe(
      'profile.__proto__',
    );
    expect(
      path(JSON.parse(`{${p},"k":{"__proto__":{"default":0,"min":0}}}`)),
    ).toBe('profile.k.__proto__');
    expect(path(JSON.parse(`{${p},"visitor":{"constructor":{}}}`))).toBe(
      'profile.visitor.constructor',
    );
  });

  it('takes for as one line of text', () => {
    const p = { ...base, extends: 'product' };
    expect(path({ ...p, for: 'Ops\n# Injected heading' })).toBe('profile.for');
    expect(path({ ...p, for: 'x'.repeat(121) })).toBe('profile.for');
    expect(path({ ...p, for: 'Für das Betriebsteam' })).toBeUndefined();
  });

  it('refuses hourly figures when day close deletes the raw events', () => {
    const hourly = {
      ...base,
      extends: 'internal-betrvg',
      time_resolution: 'hour',
      rollups: { hour: { enabled: true, retention_months: 3 } },
    };
    expect(path(hourly)).toBe('profile.rollups.hour.enabled');
    // Hashes kept until day close are fine: hourly figures count events only.
    expect(path({ ...hourly, raw_retention: 7 })).toBeUndefined();
  });

  it('allows the weakest profile the guarantees leave', () => {
    const c = customProfile(
      {
        ...base,
        extends: 'product',
        k: { default: 1, min: 1 },
        access_log: { enabled: false, required: false, exportable: false },
        country: { allowed: true, default: true },
      },
      builtIn,
    );
    expect(c.profile.k).toEqual({ default: 1, min: 1 });
  });
});

describe('spec/profile.schema.json', () => {
  const schema = JSON.parse(
    readFileSync(
      new URL('../../../../spec/profile.schema.json', import.meta.url),
      'utf8',
    ),
  ) as {
    required: string[];
    properties: Record<string, { required?: string[] }>;
  };

  it('lists the fields the parser reads, and each built-in profile has them', () => {
    expect([...schema.required].sort()).toEqual([...PROFILE_FIELDS].sort());
    const doc = readRepoYaml() as {
      profiles: Record<string, Record<string, unknown>>;
    };
    for (const p of Object.values(doc.profiles)) {
      expect(Object.keys(p).sort()).toEqual([...PROFILE_FIELDS].sort());
      for (const [field, spec] of Object.entries(schema.properties))
        if (spec.required !== undefined)
          expect(Object.keys(p[field] as object).sort()).toEqual(
            [...spec.required].sort(),
          );
    }
  });
});
