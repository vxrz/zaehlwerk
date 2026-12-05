import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { requestUrl, sendResponse } from './node-http.js';

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

const fakeReq = (url: string | undefined, host?: string) =>
  ({
    url,
    headers: host === undefined ? {} : { host },
    socket: {},
  }) as unknown as IncomingMessage;

describe('requestUrl', () => {
  it('takes the path from req.url and the origin from a valid Host', () => {
    expect(requestUrl(fakeReq('/zw/a?b=1', 'app.test:8080'))?.href).toBe(
      'http://app.test:8080/zw/a?b=1',
    );
    expect(requestUrl(fakeReq('/x', '[::1]:3000'))?.host).toBe('[::1]:3000');
  });

  it('ignores a Host header that carries more than a host', () => {
    for (const host of ['x/zw/api?', 'a/x', 'u@h', 'h#f', 'a b', '']) {
      const url = requestUrl(fakeReq('/p', host));
      expect(url?.host).toBe('localhost');
      expect(url?.pathname).toBe('/p');
    }
  });

  it('keeps a double-slash path as a path', () => {
    expect(requestUrl(fakeReq('//evil/zw', 'app.test'))?.pathname).toBe(
      '//evil/zw',
    );
  });

  it('refuses absolute-form and asterisk-form targets', () => {
    expect(requestUrl(fakeReq('http://other/zw', 'app.test'))).toBeNull();
    expect(requestUrl(fakeReq('*', 'app.test'))).toBeNull();
  });
});

describe('sendResponse', () => {
  it('keeps several Set-Cookie headers apart', async () => {
    const server = createServer((_req, res) => {
      const headers = new Headers({ 'content-type': 'text/plain' });
      headers.append('set-cookie', 'a=1; Path=/');
      headers.append('set-cookie', 'b=2; Path=/');
      void sendResponse(res, new Response('ok', { headers }));
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = String((server.address() as AddressInfo).port);
    const res = await fetch(`http://127.0.0.1:${port}/`);
    expect(res.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/']);
    expect(await res.text()).toBe('ok');
  });
});

describe('zaehlwerk/web load graph', () => {
  // zaehlwerk/web runs on Workers, Deno and Bun: its modules may import
  // node: built-ins as types only.
  it('has no runtime node: import', () => {
    for (const file of ['../web/index.ts', './shared.ts']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      const runtime = source
        .split('\n')
        .filter((l) => /^import\s(?!type\s)/.test(l));
      expect(runtime.join('\n')).not.toMatch(/['"]node:/);
      // Every runtime import stays inside the web-safe set.
      for (const line of runtime)
        expect(line).toMatch(/from '\.\.?\/(internal\/)?shared\.js'/);
    }
  });
});

describe('zaehlwerk/hono load graph', () => {
  it('imports no node: module at runtime, only hono/route and shared', () => {
    const source = readFileSync(
      new URL('../hono/index.ts', import.meta.url),
      'utf8',
    );
    const runtime = source
      .split('\n')
      .filter((l) => /^import\s(?!type\s)/.test(l));
    expect(runtime.join('\n')).not.toMatch(/['"]node:/);
    for (const line of runtime)
      expect(line).toMatch(/from '(hono\/route|\.\.\/internal\/shared\.js)'/);
  });
});
