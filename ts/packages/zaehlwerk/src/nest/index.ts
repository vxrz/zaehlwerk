// The NestJS adapter (spec "SDK integration", decision 0005): Nest runs on
// Express or Fastify, so this mounts the adapter of the platform in use and
// holds no behaviour of its own. Nest is an optional peer dependency
// (decision 0002): only types are imported.
import type { INestApplication } from '@nestjs/common';
import type { FastifyInstance } from 'fastify';
import type { Zaehlwerk } from '../core/index.js';
import { zaehlwerkExpress } from '../express/index.js';
import { zaehlwerk as zaehlwerkFastify } from '../fastify/index.js';

/**
 * `await zaehlwerkNest(app, zw)`: mounts Zählwerk on a Nest application
 * (API, collector and dashboard under `basePath`; every other request is
 * recorded with the route Nest matched, `setGlobalPrefix` included). Call
 * it once, after `NestFactory.create` and before `app.listen()` or
 * `app.init()`, so it runs before Nest's body parsers and before the routes.
 * It supports `@nestjs/platform-express` and `@nestjs/platform-fastify`.
 */
export async function zaehlwerkNest(
  app: INestApplication,
  zw: Zaehlwerk,
): Promise<void> {
  if (typeof (zw as Partial<Zaehlwerk> | undefined)?.record !== 'function')
    throw new TypeError('zaehlwerk/nest: a Zählwerk core is required');
  const http = app.getHttpAdapter();
  const type = http.getType();
  if (type === 'express') {
    app.use(zaehlwerkExpress(zw));
  } else if (type === 'fastify') {
    await (http.getInstance() as FastifyInstance).register(zaehlwerkFastify, {
      zw,
    });
  } else {
    throw new TypeError(
      `zaehlwerk/nest: unsupported HTTP platform "${type}" (express or fastify)`,
    );
  }
}
