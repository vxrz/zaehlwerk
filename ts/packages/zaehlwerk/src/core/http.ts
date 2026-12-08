import type { JobStatus } from '../jobs/index.js';
import type { Query } from '../query/index.js';
import type { Answer, Question, Refusal } from '../query/types.js';
import type { Store } from '../store/index.js';
import type { Action, ResolvedConfig } from './config.js';
import { createDashboard } from './dashboard.js';

/** What an adapter hands the handler besides the web `Request`. */
export interface HandlerContext {
  /** The framework's own request; `authorize` and `identify` get it. */
  request?: unknown;
  /** The actor for the access log; default `identify(...)`, else `'anonymous'`. */
  actor?: string;
  /** The connection's address; the collector needs it (with `trustProxy`). */
  remoteAddress?: string;
}

export interface HttpDeps {
  cfg: ResolvedConfig;
  query: Query;
  store: Store;
  status(): Promise<JobStatus>;
  /** Waits until ready and nudges the job runner; throws once closed. */
  begin(): Promise<void>;
  isClosed(): boolean;
  /** `POST <basePath>/collect`, when the collector is on. */
  collect?: (request: Request, ctx: HandlerContext) => Promise<Response>;
  /** Beacons dropped by the collector so far (`collector_rejected`). */
  rejected(): Promise<number>;
  /** Clock, ms UTC. */
  now?: () => number;
}

const ENDPOINTS = ['meta', 'stats', 'access-log'] as const;
type Endpoint = (typeof ENDPOINTS)[number];

const DAY_MS = 86_400_000;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATS_PARAMS = [
  'metrics',
  'dimension',
  'granularity',
  'period',
  'from',
  'to',
  'format',
];
const CSV_COLUMNS = ['at', 'actor', 'action', 'outcome', 'question'] as const;
const OUTCOMES = ['answered', 'not_allowed_by_profile', 'invalid_question'];

/** A malformed request: answered with 400 `invalid_question`. */
class BadRequest extends Error {}

function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

const forbidden = () => json({ error: 'forbidden' }, 403);
const notAllowed = (message: string) =>
  json({ error: 'not_allowed_by_profile', message }, 403);
const invalid = (message: string) =>
  json({ error: 'invalid_question', message }, 400);

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function realDay(d: string): number {
  const t = Date.parse(`${d}T00:00:00Z`);
  if (!DATE.test(d) || Number.isNaN(t) || isoDay(t) !== d)
    throw new BadRequest(`${d} is not a date, expected YYYY-MM-DD`);
  return t;
}

/** Each parameter at most once, none unknown (`filter.*` aside). */
function single(params: URLSearchParams, allowed: string[]) {
  const seen = new Set<string>();
  for (const key of params.keys()) {
    if (!allowed.includes(key) && !key.startsWith('filter.'))
      throw new BadRequest(`unknown parameter ${key}`);
    if (seen.has(key) && key !== 'dimension' && key !== 'metrics')
      throw new BadRequest(`${key} is given more than once`);
    seen.add(key);
  }
}

function list(params: URLSearchParams, key: string): string[] {
  const out = params
    .getAll(key)
    .flatMap((v) => v.split(',').map((s) => s.trim()));
  if (out.includes('')) throw new BadRequest(`${key} has an empty value`);
  return out;
}

