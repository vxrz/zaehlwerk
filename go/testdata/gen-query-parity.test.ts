// Writes `query_parity.json`: the answers the TypeScript SDK gives to the
// questions below, over the same raw events, after its jobs ran. It is
// skipped unless `ZW_QUERY_FIXTURE` is set, and is not part of the
// TypeScript workspace: `go/testdata/regen-query-parity.sh` copies it into
// the package, runs it and removes the copy. `go/query_test.go` replays
// the events through the Go SDK and compares every answer byte for byte.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { it } from "vitest";
import { createZaehlwerk } from "../core/zaehlwerk.js";

const T = (iso: string) => Date.parse(iso);
const NOW = T("2026-12-03T01:00:00Z");
const PROPS = {
  "report.exported": ["format", "pages", "flag"],
  "search.run": ["scope"],
  // Non-ASCII keys; "\u{1F600}" sorts before "\uFFEE" in UTF-16 order
  // and after it in byte order.
  "auswahl.geändert": ["größe", "\u{1F600}", "\uFFEE"],
};
const NO_PERSON = ["nightly.sync"];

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

function pick<T>(r: () => number, weighted: [T, number][]): T {
  const total = weighted.reduce((s, [, w]) => s + w, 0);
  let x = r() * total;
  for (const [v, w] of weighted) {
    x -= w;
    if (x < 0) return v;
  }
  return weighted[weighted.length - 1]![0];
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
  const r = rng(42);
  const out: Ev[] = [];
  for (const day of ["2026-12-01", "2026-12-02"]) {
    for (let i = 0; i < 110; i++) {
      const ts =
        T(`${day}T08:00:00Z`) + Math.floor(r() * 10) * 3_600_000 + i * 1000;
      const visitor = `v${String(1 + Math.floor(r() * 30)).padStart(2, "0")}`;
      const device = pick(r, [
        ["desktop", 7],
        ["mobile", 3],
        ["tablet", 0.4],
      ]);
      const country = pick<string | null>(r, [
        ["DE", 6],
        ["AT", 3],
        ["CH", 0.5],
        [null, 1],
      ]);
      const kind = pick(r, [
        ["view", 7],
        ["event", 3],
      ]);
      if (kind === "view") {
        const name = pick(r, [
          ["/processes/:id", 6],
          ["/processes", 4],
          ["/audit", 2],
          ["/audit/log/:id", 0.7],
          ["/audit/export", 0.5],
          ["/settings/users", 0.3],
          ["/", 2],
          ["/reports/:id/pdf", 0.6],
        ]);
        const ref = pick<string | null>(r, [
          [null, 6],
          ["news.example", 2],
          ["mail.example", 1],
          ["rare.example", 0.2],
        ]);
        out.push([ts, "view", name, null, visitor, ref, country, device]);
      } else {
        const name = pick(r, [
          ["report.exported", 5],
          ["search.run", 3],
          ["nightly.sync", 1],
        ]);
        if (name === "nightly.sync") {
          out.push([ts, "event", name, null, null, null, null, "desktop"]);
          continue;
        }
        let props: Record<string, unknown>;
        if (name === "report.exported") {
          props = {
            format: pick(r, [
              ["pdf", 5],
              ["csv", 3],
              ["xlsx", 0.5],
            ]),
            pages: 1 + Math.floor(r() * 3),
          };
          const flag = pick<boolean | null>(r, [
            [true, 1],
            [false, 1],
            [null, 1],
          ]);
          if (flag !== null) props.flag = flag;
        } else {
          props = {
            scope: pick(r, [
              ["all", 3],
              ["mine", 2],
            ]),
          };
        }
        out.push([
          ts,
          "event",
          name,
          JSON.stringify(props),
          visitor,
          null,
          country,
          device,
        ]);
      }
    }
  }
  // Non-ASCII names, props and referrers, including a pair of rows that
  // tie on every count and differ only in an astral against a BMP value.
  const r2 = rng(7);
  for (const day of ["2026-12-01", "2026-12-02"]) {
    const at = (h: number, i: number) => T(`${day}T${h}:00:00Z`) + i * 1000;
    for (let i = 0; i < 8; i++) {
      const visitor = `w${1 + Math.floor(r2() * 6)}`;
      out.push([
        at(10 + (i % 3), i),
        "view",
        "/übersicht",
        null,
        visitor,
        i % 2 ? "bücher.example" : "\u{1F600}.example",
        "DE",
        "desktop",
      ]);
    }
    for (const [i, route] of ["/\u{1F600}", "/\uFFEE"].entries())
      out.push([
        at(12, 20 + i),
        "view",
        route,
        null,
        "w9",
        null,
        "AT",
        "mobile",
      ]);
    for (let i = 0; i < 6; i++) {
      const props: Record<string, string> = {
        größe: i % 3 ? "groß" : "klein",
      };
      props[i % 2 ? "\u{1F600}" : "\uFFEE"] = i % 2 ? "ja" : "\u{1F600}";
      out.push([
        at(14, 30 + i),
        "event",
        "auswahl.geändert",
        JSON.stringify(props),
        `w${1 + (i % 5)}`,
        null,
        "DE",
        "desktop",
      ]);
    }
  }
  return out;
}

