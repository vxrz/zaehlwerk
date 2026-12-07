import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parse } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { describeConfiguration } from '../compliance/describe.js';
import { renderCompliance } from '../compliance/render.js';
import {
  PROFILE_ALIASES,
  PROFILE_NAMES,
  ProfileError,
  customProfile,
  loadProfiles,
  parseProfiles,
} from '../profiles.js';
import type { ZaehlwerkConfig } from './config.js';
import { ZaehlwerkConfigError } from './config.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';

// Decision 0011: internal-betrvg is the earlier name of workforce.

const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

function refused(config: Partial<ZaehlwerkConfig>): string | undefined {
  try {
    open.push(
      createZaehlwerk({
        profile: 'internal-betrvg',
        database: new DatabaseSync(':memory:'),
        ...config,
      }),
    );
  } catch (e) {
    if (e instanceof ZaehlwerkConfigError) return e.setting;
    throw e;
  }
  return undefined;
}

function doc(): Record<string, unknown> {
  const yaml = new URL('../../../../../spec/profiles.yaml', import.meta.url);
  return parse(readFileSync(yaml, 'utf8')) as Record<string, unknown>;
}

describe('the earlier profile name internal-betrvg', () => {
  it('is listed in spec/profiles.yaml as an alias of workforce', () => {
    expect(doc().aliases).toEqual({ 'internal-betrvg': 'workforce' });
    expect(PROFILE_ALIASES).toEqual(['internal-betrvg']);
    expect(PROFILE_NAMES).toContain('internal-betrvg');
  });

  it('loads as the same profile object as workforce', () => {
    const p = loadProfiles();
    expect(p['internal-betrvg']).toBe(p.workforce);
  });

  it('is refused in the profiles document when missing, unknown or pointing nowhere', () => {
    const bad = (aliases: unknown): string => {
      try {
        parseProfiles({ ...doc(), aliases });
      } catch (e) {
        if (e instanceof ProfileError) return e.path;
        throw e;
      }
      return 'accepted';
    };
    expect(bad(undefined)).toBe('aliases');
    expect(bad({})).toBe('aliases.internal-betrvg');
    expect(bad({ 'internal-betrvg': 'gone' })).toBe('aliases.internal-betrvg');
    expect(bad({ 'internal-betrvg': 'workforce', old: 'product' })).toBe(
      'aliases.old',
    );
  });

  it('enforces the workforce rules as the profile setting', () => {
    expect(refused({})).toBeUndefined();
    expect(refused({ k: 4 })).toBe('k');
    expect(refused({ collector: true })).toBe('collector');
    expect(
      refused({ collector: { routes: ['/processes/:id'] } }),
    ).toBeUndefined();
  });

  it('can be extended by a custom profile, and cannot be its id', () => {
    const p = loadProfiles();
    const ext = customProfile(
      { id: 'small-team', for: 'A team of eight', extends: 'internal-betrvg' },
      p,
    );
    expect(ext.extends).toBe('internal-betrvg');
    expect(ext.profile).toEqual({ ...p.workforce, for: 'A team of eight' });
    for (const id of ['internal-betrvg', 'workforce'])
      expect(() =>
        customProfile({ id, for: 'x', extends: 'product' }, p),
      ).toThrow(/profile\.id must be different from the built-in profiles/);
  });

  it('keeps its name, and so its fingerprint, in the compliance description', () => {
    const old = describeConfiguration({ profile: 'internal-betrvg' });
    const now = describeConfiguration({ profile: 'workforce' });
    expect(old.profile.id).toBe('internal-betrvg');
    expect(now.profile.id).toBe('workforce');
    const { profile: a, fingerprint: fa, ...restOld } = old;
    const { profile: b, fingerprint: fb, ...restNow } = now;
    expect(restOld).toEqual(restNow);
    expect({ ...a, id: 'workforce' }).toEqual(b);
    expect(fa).not.toBe(fb);
    for (const locale of ['en', 'de'] as const)
      expect(renderCompliance(old, { locale })).toBe(
        renderCompliance(now, { locale })
          .replaceAll('`workforce`', '`internal-betrvg`')
          .replace(fb, fa),
      );
  });
});