function period(
  params: URLSearchParams,
  now: number,
  cap: number,
): Question['period'] {
  const p = params.get('period');
  const from = params.get('from');
  const to = params.get('to');
  if ((p === null) === (from === null && to === null))
    throw new BadRequest('give either period, or from and to');
  let result: Question['period'];
  if (p !== null) {
    const last = /^(\d{1,6})d$/.exec(p);
    const range = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(p);
    if (last !== null) {
      const n = Number(last[1]);
      if (n < 1) throw new BadRequest('period must cover at least one day');
      const today = Math.floor(now / DAY_MS) * DAY_MS;
      result = { from: isoDay(today - n * DAY_MS), to: isoDay(today - DAY_MS) };
    } else if (range !== null) {
      result = { from: range[1] ?? '', to: range[2] ?? '' };
    } else {
      throw new BadRequest('period must be <N>d or <from>..<to>');
    }
  } else {
    if (from === null || to === null)
      throw new BadRequest('from and to go together');
    result = { from, to };
  }
  const span = (realDay(result.to) - realDay(result.from)) / DAY_MS + 1;
  if (span > cap)
    throw new BadRequest(
      `the period covers ${String(span)} days; the longest allowed is ${String(cap)} (maxPeriodDays)`,
    );
  return result;
}

function toQuestion(
  params: URLSearchParams,
  now: number,
  cap: number,
): Question {
  single(params, STATS_PARAMS);
  const metrics = list(params, 'metrics');
  if (metrics.length === 0) throw new BadRequest('metrics is required');
  const q: Question = {
    metrics: metrics as Question['metrics'],
    period: period(params, now, cap),
  };
  const dimensions = list(params, 'dimension');
  if (dimensions.length > 0) q.dimensions = dimensions;
  const granularity = params.get('granularity');
  if (granularity !== null) q.granularity = granularity as 'day' | 'hour';
  const filters: Record<string, string[]> = {};
  for (const [key, value] of params) {
    if (!key.startsWith('filter.')) continue;
    const dimension = key.slice('filter.'.length);
    if (dimension === '' || value === '')
      throw new BadRequest(`${key} needs a dimension and a value`);
    if (dimension in filters)
      throw new BadRequest(`${key} is given more than once`);
    filters[dimension] = [value];
  }
  if (Object.keys(filters).length > 0) q.filters = filters;
  return q;
}

/**
 * RFC 4180 cell. A leading `= + - @ TAB CR` is defused against formulas as
 * OWASP advises: the cell gets a leading `'` and is always quoted.
 */
