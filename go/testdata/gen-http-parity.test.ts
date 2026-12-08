// Writes `http_parity.json`: what the TypeScript SDK's handler answers to
// the requests below, status, headers and body, over the same raw events
// after its jobs ran. It is skipped unless `ZW_HTTP_FIXTURE` is set, and is
// not part of the TypeScript workspace: `go/testdata/regen-http-parity.sh`
// copies it into the package, runs it and removes the copy.
// `go/http_parity_test.go` replays the requests through the Go handler and
// compares every answer byte for byte.
//
// Requests are made in order on one instance per case, so the access log
// and the collector's counters are part of what is compared. A request of
// `{ close: true }` closes the instance. Paths with a dot segment are left
// out on purpose: the URL standard cleans them (and TypeScript then serves
// the cleaned path), the Go handler answers 404 for them.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { it } from "vitest";
import { createZaehlwerk } from "./zaehlwerk.js";

const T = (iso: string) => Date.parse(iso);
const NOW = T("2026-12-03T10:00:00Z");
const ORIGIN = "https://app.example";
const UA = "Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Firefox/121.0";
const BUNDLE = readFileSync(
  new URL("../../dashboard/zaehlwerk-dashboard.js", import.meta.url),
  "utf8",
);
const ETAG = `"${createHash("sha256").update(BUNDLE).digest("base64url").slice(0, 32)}"`;

// A small deterministic generator (mulberry32), so the events are stable.
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Ev = [
  number,
  string,
  string,
  string | null,
  string | null,
  string | null,
  string | null,
  string,
];

/** ts, kind, name, props, visitor, referrer_host, country, device. */
function events(): Ev[] {
  const r = rng(11);
  const routes = ["/processes/:id", "/processes", "/audit", "/", "/ü/:id"];
  const out: Ev[] = [];
  for (const day of ["2026-12-01", "2026-12-02"]) {
    for (let i = 0; i < 26; i++) {
      const ts = T(`${day}T08:00:00Z`) + Math.floor(r() * 8) * 3_600_000 + i;
      const visitor = `v${String(1 + Math.floor(r() * 9)).padStart(2, "0")}`;
      const device = r() < 0.7 ? "desktop" : "mobile";
      const ref = r() < 0.3 ? "news.example" : null;
      if (r() < 0.75)
        out.push([
          ts,
          "view",
          routes[Math.floor(r() * routes.length)] ?? "/",
          null,
          visitor,
          ref,
          "DE",
          device,
        ]);
      else
        out.push([
          ts,
          "event",
          "report.exported",
          JSON.stringify({ format: r() < 0.5 ? "pdf" : "csv" }),
          visitor,
          null,
          "DE",
          device,
        ]);
    }
  }
  return out;
}

type Pairs = [string, string][];
type Req =
  | { close: true }
  | {
      /** method, default GET */
      m?: string;
      /** path and query */
      p: string;
      h?: Pairs;
      b?: string;
      /** the connection's address */
      ip?: string;
      /** ctx.actor */
      a?: string;
    };

const rights = (...r: string[]): Pairs => [["x-rights", r.join(",")]];
const as = (user: string): Pairs => [["x-user", user]];
const ALL = rights("view", "admin", "audit");

const get = (p: string, ...h: Pairs[]): Req => ({ p, h: h.flat() });
const send = (m: string, p: string, ...h: Pairs[]): Req => ({
  m,
  p,
  h: h.flat(),
});
const beacon = (
  base: string,
  body: string,
  extra: Pairs = [],
  type = "text/plain;charset=UTF-8",
  ip = "198.51.100.7",
): Req => ({
  m: "POST",
  p: `${base}/collect`,
  b: body,
  ip,
  h: [
    ["content-type", type],
    ["origin", ORIGIN],
    ["sec-fetch-site", "same-origin"],
    ["user-agent", UA],
    ...extra,
  ],
});

const D1 = "period=2026-12-01..2026-12-01";
const D2 = "period=2026-12-01..2026-12-02";

