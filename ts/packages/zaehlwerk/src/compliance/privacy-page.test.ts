import { describe, expect, it } from 'vitest';
import { describeConfiguration } from './describe.js';
import type { ComplianceDescription, DescribableConfig } from './describe.js';
import { operatorProblem, renderPrivacyPage } from './privacy-page.js';
import type { PrivacyLocale } from './privacy-page.js';

const LOCALES: PrivacyLocale[] = ['en', 'de'];

/** The description with a fixed version, so a release leaves the snapshots alone. */
function pinned(config: DescribableConfig): ComplianceDescription {
  const d = describeConfiguration(config);
  return { ...d, software: { ...d.software, version: '0.0.0-test' } };
}

const fn = () => undefined;

const CASES: Record<string, DescribableConfig> = {
  'public-site': { profile: 'public-site', collector: true },
  product: {
    profile: 'product',
    props: { 'export.created': ['format'] },
    country: fn,
  },
  workforce: {
    profile: 'workforce',
    eventsWithoutPerson: ['job.nightly'],
    collector: { routes: ['/items/:id'] },
  },
  // user_id is the only identity source but the host has no `identify`.
  'no-identity': {
    profile: {
      id: 'no-identity',
      for: 'Tools of one team',
      extends: 'product',
      visitor: { identity: ['user_id'], hash_kept: 'with_raw_events' },
    } as never,
    country: fn,
  },
  // user_id is the only source and `identify` is set; country is on.
  'user-id-only': {
    profile: {
      id: 'user-id-only',
      for: 'Tools of one team',
      extends: 'product',
      visitor: { identity: ['user_id'], hash_kept: 'with_raw_events' },
    } as never,
    identify: fn,
    country: fn,
  },
  // Raw events kept for 7 days, their hash deleted at day close.
  'week-keeper': {
    profile: {
      id: 'week-keeper',
      for: 'Tools of one team',
      extends: 'workforce',
      raw_retention: 7,
    } as never,
  },
};

const pick = (name: string) => pinned(CASES[name] as DescribableConfig);

describe('renderPrivacyPage snapshots', () => {
  for (const name of Object.keys(CASES))
    for (const locale of LOCALES)
      it(`${name} (${locale})`, async () => {
        const html = renderPrivacyPage(pick(name), { locale });
        await expect(html).toMatchFileSnapshot(
          `./__snapshots__/privacy-page.${name}.${locale}.html.txt`,
        );
      });
});

