// A minimal node:http server for adapters whose framework hook takes a web
// `Request` (SvelteKit, Astro): it does what the framework's own Node
// adapter does, so the Z11 scenarios can send real requests to the hook.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export type WebHandler = (
  request: Request,
  remoteAddress: string | undefined,
) => Promise<Response>;

/** Serves `handler` on a free port; `close()` ends it and its connections. */
export async function serveWeb(
  handler: WebHandler,
): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req as AsyncIterable<Buffer>)
        chunks.push(chunk);
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers))
        for (const v of Array.isArray(value) ? value : [value ?? ''])
          headers.append(name, v);
      const method = req.method ?? 'GET';
      const request = new Request(
        `http://${req.headers.host ?? 'x'}${req.url ?? '/'}`,
        {
          method,
          headers,
          body:
            method === 'GET' || method === 'HEAD'
              ? null
              : new Uint8Array(Buffer.concat(chunks)),
        },
      );
      const response = await handler(request, req.socket.remoteAddress);
      res.writeHead(
        response.status,
        Object.fromEntries(response.headers.entries()),
      );
      res.end(
        method === 'HEAD'
          ? undefined
          : Buffer.from(await response.arrayBuffer()),
      );
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}
