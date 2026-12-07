import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  describeConfiguration,
  renderCompliance,
} from '../compliance/index.js';
import { createZaehlwerk } from '../core/zaehlwerk.js';
import type { Zaehlwerk } from '../core/zaehlwerk.js';
import type { ZaehlwerkConfig } from '../core/config.js';
import { runDoctorCli } from './cli.js';
import { DOCTOR_CODES, diagnoseConfiguration } from './doctor.js';

const T = (iso: string) => Date.parse(iso);
const UA =
  'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0';

const open: Zaehlwerk[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'zw-doctor-'));
  dirs.push(d);
  return d;
}

/** A configuration with no finding: user ids, identify and the access log. */
const clean = (): ZaehlwerkConfig => ({
  profile: 'product',
  database: new DatabaseSync(':memory:'),
  jobs: 'manual',
  identify: () => 'user-1',
});

function make(config: Partial<ZaehlwerkConfig> = {}) {
  const zw = createZaehlwerk({ ...clean(), ...config });
  open.push(zw);
  return zw;
}

const codes = (findings: { code: string }[]) => findings.map((f) => f.code);

const pageView = (headers: Record<string, string> = {}) => ({
  method: 'GET',
  route: '/home',
  status: 200,
  contentType: 'text/html',
  remoteAddress: '198.51.100.1',
  headers: { 'user-agent': UA, ...headers },
});

