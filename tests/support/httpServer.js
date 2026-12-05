import { createServer } from 'node:http';

/**
 * @typedef {{status?:number, body?:unknown, headers?:Record<string,string>, destroy?:boolean, noDate?:boolean}} Scripted
 * @typedef {{method:string, path:string, query:Record<string,string>, headers:Record<string,string|string[]|undefined>, body:any}} Recorded
 */

export async function startHttpServer() {
  /** @type {Map<string, Scripted[]>} */
  const scripts = new Map();
  /** @type {Recorded[]} */
  const requests = [];

  const server = createServer((req, res) => {
    const chunks = /** @type {Buffer[]} */ ([]);
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const raw = Buffer.concat(chunks).toString();
      requests.push({
        method: req.method ?? '',
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers: req.headers,
        body: raw ? JSON.parse(raw) : undefined,
      });
      const queue = scripts.get(`${req.method} ${url.pathname}`);
      const next = queue && (queue.length > 1 ? queue.shift() : queue[0]);
      if (next?.destroy) {
        req.socket.destroy();
        return;
      }
      if (next?.noDate) res.sendDate = false;
      res.writeHead(next?.status ?? 404, { 'content-type': 'application/json', ...next?.headers });
      res.end(next?.body === undefined ? '' : JSON.stringify(next.body));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    /** Responses are served in order; the last one repeats. */
    script(/** @type {string} */ key, /** @type {Scripted[]} */ ...responses) {
      scripts.set(key, responses);
    },
    reset() {
      scripts.clear();
      requests.length = 0;
    },
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve(undefined));
    }),
  };
}
