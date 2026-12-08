import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { sqliteAsync } from '../db/sqlite-async.fixture.js';
import { sqliteSync } from '../db/sqlite.js';
import type { ProfileId } from '../profiles.js';
import {
  CONFIG_SETTINGS,
  ZaehlwerkConfigError,
  resolveConfig,
} from './config.js';

const database = new DatabaseSync(':memory:');
const fn = () => null;

function refused(config: Record<string, unknown>): string {
  try {
    resolveConfig(config);
  } catch (e) {
    if (e instanceof ZaehlwerkConfigError) {
      expect(e.code).toBe('invalid_config');
      expect(e.message).toContain(e.setting);
      return e.setting;
    }
    throw e;
  }
  throw new Error('expected the configuration to be refused');
}

describe('resolveConfig', () => {
  it('applies the defaults from the spec', () => {
    const c = resolveConfig({ profile: 'product', database });
    expect(c).toMatchObject({
      profileId: 'product',
      app: 'default',
      tablePrefix: 'zw_',
      basePath: '/zw',
      maxPeriodDays: 366,
      k: 5,
      retention: {},
      props: {},
      events: [],
      modules: { depth: 1 },
      exclude: [],
      views: 'html',
      trustProxy: false,
      collector: false,
      jobs: 'auto',
      accessLog: true,
      dashboard: {},
    });
    expect(c.authorize({}, 'view')).toBe(false);
    expect(resolveConfig({ profile: 'public-site', database }).accessLog).toBe(
      false,
    );
    expect(
      resolveConfig({ profile: 'product', database, basePath: '/admin/zw/' })
        .basePath,
    ).toBe('/admin/zw');
  });

  it('accepts what the profile allows', () => {
    const c = resolveConfig({
      profile: 'internal-betrvg',
      database,
      k: 10,
      retention: { rollupDayMonths: 12 },
      collector: { routes: ['/processes'], rateLimit: 30 },
      identify: fn,
      trustProxy: ['10.0.0.1'],
      routes: { exclude: ['/health*', /^\/internal\//] },
      views: 'none',
      jobs: 'manual',
      props: { 'process.run_started': ['trigger'] },
      events: ['report.exported'],
      modules: { depth: 2 },
      dashboard: { locale: 'de' },
    });
    expect(c.collector).toEqual({ routes: ['/processes'], rateLimit: 30 });
    expect(c.k).toBe(10);
  });

  const cases: [ProfileId, Record<string, unknown>, string][] = [
    ['internal-betrvg', { k: 4 }, 'k'],
    ['product', { k: 0 }, 'k'],
    ['product', { k: 2.5 }, 'k'],
    [
      'internal-betrvg',
      { retention: { rollupDayMonths: 26 } },
      'retention.rollupDayMonths',
    ],
    [
      'product',
      { retention: { rollupHourMonths: 14 } },
      'retention.rollupHourMonths',
    ],
    ['product', { retention: { rawDays: 31 } }, 'retention.rawDays'],
    ['internal-betrvg', { retention: { rawDays: 1 } }, 'retention.rawDays'],
    ['product', { retention: { forever: true } }, 'retention.forever'],
    ['internal-betrvg', { country: fn }, 'country'],
    ['product', { country: 'DE' }, 'country'],
    ['internal-betrvg', { utmSource: true }, 'utmSource'],
    ['internal-betrvg', { utmSource: { allow: [] } }, 'utmSource'],
    ['product', { utmSource: 'yes' }, 'utmSource'],
    ['product', { utmSource: null }, 'utmSource'],
    ['product', { utmSource: { allow: ['a'], deny: [] } }, 'utmSource.deny'],
    ['product', { utmSource: { allow: 'news' } }, 'utmSource.allow'],
    ['product', { utmSource: { allow: ['a@b.example'] } }, 'utmSource.allow'],
    ['product', { utmSource: { allow: [3] } }, 'utmSource.allow'],
    ['product', { props: { x: ['$zw.utm_source'] } }, 'props.x'],
    ['product', { props: { x: ['$zw.later'] } }, 'props.x'],
    // Free campaign values only from k 5 up (decision 0014).
    ['product', { k: 4, utmSource: true }, 'utmSource.allow'],
    ['public-site', { utmSource: true }, 'utmSource.allow'],
    ['public-site', { utmSource: {} }, 'utmSource.allow'],
    ['internal-betrvg', { accessLog: false }, 'accessLog'],
    ['product', { accessLog: false }, 'accessLog'],
    ['public-site', { identify: fn }, 'identify'],
    ['product', { identify: 'user' }, 'identify'],
    ['internal-betrvg', { collector: true }, 'collector'],
    [
      'internal-betrvg',
      { collector: { origins: ['https://a.example'] } },
      'collector',
    ],
    ['product', { collector: { routes: '/x' } }, 'collector.routes'],
    ['product', { collector: { rateLimit: 0 } }, 'collector.rateLimit'],
    ['product', { collector: { rateLimitKey: 'x' } }, 'collector.rateLimitKey'],
    [
      'product',
      { collector: { rateLimitPerAddress: 0 } },
      'collector.rateLimitPerAddress',
    ],
    [
      'product',
      { collector: { rateLimitPerAddress: 1.5 } },
      'collector.rateLimitPerAddress',
    ],
    ['product', { collector: { cors: true } }, 'collector.cors'],
    ['product', { collector: 'yes' }, 'collector'],
    ['product', { trustProxy: true }, 'trustProxy'],
    ['product', { trustProxy: 0 }, 'trustProxy'],
    ['product', { trustProxy: [''] }, 'trustProxy'],
    ['product', { trustProxy: 17 }, 'trustProxy'],
    ['product', { app: 'a'.repeat(65) }, 'app'],
    ['product', { accessLog: 'yes' }, 'accessLog'],
    ['product', { props: { '': ['x'] } }, 'props'],
    [
      'product',
      { collector: { origins: 'https://a.example' } },
      'collector.origins',
    ],
    ['product', { collector: { bodyLimit: -1 } }, 'collector.bodyLimit'],
    ['product', { collector: { bodyLimit: 65_537 } }, 'collector.bodyLimit'],
    ['product', { modules: 2 }, 'modules.depth'],
    ['product', { routes: ['/health'] }, 'routes'],
    ['product', { views: 'pages' }, 'views'],
    ['product', { bots: 'separate' }, 'bots'],
    ['product', { bots: 'count' }, 'bots'],
    ['product', { jobs: 'cron' }, 'jobs'],
    ['product', { app: '' }, 'app'],
    ['product', { tablePrefix: 'Zw-' }, 'tablePrefix'],
    ['product', { basePath: 'zw' }, 'basePath'],
    ['product', { maxPeriodDays: 0 }, 'maxPeriodDays'],
    ['product', { maxPeriodDays: 1.5 }, 'maxPeriodDays'],
    ['product', { maxPeriodDays: '30' }, 'maxPeriodDays'],
    ['product', { basePath: '/a?b' }, 'basePath'],
    ['product', { props: { run: 'trigger' } }, 'props.run'],
    ['product', { props: [] }, 'props'],
    ['product', { events: [1] }, 'events'],
    ['product', { modules: { depth: 0 } }, 'modules.depth'],
    ['product', { routes: { exclude: [3] } }, 'routes.exclude'],
    ['product', { routes: { include: [] } }, 'routes.include'],
    ['product', { authorize: true }, 'authorize'],
    ['product', { onAccess: 'log' }, 'onAccess'],
    ['product', { onWarning: 'log' }, 'onWarning'],
    ['product', { now: 1_700_000_000_000 }, 'now'],
    ['product', { dashboard: { locale: 'fr' } }, 'dashboard.locale'],
    ['product', { dashboard: { colour: 'red' } }, 'dashboard.colour'],
    ['product', { dashboard: { title: '' } }, 'dashboard.title'],
    ['product', { dashboard: { title: 7 } }, 'dashboard.title'],
    ['product', { dashboard: { title: 'x'.repeat(201) } }, 'dashboard.title'],
    ['product', { dashboard: { theme: 'dark' } }, 'dashboard.theme'],
    [
      'product',
      { dashboard: { theme: { color: 'red' } } },
      'dashboard.theme.color',
    ],
    [
      'product',
      { dashboard: { theme: { '--zw-A': 'red' } } },
      'dashboard.theme.--zw-A',
    ],
    [
      'product',
      {
        dashboard: { theme: { '--zw-accent': 'red; } body { display: none' } },
      },
      'dashboard.theme.--zw-accent',
    ],
    [
      'product',
      { dashboard: { theme: { '--zw-accent': 'red</style>' } } },
      'dashboard.theme.--zw-accent',
    ],
    [
      'product',
      { dashboard: { theme: { '--zw-accent': 'red /* x' } } },
      'dashboard.theme.--zw-accent',
    ],
    [
      'product',
      { dashboard: { theme: { '--zw-font': '"Inter"' } } },
      'dashboard.theme.--zw-font',
    ],
    [
      'product',
      { dashboard: { theme: { '--zw-accent': '' } } },
      'dashboard.theme.--zw-accent',
    ],
    ['product', { trackEverything: true }, 'trackEverything'],
  ];
  it.each(cases)('under %s refuses %j naming %s', (profile, extra, setting) => {
    expect(refused({ profile, database, ...extra })).toBe(setting);
  });

  it('resolves utmSource off by default, on, or with a normalised allow-list', () => {
    const base = { profile: 'product', database } as const;
    expect(resolveConfig(base).utmSource).toBe(false);
    expect(resolveConfig({ ...base, utmSource: false }).utmSource).toBe(false);
    expect(resolveConfig({ ...base, utmSource: true }).utmSource).toEqual({});
    expect(
      resolveConfig({
        ...base,
        utmSource: { allow: [' Newsletter', 'partner', 'newsletter'] },
      }).utmSource,
    ).toEqual({ allow: ['newsletter', 'partner'] });
    expect(
      resolveConfig({
        profile: 'internal-betrvg',
        database,
        utmSource: false,
      }).utmSource,
    ).toBe(false);
  });

  it('accepts host prop keys with $ outside the reserved $zw. prefix', () => {
    const c = resolveConfig({
      profile: 'product',
      database,
      props: { x: ['$own', '$zw', 'zw.a'] },
    });
    expect(c.props.x).toEqual(['$own', '$zw', 'zw.a']);
  });

  it('takes free campaign values from k 5 up, and an allow-list at any k', () => {
    for (const k of [1, 4])
      expect(
        resolveConfig({
          profile: 'public-site',
          database,
          k,
          utmSource: { allow: ['newsletter'] },
        }).utmSource,
      ).toEqual({ allow: ['newsletter'] });
    expect(
      resolveConfig({ profile: 'public-site', database, k: 5, utmSource: true })
        .utmSource,
    ).toEqual({});
    try {
      resolveConfig({ profile: 'product', database, k: 2, utmSource: true });
    } catch (e) {
      expect((e as Error).message).toMatch(/one recipient/);
      expect((e as Error).message).toContain('utmSource.allow');
    }
    expect.assertions(5);
  });

  it('refuses a missing or unknown profile and a missing database', () => {
    expect(refused({ database })).toBe('profile');
    expect(refused({ profile: 'everything', database })).toBe('profile');
    expect(refused({ profile: 'product' })).toBe('database');
    expect(() => resolveConfig(null)).toThrow(ZaehlwerkConfigError);
  });

  describe('database.dialect', () => {
    const sync = sqliteSync(new DatabaseSync(':memory:'));
    const asyncEx = sqliteAsync(sync);

    it.each([
      ['sync', { sync }],
      ['async', { async: asyncEx }],
    ])('accepts sqlite and postgres with { %s }', (_kind, ex) => {
      for (const dialect of ['sqlite', 'postgres'] as const) {
        const c = resolveConfig({
          profile: 'product',
          database: { ...ex, dialect } as never,
        });
        expect((c.database as { dialect?: string }).dialect).toBe(dialect);
      }
    });

    it('is optional, also when given as undefined', () => {
      for (const db of [{ sync, dialect: undefined }, { sync }])
        expect(() =>
          resolveConfig({ profile: 'product', database: db }),
        ).not.toThrow();
    });

    it.each(['mysql', 'SQLite', '', null, 3, {}])(
      'refuses the unknown dialect %j naming database',
      (dialect) => {
        for (const ex of [{ sync }, { async: asyncEx }])
          expect(
            refused({ profile: 'product', database: { ...ex, dialect } }),
          ).toBe('database');
      },
    );

    it('refuses a dialect on a driver object, which has its own', () => {
      expect(
        refused({
          profile: 'product',
          database: Object.assign(new DatabaseSync(':memory:'), {
            dialect: 'sqlite',
          }),
        }),
      ).toBe('database');
      expect(
        refused({
          profile: 'product',
          database: { query: () => 1, connect: () => 1, dialect: 'postgres' },
        }),
      ).toBe('database');
    });
  });

  it('lists exactly the settings of the spec configuration table', () => {
    const spec = readFileSync(
      new URL('../../../../../spec/SPEC.md', import.meta.url),
      'utf8',
    );
    const table = spec.slice(spec.indexOf('| Setting | Default | Notes |'));
    const rows = table.slice(0, table.indexOf('\n\n')).split('\n').slice(2);
    const names = rows.flatMap((row) =>
      [...(row.split('|')[1] ?? '').matchAll(/`([A-Za-z]+)`/g)].map(
        (m) => m[1],
      ),
    );
    expect(names).toEqual([...CONFIG_SETTINGS]);
  });
});