describe('doctor', () => {
  it('has no finding for a sound installation', async () => {
    expect(await make().doctor()).toEqual([]);
  });

  it('gives every finding a code, a severity, a message and a guide link', async () => {
    const findings = await make({
      profile: 'public-site',
      identify: undefined,
    }).doctor();
    expect(findings).toHaveLength(1);
    const f = findings[0];
    expect(f).toEqual({
      code: 'access-log-off',
      severity: 'warning',
      message:
        'The access log is off: who looked at the analytics is not recorded.',
      link: 'https://github.com/vxrz/zaehlwerk/blob/main/docs/guide/typescript.md#access-log-off',
    });
  });

  it('keeps its codes in the spec, with their severities', () => {
    const spec = readFileSync(
      new URL('../../../../../spec/SPEC.md', import.meta.url),
      'utf8',
    );
    const section = spec.slice(spec.indexOf('### Doctor'));
    for (const [code, severity] of Object.entries(DOCTOR_CODES)) {
      const row = section
        .split('\n')
        .find((l) => l.startsWith(`| \`${code}\``));
      expect(row, code).toBeDefined();
      expect(row).toContain(severity);
    }
  });

  it('day-close-overdue: reports a closed day that is overdue, and nothing before', async () => {
    let at = T('2026-12-01T13:00:00Z');
    const zw = make({ now: () => at });
    await zw.record({ ...pageView(), at });
    expect(await zw.doctor()).toEqual([]);
    at = T('2026-12-03T03:00:00Z');
    const findings = await zw.doctor();
    expect(findings).toMatchObject([
      { code: 'day-close-overdue', severity: 'error' },
    ]);
    expect(findings[0]?.message).toContain('none');
    await zw.runJobs();
    expect(await zw.doctor()).toEqual([]);
  });

  it('proxy-headers-without-trust-proxy: fires after a forwarded header, keeps no value', async () => {
    const zw = make();
    await zw.record(pageView());
    expect(await zw.doctor()).toEqual([]);
    await zw.record(pageView({ 'x-forwarded-for': '203.0.113.99' }));
    const findings = await zw.doctor();
    expect(codes(findings)).toEqual(['proxy-headers-without-trust-proxy']);
    expect(JSON.stringify(findings)).not.toContain('203.0.113.99');
  });

  it('proxy-headers-without-trust-proxy: silent when trustProxy is set', async () => {
    const zw = make({ trustProxy: 1 });
    await zw.record(pageView({ 'x-forwarded-for': '203.0.113.99' }));
    expect(await zw.doctor()).toEqual([]);
  });

  it('identify-missing: where the profile uses user ids', () => {
    const config = {
      profile: 'product',
      database: new DatabaseSync(':memory:'),
    };
    expect(codes(diagnoseConfiguration(config))).toEqual(['identify-missing']);
    expect(
      codes(diagnoseConfiguration({ ...config, identify: () => 'u' })),
    ).toEqual([]);
    // public-site uses no user ids and accessLog off is its own finding.
    expect(
      codes(diagnoseConfiguration({ profile: 'public-site', accessLog: true })),
    ).toEqual([]);
  });

  it('collector-without-routes: where the profile needs routes', () => {
    const base = {
      profile: 'internal-betrvg',
      database: new DatabaseSync(':memory:'),
      identify: () => 'u',
    };
    const findings = diagnoseConfiguration({ ...base, collector: true });
    expect(findings).toMatchObject([
      { code: 'collector-without-routes', severity: 'error' },
    ]);
    expect(
      diagnoseConfiguration({ ...base, collector: { routes: ['/a'] } }),
    ).toEqual([]);
    // Another profile does not need them.
    expect(
      codes(
        diagnoseConfiguration({
          profile: 'product',
          identify: () => 'u',
          collector: true,
        }),
      ),
    ).toEqual([]);
  });

  it('beacon-outside-base-path: a beacon that reached the handler elsewhere', async () => {
    const zw = make({ collector: true, basePath: '/analytics' });
    const post = (path: string) =>
      zw.handler(
        new Request(`https://app.example${path}`, {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body: '{"route":"/home"}',
        }),
      );
    expect((await post('/analytics/collect')).status).toBe(204);
    expect(await zw.doctor()).toEqual([]);
    expect((await post('/zw/collect')).status).toBe(404);
    expect(await zw.doctor()).toMatchObject([
      { code: 'beacon-outside-base-path', severity: 'warning' },
    ]);
  });

  it('beacon-outside-base-path: silent when the collector is off and the path is right', async () => {
    const zw = make({ basePath: '/analytics' });
    const res = await zw.handler(
      new Request('https://app.example/analytics/collect', {
        method: 'POST',
        body: '{"route":"/home"}',
      }),
    );
    expect(res.status).toBe(404);
    expect(await zw.doctor()).toEqual([]);
  });

  it('access-log-off: a warning, an error where the profile requires the log', () => {
    expect(diagnoseConfiguration({ profile: 'public-site' })).toMatchObject([
      { code: 'access-log-off', severity: 'warning' },
    ]);
    expect(
      diagnoseConfiguration({
        profile: 'product',
        identify: () => 'u',
        accessLog: false,
      }),
    ).toMatchObject([{ code: 'access-log-off', severity: 'error' }]);
  });

  describe('annex fingerprint', () => {
    const config = (): ZaehlwerkConfig => ({ ...clean(), k: 8 });
    const annex = (c: ZaehlwerkConfig) => {
      const file = join(tmp(), 'annex.md');
      writeFileSync(
        file,
        renderCompliance(describeConfiguration(c), { locale: 'en' }),
      );
      return file;
    };

    it('is silent when the annex was made for this configuration', async () => {
      const c = config();
      expect(await make(c).doctor({ annex: annex(c) })).toEqual([]);
    });

    it('annex-fingerprint-mismatch: after the configuration changed', async () => {
      const file = annex(config());
      const zw = make({ ...config(), k: 12 });
      const findings = await zw.doctor({ annex: file });
      expect(findings).toMatchObject([
        { code: 'annex-fingerprint-mismatch', severity: 'error' },
      ]);
      expect(findings[0]?.message).toContain(
        describeConfiguration({ ...config(), k: 12 }).fingerprint,
      );
    });

    it('annex-unreadable: a missing file, or one without a fingerprint', async () => {
      const zw = make();
      expect(
        codes(await zw.doctor({ annex: join(tmp(), 'missing.md') })),
      ).toEqual(['annex-unreadable']);
      const file = join(tmp(), 'plain.md');
      writeFileSync(file, '# An annex\n');
      expect(codes(await zw.doctor({ annex: file }))).toEqual([
        'annex-unreadable',
      ]);
    });
  });

  it('config-invalid and database-unavailable: reported, not thrown', async () => {
    expect(diagnoseConfiguration({ profile: 'nope' })).toMatchObject([
      { code: 'config-invalid', severity: 'error' },
    ]);
    expect(diagnoseConfiguration(null)).toMatchObject([
      { code: 'config-invalid' },
    ]);
    expect(
      diagnoseConfiguration({
        profile: 'internal-betrvg',
        identify: () => 'u',
        k: 3,
      }),
    ).toMatchObject([{ code: 'config-invalid' }]);
    const zw = make({
      database: {
        sync: {
          run: () => {
            throw new Error('down');
          },
          get: () => {
            throw new Error('down');
          },
          all: () => {
            throw new Error('down');
          },
          tx: () => {
            throw new Error('down');
          },
        },
      },
    });
    expect(codes(await zw.doctor())).toEqual(['database-unavailable']);
  });
});

