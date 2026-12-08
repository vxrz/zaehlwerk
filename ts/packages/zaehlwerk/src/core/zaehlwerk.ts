import { AsyncLocalStorage } from 'node:async_hooks';
import { toExecutor } from '../db/index.js';
import type { AsyncExecutor, SyncExecutor } from '../db/types.js';
import { DayClosedError, ingest } from '../ingest/index.js';
import type { EventRow, TrackInput, ViewInput } from '../ingest/index.js';
import { createJobRunner } from '../jobs/index.js';
import { META_DAY_CLOSE_LAST } from '../jobs/keys.js';
import { utcDay } from '../ingest/time.js';
import type { RunReport, ZwWarning } from '../jobs/index.js';
import { createQuery } from '../query/index.js';
import type { Answer, Question, Refusal } from '../query/types.js';
import { asyncStore, syncStore } from '../store/index.js';
import type { Dialect, Store } from '../store/index.js';
import { ZaehlwerkConfigError, resolveConfig } from './config.js';
import { createCollector } from './collect.js';
import { createHandler } from './http.js';
import type { HandlerContext } from './http.js';
import type {
  RecordInput,
  RequestContext,
  ResolvedConfig,
  ZaehlwerkConfig,
} from './config.js';
import {
  clientIp,
  header,
  isBot,
  isExcluded,
  isView,
  recordedRoute,
} from './request.js';

export type RecordResult =
  | { recorded: true }
  | {
      recorded: false;
      reason:
        | 'not_a_view'
        | 'no_route'
        | 'catch_all'
        | 'excluded'
        | 'bot'
        | 'day_closed';
    };

export interface TrackOptions {
  /** The request behind the event; default the one of `withRequest`. */
  request?: RequestContext;
}

export interface Zaehlwerk {
  /** Resolves once migrations ran and the job runner started. */
  readonly ready: Promise<void>;
  /** The validated base path (no trailing slash; `/` for the root). */
  readonly basePath: string;
  /** Passes a warning to the configured `onWarning`; never throws. */
  warn(warning: ZwWarning): void;
  /** The one entry for server views; adapters call it per finished request. */
  record(input: RecordInput): Promise<RecordResult>;
  /** A custom event; props are filtered by the `props` allow-list. */
  track(
    name: string,
    props?: Record<string, unknown>,
    opts?: TrackOptions,
  ): Promise<void>;
  /** Runs `fn` with `request` as the current request for `track()`. */
  withRequest<T>(request: RequestContext, fn: () => T): T;
  ask(actor: string, question: Question): Promise<Answer | Refusal>;
  runJobs(now?: number): Promise<RunReport>;
  /**
   * The web-standard handler for the HTTP API (collector and dashboard
   * follow in #30 and #8). Adapters pass the framework's own request and,
   * where they know it, the actor in `ctx`.
   */
  handler(request: Request, ctx?: HandlerContext): Promise<Response>;
  /** Stops the job runner; the host's database stays open. */
  close(): Promise<void>;
}

/** The host's clock, checked on every read, or the system clock. */
function clock(host: (() => number) | undefined): () => number {
  if (host === undefined) return Date.now;
  return () => {
    const t = host();
    if (!Number.isSafeInteger(t) || t < 0)
      throw new TypeError(
        'zaehlwerk: now() must return integer milliseconds UTC',
      );
    return t;
  };
}

function openStore(cfg: ResolvedConfig): Store {
  const db = cfg.database as Record<string, unknown>;
  const sync =
    'sync' in db ||
    (typeof db.prepare === 'function' && typeof db.exec === 'function');
  // The default dialect follows the kind: sync is SQLite, async PostgreSQL.
  const dialect =
    (db.dialect as Dialect | undefined) ?? (sync ? 'sqlite' : 'postgres');
  const opts = { prefix: cfg.tablePrefix };
  try {
    return sync
      ? syncStore(
          toExecutor(db as unknown as { sync: SyncExecutor }),
          dialect,
          opts,
        )
      : asyncStore(
          toExecutor(db as unknown as { async: AsyncExecutor }),
          dialect,
          opts,
        );
  } catch (e) {
    throw new ZaehlwerkConfigError(
      'database',
      e instanceof Error ? e.message.replace(/^toExecutor: /, '') : String(e),
    );
  }
}

