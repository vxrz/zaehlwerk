// Writes `ts_query_order.json`: the answers the TypeScript SDK gives to
// questions whose filters are written out of order, over a few events made
// here. It is skipped unless `ZW_QUERY_ORDER_FIXTURE` is set, and is not part
// of the TypeScript workspace: `regen-ts-query-order.sh` (in this directory)
// copies it into the package, runs it and removes the copy.
// `QueryParityTests.cs` replays the events through the C# SDK and compares
// every answer and the access log.
//
// The questions are kept as JSON text, because the order of their keys is
// the point: TypeScript checks filters in JavaScript object order (integer-like
// keys first, ascending, then the order written), so with several bad filters
// the first one in that order decides the refusal code. `JSON.stringify` would
// already put integer-like keys first; the text keeps them where they were
// written, as a caller's request body would.
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { createZaehlwerk } from '../core/zaehlwerk.js';

const T = (iso: string) => Date.parse(iso);
const UA_DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) ZwConformance/1.0';
const UA_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148';

interface Ev {
  at: string;
  route?: string;
  name?: string;
  props?: Record<string, unknown>;
  user?: string;
  ip?: string;
  mobile?: boolean;
}

function events(): Ev[] {
  const out: Ev[] = [];
  // '/ties/～' (U+FF5E, EF BD 9E) and '/ties/😀' (F0 9F 98 80) tie exactly:
  // UTF-8 order puts the first first, UTF-16 order the second.
  for (let i = 1; i <= 6; i++)
    for (const route of ['/ties/～', '/ties/😀'])
      out.push({
        at: '2026-12-02T10:00:00Z',
        route,
        user: `t${String(i)}`,
        ...(i === 6 ? { mobile: true } : {}),
      });
  for (const user of ['t1', 't2'])
    out.push({ at: '2026-12-02T10:30:00Z', route: '/ties/x', user });
  for (let i = 1; i <= 6; i++)
    out.push({
      at: '2026-12-02T11:00:00Z',
      name: 'report.exported',
      props: { format: i <= 5 ? 'übersicht' : '😀' },
      user: `t${String(i)}`,
      ...(i <= 2 ? { ip: '203.0.113.9' } : {}),
    });
  return out;
}

const D2 = '"period":{"from":"2026-12-02","to":"2026-12-02"}';

const QUESTIONS: string[] = [
  // Refusals: the first bad filter in JavaScript order decides.
  `{"metrics":["events"],"filters":{"zzz":["a"],"country":["DE"]},${D2}}`,
  `{"metrics":["events"],"filters":{"country":["DE"],"zzz":["a"]},${D2}}`,
  `{"metrics":["events"],"filters":{"country":["DE"],"1":["a"]},${D2}}`,
  `{"metrics":["events"],"filters":{"10":["a"],"2":["b"]},${D2}}`,
  `{"metrics":["events"],"filters":{"route":"x","zzz":["a"]},${D2}}`,
  `{"metrics":["events"],"filters":{"country":["DE"],"route":[]},${D2}}`,
  `{"metrics":["events"],"filters":{"prop.zzz":["a"],"prop.format":["x"]},${D2}}`,
  `{"metrics":["events"],"filters":{"device":["desktop"],"route":["/ties/😀",1]},${D2}}`,
  `{"metrics":["events"],"filters":{"route":["/ties/😀"],"2":["x"]},${D2}}`,
  // Answers: non-ASCII filter values, and rows that break an
  // astral-against-BMP tie.
  `{"metrics":["events","visitors"],"dimensions":["route"],${D2}}`,
  `{"metrics":["events","visitors"],"dimensions":["module","device"],"filters":{"device":["desktop"]},${D2}}`,
  `{"metrics":["events","visitors"],"dimensions":["route","device"],"filters":{"route":["/ties/😀"]},${D2}}`,
  `{"metrics":["events","visitors"],"dimensions":["route"],"filters":{"route":["/ties/～"],"device":["desktop"]},${D2}}`,
  `{"metrics":["events","visitors"],"dimensions":["device"],"filters":{"prop.format":["übersicht"],"name":["report.exported"]},${D2}}`,
  `{"metrics":["events"],"dimensions":["prop.format"],"filters":{"country":["AT"]},${D2}}`,
  `{"metrics":["events"],"dimensions":["route"],"filters":{"device":["desktop"]},${D2},"granularity":"hour"}`,
];

const CASES = [
  { label: 'product', profile: 'product', depth: 1, country: true },
  { label: 'workforce', profile: 'workforce', depth: 1, country: false },
];

const PROPS = { 'report.exported': ['format'] };
const RUN = '2026-12-03T00:10:00Z';
const ASKED = '2026-12-03T09:00:00Z';

it.skipIf(!process.env.ZW_QUERY_ORDER_FIXTURE)('writes the fixture', async () => {
  const evs = events();
  const out: unknown[] = [];
  let accessQuestions: string[] | undefined;
  for (const c of CASES) {
    const db = new DatabaseSync(':memory:');
    let clock = T(evs[0]?.at ?? '');
    const zw = createZaehlwerk({
      profile: c.profile,
      database: db,
      app: 'steward',
      jobs: 'manual',
      props: PROPS,
      modules: { depth: c.depth },
      eventsWithoutPerson: ['webhook.received'],
      identify: (r) => (r as { user?: string }).user,
      country: c.country
        ? (ip: string) => (ip === '203.0.113.9' ? 'AT' : 'DE')
        : undefined,
      now: () => clock,
      onWarning: () => undefined,
    } as never);
    for (const e of evs) {
      clock = T(e.at);
      const request = { user: e.user };
      const headers: Record<string, string> = {
        'user-agent': e.mobile ? UA_MOBILE : UA_DESKTOP,
      };
      if (e.route !== undefined) {
        await zw.record({
          method: 'GET',
          route: e.route,
          status: 200,
          contentType: 'text/html',
          headers,
          remoteAddress: e.ip ?? '198.51.100.7',
          request,
          at: clock,
        });
      } else {
        await zw.track(e.name ?? '', e.props as never, {
          request: { headers, remoteAddress: e.ip ?? '198.51.100.7', request },
        });
      }
    }
    clock = T(RUN);
    await zw.runJobs(clock);
    clock = T(ASKED);
    const answers: unknown[] = [];
    for (const q of QUESTIONS)
      answers.push(await zw.ask('admin@invented.example', JSON.parse(q)));
    const log = db
      .prepare('SELECT question, outcome FROM zw_access_log ORDER BY id')
      .all() as { question: string; outcome: string }[];
    accessQuestions ??= log.map((r) => r.question);
    expect(log.map((r) => r.question)).toEqual(accessQuestions);
    await zw.close();
    out.push({ ...c, answers, outcomes: log.map((r) => r.outcome) });
  }
  // The order of the filters decides the code of the first three questions.
  const codes = (out[1] as { answers: { error?: string }[] }).answers.map(
    (a) => a.error,
  );
  expect(codes.slice(0, 3)).toEqual([
    'invalid_question',
    'not_allowed_by_profile',
    'invalid_question',
  ]);
  writeFileSync(
    process.env.ZW_QUERY_ORDER_FIXTURE ?? '',
    JSON.stringify({
      props: PROPS,
      run: RUN,
      asked: ASKED,
      events: evs,
      questions: QUESTIONS,
      access_questions: accessQuestions,
      cases: out,
    }) + '\n',
  );
});