/** The requests every case makes of the routing and the dashboard. */
function routing(base: string, methods: string[]): Req[] {
  const root = base === "" ? "" : base;
  const api = `${root}/api/v1`;
  return [
    get(`${api}/other`),
    get(`${api}/meta/`),
    get(`/${root}${api}/meta`),
    get(`${root}/${api}/meta`),
    get(`${api}/m%65ta`),
    get(`${root}/api%2Fv1/meta`),
    get(`${root}/api/v1%2Fmeta`),
    get(`${root.toUpperCase()}/API/v1/meta`),
    get("/x"),
    get(`${root}/api`),
    get(`${root}/dashboard.js/`),
    get(`${root}/theme.css/`),
    get(`${root}//`),
    get(`${root}/index.html`),
    ...methods.flatMap((m) =>
      [`${api}/stats`, `${api}/meta`, `${root}/`, `${root}/dashboard.js`].map(
        (p) => send(m, p, ALL),
      ),
    ),
  ];
}

function dashboard(base: string): Req[] {
  const none = base === "";
  return [
    get(`${base}/`),
    get(`${base}/dashboard.js`),
    get(`${base}/dashboard.js`, [["if-none-match", "<etag>"]]),
    get(`${base}/dashboard.js`, [["if-none-match", "W/<etag>"]]),
    get(`${base}/dashboard.js`, [["if-none-match", '"nope", <etag>']]),
    get(`${base}/dashboard.js`, [["if-none-match", "*"]]),
    get(`${base}/dashboard.js`, [["if-none-match", '"nope"']]),
    get(`${base}/theme.css`),
    get(`${base}/theme.css`, [["if-none-match", "*"]]),
    ...(none
      ? [get("/zw"), get("/zw?a=1")]
      : [
          get(base),
          get(`${base}?a=1&b=2`),
          get(`${base}?q=a b&r=c+d&s=%20&t=%zz`),
          get(`${base}?x=ä'"<>é&y=%C3%A4`),
          get(`${base}?`),
          get(`${base}?#frag`),
        ]),
  ];
}

const STATS_OK = [
  `metrics=events,visitors&dimension=route&${D2}`,
  `metrics=events&dimension=route&dimension=device&from=2026-12-01&to=2026-12-01`,
  `metrics=events,visitor_days&dimension=module&granularity=day&${D2}`,
  `metrics=events&filter.device=desktop&${D1}`,
  `metrics=events,visitors&period=2d`,
  `metrics=events%2Cvisitors&dimension=+route+&${D1}`,
  `metrics=events&&dimension=kind&${D1}&`,
  `metrics=events,visitors&dimension=name&filter.kind=event&${D2}`,
  `metrics=events&dimension=route&filter.route=/ü/:id&${D1}`,
  `metrics=events&dimension=prop.format&${D2}`,
  `metrics=%C3%A4&${D1}`,
];

const STATS_REFUSED = [
  `metrics=events&dimension=country&${D1}`,
  `metrics=events&granularity=hour&${D1}`,
  `metrics=events&dimension=prop.secret&${D1}`,
  `metrics=bogus&${D1}`,
  `metrics=events&dimension=name,route,device&${D1}`,
  `metrics=events&from=2026-12-02&to=2026-12-01`,
  `metrics=events&granularity=week&${D1}`,
  `metrics=events&dimension=route&filter.kind=view&${D1}`,
  `metrics=visitors&dimension=route&filter.route=/audit&${D1}`,
];