export function csvCell(value: string | number): string {
  // A number is written as it is: `-1` is a number, not a formula.
  if (typeof value === 'number') return String(value);
  const formula = /^[=+\-@\t\r]/.test(value);
  const safe = formula ? `'${value}` : value;
  return formula || /[",\r\n]/.test(safe)
    ? `"${safe.replaceAll('"', '""')}"`
    : safe;
}

const csvLine = (cells: readonly (string | number)[]) =>
  cells.map(csvCell).join(',');

/** Whether `cell` (a row's grouping values) is the cell of `row`. */
const sameCell = (row: Answer['rows'][number], cell: Record<string, string>) =>
  Object.entries(cell).every(([key, value]) => row[key] === value);

/**
 * The CSV of a stats answer: a first section (header row and one value row:
 * profile, k, suppressed_rows, from, to), an empty line, then the answer's
 * rows under their own header row, which ends in `partial` (`true` or
 * empty) and `suppressed` (the reason codes of the row, joined by `;`, or
 * empty). A suppressed metric is an empty cell, never 0.
 */
export function statsCsv(answer: Answer, question: Question): string {
  const columns = [
    ...(question.granularity === undefined ? [] : ['bucket']),
    ...(question.dimensions ?? []),
    ...question.metrics,
  ];
  return (
    [
      csvLine(['profile', 'k', 'suppressed_rows', 'from', 'to']),
      csvLine([
        answer.profile,
        String(answer.k),
        answer.suppressed_rows,
        question.period.from,
        question.period.to,
      ]),
      '',
      csvLine([...columns, 'partial', 'suppressed']),
      ...answer.rows.map((row) =>
        csvLine([
          ...columns.map((c) => row[c] ?? ''),
          answer.partial.some((p) => sameCell(row, p.cell)) ? 'true' : '',
          [
            ...new Set(
              answer.suppressed
                .filter((s) => sameCell(row, s.cell))
                .map((s) => s.reason),
            ),
          ].join(';'),
        ]),
      ),
    ].join('\r\n') + '\r\n'
  );
}

function numberParam(
  params: URLSearchParams,
  key: string,
  min: number,
  max: number,
): number | undefined {
  const v = params.get(key);
  if (v === null) return undefined;
  const n = Number(v);
  if (!/^\d{1,15}$/.test(v) || n < min || n > max)
    throw new BadRequest(
      `${key} must be an integer from ${String(min)} to ${String(max)}`,
    );
  return n;
}

/** The web-standard handler for the HTTP API (spec "Query layer and API"). */
export function createHandler(deps: HttpDeps) {
  const { cfg, query, store } = deps;
  const { profile } = cfg;
  const now = deps.now ?? Date.now;
  const prefix = cfg.basePath === '/' ? '' : cfg.basePath;
  const paths = new Map<string, Endpoint>(
    ENDPOINTS.map((e) => [`${prefix}/api/v1/${e}`, e]),
  );
  const dashboard = createDashboard(cfg);

  const can = async (req: unknown, action: Action) => {
    const verdict: unknown = await cfg.authorize(req, action);
    return verdict === true;
  };

  async function actorOf(req: unknown, ctx: HandlerContext) {
    if (typeof ctx.actor === 'string' && ctx.actor !== '') return ctx.actor;
    const id = await cfg.identify?.(req);
    return typeof id === 'string' && id !== '' ? id : 'anonymous';
  }

  async function meta(req: unknown) {
    const rights = {
      view: true,
      admin: await can(req, 'admin'),
      audit: await can(req, 'audit'),
    };
    const status = await deps.status();
    const hour =
      profile.time_resolution === 'hour' && profile.rollups.hour.enabled;
    const routes = cfg.collector === false ? undefined : cfg.collector.routes;
    return json({
      profile: cfg.profileId,
      app: cfg.app,
      metrics: ['events', 'visitors', 'visitor_days'],
      dimensions: query.dimensions,
      modules: cfg.modules,
      granularities: hour ? ['day', 'hour'] : ['day'],
      k: query.k,
      max_period_days: cfg.maxPeriodDays,
      retention: {
        raw_days: cfg.retention.rawDays ?? profile.raw_retention,
        rollup_hour_months: hour
          ? (cfg.retention.rollupHourMonths ??
            profile.rollups.hour.retention_months)
          : null,
        rollup_day_months:
          cfg.retention.rollupDayMonths ?? profile.rollups.day.retention_months,
      },
      last_day_close: status.last_day_close,
      day_close_overdue: status.day_close_overdue,
      rights,
      access_log: cfg.accessLog,
      access_log_exportable: cfg.accessLog && profile.access_log.exportable,
      collector: cfg.collector !== false,
      collector_rejected: await deps.rejected(),
      routes: Array.isArray(routes) ? routes : [],
      events: [...new Set([...Object.keys(cfg.props), ...cfg.events])].sort(),
    });
  }

  async function stats(req: unknown, url: URL, ctx: HandlerContext) {
    const question = toQuestion(url.searchParams, now(), cfg.maxPeriodDays);
    const format = url.searchParams.get('format') ?? 'json';
    if (format !== 'json' && format !== 'csv')
      throw new BadRequest('format must be json or csv');
    const actor = await actorOf(req, ctx);
    const answer: Answer | Refusal = await query.ask(actor, question);
    if (!('error' in answer)) {
      if (format === 'json') return json(answer);
      const { from, to } = question.period;
      return new Response(statsCsv(answer, question), {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          // The dates were validated as YYYY-MM-DD, so the name is safe.
          'content-disposition': `attachment; filename="zaehlwerk-stats-${from}_${to}.csv"`,
          'cache-control': 'no-store',
        },
      });
    }
    const body = { error: answer.error, message: answer.detail };
    return json(body, answer.error === 'invalid_question' ? 400 : 403);
  }

  async function accessLog(req: unknown, url: URL, ctx: HandlerContext) {
    const params = url.searchParams;
    single(params, ['limit', 'before', 'format', 'actor', 'outcome']);
    const format = params.get('format') ?? 'json';
    if (format !== 'json' && format !== 'csv')
      throw new BadRequest('format must be json or csv');
    const limit = numberParam(params, 'limit', 1, MAX_LIMIT) ?? DEFAULT_LIMIT;
    const before = numberParam(params, 'before', 1, Number.MAX_SAFE_INTEGER);
    const actorFilter = params.get('actor') ?? undefined;
    if (actorFilter === '') throw new BadRequest('actor must not be empty');
    const outcome = params.get('outcome') ?? undefined;
    if (outcome !== undefined && !OUTCOMES.includes(outcome))
      throw new BadRequest(`outcome must be one of ${OUTCOMES.join(', ')}`);
    const actor = await actorOf(req, ctx);
    const shape = { format, limit, before, actor: actorFilter, outcome };
    const refused = !cfg.accessLog
      ? 'the access log is off'
      : format === 'csv' && !profile.access_log.exportable
        ? 'the profile does not offer the access-log export'
        : undefined;
    if (refused !== undefined) {
      // Refused reads are handed to onAccess (and logged, when the log is
      // on) like refused questions.
      await query.logRead(actor, shape, 'not_allowed_by_profile');
      return notAllowed(refused);
    }
    await query.logRead(actor, shape);
    const rows = await store.readAccess(cfg.app, limit + 1, before, {
      actor: actorFilter,
      outcome,
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const next =
      rows.length > limit && last !== undefined ? String(last.id) : null;
    const entries = page.map((r) => ({
      at: new Date(r.at).toISOString(),
      actor: r.actor,
      action: r.action,
      outcome: r.outcome,
      question: r.question,
    }));
    if (format === 'json') return json({ entries, next });
    const lines = [
      CSV_COLUMNS.join(','),
      ...entries.map((e) =>
        CSV_COLUMNS.map((c) => csvCell(e[c] ?? '')).join(','),
      ),
    ];
    return new Response(lines.join('\r\n') + '\r\n', {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition':
          'attachment; filename="zaehlwerk-access-log.csv"',
        'cache-control': 'no-store',
        ...(next === null ? {} : { 'x-zaehlwerk-next': next }),
      },
    });
  }

  return async function handler(
    request: Request,
    ctx: HandlerContext = {},
  ): Promise<Response> {
    try {
      const path = new URL(request.url).pathname;
      if (path === `${prefix}/collect` && deps.collect !== undefined) {
        if (deps.isClosed()) return json({ error: 'unavailable' }, 503);
        await deps.begin();
        return await deps.collect(request, ctx);
      }
      const file = dashboard.match(path);
      if (file !== undefined) {
        if (request.method !== 'GET')
          return json({ error: 'method_not_allowed' }, 405, { allow: 'GET' });
        if (deps.isClosed()) return json({ error: 'unavailable' }, 503);
        return dashboard.serve(file, request);
      }
      const endpoint = paths.get(path);
      if (endpoint === undefined) return json({ error: 'not_found' }, 404);
      if (request.method !== 'GET')
        return json({ error: 'method_not_allowed' }, 405, { allow: 'GET' });
      if (deps.isClosed()) return json({ error: 'unavailable' }, 503);
      const req = ctx.request ?? request;
      const allowed =
        endpoint === 'access-log'
          ? (await can(req, 'audit')) || (await can(req, 'admin'))
          : await can(req, 'view');
      if (!allowed) return forbidden();
      await deps.begin();
      const url = new URL(request.url);
      if (endpoint === 'meta') return await meta(req);
      if (endpoint === 'stats') return await stats(req, url, ctx);
      return await accessLog(req, url, ctx);
    } catch (e) {
      if (e instanceof BadRequest) return invalid(e.message);
      if (deps.isClosed()) return json({ error: 'unavailable' }, 503);
      return json({ error: 'internal' }, 500);
    }
  };
}
