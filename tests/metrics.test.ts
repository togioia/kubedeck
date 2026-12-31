import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PROMETHEUS,
  PROMETHEUS_QUERIES,
  getDashboardMetrics,
  mergeDashboardMetrics,
  parsePrometheusNumber,
  parsePrometheusScalar,
  queryPrometheus,
} from '../src/core/metrics.js';
import { KubeClient } from '../src/core/client.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface Recorded {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: http.IncomingHttpHeaders;
}

function kubeconfigJson(server: string): string {
  return JSON.stringify({
    apiVersion: 'v1',
    kind: 'Config',
    'current-context': 'prod',
    clusters: [{ name: 'prod-cluster', cluster: { server } }],
    contexts: [{ name: 'prod', context: { cluster: 'prod-cluster', user: 'u' } }],
    users: [{ name: 'u', user: { token: 'metrics-token' } }],
  });
}

type PromHandler = (metric: 'cpu' | 'ram' | 'disk' | 'pods', all: URLSearchParams) => { status?: number; body: unknown } | undefined;

async function withServer(
  promHandler: PromHandler,
  fn: (ctx: { target: { kubeconfig: string }; requests: Recorded[] }) => Promise<void>,
): Promise<void> {
  const requests: Recorded[] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const record: Recorded = { method: req.method ?? 'GET', path: url.pathname, query: url.searchParams, headers: req.headers };
    requests.push(record);
    let status = 200;
    let body: unknown;
    if (url.pathname === '/version') body = { gitVersion: 'v1.30.0+k3s1' };
    else if (url.pathname === '/api/v1/nodes') {
      body = {
        items: [
          { status: { conditions: [{ type: 'Ready', status: 'True' }] } },
          { status: { conditions: [{ type: 'Ready', status: 'True' }] } },
          { status: { conditions: [{ type: 'Ready', status: 'True' }] } },
          { status: { conditions: [{ type: 'Ready', status: 'False' }] } },
        ],
      };
    } else if (url.pathname.includes('/services/') && url.pathname.endsWith('/proxy/api/v1/query')) {
      const query = url.searchParams.get('query') ?? '';
      const metric =
        query === PROMETHEUS_QUERIES.cpu
          ? 'cpu'
          : query === PROMETHEUS_QUERIES.ram
            ? 'ram'
            : query === PROMETHEUS_QUERIES.disk
              ? 'disk'
              : query === PROMETHEUS_QUERIES.pods
                ? 'pods'
                : undefined;
      if (!metric) {
        status = 400;
        body = { status: 'error', error: 'unknown query' };
      } else {
        const custom = promHandler(metric, url.searchParams);
        if (custom) {
          status = custom.status ?? 200;
          body = custom.body;
        } else {
          const values: Record<string, string> = { cpu: '12.345', ram: '39.8', disk: '70.73', pods: '42' };
          body = { status: 'success', data: { resultType: 'vector', result: [{ metric: {}, value: [1700000000, values[metric]] }] } };
        }
      }
    } else {
      status = 404;
      body = { message: 'not found' };
    }
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kubedeck-metrics-'));
  const kubeconfig = path.join(dir, 'config');
  await writeFile(kubeconfig, kubeconfigJson(`http://127.0.0.1:${address.port}`), 'utf8');
  try {
    await fn({ target: { kubeconfig }, requests });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
}

test('parsePrometheusScalar parses, rounds and clamps percentages', () => {
  assert.equal(parsePrometheusScalar({ status: 'success', data: { result: [{ value: [0, '12.345'] }] } }), 12.35);
  assert.equal(parsePrometheusScalar({ status: 'success', data: { result: [{ value: [0, '104.2'] }] } }), 100);
  assert.equal(parsePrometheusScalar({ status: 'success', data: { result: [{ value: [0, '-5'] }] } }), 0);
  assert.throws(() => parsePrometheusScalar({ status: 'error', error: 'boom' }), /boom/);
  assert.throws(() => parsePrometheusScalar({ status: 'success', data: { result: [] } }), /nessun dato/);
  assert.throws(() => parsePrometheusScalar({ status: 'success', data: { result: [{ value: [0, 'NaN'] }] } }), /non numerico/);
  // Counters are not clamped to 100 like percentages.
  assert.equal(parsePrometheusNumber({ status: 'success', data: { result: [{ value: [0, '42'] }] } }), 42);
});

test('getDashboardMetrics: collects CPU, RAM, disk and nodes via the Kubernetes API service proxy', async () => {
  await withServer(
    () => undefined,
    async ({ target, requests }) => {
      const data = await getDashboardMetrics(target);
      assert.equal(data.ok, true);
      assert.deepEqual(data.errors, []);
      assert.equal(data.cluster?.context, 'prod');
      assert.equal(data.cluster?.version, 'v1.30.0+k3s1');
      assert.equal(data.cluster?.distribution, 'k3s');
      assert.equal(data.metrics.cpuPercent, 12.35);
      assert.equal(data.metrics.ramPercent, 39.8);
      assert.equal(data.metrics.diskPercent, 70.73);
      assert.equal(data.metrics.podsRunning, 42);
      assert.deepEqual(data.metrics.nodes, { ready: 3, total: 4 });
      assert.equal(data.source.prometheus, `${DEFAULT_PROMETHEUS.namespace}/${DEFAULT_PROMETHEUS.service}:${DEFAULT_PROMETHEUS.port}`);
      assert.ok(data.refreshSeconds > 0);

      const promRequests = requests.filter((r) => r.path.endsWith('/proxy/api/v1/query'));
      assert.equal(promRequests.length, 4);
      for (const request of promRequests) {
        assert.equal(
          request.path,
          '/api/v1/namespaces/monitoring/services/monitoring-kube-prometheus-prometheus:9090/proxy/api/v1/query',
        );
        assert.equal(request.headers.authorization, 'Bearer metrics-token');
      }
      const queries = promRequests.map((r) => r.query.get('query'));
      assert.ok(queries.includes(PROMETHEUS_QUERIES.cpu));
      assert.ok(queries.includes(PROMETHEUS_QUERIES.ram));
      assert.ok(queries.includes(PROMETHEUS_QUERIES.disk));
      assert.ok(queries.includes(PROMETHEUS_QUERIES.pods));
    },
  );
});

test('getDashboardMetrics: custom Prometheus location is used in the proxy path', async () => {
  await withServer(
    () => undefined,
    async ({ target, requests }) => {
      const data = await getDashboardMetrics(target, { namespace: 'obs', service: 'prom', port: 9091 });
      assert.equal(data.source.prometheus, 'obs/prom:9091');
      assert.ok(requests.some((r) => r.path === '/api/v1/namespaces/obs/services/prom:9091/proxy/api/v1/query'));
      assert.equal(data.ok, true);
    },
  );
});

test('getDashboardMetrics: partial Prometheus failure reports errors but keeps other metrics', async () => {
  await withServer(
    (metric) => {
      if (metric === 'ram') {
        return { status: 503, body: { status: 'error', error: 'prometheus unavailable' } };
      }
      return undefined;
    },
    async ({ target }) => {
      const data = await getDashboardMetrics(target);
      assert.equal(data.ok, false);
      assert.equal(data.metrics.cpuPercent, 12.35);
      assert.equal(data.metrics.ramPercent, null);
      assert.equal(data.metrics.diskPercent, 70.73);
      assert.deepEqual(data.metrics.nodes, { ready: 3, total: 4 });
      assert.ok(data.errors.some((e) => /RAM/.test(e)));
      assert.ok(data.cluster?.version);
    },
  );
});

test('getDashboardMetrics: missing kubeconfig returns an offline result instead of throwing', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kubedeck-metrics-'));
  try {
    const data = await getDashboardMetrics({ kubeconfig: path.join(dir, 'missing.yaml') });
    assert.equal(data.ok, false);
    assert.equal(data.cluster, null);
    assert.equal(data.metrics.cpuPercent, null);
    assert.match(data.errors.join(' '), /non trovato/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('queryPrometheus rejects empty results', async () => {
  await withServer(
    (metric) => {
      if (metric === 'cpu') return { body: { status: 'success', data: { resultType: 'vector', result: [] } } };
      return undefined;
    },
    async ({ target }) => {
      const client = await KubeClient.load(target);
      await assert.rejects(() => queryPrometheus(client, PROMETHEUS_QUERIES.cpu), /nessun dato/);
    },
  );
});


test('mergeDashboardMetrics keeps last good values and marks only missing metrics stale', () => {
  const previous = {
    ok: true,
    timestamp: '2026-01-01T10:00:00.000Z',
    refreshSeconds: 2,
    cluster: { context: 'demo', clusterName: 'demo', server: 'https://k8s.example.test:6443', version: 'v1.30.0+k3s1', distribution: 'k3s' as const },
    metrics: { cpuPercent: 34.2, ramPercent: 57.6, diskPercent: 41.7, podsRunning: 27, nodes: { ready: 3, total: 3 } },
    source: { prometheus: 'monitoring/prom:9090', kubeconfig: '~/.kube/config' },
    errors: [],
  };
  const next = {
    ...previous,
    ok: false,
    cluster: null,
    metrics: { cpuPercent: null, ramPercent: 60, diskPercent: null, podsRunning: null, nodes: { ready: 0, total: 0 } },
    errors: ['RAM? no: partial failure'],
  };
  const merged = mergeDashboardMetrics(previous, next);
  assert.equal(merged.ok, false);
  assert.equal(merged.cluster?.context, 'demo');
  assert.equal(merged.metrics.cpuPercent, 34.2);
  assert.equal(merged.metrics.ramPercent, 60, 'fresh value replaces old');
  assert.equal(merged.metrics.diskPercent, 41.7);
  assert.equal(merged.metrics.podsRunning, 27);
  assert.deepEqual(merged.metrics.nodes, { ready: 3, total: 3 });
  assert.deepEqual(Object.keys(merged.stale ?? {}).sort(), ['cpu', 'disk', 'nodes', 'pods']);
  assert.ok(Object.values(merged.stale ?? {}).every(Boolean));

  const zeroes = {
    ...previous,
    ok: true,
    metrics: { cpuPercent: 0, ramPercent: 0, diskPercent: 0, podsRunning: 0, nodes: { ready: 0, total: 3 } },
    errors: [],
  };
  const zeroMerged = mergeDashboardMetrics(previous, zeroes);
  assert.equal(zeroMerged.metrics.cpuPercent, 0);
  assert.equal(zeroMerged.metrics.podsRunning, 0);
  assert.deepEqual(zeroMerged.metrics.nodes, { ready: 0, total: 3 });
  assert.equal(zeroMerged.stale, undefined, 'zero is a valid value, not stale');
});

test('dashboard page contains the Kubernetes logo and the four metrics', async () => {
  const html = await readFile(path.join(root, 'dashboard/index.html'), 'utf8');
  assert.match(html, /<img src="\/kubernetes\.svg" alt="Logo Kubernetes"/);
  for (const id of ['cpu-value', 'ram-value', 'disk-value', 'nodes-value', 'node-dots']) {
    assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
  }
  assert.ok(html.includes('NODI RUNNING'));
  assert.ok(html.includes('STORAGE'));
  assert.ok(html.includes("fetch('/api/metrics'"));
  const logo = await readFile(path.join(root, 'dashboard/kubernetes.svg'), 'utf8');
  assert.match(logo, /^<svg [^>]*viewBox="0 0 24 24"/);
});