const STATS_BAD = [
  "",
  D1,
  "metrics=events",
  `metrics=events&${D1}&from=2026-12-01&to=2026-12-01`,
  "metrics=events&period=0d",
  "metrics=events&period=1w",
  "metrics=events&period=d",
  "metrics=events&period=1d&period=2d",
  "metrics=events&period=2026-13-01..2026-13-02",
  "metrics=events&period=2026-02-30..2026-03-01",
  "metrics=events&period=2026-12-01..2026-12-1",
  "metrics=events&from=2026-12-01",
  "metrics=events&to=2026-12-01",
  "metrics=events&from=2026-1-1&to=2026-12-01",
  "metrics=events&from=2026-12-01&to=2026-13-40",
  "metrics=events&from=2026-02-30&to=2026-13-40",
  `metrics=events&metrics=&${D1}`,
  `metrics=,events&${D1}`,
  `metrics=%20&${D1}`,
  `metrics=events&dimension=,&${D1}`,
  `metrics=events&${D1}&extra=1`,
  `metrics=events&${D1}&%ff=1`,
  `metrics=events&${D1}&a%zzb=1`,
  `metrics=events&${D1}&limit=5`,
  `metrics=events&${D1}&granularity=day&granularity=day`,
  `metrics=events&${D1}&filter.device=a&filter.device=b`,
  `metrics=events&${D1}&filter.device=`,
  `metrics=events&${D1}&filter.=a`,
  `metrics=events&${D1}&filter.constructor=a`,
  `metrics=events&${D1}&filter.__proto__=a`,
  `metrics=events&${D1}&filter.toString=a`,
  `metrics=events&${D1}&filter.hasOwnProperty=a`,
  "metrics=events&period=800000d",
  "metrics=events&period=999999d",
  "metrics=events&period=1000000d",
  "metrics=events&period=31d",
  "metrics=events&period=2026-01-01..2026-12-31",
  "metrics=events&from=2026-11-01&to=2026-12-01",
  "metrics=events&from=2026-11-02&to=2026-12-01",
];

const LOG_OK = [
  "",
  "?limit=3",
  "?limit=3&before=12",
  "?limit=2&before=1",
  "?before=9",
  "?actor=anna",
  "?actor=anna&outcome=answered&limit=1",
  "?outcome=not_allowed_by_profile",
  "?outcome=invalid_question&limit=2",
  "?actor=%25",
  "?actor=an",
  "?filter.x=1",
  "?format=json&limit=1000",
  "?limit=1",
];

const LOG_BAD = [
  "?limit=0",
  "?limit=1001",
  "?limit=1.5",
  "?limit=x",
  "?limit=",
  "?limit=%2B5",
  "?limit=0005",
  "?limit=1234567890123456",
  "?before=x",
  "?before=0",
  "?before=9007199254740991",
  "?before=123456789012345",
  "?format=xml",
  "?format=CSV",
  "?actor=",
  "?actor=a&actor=b",
  "?outcome=maybe",
  "?outcome=",
  "?outcome=ANSWERED",
  "?outcome=answered&outcome=answered",
  "?a=1",
  "?limit=1&limit=2",
];

/** Every answer a profile with the access log gives, in order. */
function apiWithLog(base: string): Req[] {
  const api = `${base}/api/v1`;
  const anna = [...ALL, ...as("anna")];
  const bert = [...ALL, ...as("bert")];
  return [
    // Rights: nothing is read or validated before authorize.
    ...["/meta", "/stats?bogus=1", "/access-log?limit=x"].flatMap((p) => [
      get(`${api}${p}`),
      get(`${api}${p}`, rights()),
      get(`${api}${p}`, rights("admin", "audit", "view").slice(0, 0)),
      get(`${api}${p}`, [["x-rights", "boom"]]),
    ]),
    get(`${api}/meta`, rights("view")),
    get(`${api}/access-log`, rights("view")),
    get(`${api}/meta`, rights("audit")),
    get(`${api}/meta`, rights("admin")),
    get(`${api}/meta`, ALL),
    ...STATS_OK.map((q) => get(`${api}/stats?${q}`, anna)),
    get(`${api}/stats?${STATS_OK[0]}`, ALL),
    {
      p: `${api}/stats?${STATS_OK[0]}`,
      h: ALL,
      a: "ctx-actor",
    },
    ...STATS_REFUSED.map((q) => get(`${api}/stats?${q}`, bert)),
    ...STATS_BAD.map((q) => get(`${api}/stats?${q}`, bert)),
    ...LOG_OK.map((q) => get(`${api}/access-log${q}`, rights("audit"))),
    ...LOG_BAD.map((q) => get(`${api}/access-log${q}`, ALL)),
    // CSV: quoting and formula defusing, and paging through a header.
    { p: `${api}/stats?${STATS_OK[0]}`, h: ALL, a: "=1+1" },
    { p: `${api}/stats?${STATS_OK[0]}`, h: ALL, a: "@x" },
    { p: `${api}/stats?${STATS_OK[0]}`, h: ALL, a: "-x" },
    { p: `${api}/stats?${STATS_OK[0]}`, h: ALL, a: "+x" },
    { p: `${api}/stats?${STATS_OK[0]}`, h: ALL, a: "\tx" },
    { p: `${api}/stats?${STATS_OK[0]}`, h: ALL, a: "\rx" },
    { p: `${api}/stats?${STATS_OK[0]}`, h: ALL, a: 'say "hi", ok' },
    { p: `${api}/stats?${STATS_OK[0]}`, h: ALL, a: "line\nbreak" },
    { p: `${api}/stats?${STATS_OK[0]}`, h: ALL, a: "Zoë \u{1F600} <&>" },
    get(`${api}/access-log?format=csv`, ALL),
    get(`${api}/access-log?format=csv&limit=4`, ALL),
    get(`${api}/access-log?format=csv&limit=4&before=20&actor=bert`, ALL),
    get(`${api}/access-log?format=csv&outcome=invalid_question&limit=2`, ALL),
    get(`${api}/meta`, ALL),
  ];
}