describe('renderPrivacyPage wording', () => {
  it.each(LOCALES)('never calls the data anonymous (%s)', (locale) => {
    for (const name of Object.keys(CASES))
      expect(renderPrivacyPage(pick(name), { locale }), name).not.toMatch(
        /anonym/i,
      );
  });

  it('calls the visitor code a pseudonym and says no one is linked across days', () => {
    const d = pick('public-site');
    const en = renderPrivacyPage(d, { locale: 'en' });
    expect(en).toContain('The code is a pseudonym');
    expect(en).toContain('cannot link visits across days');
    expect(en).toContain('No one is tracked from one day to the next');
    const de = renderPrivacyPage(d, { locale: 'de' });
    expect(de).toContain('Der Code ist ein Pseudonym');
    expect(de).toContain('Niemand wird von einem Tag zum nächsten verfolgt');
  });

  it('lists what is never recorded from the description', () => {
    const d = pick('workforce');
    expect(d.never_recorded).toContain('referrer_host');
    const en = renderPrivacyPage(d, { locale: 'en' });
    expect(en).toContain('<li>IP addresses</li>');
    expect(en).toContain('<li>The referring site</li>');
    expect(en).toContain('<li>Country</li>');
    // product records the referrer, so it is not on the never list there
    const product = renderPrivacyPage(pick('product'), { locale: 'en' });
    expect(product).not.toContain('<li>The referring site</li>');
    expect(product).toContain('The website you came from');
  });

  it('takes facts from the description, not from the profile id', () => {
    // Same facts, another id and another `for`: the page does not change.
    const a = pinned({ profile: 'product' });
    const b = pinned({
      profile: { id: 'my-own', for: 'Whatever', extends: 'product' } as never,
    });
    // The fingerprint names the profile it was made for; the rest is equal.
    const plain = (html: string) => html.replace(/sha256:[0-9a-f]{64}/, '');
    for (const locale of LOCALES)
      expect(plain(renderPrivacyPage(b, { locale }))).toBe(
        plain(renderPrivacyPage(a, { locale })),
      );
    expect(renderPrivacyPage(b, { locale: 'en' })).not.toContain('my-own');
  });

  it('states raw events and the hash deletion separately', () => {
    const d = pick('week-keeper');
    expect(d.retention.raw_events).toEqual({ days: 7 });
    expect(d.visitor.hash_kept).toBe('until_day_close');
    const en = renderPrivacyPage(d, { locale: 'en' });
    expect(en).toContain('<li>Single records: 7 days.</li>');
    expect(en).toContain(
      '<li>The code in each record is deleted when the day ends, shortly after midnight UTC.</li>',
    );
    expect(en).not.toContain('Single records with the code: 7 days');
    const de = renderPrivacyPage(d, { locale: 'de' });
    expect(de).toContain('<li>Einzelne Datensätze: 7 Tage.</li>');
    expect(de).toContain('Der Code in jedem Datensatz wird gelöscht');
  });

  it('says the code stays with the records when the profile keeps it', () => {
    const en = renderPrivacyPage(pinned({ profile: 'public-site' }), {
      locale: 'en',
    });
    expect(en).toContain('<li>Single records with the code: 30 days.</li>');
    expect(en).not.toContain('The code in each record is deleted');
  });

  it('states day-close retention for raw events', () => {
    const en = renderPrivacyPage(pinned({ profile: 'workforce' }), {
      locale: 'en',
    });
    expect(en).toContain('until the day ends and day close runs');
  });

  it('names no legal basis and says so', () => {
    const en = renderPrivacyPage(pinned({ profile: 'product' }), {
      locale: 'en',
    });
    expect(en).toContain('makes no statement about the legal basis');
    expect(en).not.toMatch(/legitimate interest|consent|GDPR/i);
  });

  it('shows no operator section unless the host gives one', () => {
    const d = pinned({ profile: 'product' });
    expect(renderPrivacyPage(d, { locale: 'en' })).not.toContain(
      '<h2>Operator</h2>',
    );
    const html = renderPrivacyPage(d, {
      locale: 'en',
      controller: 'Invented Example AG',
      contact: 'https://privacy.example/contact',
    });
    expect(html).toContain('<h2>Operator</h2>');
    expect(html).toContain('<li>Responsible: Invented Example AG</li>');
    expect(html).toContain(
      '<li>Contact: <a href="https://privacy.example/contact" rel="noopener noreferrer">https://privacy.example/contact</a></li>',
    );
    const mail = renderPrivacyPage(d, {
      locale: 'de',
      contact: 'mailto:privacy@example.org',
    });
    expect(mail).toContain('>privacy@example.org</a>');
  });
});

describe('renderPrivacyPage identity', () => {
  it('says no code is computed when no identity source is left', () => {
    const d = pick('no-identity');
    expect(d.visitor.identity).toEqual([]);
    const en = renderPrivacyPage(d, { locale: 'en' });
    expect(en).toContain('no visitor code is computed');
    expect(en).toContain('<li>No visitor code: visitors are not counted.</li>');
    expect(en).toContain('<li>Single records: 30 days.</li>');
    expect(en).not.toContain('from ,');
    expect(en).not.toContain('<p> ');
    expect(en).not.toContain('The random value behind the code');
    // The IP address is still read in memory, for the country only.
    expect(en).toContain(
      'reads your IP address only in memory, to look up the country.',
    );
    expect(en).not.toContain('compute the code');
    const de = renderPrivacyPage(d, { locale: 'de' });
    expect(de).toContain('kein Besuchercode berechnet');
    expect(de).toContain(
      'liest die Software Ihre IP-Adresse nur im Arbeitsspeicher, um das Land zu ermitteln.',
    );
  });

  it('names the user id, and the IP address only for the country', () => {
    const d = pick('user-id-only');
    expect(d.visitor.identity).toEqual(['user_id']);
    const en = renderPrivacyPage(d, { locale: 'en' });
    expect(en).toContain(
      'computes a code from the user id the application passes,',
    );
    expect(en).toContain(
      'reads your IP address and the user id only in memory, to compute the code and look up the country.',
    );
    expect(en).not.toContain('browser details');
    const de = renderPrivacyPage(d, { locale: 'de' });
    expect(de).toContain(
      'liest die Software Ihre IP-Adresse und die Benutzerkennung nur im Arbeitsspeicher, um den Code zu berechnen und das Land zu ermitteln.',
    );
  });

  it('reads the IP address for the country under every identity', () => {
    const en = renderPrivacyPage(pick('product'), { locale: 'en' });
    expect(en).toContain('your IP address and your browser details');
  });
});