const D1 = { from: "2026-12-01", to: "2026-12-01" };
const D2 = { from: "2026-12-01", to: "2026-12-02" };

const QUESTIONS: unknown[] = [
  { metrics: ["events", "visitors"], period: D1 },
  { metrics: ["events", "visitor_days"], period: D2 },
  { metrics: ["events", "visitors"], dimensions: ["route"], period: D1 },
  { metrics: ["visitor_days", "events"], dimensions: ["route"], period: D2 },
  {
    metrics: ["events", "visitors"],
    dimensions: ["route"],
    period: D2,
    granularity: "day",
  },
  { metrics: ["events", "visitors"], dimensions: ["name"], period: D1 },
  {
    metrics: ["events", "visitors"],
    dimensions: ["kind"],
    period: D2,
    granularity: "day",
  },
  { metrics: ["events", "visitors"], dimensions: ["device"], period: D1 },
  {
    metrics: ["events", "visitors"],
    dimensions: ["referrer_host"],
    period: D1,
  },
  { metrics: ["events", "visitors"], dimensions: ["country"], period: D1 },
  { metrics: ["events", "visitors"], dimensions: ["module"], period: D1 },
  { metrics: ["events", "visitor_days"], dimensions: ["module"], period: D2 },
  { metrics: ["events", "visitors"], dimensions: ["prop.format"], period: D1 },
  { metrics: ["events", "visitors"], dimensions: ["prop.flag"], period: D1 },
  {
    metrics: ["events", "visitor_days"],
    dimensions: ["prop.pages"],
    period: D2,
  },
  {
    metrics: ["events", "visitors"],
    dimensions: ["route", "device"],
    period: D1,
  },
  {
    metrics: ["events", "visitors"],
    dimensions: ["device", "route"],
    period: D1,
  },
  {
    metrics: ["events", "visitors"],
    dimensions: ["name", "prop.format"],
    period: D1,
  },
  {
    metrics: ["events", "visitors"],
    dimensions: ["module", "device"],
    period: D1,
  },
  {
    metrics: ["events", "visitors"],
    dimensions: ["referrer_host", "device"],
    period: D1,
  },
  {
    metrics: ["events", "visitors"],
    dimensions: ["name", "country"],
    period: D1,
  },
  {
    metrics: ["events", "visitors"],
    dimensions: ["route"],
    filters: { device: ["mobile"] },
    period: D1,
  },
  {
    metrics: ["events", "visitors"],
    dimensions: ["device"],
    filters: { route: ["/audit"] },
    period: D1,
  },
  {
    metrics: ["events", "visitors"],
    dimensions: ["route"],
    filters: { module: ["/audit"] },
    period: D1,
  },
  {
    metrics: ["events", "visitors"],
    filters: { "prop.format": ["pdf"] },
    period: D1,
  },
  {
    metrics: ["events", "visitors"],
    dimensions: ["prop.flag"],
    filters: { name: ["report.exported"] },
    period: D2,
    granularity: "day",
  },
  { metrics: ["events"], period: D1, granularity: "hour" },
  {
    metrics: ["events"],
    dimensions: ["route"],
    period: D1,
    granularity: "hour",
  },
  {
    metrics: ["events"],
    dimensions: ["name", "device"],
    period: D1,
    granularity: "hour",
  },
  {
    metrics: ["events"],
    dimensions: ["module"],
    filters: { device: ["desktop"] },
    period: D2,
    granularity: "hour",
  },
  { metrics: ["events", "events"], dimensions: ["route", "route"], period: D1 },
  // Refusals.
  { metrics: [], period: D1 },
  { metrics: ["clicks"], period: D1 },
  {
    metrics: ["events"],
    dimensions: ["route", "device", "country"],
    period: D1,
  },
  { metrics: ["events"], dimensions: ["colour"], period: D1 },
  { metrics: ["events"], dimensions: ["prop.secret"], period: D1 },
  { metrics: ["events"], dimensions: ["route", "kind"], period: D1 },
  {
    metrics: ["events"],
    dimensions: ["module"],
    filters: { name: ["/"] },
    period: D1,
  },
  { metrics: ["events"], period: D1, granularity: "week" },
  { metrics: ["visitors"], period: D1, granularity: "hour" },
  { metrics: ["visitors"], period: D2 },
  { metrics: ["events"], period: { from: "2026-02-30", to: "2026-03-01" } },
  { metrics: ["events"], period: { from: "2026-12-02", to: "2026-12-01" } },
  { metrics: ["events"], period: { from: "2026-12-1", to: "2026-12-01" } },
  {
    metrics: ["events"],
    filters: { device: ["mobile", "desktop"] },
    period: D1,
  },
  {
    metrics: ["events"],
    filters: { name: ["/audit"], route: ["/"] },
    period: D1,
  },
  {
    metrics: ["events"],
    dimensions: ["route", "device"],
    filters: { country: ["DE"], referrer_host: ["news.example"] },
    period: D1,
  },
  // Filters are checked in JavaScript object order: integer-like keys
  // first, ascending, then the others as written.
  { metrics: ["events"], filters: { zzz: ["x"], country: ["DE"] }, period: D1 },
  { metrics: ["events"], filters: { country: ["DE"], zzz: ["x"] }, period: D1 },
  {
    metrics: ["events"],
    dimensions: ["device"],
    filters: { route: ["/processes"], device: ["mobile"] },
    period: D2,
  },
  {
    metrics: ["events"],
    filters: { "prop.x": ["a"], "4294967295": ["b"], "10": ["c"], "9": ["d"] },
    period: D1,
  },
  // Values of the wrong type.
  { metrics: ["events", 5], period: D1 },
  { metrics: "events", period: D1 },
  { metrics: ["events"], dimensions: "route", period: D1 },
  { metrics: ["events"], dimensions: [5], period: D1 },
  { metrics: ["events"], dimensions: null, filters: null, period: D1 },
  { metrics: ["events"], dimensions: [], filters: {}, period: D1 },
  { metrics: ["events"], filters: [], period: D1 },
  { metrics: ["events"], filters: { route: "/" }, period: D1 },
  { metrics: ["events"], filters: { route: [1] }, period: D1 },
  { metrics: ["events"], period: { from: 1, to: "2026-12-01" } },
  { metrics: ["events"], period: D1, granularity: null },
  { metrics: ["events"], period: D1, granularity: "" },
  { metrics: ["events"], period: D1, granularity: 1.5 },
  [],
  "events",
  // Non-ASCII names, props and referrers.
  { metrics: ["events", "visitor_days"], dimensions: ["route"], period: D2 },
  {
    metrics: ["events", "visitors"],
    dimensions: ["referrer_host"],
    filters: { route: ["/übersicht"] },
    period: D1,
  },
  {
    metrics: ["events"],
    dimensions: ["prop.\u{1F600}"],
    filters: { name: ["auswahl.geändert"] },
    period: D1,
  },
  {
    metrics: ["events", "visitor_days"],
    dimensions: ["prop.größe", "prop.\uFFEE"],
    filters: { name: ["auswahl.geändert"] },
    period: D2,
  },
  { metrics: ["events"], dimensions: ["prop.nope"], period: D1 },
];

