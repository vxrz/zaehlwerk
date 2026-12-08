import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { describeConfiguration } from './describe.js';
import type { DescribableConfig } from './describe.js';
import { renderCompliance } from './render.js';
import type { ComplianceLocale } from './render.js';

const fn = () => undefined;

/** Steward's configuration from spec/compliance, with its functions. */
function stewardConfig(): DescribableConfig {
  const file = new URL(
    '../../../../../spec/compliance/steward.internal-betrvg.json',
    import.meta.url,
  );
  const { config } = JSON.parse(readFileSync(file, 'utf8')) as {
    config: Record<string, unknown>;
  };
  return {
    ...config,
    authorize: fn,
    onAccess: fn,
  } as unknown as DescribableConfig;
}

/** The description with a fixed version, so a release leaves the snapshots alone. */
function pinned(config: DescribableConfig) {
  const d = describeConfiguration(config);
  return { ...d, software: { ...d.software, version: '0.0.0-test' } };
}

const LOCALES: ComplianceLocale[] = ['en', 'de'];
const PROFILES = ['public-site', 'product', 'internal-betrvg'] as const;

const headings = (md: string) =>
  md
    .split('\n')
    .filter((l) => l.startsWith('#'))
    .map((l) => l.replace(/^#+ /, ''));

describe('renderCompliance', () => {
  it.each(LOCALES)(
    'marks events with no person behind them in sections 1, 2, 3 and 5 (%s)',
    async (locale) => {
      const md = renderCompliance(
        pinned({
          ...stewardConfig(),
          eventsWithoutPerson: ['monitor.check_ran'],
        }),
        { locale },
      );
      await expect(md).toMatchFileSnapshot(
        `./__snapshots__/without-person.internal-betrvg.${locale}.md`,
      );
    },
  );

  it.each(LOCALES)('renders a custom profile (%s)', async (locale) => {
    const md = renderCompliance(
      pinned({
        profile: {
          id: 'small-team',
          for: 'Tools used by a team of eight',
          extends: 'internal-betrvg',
          k: { default: 3, min: 3 },
          query: { suppressed_rows: 'show' },
        },
      }),
      { locale },
    );
    await expect(md).toMatchFileSnapshot(
      `./__snapshots__/custom.small-team.${locale}.md`,
    );
  });

  it.each(LOCALES)(
    'says nothing about such events when none are declared (%s)',
    (locale) => {
      const md = renderCompliance(pinned(stewardConfig()), { locale });
      expect(md).not.toMatch(/no person behind|ohne Person dahinter/);
    },
  );

  it.each(LOCALES)(
    'lists goals and funnels, linked within one day only (%s)',
    async (locale) => {
      const file = new URL(
        '../../../../../spec/compliance/funnels.product.json',
        import.meta.url,
      );
      const { config } = JSON.parse(readFileSync(file, 'utf8')) as {
        config: DescribableConfig;
      };
      const md = renderCompliance(pinned(config), { locale });
      await expect(md).toMatchFileSnapshot(
        `./__snapshots__/funnels.product.${locale}.md`,
      );
      expect(md).toMatch(/within one UTC day|innerhalb eines UTC-Tages/);
    },
  );

  it.each(LOCALES)(
    'states a custom profile that allows funnels internal-betrvg refuses (%s)',
    async (locale) => {
      const file = new URL(
        '../../../../../spec/compliance/funnels.works-agreement.json',
        import.meta.url,
      );
      const { config } = JSON.parse(readFileSync(file, 'utf8')) as {
        config: DescribableConfig;
      };
      const md = renderCompliance(pinned(config), { locale });
      await expect(md).toMatchFileSnapshot(
        `./__snapshots__/funnels.works-agreement.${locale}.md`,
      );
      expect(md).toMatch(/works agreement|Betriebsvereinbarung/);
    },
  );

  it.each(LOCALES)(
    'states how entry pages are counted, within one day only (%s)',
    async (locale) => {
      const file = new URL(
        '../../../../../spec/compliance/entry-pages.product.json',
        import.meta.url,
      );
      const { config } = JSON.parse(readFileSync(file, 'utf8')) as {
        config: DescribableConfig;
      };
      const md = renderCompliance(pinned(config), { locale });
      await expect(md).toMatchFileSnapshot(
        `./__snapshots__/entry-pages.product.${locale}.md`,
      );
      expect(md).toMatch(/first hour|ersten Stunde/);
    },
  );

  it.each(LOCALES)(
    'states a custom profile that allows entry pages internal-betrvg refuses (%s)',
    async (locale) => {
      const file = new URL(
        '../../../../../spec/compliance/entry-pages.works-agreement.json',
        import.meta.url,
      );
      const { config } = JSON.parse(readFileSync(file, 'utf8')) as {
        config: DescribableConfig;
      };
      const md = renderCompliance(pinned(config), { locale });
      await expect(md).toMatchFileSnapshot(
        `./__snapshots__/entry-pages.works-agreement.${locale}.md`,
      );
      expect(md).toMatch(
        /does not allow entry pages|erlaubt keine Einstiegsseiten/,
      );
    },
  );

  it.each(LOCALES)(
    'says nothing about entry pages when they are not configured (%s)',
    (locale) => {
      const md = renderCompliance(pinned(stewardConfig()), { locale });
      expect(md).not.toMatch(/Entry pages|Einstiegsseiten/);
    },
  );

  it.each(LOCALES)(
    'says nothing about goals or funnels when none are configured (%s)',
    (locale) => {
      const md = renderCompliance(pinned(stewardConfig()), { locale });
      expect(md).not.toMatch(/Goals:|Funnels:|Ziele:|Trichter:/);
    },
  );

  it.each(LOCALES)("renders Steward's configuration (%s)", async (locale) => {
    const md = renderCompliance(pinned(stewardConfig()), { locale });
    await expect(md).toMatchFileSnapshot(
      `./__snapshots__/steward.internal-betrvg.${locale}.md`,
    );
  });

  it('renders a profile with hourly figures, referrers and raw events kept for days', async () => {
    const md = renderCompliance(
      pinned({ profile: 'public-site', collector: true }),
      { locale: 'en' },
    );
    await expect(md).toMatchFileSnapshot(
      './__snapshots__/defaults.public-site.en.md',
    );
  });

  it('renders product with the overrides it allows (de)', async () => {
    const md = renderCompliance(
      pinned({
        profile: 'product',
        app: 'shop',
        k: 10,
        retention: { rawDays: 1, rollupHourMonths: 1, rollupDayMonths: 12 },
        identify: fn,
        country: fn,
        jobs: 'manual',
        collector: { routes: [] },
      }),
      { locale: 'de' },
    );
    await expect(md).toMatchFileSnapshot(
      './__snapshots__/overrides.product.de.md',
    );
    expect(md).toContain('k = 10');
    expect(md).toContain(
      'Einzelne Ereignisse mit ihrem Besucher-Hashwert: 1 Tag.',
    );
    expect(md).toContain('Stundenzahlen: 1 Monat.');
    expect(md).toContain('Tageszahlen: 12 Monate.');
    expect(md).toContain('für keine Route');
  });

  it('gives the same text whatever the key order of the configuration', () => {
    const config = stewardConfig();
    const reversed = Object.fromEntries(
      Object.entries(config).reverse(),
    ) as unknown as DescribableConfig;
    expect(
      renderCompliance(describeConfiguration(reversed), { locale: 'en' }),
    ).toBe(renderCompliance(describeConfiguration(config), { locale: 'en' }));
  });

  it.each([
    [{ collector: true }, 'for any route template'],
    [{ collector: { routes: fn } }, 'for routes the application accepts'],
    [{ collector: false }, 'Page views from the browser: off.'],
    [{ views: 'none' }, 'Server page views: none.'],
    [{ views: 'all' }, 'every request that matches a route'],
    [{ jobs: 'auto' }, 'Deletion runs automatically in the application.'],
    [
      { jobs: { bind: () => () => Promise.resolve({}) } },
      "workflows in the operator's job system",
    ],
  ] as [Partial<DescribableConfig>, string][])('renders %o', (extra, text) => {
    const md = renderCompliance(
      describeConfiguration({ profile: 'product', ...extra }),
      { locale: 'en' },
    );
    expect(md).toContain(text);
  });

  it.each(LOCALES)(
    'has the same fixed headings for every profile (%s)',
    (locale) => {
      const all = PROFILES.map((profile) =>
        headings(
          renderCompliance(
            describeConfiguration({ profile, accessLog: true }),
            { locale },
          ),
        ),
      );
      expect(all[0]).toHaveLength(8);
      for (const h of all) expect(h).toEqual(all[0]);
    },
  );

  it('leaves the purpose to the operator and claims no legal assessment', () => {
    const d = describeConfiguration({ profile: 'internal-betrvg' });
    const en = renderCompliance(d, { locale: 'en' });
    const de = renderCompliance(d, { locale: 'de' });
    expect(en).toContain('_Purpose: to be filled in by the operator._');
    expect(en).toContain('the legal assessment stays with the parties');
    expect(de).toContain('_Zweck: vom Betreiber zu ergänzen._');
    expect(de).toContain('Die rechtliche Bewertung bleibt bei den Parteien');
  });

  it('names the version and the fingerprint', () => {
    const d = describeConfiguration({ profile: 'product' });
    const md = renderCompliance(d, { locale: 'en' });
    expect(md).toContain(`Zählwerk ${d.software.version}`);
    expect(md).toContain(d.fingerprint);
  });

  it('states the late day close, and what the host must do with manual jobs', () => {
    const md = renderCompliance(
      describeConfiguration({ profile: 'internal-betrvg', jobs: 'manual' }),
      { locale: 'en' },
    );
    expect(md).toContain('salt and single events are still stored');
    expect(md).toContain('must do so at least once a day');
  });

  it('says when no access log is kept, and keeps it out of retention', () => {
    const md = renderCompliance(
      describeConfiguration({ profile: 'public-site' }),
      { locale: 'de' },
    );
    expect(md).toContain('Es wird kein Zugriffsprotokoll geführt.');
    expect(md).not.toContain('exportiert');
    expect(md).not.toContain('Zugriffsprotokoll: Zählwerk');
  });

  it('says when times come from a host clock (#91)', () => {
    const d = describeConfiguration({ profile: 'product', now: () => 0 });
    expect(renderCompliance(d, { locale: 'en' })).toContain(
      'Times come from a clock the application provides',
    );
    expect(renderCompliance(d, { locale: 'de' })).toContain(
      'Zeitangaben stammen aus einer Uhr, die die Anwendung vorgibt',
    );
    const plain = describeConfiguration({ profile: 'product' });
    expect(renderCompliance(plain, { locale: 'en' })).not.toContain(
      'clock the application provides',
    );
  });

  it('addresses no one informally in German', () => {
    const md = renderCompliance(describeConfiguration(stewardConfig()), {
      locale: 'de',
    });
    expect(md).not.toMatch(/\b(du|dich|dir|dein\w*)\b/i);
  });
});
