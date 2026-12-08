import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  ANNOTATION_MAX_TEXT,
  AnnotationError,
  checkAnnotation,
} from './annotations.js';
import type { Action, ZaehlwerkConfig } from './config.js';
import { createZaehlwerk } from './zaehlwerk.js';
import type { Zaehlwerk } from './zaehlwerk.js';

const NOW = Date.parse('2026-12-05T10:00:00Z');
const pgUrl = process.env.ZW_TEST_PG_URL;
const pool =
  pgUrl === undefined ? undefined : new pg.Pool({ connectionString: pgUrl });
const open: Zaehlwerk[] = [];
const drops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
  for (const d of drops.splice(0)) await d();
});
afterAll(async () => {
  await pool?.end();
});

type Db = { database: ZaehlwerkConfig['database']; tablePrefix: string };
const backends: [string, () => Db, boolean][] = [
  [
    'sqlite',
    () => ({ database: new DatabaseSync(':memory:'), tablePrefix: 'zw_' }),
    false,
  ],
  [
    'postgres',
    () => {
      if (pool === undefined) throw new Error('ZW_TEST_PG_URL is not set');
      const tablePrefix = `n${randomBytes(6).toString('hex')}_`;
      drops.push(async () => {
        const { rows } = await pool.query<{ t: string }>(
          `SELECT table_name AS t FROM information_schema.tables WHERE table_schema = current_schema() AND left(table_name, 14) = '${tablePrefix}'`,
        );
        for (const r of rows) await pool.query(`DROP TABLE IF EXISTS ${r.t}`);
      });
      return { database: pool, tablePrefix };
    },
    pgUrl === undefined,
  ],
];

