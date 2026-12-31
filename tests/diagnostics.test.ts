import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { testConnection } from '../src/core/diagnostics.js';
import { PROMETHEUS_QUERIES } from '../src/core/metrics.js';

function kubeconfigJson(server: string): string {
  return JSON.stringify({
    apiVersion: 'v1',
    kind: 'Config',
    'current-context': 'demo',
    clusters: [{ name: 'demo-cluster', cluster: { server } }],
    contexts: [{ name: 'demo', context: { cluster: 'demo-cluster', user: 'u', namespace: 'default' } }],
    users: [{ name: 'u', user: { token: 'test-token' } }],
  });
}

async function withKube(
  handler: (url: URL, method: string) => { status?: number; body: unknown } | undefined,
  fn: (target: { kubeconfig: string }, calls: string[]) => Promise<void>,
): Promise<void> {
  const calls: string[] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    calls.push(url.pathname);
    let response: { status?: number; body: unknown } | undefined = handler(url, req.method ?? 'GET');
    if (!response) response = { status: 404, body: { message: 'not found' } };
    res.writeHead(response.status ?? 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(response.body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kubedeck-diagnostics-'));
  const kubeconfig = path.join(dir, 'config');
  await writeFile(kubeconfig, kubeconfigJson(`http://127.0.0.1:${address.port}`), 'utf8');
  try {
    await fn({ kubeconfig }, calls);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    await rm(dir, { recursive: true, force: true });
  }
}

function defaultHandler(url: URL, _method?: string) {
  if (url.pathname === '/version') return { body: { gitVersion: 'v1.30.0+k3s1' } };
  if (url.pathname === '/api/v1/nodes') return { body: { items: [] } };
  if (url.pathname.includes('/proxy/api/v1/query')) {
    const query = url.searchParams.get('query') ?? '';
    const value = query === PROMETHEUS_QUERIES.cpu ? '34.2' : query === PROMETHEUS_QUERIES.ram ? '57.6' : query === PROMETHEUS_QUERIES.disk ? '41.7' : '27';
    return { body: { status: 'success', data: { resultType: 'vector', result: [{ metric: {}, value: [1700000000, value] }] } } };
  }
  return undefined;
}

test('testConnection reports a missing kubeconfig without trying the API', async () => {
  const result = await testConnection({ kubeconfig: '/definitely/missing/kubeconfig.yaml' });
  assert.equal(result.ok, false);
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0].id, 'kubeconfig');
  assert.equal(result.steps[0].ok, false);
  assert.match(result.steps[0].message, /non trovato/i);
});

test('testConnection checks kubeconfig, API and all four metrics', async () => {
  await withKube(defaultHandler, async (target, calls) => {
    const result = await testConnection(target, { prometheus: {} });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.contextName, 'demo');
    assert.equal(result.version, 'v1.30.0+k3s1');
    assert.deepEqual(result.steps.map((step) => [step.id, step.ok]), [['kubeconfig', true], ['api', true], ['prometheus', true]]);
    assert.equal(result.metrics?.length, 4);
    assert.ok(result.metrics?.every((metric) => metric.ok));
    assert.equal(result.metrics?.find((metric) => metric.id === 'cpu')?.value, 34.2);
    assert.equal(result.metrics?.find((metric) => metric.id === 'pods')?.value, 27);
    assert.ok(calls.includes('/version'));
    assert.ok(calls.includes('/api/v1/nodes'));
    assert.ok(!calls.some((call) => call.includes('PATCH') || call.includes('/deployments')));
  });
});

test('testConnection without Prometheus stops after the API step', async () => {
  await withKube(defaultHandler, async (target, calls) => {
    const result = await testConnection(target);
    assert.equal(result.ok, true);
    assert.deepEqual(result.steps.map((step) => step.id), ['kubeconfig', 'api']);
    assert.equal(result.metrics, undefined);
    assert.ok(!calls.some((call) => call.includes('/proxy/')));
  });
});

test('testConnection reports individual unavailable metrics', async () => {
  await withKube(
    (url, method) => {
      if (url.pathname.includes('/proxy/api/v1/query') && url.searchParams.get('query') === PROMETHEUS_QUERIES.ram) {
        return { status: 503, body: { status: 'error', error: 'prometheus unavailable' } };
      }
      return defaultHandler(url, method);
    },
    async (target) => {
      const result = await testConnection(target, { prometheus: {} });
      assert.equal(result.ok, false);
      const prometheusStep = result.steps.find((step) => step.id === 'prometheus');
      assert.equal(prometheusStep?.ok, false);
      assert.match(prometheusStep?.message ?? '', /ram/);
      const ram = result.metrics?.find((metric) => metric.id === 'ram');
      assert.equal(ram?.ok, false);
      assert.match(ram?.error ?? '', /503|prometheus/i);
      assert.equal(result.metrics?.find((metric) => metric.id === 'cpu')?.ok, true);
    },
  );
});

test('testConnection skips Prometheus checks when the API is unreachable', async () => {
  await withKube(
    (url, method) => {
      if (url.pathname === '/version') return { status: 503, body: { message: 'apiserver unavailable' } };
      return defaultHandler(url, method);
    },
    async (target, calls) => {
      const result = await testConnection(target, { prometheus: {} });
      assert.equal(result.ok, false);
      assert.deepEqual(result.steps.map((step) => [step.id, step.ok]), [['kubeconfig', true], ['api', false], ['prometheus', false]]);
      assert.equal(result.metrics, undefined);
      assert.ok(!calls.some((call) => call.includes('/proxy/')));
    },
  );
});

test('testConnection surfaces Kubernetes API permission errors', async () => {
  await withKube(
    (url, method) => {
      if (url.pathname === '/api/v1/nodes') {
        return { status: 403, body: { kind: 'Status', reason: 'Forbidden', message: 'nodes is forbidden' } };
      }
      return defaultHandler(url, method);
    },
    async (target) => {
      const result = await testConnection(target);
      assert.equal(result.ok, false);
      const api = result.steps.find((step) => step.id === 'api');
      assert.equal(api?.ok, false);
      assert.match(api?.message ?? '', /Permessi insufficienti|forbidden/i);
    },
  );
});
