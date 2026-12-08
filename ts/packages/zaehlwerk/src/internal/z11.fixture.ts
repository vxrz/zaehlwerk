// The Z11 scenarios (spec/scenarios) for a framework adapter: every `view`
// step is a real request served by one real route of the framework, as the
// scenario README asks. The host (Koa, Nest) only says how to start a server.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createZaehlwerk } from '../core/index.js';
import type { Zaehlwerk, ZaehlwerkConfig } from '../core/index.js';

/** The one route a step is served from; null serves nothing (a 404). */
export interface Z11Route {
  method: string;
  path: string;
  status: number;
  contentType: string;
}

/** Starts a server with the adapter and the route; returns its base URL. */
export type Z11Serve = (
  zw: Zaehlwerk,
  route: Z11Route | null,
) => Promise<{ url: string; close(): Promise<void> }>;

interface Step {
  view?: {
    path: string;
    route: string | null;
    method?: string;
    status?: number;
    content_type?: string;
    prefetch?: boolean;
  };
  collect?: { route: string };
  expect?: { tables: Record<string, Record<string, unknown>[]> };
  scan?: { forbid: string[] };
}
interface Scenario {
  profiles: string[];
  config: {
    app: string;
    views?: 'html' | 'all' | 'none';
    collector?: { routes: string[] };
  };
  defaults: { user_agent: string };
  steps: Step[];
}

const open: Zaehlwerk[] = [];
afterEach(async () => {
  for (const zw of open.splice(0)) await zw.close();
});

async function run(serve: Z11Serve, s: Scenario, profile: string) {
  const database = new DatabaseSync(':memory:');
  const zw = createZaehlwerk({
    profile: profile as ZaehlwerkConfig['profile'],
    database,
    jobs: 'manual',
    authorize: () => true,
    app: s.config.app,
    views: s.config.views,
    collector: s.config.collector,
  });
  open.push(zw);
  const pending: Promise<unknown>[] = [];
  const record = zw.record.bind(zw);
  zw.record = (input) => {
    const p = record(input);
    pending.push(p.catch(() => undefined));
    return p;
  };
  const rows = (sql: string) =>
    database.prepare(sql).all() as Record<string, unknown>[];
  const ua = s.defaults.user_agent;

  for (const step of s.steps) {
    if (step.view !== undefined || step.collect !== undefined) {
      const v = step.view;
      const method = v?.method ?? 'GET';
      const status = v?.status ?? 200;
      const server = await serve(
        zw,
        v === undefined || v.route === null
          ? null
          : {
              method: method === 'HEAD' ? 'GET' : method,
              path: v.route,
              status,
              contentType: v.content_type ?? 'text/html; charset=utf-8',
            },
      );
      const res =
        v !== undefined
          ? await fetch(server.url + v.path, {
              method,
              headers: {
                'user-agent': ua,
                ...(v.prefetch === true ? { 'sec-purpose': 'prefetch' } : {}),
              },
            })
          : await fetch(`${server.url}/zw/collect`, {
              method: 'POST',
              headers: {
                'content-type': 'text/plain;charset=UTF-8',
                'user-agent': ua,
              },
              body: JSON.stringify(step.collect),
            });
      await res.arrayBuffer();
      expect(res.status).toBe(
        v === undefined ? 204 : v.route === null ? 404 : status,
      );
      // record() runs on 'finish', maybe after the client has the response:
      // wait for the connections to close, then for the records.
      await server.close();
      await Promise.all(pending.splice(0));
    } else if (step.expect !== undefined) {
      for (const [table, want] of Object.entries(step.expect.tables)) {
        const cols = Object.keys(want[0] ?? { id: 0 }).join(', ');
        expect(rows(`SELECT ${cols} FROM ${table} ORDER BY id`)).toEqual(want);
      }
    } else if (step.scan !== undefined) {
      for (const { name } of rows(
        "SELECT name FROM sqlite_master WHERE type = 'table'",
      ) as { name: string }[]) {
        const text = JSON.stringify(
          rows(`SELECT * FROM ${name}`),
        ).toLowerCase();
        for (const f of step.scan.forbid)
          expect(text, `${f} in ${name}`).not.toContain(f.toLowerCase());
      }
    }
  }
}

/** Runs Z11 and Z11 with `views: none` through the host's adapter. */
export function describeZ11(label: string, serve: Z11Serve): void {
  describe(`${label}: Z11 (spec/scenarios)`, () => {
    it.each(['Z11-views.yaml', 'Z11-views-none.yaml'])(
      'runs %s',
      async (name) => {
        const file = new URL(
          `../../../../../spec/scenarios/${name}`,
          import.meta.url,
        );
        const s = parse(readFileSync(file, 'utf8')) as Scenario;
        for (const profile of s.profiles) await run(serve, s, profile);
      },
    );
  });
}