function collectorRequests(base: string, routes: string[]): Req[] {
  const ok = routes[0] ?? "/";
  const c = (body: string, extra: Pairs = [], type?: string, ip?: string) =>
    beacon(base, body, extra, type, ip);
  const ref = JSON.stringify({ route: ok, referrer: "https://news.example/a" });
  return [
    c(JSON.stringify({ route: ok })),
    c(ref, as("dora")),
    c(JSON.stringify({ route: ok, referrer: null })),
    c(`﻿${JSON.stringify({ route: ok })}`),
    c(JSON.stringify({ route: "/" })),
    c(JSON.stringify({ route: "/*" })),
    c(JSON.stringify({ route: ok }), [["user-agent", "Googlebot/2.1"]]),
    c(JSON.stringify({ route: "/processes/4711" })),
    c(JSON.stringify({ route: "/runs/550e8400-e29b-41d4-a716-446655440000" })),
    c(JSON.stringify({ route: "/people/a@b.example" })),
    c(JSON.stringify({ route: "/a?b=1" })),
    c(JSON.stringify({ route: "/a b" })),
    c(JSON.stringify({ route: "/a//b" })),
    c(JSON.stringify({ route: "/" + "x".repeat(200) })),
    c(JSON.stringify({ route: "/z-unknown" })),
    c("{"),
    c(""),
    c("[]"),
    c("null"),
    c('"x"'),
    c('{"route":1}'),
    c('{"route":"/a","x":1}'),
    c(`{"route":"${ok}"} x`),
    c(JSON.stringify({ route: ok, at: "2026-11-01T09:00:00Z" })),
    c(JSON.stringify({ route: ok, referrer: 5 })),
    c(JSON.stringify({ route: ok }), [], "application/json"),
    c(JSON.stringify({ route: ok }), [], "Application/JSON; charset=utf-8"),
    c(JSON.stringify({ route: ok }), [], "text/html"),
    c(JSON.stringify({ route: ok }), [], "application/x-www-form-urlencoded"),
    c(JSON.stringify({ route: ok, referrer: "x".repeat(2000) })),
    c(JSON.stringify({ route: ok }), [["origin", "https://evil.example"]]),
    c(JSON.stringify({ route: ok }), [
      ["origin", "https://evil.example"],
      ["sec-fetch-site", "cross-site"],
    ]),
    c(JSON.stringify({ route: ok }), [
      ["origin", "http://app.example"],
      ["sec-fetch-site", "same-site"],
    ]),
    c(JSON.stringify({ route: ok }), [["origin", "http://APP.example"]]),
    c(JSON.stringify({ route: ok }), [["origin", "https://app.example:443"]]),
    c(JSON.stringify({ route: ok }), [["origin", "https://app.example:8443"]]),
    c(JSON.stringify({ route: ok }), [["origin", "null"]]),
    c(JSON.stringify({ route: ok }), [["origin", "not an origin"]]),
    c(JSON.stringify({ route: ok }), [["origin", "app.example"]]),
    c(JSON.stringify({ route: ok }), [["origin", ""]]),
    send("GET", `${base}/collect`),
    send("PUT", `${base}/collect`),
    send("DELETE", `${base}/collect`),
    send("OPTIONS", `${base}/collect`, [["origin", ORIGIN]]),
    send("OPTIONS", `${base}/collect`, [["origin", "https://evil.example"]]),
    get(`${base}/api/v1/meta`, ALL),
  ];
}