/**
 * Sets Zählwerk up with one call. Validates the configuration (throwing
 * `ZaehlwerkConfigError` naming the setting), runs the migrations and,
 * with `jobs: 'auto'`, starts the job runner.
 */
export function createZaehlwerk(config: ZaehlwerkConfig): Zaehlwerk {
  const cfg = resolveConfig(config);
  const { profile, app } = cfg;
  const now = clock(cfg.now);
  const store = openStore(cfg);
  const runner = createJobRunner({
    store,
    profile,
    props: cfg.props,
    modules: cfg.modules,
    retention: cfg.retention,
    jobs: cfg.jobs,
    onWarning: cfg.onWarning,
    now,
  });
  const query = createQuery({
    profileId: cfg.profileId,
    profile,
    app,
    store,
    k: cfg.k,
    props: cfg.props,
    eventsWithoutPerson: cfg.eventsWithoutPerson,
    country: cfg.country !== undefined,
    modules: cfg.modules,
    accessLog: cfg.accessLog,
    onAccess: cfg.onAccess,
    now,
  });
  const withoutPerson = new Set(cfg.eventsWithoutPerson);
  const lookup = cfg.country;
  const ingestCtx = {
    profile,
    app,
    props: cfg.props,
    salts: store.salts,
    country:
      lookup === undefined
        ? undefined
        : { enabled: true, lookup: (ip: string) => lookup(ip) ?? null },
  };
  const current = new AsyncLocalStorage<RequestContext>();
  let closed = false as boolean;
  let warnedForwarded = false;

  const ready = (async () => {
    await store.migrate();
    if (!closed) runner.start();
  })();
  // Callers see the error through `ready` and every other function; an
  // unawaited `ready` must not crash the host.
  ready.catch(() => undefined);

  async function identity(ctx: RequestContext | undefined) {
    if (ctx === undefined) return {};
    const forwarded = header(ctx.headers, 'x-forwarded-for');
    if (
      forwarded !== undefined &&
      cfg.trustProxy === false &&
      !warnedForwarded
    ) {
      warnedForwarded = true;
      try {
        cfg.onWarning({
          code: 'forwarded_for_ignored',
          message:
            'Zählwerk: an X-Forwarded-For header arrived but trustProxy is off; every client behind the proxy counts as the proxy. Set trustProxy to the number of proxy hops or their addresses.',
        });
      } catch {
        // A failing warning hook must not stop ingestion.
      }
    }
    const userId =
      cfg.identify !== undefined && profile.visitor.identity.includes('user_id')
        ? ((await cfg.identify(ctx.request)) ?? undefined)
        : undefined;
    return {
      ip: clientIp(forwarded, ctx.remoteAddress, cfg.trustProxy),
      userAgent: header(ctx.headers, 'user-agent'),
      userId,
    };
  }

  // The last closed day seen in the marker. Day close only moves it
  // forward, so a day at or before it is closed for good and needs no query;
  // a day after it may have been closed by another process, so it is read.
  let closedThrough = '';

  /** True when day close has run for the day of `at` (spec "Closed days"). */
  async function isDayClosed(at: number): Promise<boolean> {
    const day = utcDay(at);
    if (closedThrough >= day) return true;
    const marker = (await store.jobs.getMeta(META_DAY_CLOSE_LAST)) ?? '';
    if (marker > closedThrough) closedThrough = marker;
    return marker >= day;
  }

  /** Ingests, or reports that the event's day is closed. */
  async function ingestOpen(
    input: ViewInput | TrackInput,
  ): Promise<EventRow | null | 'day_closed'> {
    let row: EventRow | null;
    try {
      row = await ingest(input, ingestCtx);
    } catch (error) {
      // An event with a visitor hash meets the salt rule.
      if (error instanceof DayClosedError) return 'day_closed';
      throw error;
    }
    // An event without a visitor needs no salt, so the marker decides.
    if (row !== null && row.visitor === null && (await isDayClosed(input.at)))
      return 'day_closed';
    return row;
  }

  async function insert(row: EventRow | null): Promise<boolean> {
    if (row === null) return false;
    await store.insertEvent(row);
    return true;
  }

  async function begin(): Promise<void> {
    if (closed) throw new Error('zaehlwerk: closed');
    await ready;
    runner.nudge();
  }

  /** The view rules after the method and status checks (spec order). */
  async function view(
    template: string | null,
    ctx: RequestContext,
    extra: Pick<ViewInput, 'method' | 'status' | 'referrer'>,
    at: number,
  ): Promise<RecordResult> {
    if (template === null || template === '')
      return { recorded: false, reason: 'no_route' };
    const route = recordedRoute(template);
    if (route === null) return { recorded: false, reason: 'catch_all' };
    if (isExcluded(route, cfg.exclude))
      return { recorded: false, reason: 'excluded' };
    if (isBot(header(ctx.headers, 'user-agent')))
      return { recorded: false, reason: 'bot' };
    const input: ViewInput = {
      kind: 'view',
      route,
      ...extra,
      at,
      ...(await identity(ctx)),
    };
    const row = await ingestOpen(input);
    if (row === 'day_closed') return { recorded: false, reason: 'day_closed' };
    return (await insert(row))
      ? { recorded: true }
      : { recorded: false, reason: 'no_route' };
  }

  const rejectedKey = `collector_rejected/${app}`;
  const rateLimitKey =
    cfg.collector === false ? undefined : cfg.collector.rateLimitKey;
  const collect =
    cfg.collector === false
      ? undefined
      : createCollector<HandlerContext>({
          config: cfg.collector,
          // The page's own Referer header is the raw URL of the page: only
          // the beacon's `referrer` field (the external referrer) is used.
          record: (beacon, request, ctx) =>
            view(
              beacon.route,
              {
                headers: request.headers,
                remoteAddress: ctx.remoteAddress,
                request: ctx.request ?? request,
              },
              { method: 'GET', status: 200, referrer: beacon.referrer },
              now(),
            ),
          reject: () => store.jobs.bumpMeta(rejectedKey, 1, now()),
          client: (request, ctx) =>
            clientIp(
              header(request.headers, 'x-forwarded-for'),
              ctx.remoteAddress,
              cfg.trustProxy,
            ) ?? '',
          hostKey:
            rateLimitKey &&
            ((request, ctx) => rateLimitKey(ctx.request ?? request, ctx)),
          trustProxy: cfg.trustProxy !== false,
          fail: (error) => {
            try {
              cfg.onWarning({
                code: 'record_failed',
                message: `Zählwerk: a beacon could not be recorded: ${error instanceof Error ? error.message : String(error)}`,
                error,
              });
            } catch {
              // A failing warning hook must not break the collector.
            }
          },
          now,
        });

  const handler = createHandler({
    cfg,
    query,
    store,
    status: () => runner.status(),
    begin,
    isClosed: () => closed,
    collect,
    now,
    rejected: async () =>
      Number((await store.jobs.getMeta(rejectedKey)) ?? '0') || 0,
  });

  return {
    ready,
    basePath: cfg.basePath,
    warn(warning) {
      try {
        cfg.onWarning(warning);
      } catch {
        // A failing warning hook must not break the host.
      }
    },
    async record(input) {
      await begin();
      if (!isView(input, cfg.views))
        return { recorded: false, reason: 'not_a_view' };
      return view(
        input.route,
        input,
        {
          method: input.method,
          status: input.status,
          referrer: header(input.headers, 'referer'),
        },
        input.at ?? now(),
      );
    },
    async track(name, props, opts) {
      await begin();
      const event: TrackInput = {
        kind: 'event',
        name,
        props,
        at: now(),
        // No person is behind a declared name: the request is not read.
        ...(withoutPerson.has(name)
          ? {}
          : await identity(opts?.request ?? current.getStore())),
      };
      const row = await ingestOpen(event);
      if (row !== 'day_closed') await insert(row);
    },
    withRequest(request, fn) {
      return current.run(request, fn);
    },
    async ask(actor, question) {
      await begin();
      return query.ask(actor, question);
    },
    async runJobs(at) {
      if (closed) throw new Error('zaehlwerk: closed');
      await ready;
      return runner.runJobs(at ?? now());
    },
    handler,
    async close() {
      closed = true;
      await ready.catch(() => undefined);
      await runner.close();
    },
  };
}
