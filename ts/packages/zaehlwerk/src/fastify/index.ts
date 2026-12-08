// The Fastify adapter (spec "SDK integration", decision 0005): it maps the
// framework's request to the core and holds no behaviour of its own. Fastify
// is an optional peer dependency (decision 0002): only types are imported,
// so importing "zaehlwerk" or this file without Fastify installed works.
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  HookHandlerDoneFunction,
} from 'fastify';
import { COLLECT_MAX_BODY_LIMIT } from '../core/collect.js';
import type { Zaehlwerk } from '../core/index.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** The Zählwerk core the plugin was registered with. */
    zw: Zaehlwerk;
  }
}

export interface ZaehlwerkPluginOptions {
  /** The core from `createZaehlwerk()`. The host closes it. */
  zw: Zaehlwerk;
}

/**
 * Largest body the mounted routes accept: the largest `collector.bodyLimit`
 * allowed, so the collector's own limit (default 1 kB) always decides.
 */
const BODY_LIMIT = COLLECT_MAX_BODY_LIMIT;
const MOUNT = 'zaehlwerk';

/**
 * Converts Fastify's route syntax to the spec's template: `:name` stays,
 * a regex constraint (`:id(^\\d+)`) and an optional marker (`:id?`) go.
 * A `*` stays; the core decides what a catch-all is worth.
 */
export function routeTemplate(url: string | undefined): string | null {
  if (url === undefined || url === '') return null;
  let out = '';
  for (let i = 0; i < url.length; i += 1) {
    const c = url.charAt(i);
    if (c === ':' && url.charAt(i + 1) === ':') {
      out += '::'; // an escaped literal colon
      i += 1;
      continue;
    }
    out += c;
    if (c !== ':') continue;
    let j = i + 1;
    while (j < url.length && /[A-Za-z0-9_$]/.test(url.charAt(j))) j += 1;
    out += url.slice(i + 1, j);
    i = j - 1;
    if (url.charAt(j) === '(') {
      let depth = 0;
      let k = j;
      for (; k < url.length; k += 1) {
        const d = url.charAt(k);
        if (d === '\\') k += 1;
        else if (d === '(') depth += 1;
        else if (d === ')' && --depth === 0) break;
      }
      i = k;
    }
    if (url.charAt(i + 1) === '?') i += 1;
  }
  return out;
}

function webRequest(req: FastifyRequest): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || name.startsWith(':')) continue;
    for (const v of Array.isArray(value) ? value : [value])
      headers.append(name, v);
  }
  const host = req.host === '' ? 'localhost' : req.host;
  const body = req.body;
  return new Request(`${req.protocol}://${host}${req.url}`, {
    method: req.method,
    headers,
    body:
      body instanceof Uint8Array &&
      req.method !== 'GET' &&
      req.method !== 'HEAD'
        ? Buffer.from(body)
        : null,
  });
}

async function send(reply: FastifyReply, res: Response): Promise<void> {
  void reply.status(res.status);
  for (const [name, value] of res.headers) {
    if (name === 'content-length' || name === 'set-cookie') continue;
    void reply.header(name, value);
  }
  const cookies = res.headers.getSetCookie();
  if (cookies.length > 0) void reply.header('set-cookie', cookies);
  const bytes = Buffer.from(await res.arrayBuffer());
  await reply.send(bytes.length === 0 ? undefined : bytes);
}

function isMount(req: FastifyRequest): boolean {
  const config = req.routeOptions.config as unknown as
    Record<string, unknown> | undefined;
  return config?.[MOUNT] === true;
}

async function plugin(
  app: FastifyInstance,
  opts: ZaehlwerkPluginOptions,
): Promise<void> {
  const { zw } = opts;
  if (typeof (zw as Partial<Zaehlwerk> | undefined)?.record !== 'function')
    throw new TypeError('zaehlwerk/fastify: the option zw is required');

  app.decorate('zw', zw);

  // Per request: the visitor for `track()` inside handlers.
  app.addHook('onRequest', (req, _reply, done: HookHandlerDoneFunction) => {
    zw.withRequest(
      {
        headers: req.headers,
        remoteAddress: req.socket.remoteAddress,
        request: req,
      },
      done,
    );
  });

  // After the response: record it. Never awaited, never throws into Fastify.
  app.addHook('onResponse', (req, reply, done: HookHandlerDoneFunction) => {
    done();
    if (isMount(req)) return;
    try {
      const contentType = reply.getHeader('content-type');
      void zw
        .record({
          method: req.method,
          url: req.url,
          route: routeTemplate(req.routeOptions.url),
          status: reply.statusCode,
          contentType: typeof contentType === 'string' ? contentType : null,
          headers: req.headers,
          remoteAddress: req.socket.remoteAddress,
          request: req,
        })
        .catch(failed);
    } catch (error) {
      failed(error);
    }
  });

  function failed(error: unknown): void {
    zw.warn({
      code: 'record_failed',
      message: `Zählwerk: a view could not be recorded: ${error instanceof Error ? error.message : String(error)}`,
      error,
    });
  }

  // The core's handler (API, collector) under basePath. Its own scope, so
  // the raw-body parsers do not touch the host's routes.
  const base = zw.basePath === '/' ? '' : zw.basePath;
  await app.register((mount) => {
    mount.addContentTypeParser(
      '*',
      { parseAs: 'buffer', bodyLimit: BODY_LIMIT },
      (_req, body, done) => {
        done(null, body);
      },
    );
    for (const type of ['application/json', 'text/plain'])
      mount.addContentTypeParser(
        type,
        { parseAs: 'buffer', bodyLimit: BODY_LIMIT },
        (_req, body, done) => {
          done(null, body);
        },
      );
    const handle = async (req: FastifyRequest, reply: FastifyReply) => {
      let request: Request;
      try {
        request = webRequest(req);
      } catch {
        // A Host header or URL a web Request cannot hold.
        return reply
          .status(400)
          .header('cache-control', 'no-store')
          .send({ error: 'bad_request' });
      }
      const res = await zw.handler(request, {
        request: req,
        remoteAddress: req.socket.remoteAddress,
      });
      await send(reply, res);
      return reply;
    };
    for (const url of base === '' ? ['/', '/*'] : [base, `${base}/*`])
      mount.route({
        method: ['GET', 'POST', 'OPTIONS', 'PUT', 'PATCH', 'DELETE'],
        url,
        bodyLimit: BODY_LIMIT,
        config: { [MOUNT]: true },
        handler: handle,
      });
  });
}

// Like fastify-plugin, without the dependency: the plugin's hooks and the
// `zw` decorator apply to the whole app, not only to a child scope.
Object.assign(plugin, {
  [Symbol.for('skip-override')]: true,
  [Symbol.for('fastify.display-name')]: 'zaehlwerk',
});

/** `await app.register(zaehlwerk, { zw })` */
export const zaehlwerk: (
  app: FastifyInstance,
  opts: ZaehlwerkPluginOptions,
) => Promise<void> = plugin;