const CASES = [
  { label: "product", profile: "product", k: 5, depth: 1, country: true },
  {
    label: "product k3 modules 2",
    profile: "product",
    k: 3,
    depth: 2,
    country: false,
  },
  { label: "workforce", profile: "workforce", k: 5, depth: 1, country: false },
  {
    label: "public-site",
    profile: "public-site",
    k: 1,
    depth: 1,
    country: false,
  },
  {
    label: "public-site k2",
    profile: "public-site",
    k: 2,
    depth: 2,
    country: true,
  },
];

// Answers longer than this are kept as their SHA-256, to keep the fixture
// small; the Go test then prints its own answer to compare by hand.
const FULL_UP_TO = 700;

it.skipIf(!process.env.ZW_QUERY_FIXTURE)(
  "writes the fixture",
  async () => {
    const evs = events();
    const cases: unknown[] = [];
    for (const c of CASES) {
      const db = new DatabaseSync(":memory:");
      const zw = createZaehlwerk({
        profile: c.profile,
        database: db,
        app: "steward",
        jobs: "manual",
        k: c.k,
        props: PROPS,
        modules: { depth: c.depth },
        eventsWithoutPerson: NO_PERSON,
        country: c.country ? () => "DE" : undefined,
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
      const answers: unknown[] = [];
      for (const q of QUESTIONS) {
        const text = JSON.stringify(await zw.ask("admin-1", q as never));
        answers.push(
          text.length <= FULL_UP_TO
            ? text
            : {
                bytes: Buffer.byteLength(text),
                sha256: createHash("sha256").update(text).digest("hex"),
              },
        );
      }
      const log = db
        .prepare(
          "SELECT at, app, actor, action, question, outcome FROM zw_access_log ORDER BY id",
        )
        .all()
        .map((r) => Object.values(r).join("\u001f"));
      await zw.close();
      cases.push({
        ...c,
        answers,
        access_log: createHash("sha256").update(log.join("\n")).digest("hex"),
      });
    }
    writeFileSync(
      process.env.ZW_QUERY_FIXTURE ?? "",
      `${JSON.stringify({ now: NOW, props: PROPS, events_without_person: NO_PERSON, events: evs, questions: QUESTIONS, cases })}\n`,
    );
  },
  60_000,
);