describe('zaehlwerk doctor (command)', () => {
  function module(source: string): string {
    const file = join(tmp(), 'zaehlwerk.config.mjs');
    writeFileSync(file, source);
    return file;
  }

  it('exits 0 for a configuration with warnings only', async () => {
    const file = module(
      "export default { profile: 'public-site', database: { sync: { run() {}, get() {}, all() { return []; }, tx(f) { return f(); } } } };",
    );
    const { output, code } = await runDoctorCli([file]);
    expect(code).toBe(0);
    expect(output).toContain('warning access-log-off');
  });

  it('exits 1 on an error-severity finding', async () => {
    const file = module(
      "export default { profile: 'internal-betrvg', collector: true, identify: () => 'u' };",
    );
    const { output, code } = await runDoctorCli([file]);
    expect(code).toBe(1);
    expect(output).toContain('error collector-without-routes');
    expect(output).toContain(
      'docs/guide/typescript.md#collector-without-routes',
    );
  });

  it('checks an annex with --annex', async () => {
    const c = { profile: 'public-site', accessLog: true } as const;
    const annex = join(tmp(), 'annex.md');
    writeFileSync(
      annex,
      renderCompliance(describeConfiguration({ ...c, k: 20 }), {
        locale: 'en',
      }),
    );
    const file = module(
      "export default { profile: 'public-site', accessLog: true };",
    );
    const result = await runDoctorCli([file, '--annex', annex]);
    expect(result.code).toBe(1);
    expect(result.output).toContain('annex-fingerprint-mismatch');
  });

  it('reports no findings with exit 0 and misuse with exit 1', async () => {
    const ok = module(
      "export default { profile: 'public-site', accessLog: true };",
    );
    expect(await runDoctorCli([ok])).toEqual({
      output: 'zaehlwerk doctor: no findings',
      code: 0,
    });
    expect((await runDoctorCli([])).code).toBe(1);
    expect((await runDoctorCli([ok, '--annex'])).code).toBe(1);
    expect((await runDoctorCli([join(tmp(), 'gone.mjs')])).code).toBe(1);
    expect((await runDoctorCli([module('export const x = 1;')])).code).toBe(1);
  });

  it('runs an instance exported by the module and closes it', async () => {
    let closed = false;
    (globalThis as Record<string, unknown>).zwDoctorFixture = {
      doctor: () =>
        Promise.resolve([
          {
            code: 'day-close-overdue',
            severity: 'error',
            message: 'm',
            link: 'l',
          },
        ]),
      close: () => {
        closed = true;
        return Promise.resolve();
      },
    };
    const file = module('export default globalThis.zwDoctorFixture;');
    const { output, code } = await runDoctorCli([file]);
    expect(code).toBe(1);
    expect(output).toContain('error day-close-overdue');
    expect(closed).toBe(true);
  });
});
