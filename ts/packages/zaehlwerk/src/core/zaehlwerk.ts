import { AsyncLocalStorage } from 'node:async_hooks';
import { toExecutor } from '../db/index.js';
import type { AsyncExecutor, SyncExecutor } from '../db/types.js';
import { ingest } from '../ingest/index.js';
import type { EventRow, TrackInput, ViewInput } from '../ingest/index.js';
import { createJobRunner } from '../jobs/index.js';
import type { RunReport } from '../jobs/index.js';
import { createQuery } from '../query/index.js';
import type { Answer, Question, Refusal } from '../query/types.js';
import { postgresStore, sqliteStore } from '../store/index.js';
import type { Store } from '../store/index.js';
import { ZaehlwerkConfigError, resolveConfig } from './config.js';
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
      reason: 'not_a_view' | 'no_route' | 'catch_all' | 'excluded' | 'bot';
    };

export interface TrackOptions {
  /** The request behind the event; default the one of `withRequest`. */
  request?: RequestContext;
}

export interface Zaehlwerk {
  /** Resolves once migrations ran and the job runner started. */
  readonly ready: Promise<void>;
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

function openStore(cfg: ResolvedConfig): Store {
  const db = cfg.database as Record<string, unknown>;
  const sync =
    'sync' in db ||
    (typeof db.prepare === 'function' && typeof db.exec === 'function');
  const opts = { prefix: cfg.tablePrefix };
  try {
    return sync
      ? sqliteStore(toExecutor(db as unknown as { sync: SyncExecutor }), opts)
      : postgresStore(
          toExecutor(db as unknown as { async: AsyncExecutor }),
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
  const store = openStore(cfg);
  const runner = createJobRunner({
    store,
    profile,
    props: cfg.props,
    retention: cfg.retention,
    jobs: cfg.jobs,
    onWarning: cfg.onWarning,
  });
  const query = createQuery({
    profileId: cfg.profileId,
    profile,
    app,
    store,
    k: cfg.k,
    props: cfg.props,
    country: cfg.country !== undefined,
    accessLog: cfg.accessLog,
    onAccess: cfg.onAccess,
  });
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

  const handler = createHandler({
    cfg,
    query,
    store,
    status: () => runner.status(),
    begin,
    isClosed: () => closed,
  });

  return {
    ready,
    async record(input) {
      await begin();
      if (!isView(input, cfg.views))
        return { recorded: false, reason: 'not_a_view' };
      if (input.route === null || input.route === '')
        return { recorded: false, reason: 'no_route' };
      const route = recordedRoute(input.route);
      if (route === null) return { recorded: false, reason: 'catch_all' };
      if (isExcluded(route, cfg.exclude))
        return { recorded: false, reason: 'excluded' };
      if (isBot(header(input.headers, 'user-agent')))
        return { recorded: false, reason: 'bot' };
      const view: ViewInput = {
        kind: 'view',
        route,
        method: input.method,
        status: input.status,
        referrer: header(input.headers, 'referer'),
        at: input.at ?? Date.now(),
        ...(await identity(input)),
      };
      return (await insert(await ingest(view, ingestCtx)))
        ? { recorded: true }
        : { recorded: false, reason: 'no_route' };
    },
    async track(name, props, opts) {
      await begin();
      const event: TrackInput = {
        kind: 'event',
        name,
        props,
        at: Date.now(),
        ...(await identity(opts?.request ?? current.getStore())),
      };
      await insert(await ingest(event, ingestCtx));
    },
    withRequest(request, fn) {
      return current.run(request, fn);
    },
    async ask(actor, question) {
      await begin();
      return query.ask(actor, question);
    },
    async runJobs(now) {
      if (closed) throw new Error('zaehlwerk: closed');
      await ready;
      return runner.runJobs(now);
    },
    handler,
    async close() {
      closed = true;
      await ready.catch(() => undefined);
      await runner.close();
    },
  };
}
