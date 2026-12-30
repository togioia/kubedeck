/**
 * Local web dashboard for KubeDeck.
 *
 * Serves one page with the Kubernetes logo and live metrics from the current
 * kubeconfig: CPU %, RAM %, Storage % and nodes Ready/total. Listens on
 * 127.0.0.1 only; nothing is exposed on the network or in the cluster.
 */
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { getDashboardMetrics, type DashboardMetrics } from '../core/metrics.js';

declare const __dirname: string;

const HOST = '127.0.0.1';
const BASE_PORT = parsePort(process.env.KUBEDECK_DASHBOARD_PORT, 8787);
const CACHE_TTL_MS = 4_000;
const here = typeof __dirname === 'string' ? __dirname : process.cwd();
const PAGE_PATH = process.env.KUBEDECK_DASHBOARD_HTML || path.join(here, 'dashboard.html');
const LOGO_PATH = path.join(here, 'kubernetes.svg');

const prometheusOptions = {
  namespace: process.env.KUBEDECK_PROM_NAMESPACE?.trim() || undefined,
  service: process.env.KUBEDECK_PROM_SERVICE?.trim() || undefined,
  port: process.env.KUBEDECK_PROM_PORT ? Number.parseInt(process.env.KUBEDECK_PROM_PORT, 10) : undefined,
};

function parsePort(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 && parsed < 65536 ? parsed : fallback;
}

interface CacheEntry {
  at: number;
  promise: Promise<DashboardMetrics>;
  last?: DashboardMetrics;
}

let cache: CacheEntry | undefined;

function getMetrics(force = false): Promise<DashboardMetrics> {
  if (!force && cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.promise;
  const promise = getDashboardMetrics(
    { kubeconfig: process.env.KUBEDECK_KUBECONFIG?.trim() || undefined },
    prometheusOptions,
  ).then((value) => {
    if (cache && cache.promise === promise) cache.last = value;
    return value;
  });
  cache = { at: Date.now(), promise, last: cache?.last };
  return promise;
}

function securityHeaders(contentType: string): Record<string, string> {
  return {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...securityHeaders('application/json; charset=utf-8'),
    'Content-Length': String(Buffer.byteLength(body)),
  });
  res.end(body);
}

async function main(): Promise<void> {
  const [page, logo] = await Promise.all([readFile(PAGE_PATH), readFile(LOGO_PATH)]);
  const server = http.createServer((req, res) => {
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', ...securityHeaders('text/plain; charset=utf-8') });
      res.end('Method Not Allowed');
      return;
    }
    const url = new URL(req.url ?? '/', `http://${HOST}`);
    const send = (status: number, headers: Record<string, string>, body: Buffer | string) => {
      res.writeHead(status, { ...headers, 'Content-Length': String(Buffer.byteLength(body)) });
      res.end(method === 'HEAD' ? undefined : body);
    };

    if (url.pathname === '/' || url.pathname === '/index.html') {
      send(200, securityHeaders('text/html; charset=utf-8'), page);
      return;
    }
    if (url.pathname === '/kubernetes.svg') {
      send(200, securityHeaders('image/svg+xml'), logo);
      return;
    }
    if (url.pathname === '/healthz') {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (url.pathname === '/api/metrics') {
      void getMetrics(url.searchParams.has('refresh'))
        .then((metrics) => sendJson(res, 200, metrics))
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          sendJson(res, 500, {
            ok: false,
            timestamp: new Date().toISOString(),
            refreshSeconds: 15,
            cluster: null,
            metrics: { cpuPercent: null, ramPercent: null, diskPercent: null, podsRunning: null, nodes: { ready: 0, total: 0 } },
            source: { prometheus: '', kubeconfig: '' },
            errors: [message],
          });
        });
      return;
    }
    send(404, securityHeaders('text/plain; charset=utf-8'), 'Not Found');
  });

  const port = await listenOnFreePort(server, BASE_PORT);
  console.log(`[kubedeck-dashboard] http://${HOST}:${port}`);
  if (port !== BASE_PORT) {
    console.log(`[kubedeck-dashboard] port ${BASE_PORT} was busy, using ${port}`);
  }

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function listenOnFreePort(server: http.Server, start: number): Promise<number> {
  for (let port = start; port < start + 25 && port < 65536; port += 1) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: NodeJS.ErrnoException) => {
          server.off('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, HOST);
      });
      return port;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    }
  }
  throw new Error(`Nessuna porta libera tra ${start} e ${start + 24}`);
}

main().catch((error: unknown) => {
  console.error(`[kubedeck-dashboard] avvio fallito: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