interface Case {
  label: string;
  profile: string;
  k?: number;
  maxPeriodDays?: number;
  basePath?: string;
  accessLog?: boolean;
  collector?: {
    routes?: string[];
    origins?: string[];
    bodyLimit?: number;
    rateLimit?: number;
  };
  trustProxy?: number;
  dashboard?: {
    title?: string;
    locale?: string;
    theme?: Record<string, string>;
  };
  props?: Record<string, string[]>;
  events?: string[];
  identify: boolean;
  requests: Req[];
}

const WORKFORCE_ROUTES = ["/processes/:id", "/audit"];

const CASES: Case[] = [
  {
    label: "workforce",
    profile: "workforce",
    k: 5,
    maxPeriodDays: 30,
    collector: { routes: WORKFORCE_ROUTES },
    props: { "report.exported": ["format"] },
    events: ["search.run"],
    identify: true,
    requests: [
      ...routing("/zw", ["POST", "HEAD", "DELETE"]),
      ...dashboard("/zw"),
      ...apiWithLog("/zw"),
      ...collectorRequests("/zw", WORKFORCE_ROUTES),
      get("/zw/api/v1/stats?metrics=events&period=1d", ALL),
      { close: true },
      get("/zw/api/v1/meta", ALL),
      get("/zw/api/v1/stats?metrics=events&period=1d", ALL),
      get("/zw/api/v1/access-log", ALL),
      get("/zw/api/v1/other", ALL),
      send("POST", "/zw/api/v1/meta", ALL),
      get("/zw/"),
      get("/zw"),
      get("/zw/dashboard.js"),
      get("/zw/theme.css"),
      beacon("/zw", '{"route":"/audit"}'),
      send("GET", "/zw/collect"),
    ],
  },
  {
    label: "product",
    profile: "product",
    basePath: "/analytics",
    collector: {
      origins: ["https://www.example"],
      bodyLimit: 64,
      rateLimit: 3,
    },
    trustProxy: 1,
    dashboard: {
      title: `Zähler <A&B> "x" 'y'`,
      locale: "de",
      theme: { "--zw-accent": "#0057b8", "--zw-radius": "4px" },
    },
    props: { "report.exported": ["format"] },
    identify: true,
    requests: [
      ...routing("/analytics", ["POST"]),
      ...dashboard("/analytics"),
      get("/analytics/api/v1/meta", rights("view"), as("u1")),
      get("/analytics/api/v1/meta", ALL),
      ...[
        `metrics=events,visitors&dimension=route&${D2}`,
        `metrics=events&granularity=hour&${D1}`,
        `metrics=events&dimension=country&${D1}`,
        `metrics=events&dimension=referrer_host&${D2}`,
        `metrics=events&dimension=route&dimension=device&${D1}&granularity=hour`,
        `metrics=events&filter.referrer_host=news.example&${D2}`,
        "metrics=events&period=366d",
        "metrics=events&period=367d",
      ].map((q) => get(`/analytics/api/v1/stats?${q}`, ALL, as("u1"))),
      get("/analytics/api/v1/access-log", ALL),
      get("/analytics/api/v1/access-log?format=csv", ALL, as("u2")),
      get("/analytics/api/v1/access-log?limit=2", ALL),
      // Beacons: CORS, the body limit, the rate limit, forwarded headers.
      beacon("/analytics", '{"route":"/a"}', as("u1")),
      beacon("/analytics", '{"route":"/a"}', [
        ["origin", "https://www.example"],
        ["sec-fetch-site", "cross-site"],
      ]),
      beacon("/analytics", '{"route":"/a"}', [["origin", "https://www.example"]]),
      beacon("/analytics", '{"route":"/a"}', [], undefined, "198.51.100.8"),
      beacon(
        "/analytics",
        `{"route":"/${"y".repeat(80)}"}`,
        [],
        undefined,
        "198.51.100.9",
      ),
      beacon(
        "/analytics",
        `{"route":"/${"y".repeat(48)}"}`,
        [],
        undefined,
        "198.51.100.9",
      ),
      ...[0, 1, 2, 3].map(() =>
        beacon(
          "/analytics",
          '{"route":"/a"}',
          [
            ["x-forwarded-for", "203.0.113.1"],
            ["x-forwarded-for", "203.0.113.9"],
          ],
          undefined,
          "198.51.100.10",
        ),
      ),
      beacon(
        "/analytics",
        '{"route":"/a"}',
        [
          ["x-forwarded-for", "203.0.113.2"],
          ["x-forwarded-for", "203.0.113.9"],
        ],
        undefined,
        "198.51.100.10",
      ),
      beacon(
        "/analytics",
        '{"route":"/a"}',
        [
          ["x-forwarded-for", "203.0.113.2"],
          ["x-forwarded-for", "203.0.113.10"],
        ],
        undefined,
        "198.51.100.10",
      ),
      beacon("/analytics", '{"route":"/a"}', [
        ["origin", "https://www2.example"],
        ["sec-fetch-site", "same-origin"],
      ]),
      {
        ...beacon(
          "/analytics",
          '{"route":"/a"}',
          [
            ["origin", "https://www2.example"],
            ["sec-fetch-site", ""],
            ["x-forwarded-host", "evil.example, www2.example"],
          ],
          undefined,
          "198.51.100.11",
        ),
      },
      beacon(
        "/analytics",
        '{"route":"/a"}',
        [
          ["origin", "https://www2.example"],
          ["x-forwarded-host", "www3.example"],
        ],
        undefined,
        "198.51.100.12",
      ),
      send("OPTIONS", "/analytics/collect", [["origin", "https://www.example"]]),
      send("OPTIONS", "/analytics/collect", [["origin", ORIGIN]]),
      send("OPTIONS", "/analytics/collect", [
        ["origin", "https://evil.example"],
      ]),
      send("GET", "/analytics/collect"),
      get("/analytics/api/v1/meta", ALL),
    ],
  },
  {
    label: "public-site",
    profile: "public-site",
    k: 1,
    basePath: "/",
    accessLog: false,
    identify: false,
    requests: [
      ...routing("", ["HEAD"]),
      ...dashboard(""),
      get("/api/v1/meta", ALL),
      get("/api/v1/meta", rights("view")),
      get("/api/v1/access-log", ALL),
      get("/api/v1/access-log?format=csv", ALL),
      get("/api/v1/access-log?limit=x", ALL),
      get("/collect"),
      beacon("", '{"route":"/a"}'),
      ...[...STATS_OK, ...STATS_REFUSED.slice(0, 4)].map((q) =>
        get(`/api/v1/stats?${q}`, ALL),
      ),
      ...STATS_BAD.slice(0, 12).map((q) => get(`/api/v1/stats?${q}`, ALL)),
      { close: true },
      get("/api/v1/meta", ALL),
      get("/"),
      get("/dashboard.js"),
    ],
  },
];