const BASE = 'http://localhost/zw/api/v1/annotations';
const post = (body: unknown, type: string | null = 'application/json') =>
  new Request(BASE, {
    method: 'POST',
    headers: type === null ? {} : { 'content-type': type },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const json = async (res: Response) => (await res.json()) as never;

describe('annotation input', () => {
  const refused = (input: unknown) => {
    expect(() => checkAnnotation(input)).toThrow(AnnotationError);
  };

  it('accepts a real day and a text of 1 to 200 characters, trimmed', () => {
    expect(
      checkAnnotation({ day: '2026-02-28', text: '  Release 2.4 ' }),
    ).toEqual({ day: '2026-02-28', text: 'Release 2.4' });
    expect(checkAnnotation({ day: '2028-02-29', text: 'x' }).text).toBe('x');
    expect(
      checkAnnotation({
        day: '2026-12-01',
        text: 'x'.repeat(ANNOTATION_MAX_TEXT),
      }).text,
    ).toHaveLength(ANNOTATION_MAX_TEXT);
    // 200 characters, not 200 UTF-16 units.
    const emoji = '😀'.repeat(ANNOTATION_MAX_TEXT);
    expect(checkAnnotation({ day: '2026-12-01', text: emoji }).text).toBe(
      emoji,
    );
  });

  it('refuses a bad day', () => {
    for (const day of [
      '2026-02-29',
      '2026-13-01',
      '2026-1-1',
      '2026-12-01T00:00:00Z',
      '20261201',
      '',
      20261201,
      null,
      undefined,
    ])
      refused({ day, text: 'x' });
  });

  it('refuses a bad text', () => {
    for (const text of [
      '',
      '   ',
      'x'.repeat(ANNOTATION_MAX_TEXT + 1),
      '😀'.repeat(ANNOTATION_MAX_TEXT + 1),
      'two\nlines',
      'tab\there',
      'nul\u0000',
      'sep\u2028arator',
      'flip\u202Eed',
      42,
      null,
      undefined,
    ])
      refused({ day: '2026-12-01', text });
  });

  it('refuses anything that is not exactly { day, text }', () => {
    refused(null);
    refused('2026-12-01');
    refused([]);
    refused({ day: '2026-12-01', text: 'x', user: 'anna' });
  });

  it('names the problem and carries a code', () => {
    try {
      checkAnnotation({ day: '2026-12-01', text: 'x'.repeat(201) });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(AnnotationError);
      expect((e as AnnotationError).code).toBe('invalid_annotation');
      expect((e as Error).message).toMatch(/201 characters.*200/);
    }
  });
});

describe.each(backends)('annotations on %s', (_label, mkDb, skip) => {
  describe.skipIf(skip)('suite', () => {
    function make(
      rights: Action[] = ['view', 'admin'],
      extra: Partial<ZaehlwerkConfig> = {},
    ) {
      const zw = createZaehlwerk({
        profile: 'internal-betrvg',
        ...mkDb(),
        app: 'steward',
        jobs: 'manual',
        now: () => NOW,
        onWarning: () => undefined,
        authorize: (_req, action) => rights.includes(action),
        ...extra,
      });
      open.push(zw);
      return zw;
    }
    const period = { from: '2026-11-01', to: '2026-12-31' };

    it('stores, lists oldest day first and deletes', async () => {
      const zw = make();
      const b = await zw.annotate({ day: '2026-12-03', text: 'Outage' });
      const a = await zw.annotate({ day: '2026-11-20', text: 'Release 2.4' });
      const c = await zw.annotate({ day: '2026-12-03', text: 'Fixed' });
      expect(a).toEqual({
        id: a.id,
        day: '2026-11-20',
        text: 'Release 2.4',
        created_at: NOW,
      });
      expect(await zw.annotations(period)).toEqual([a, b, c]);
      expect(
        await zw.annotations({ from: '2026-12-03', to: '2026-12-03' }),
      ).toEqual([b, c]);
      expect(
        await zw.annotations({ from: '2026-12-04', to: '2026-12-31' }),
      ).toEqual([]);
      expect(await zw.deleteAnnotation(b.id)).toBe(true);
      expect(await zw.deleteAnnotation(b.id)).toBe(false);
      expect(await zw.annotations(period)).toEqual([a, c]);
    });

    it('keeps a quote, a percent sign and an injection attempt as text', async () => {
      const zw = make();
      const text = `x'); DROP TABLE zw_annotations; -- 100% "done" <b>`;
      await zw.annotate({ day: '2026-12-01', text });
      expect((await zw.annotations(period)).map((r) => r.text)).toEqual([text]);
    });

    it('refuses what is not valid and stores nothing', async () => {
      const zw = make();
      await expect(
        zw.annotate({ day: '2026-02-30', text: 'x' }),
      ).rejects.toBeInstanceOf(AnnotationError);
      await expect(
        zw.annotate({ day: '2026-12-01', text: 'x'.repeat(201) }),
      ).rejects.toBeInstanceOf(AnnotationError);
      await expect(
        zw.annotations({ from: '2026-12-02', to: '2026-12-01' }),
      ).rejects.toBeInstanceOf(AnnotationError);
      await expect(
        zw.annotations({ from: 'soon', to: '2026-12-01' }),
      ).rejects.toBeInstanceOf(AnnotationError);
      expect(await zw.annotations(period)).toEqual([]);
    });

    it('keeps one app apart from another', async () => {
      const db = mkDb();
      const first = make(undefined, { ...db, app: 'steward' });
      await first.annotate({ day: '2026-12-01', text: 'mine' });
      const second = make(undefined, { ...db, app: 'other' });
      expect(await second.annotations(period)).toEqual([]);
      const other = await second.annotate({ day: '2026-12-01', text: 'yours' });
      expect(await second.deleteAnnotation(other.id)).toBe(true);
      expect(await first.annotations(period)).toHaveLength(1);
      // An id of another app is not deletable.
      const [mine] = await first.annotations(period);
      expect(await second.deleteAnnotation(mine?.id ?? 0)).toBe(false);
      expect(await first.annotations(period)).toHaveLength(1);
    });

    it('takes nothing from events or requests', async () => {
      const zw = make();
      await zw.record({
        method: 'GET',
        route: '/processes/:id',
        status: 200,
        contentType: 'text/html',
        headers: { 'user-agent': 'Mozilla/5.0 Firefox/121.0' },
        remoteAddress: '198.51.100.7',
        at: NOW,
      });
      await zw.annotate({ day: '2026-12-05', text: 'Release' });
      const [row] = await zw.annotations(period);
      expect(Object.keys(row ?? {}).sort()).toEqual([
        'created_at',
        'day',
        'id',
        'text',
      ]);
    });

    describe('over HTTP', () => {
      it('lists for view and shows ISO creation times', async () => {
        const zw = make(['view']);
        await zw.annotate({ day: '2026-12-03', text: 'Outage' });
        await zw.annotate({ day: '2026-10-01', text: 'Too early' });
        const res = await zw.handler(new Request(`${BASE}?period=30d`));
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(await json(res)).toEqual({
          annotations: [
            {
              id: expect.any(Number) as number,
              day: '2026-12-03',
              text: 'Outage',
              created_at: '2026-12-05T10:00:00.000Z',
            },
          ],
        });
        const range = await zw.handler(
          new Request(`${BASE}?from=2026-10-01&to=2026-10-01`),
        );
        expect(
          ((await json(range)) as { annotations: unknown[] }).annotations,
        ).toHaveLength(1);
      });

      it('checks the rights: view reads, only admin writes', async () => {
        const reader = make(['view']);
        const res = await reader.handler(
          post({ day: '2026-12-01', text: 'x' }),
        );
        expect(res.status).toBe(403);
        expect(await json(res)).toEqual({ error: 'forbidden' });
        expect(await reader.annotations(period)).toEqual([]);
        // Authorization comes before the body is read.
        const bad = await reader.handler(post('{', 'text/plain'));
        expect(bad.status).toBe(403);

        const admin = make(['admin']);
        expect(
          (await admin.handler(new Request(`${BASE}?period=30d`))).status,
        ).toBe(403);
        expect(
          (await admin.handler(post({ day: '2026-12-01', text: 'x' }))).status,
        ).toBe(201);

        const nobody = make([]);
        for (const req of [new Request(`${BASE}?period=30d`), post({})])
          expect((await nobody.handler(req)).status).toBe(403);
      });

      it('answers 500 without detail when authorize throws', async () => {
        const zw = make([], {
          authorize: () => {
            throw new Error('secret');
          },
        });
        const res = await zw.handler(post({ day: '2026-12-01', text: 'x' }));
        expect(res.status).toBe(500);
        expect(await res.text()).toBe('{"error":"internal"}');
      });

      it('adds an annotation and returns it with 201', async () => {
        const zw = make();
        const res = await zw.handler(
          post({ day: '2026-12-01', text: ' Release 2.4 ' }),
        );
        expect(res.status).toBe(201);
        expect(await json(res)).toEqual({
          id: expect.any(Number) as number,
          day: '2026-12-01',
          text: 'Release 2.4',
          created_at: '2026-12-05T10:00:00.000Z',
        });
        expect(await zw.annotations(period)).toHaveLength(1);
        // A content type with a charset is fine.
        const withCharset = await zw.handler(
          post(
            { day: '2026-12-02', text: 'x' },
            'application/json; charset=utf-8',
          ),
        );
        expect(withCharset.status).toBe(201);
      });

      it('refuses a cross-site or foreign-origin write, and stores nothing', async () => {
        const zw = make();
        const send = (headers: object) =>
          zw.handler(
            new Request(BASE, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                ...(headers as Record<string, string>),
              },
              body: JSON.stringify({ day: '2026-12-01', text: 'x' }),
            }),
          );
        for (const h of [
          { 'sec-fetch-site': 'cross-site' },
          { 'sec-fetch-site': 'same-site' },
          { origin: 'https://evil.example' },
          { origin: 'null' },
          { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
        ]) {
          const res = await send(h);
          expect(res.status, JSON.stringify(h)).toBe(403);
          expect(await json(res)).toEqual({ error: 'forbidden_origin' });
        }
        expect(await zw.annotations(period)).toEqual([]);
        for (const h of [
          { 'sec-fetch-site': 'same-origin' },
          { origin: 'http://localhost' },
          { 'sec-fetch-site': 'none' },
          {},
        ])
          expect((await send(h)).status, JSON.stringify(h)).toBe(201);
      });

      it('refuses bad bodies, wrong types and big bodies', async () => {
        const zw = make();
        const bad = [
          post('not json'),
          post({ day: '2026-02-30', text: 'x' }),
          post({ day: '2026-12-01', text: 'x'.repeat(201) }),
          post({ day: '2026-12-01', text: 'x', user: 'anna' }),
          post([]),
          post('null'),
        ];
        for (const req of bad) {
          const res = await zw.handler(req);
          expect(res.status).toBe(400);
          expect(await json(res)).toMatchObject({
            error: 'invalid_annotation',
          });
        }
        for (const type of [
          'text/plain',
          'application/x-www-form-urlencoded',
          null,
        ]) {
          const res = await zw.handler(
            post({ day: '2026-12-01', text: 'x' }, type),
          );
          expect(res.status, String(type)).toBe(415);
          expect(await json(res)).toEqual({ error: 'unsupported_media_type' });
        }
        const big = await zw.handler(
          post({ day: '2026-12-01', text: 'x', pad: 'y'.repeat(5000) }),
        );
        expect(big.status).toBe(413);
        expect(await zw.annotations(period)).toEqual([]);
      });

      it('refuses bad listing parameters like /stats does', async () => {
        const zw = make();
        for (const q of [
          '',
          '?period=0d',
          '?period=30d&from=2026-12-01&to=2026-12-02',
          '?from=2026-12-01',
          '?period=30d&metrics=events',
          '?period=30d&period=7d',
          '?period=9999d',
          '?from=2026-02-30&to=2026-03-01',
        ]) {
          const res = await zw.handler(new Request(`${BASE}${q}`));
          expect(res.status, q).toBe(400);
          expect(await json(res)).toMatchObject({ error: 'invalid_question' });
        }
      });

      it('takes only GET and POST, and does not touch the access log', async () => {
        const entries: unknown[] = [];
        const zw = make(undefined, {
          onAccess: (e) => {
            entries.push(e);
          },
        });
        for (const method of ['PUT', 'DELETE', 'PATCH', 'HEAD']) {
          const res = await zw.handler(new Request(BASE, { method }));
          expect(res.status, method).toBe(405);
          expect(res.headers.get('allow')).toBe('GET, POST');
        }
        await zw.handler(post({ day: '2026-12-01', text: 'x' }));
        await zw.handler(new Request(`${BASE}?period=30d`));
        expect(entries).toEqual([]);
        // The other endpoints still take GET only.
        const stats = await zw.handler(
          new Request('http://localhost/zw/api/v1/stats', { method: 'POST' }),
        );
        expect(stats.status).toBe(405);
        expect(stats.headers.get('allow')).toBe('GET');
      });

      it('answers 503 after close()', async () => {
        const zw = make();
        await zw.close();
        expect(
          (await zw.handler(new Request(`${BASE}?period=30d`))).status,
        ).toBe(503);
        expect(
          (await zw.handler(post({ day: '2026-12-01', text: 'x' }))).status,
        ).toBe(503);
      });
    });
  });
});
