import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { servedPage } from './page.ts';
import type { SwarmTrace } from './trace.ts';

export interface Serving {
  url: string;
  /** Shows a newer trace in every open page. */
  update(trace: SwarmTrace): void;
  /** Tells every open page what is wrong, or that it is right again when empty. */
  problem(text: string): void;
  close(): void;
}

/** Serves one trace to this computer only. Traces hold private work, so other machines and other websites get nothing. */
export async function serve(trace: SwarmTrace, { port = 4747, live = false } = {}): Promise<Serving> {
  const page = servedPage(), pages = new Set<ServerResponse>();
  let body = JSON.stringify(trace), wrong = '';
  const say = (to: ServerResponse, event: string, data = '') => to.write(`event: ${event}\n${data.split('\n').map(l => `data: ${l}\n`).join('')}\n`);

  const server = createServer((request, response) => {
    // Another website can point its own name at this address, so the name has to match too.
    const host = request.headers.host?.replace(/:\d+$/, '');
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    const send = (status: number, type: string, text: string) => response.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(text);
    if (host !== 'localhost' && host !== '127.0.0.1') return send(403, 'text/plain', 'Open this page at http://localhost');
    if (path === '/') return send(200, 'text/html', page);
    if (path === '/trace.json') return send(200, 'application/json', body);
    if (path !== '/events') return send(404, 'text/plain', 'Not found');
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    response.write(': ready\n\n');
    if (live) say(response, 'live');
    if (wrong) say(response, 'problem', wrong);
    pages.add(response);
    request.on('close', () => pages.delete(response));
  });

  await new Promise<void>((done, fail) => {
    const listen = (at: number) => server.listen(at, '127.0.0.1', done);
    server.once('error', (e: NodeJS.ErrnoException) => (e.code === 'EADDRINUSE' ? listen(0) : fail(e)));
    listen(port);
  });
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    update(next) {
      body = JSON.stringify(next);
      for (const p of pages) say(p, 'trace');
    },
    problem(text) {
      wrong = text;
      for (const p of pages) say(p, 'problem', text);
    },
    close() {
      for (const p of pages) p.end();
      server.close();
    },
  };
}