interface Answer {
  s: number;
  h: Record<string, string>;
  b: string | { n: number; x: string };
}

/** Bodies longer than this are kept as their length and SHA-256. */
const FULL_UP_TO = 400;

/** Distinct header sets, kept once; a request or answer names its set. */
function pool<T>(sets: T[]) {
  return (v: T) => {
    const key = JSON.stringify(v);
    let i = sets.findIndex((x) => JSON.stringify(x) === key);
    if (i < 0) i = sets.push(v) - 1;
    return i;
  };
}

/** The answer as the fixture keeps it: the bundle and its tag by name. */
async function answerOf(res: Response): Promise<Answer> {
  const h: Record<string, string> = {};
  for (const [k, v] of res.headers) h[k] = v === ETAG ? "<etag>" : v;
  const text = await res.text();
  const b =
    text === BUNDLE
      ? "<bundle>"
      : text.length <= FULL_UP_TO
        ? text
        : {
            n: Buffer.byteLength(text),
            x: createHash("sha256").update(text).digest("hex"),
          };
  return { s: res.status, h, b };
}

it.skipIf(!process.env.ZW_HTTP_FIXTURE)(
  "writes the fixture",
  async () => {
    const evs = events();
    const cases: unknown[] = [];
    const rh: unknown[] = [];
    const ah: unknown[] = [];
    const reqPool = pool(rh);
    const ansPool = pool(ah);
    for (const c of CASES) {
      const db = new DatabaseSync(":memory:");
      const authorize = (req: unknown, action: string) => {
        const r = (req as Request).headers.get("x-rights") ?? "";
        if (r === "boom") throw new Error("secret detail");
        return r.split(",").includes(action);
      };
      const zw = createZaehlwerk({
        profile: c.profile,
        database: db,
        app: "steward",
        jobs: "manual",
        ...(c.k === undefined ? {} : { k: c.k }),
        ...(c.maxPeriodDays === undefined
          ? {}
          : { maxPeriodDays: c.maxPeriodDays }),
        ...(c.basePath === undefined ? {} : { basePath: c.basePath }),
        ...(c.accessLog === undefined ? {} : { accessLog: c.accessLog }),
        ...(c.collector === undefined ? {} : { collector: c.collector }),
        ...(c.trustProxy === undefined ? {} : { trustProxy: c.trustProxy }),
        ...(c.dashboard === undefined ? {} : { dashboard: c.dashboard }),
        ...(c.props === undefined ? {} : { props: c.props }),
        ...(c.events === undefined ? {} : { events: c.events }),
        ...(c.identify
          ? {
              identify: (req: unknown) =>
                (req as Request).headers.get("x-user") ?? undefined,
            }
          : {}),
        authorize,
        now: () => NOW,
        onWarning: () => undefined,
      } as never);
      await zw.ready;
      const insert = db.prepare(
        "INSERT INTO zw_events (ts, app, kind, name, props, visitor, referrer_host, country, device) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const [ts, kind, name, props, visitor, ref, country, device] of evs)
        insert.run(
          ts,
          "steward",
          kind,
          name,
          props,
          visitor,
          ref,
          country,
          device,
        );
      await zw.runJobs(NOW);
      const answers: Answer[] = [];
      for (const r of c.requests) {
        if ("close" in r) {
          await zw.close();
          continue;
        }
        const headers = new Headers(
          (r.h ?? []).map(([k, v]) => [k, v.replaceAll("<etag>", ETAG)]),
        );
        const req = new Request(`${ORIGIN}${r.p}`, {
          method: r.m ?? "GET",
          headers,
          ...(r.b === undefined ? {} : { body: r.b }),
        });
        const res = await zw.handler(req, {
          ...(r.ip === undefined ? {} : { remoteAddress: r.ip }),
          ...(r.a === undefined ? {} : { actor: r.a }),
        });
        answers.push(await answerOf(res));
      }
      await zw.close();
      cases.push({
        label: c.label,
        profile: c.profile,
        k: c.k,
        max_period_days: c.maxPeriodDays,
        base_path: c.basePath,
        access_log: c.accessLog,
        collector: c.collector,
        trust_proxy: c.trustProxy,
        dashboard: c.dashboard,
        props: c.props,
        events: c.events,
        identify: c.identify,
        requests: c.requests.map((r) =>
          "close" in r || r.h === undefined ? r : { ...r, h: reqPool(r.h) },
        ),
        answers: answers.map((a) => ({ ...a, h: ansPool(a.h) })),
      });
    }
    writeFileSync(
      process.env.ZW_HTTP_FIXTURE ?? "",
      `${JSON.stringify({ now: NOW, events: evs, rh, ah, cases })}\n`,
    );
  },
  60_000,
);