describe('renderPrivacyPage escaping', () => {
  const evil = `<script>alert("x")</script> & 'q'`;
  const escaped =
    '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;q&#39;';

  it('escapes the controller', () => {
    const html = renderPrivacyPage(pinned({ profile: 'product' }), {
      locale: 'en',
      controller: evil,
    });
    expect(html).not.toContain('<script>');
    expect(html).toContain(`Responsible: ${escaped}`);
  });

  it('escapes the contact in the link', () => {
    const html = renderPrivacyPage(pinned({ profile: 'product' }), {
      locale: 'en',
      contact: 'https://privacy.example/?a=1&b="2"',
    });
    expect(html).toContain('href="https://privacy.example/?a=1&amp;b=&quot;');
    expect(html).not.toContain('b="2"');
  });

  it('escapes values that come from the description', () => {
    const d = pinned({
      profile: 'product',
      props: { 'a<b>"c': ['k&<x>'] },
      collector: { routes: ['/r/<z>'] },
    });
    const html = renderPrivacyPage(d, { locale: 'en' });
    expect(html).toContain('a&lt;b&gt;&quot;c');
    expect(html).toContain('k&amp;&lt;x&gt;');
    expect(html).not.toMatch(/<(b|x|z)>/);
    // Only these tags appear.
    const tags = new Set(
      [...html.matchAll(/<\/?([a-z0-9]+)/g)].map((m) => m[1]),
    );
    expect([...tags].sort()).toEqual(
      [
        'body',
        'code',
        'h1',
        'h2',
        'head',
        'html',
        'li',
        'main',
        'meta',
        'p',
        'title',
        'ul',
      ].sort(),
    );
  });

  it('uses no script, style or external file', () => {
    const html = renderPrivacyPage(pinned({ profile: 'product' }), {
      locale: 'en',
      contact: 'https://privacy.example/',
    });
    expect(html).not.toMatch(/<script|<style|style=|<link|<img|src=/i);
    expect(html.startsWith('<!doctype html>\n<html lang="en">')).toBe(true);
  });
});

describe('renderPrivacyPage validation', () => {
  const d = () => pinned({ profile: 'product' });

  it('refuses an unknown locale', () => {
    expect(() =>
      renderPrivacyPage(d(), { locale: 'fr' as PrivacyLocale }),
    ).toThrow(TypeError);
  });

  it.each([
    ['controller', { controller: '' }],
    ['controller', { controller: 'two\nlines' }],
    ['controller', { controller: 'x'.repeat(201) }],
    ['controller', { controller: 7 as never }],
    ['contact', { contact: 'javascript:alert(1)' }],
    ['contact', { contact: 'data:text/html,x' }],
    ['contact', { contact: '/relative' }],
    ['contact', { contact: 'https://a.example/ b' }],
    ['contact', { contact: 'https:///' }],
    ['contact', { contact: 'mailto:' }],
    ['contact', { contact: 'https:evil.example' }],
    ['contact', { contact: 'http:///x' }],
    ['contact', { contact: 'https:///x' }],
    ['contact', { contact: ' https://a.example' }],
    ['contact', { contact: `https://a.example/${'x'.repeat(300)}` }],
  ])('refuses an invalid %s', (field, operator) => {
    expect(operatorProblem(operator)?.field).toBe(field);
    expect(() => renderPrivacyPage(d(), { locale: 'en', ...operator })).toThrow(
      new RegExp(`^renderPrivacyPage: ${field} `),
    );
  });

  it('accepts https, http and mailto contacts', () => {
    for (const contact of [
      'https://a.example/p',
      'http://a.example',
      'mailto:a@a.example',
    ])
      expect(operatorProblem({ contact })).toBeUndefined();
  });
});
