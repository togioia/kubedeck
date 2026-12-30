import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { KubeApiError, KubeClient } from '../src/core/client.js';
import {
  OperationInputError,
  getClusterSummary,
  restartDeployment,
  scaleDeployment,
  toggleCronJobSuspend,
  triggerCronJob,
} from '../src/core/operations.js';

interface RecordedRequest {
  method: string;
  url: URL;
  headers: http.IncomingHttpHeaders;
  body: any;
}

interface FakeResponse {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

type Handler = (request: RecordedRequest) => FakeResponse | undefined;

interface ClusterFixture {
  target: { kubeconfig: string };
  requests: RecordedRequest[];
  dir: string;
}

function kubeconfigJson(server: string, user: Record<string, unknown> = { token: 'test-token' }, namespace = 'apps'): string {
  return JSON.stringify({
    apiVersion: 'v1',
    kind: 'Config',
    'current-context': 'test',
    clusters: [{ name: 'test-cluster', cluster: { server } }],
    contexts: [{ name: 'test', context: { cluster: 'test-cluster', user: 'test-user', namespace } }],
    users: [{ name: 'test-user', user }],
  });
}

async function withCluster(
  handler: Handler,
  fn: (fixture: ClusterFixture) => Promise<void>,
  user?: Record<string, unknown>,
): Promise<void> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: any = undefined;
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const request: RecordedRequest = {
        method: req.method ?? 'GET',
        url,
        headers: req.headers,
        body,
      };
      requests.push(request);
      let response: FakeResponse | undefined;
      try {
        response = handler(request);
      } catch (error) {
        response = { status: 500, body: { message: String(error) } };
      }
      if (!response) response = { status: 404, body: { kind: 'Status', status: 'Failure', message: `not found: ${url.pathname}`, reason: 'NotFound', code: 404 } };
      const status = response.status ?? 200;
      const payload = response.body === undefined ? '' : typeof response.body === 'string' ? response.body : JSON.stringify(response.body);
      res.writeHead(status, { 'Content-Type': 'application/json', ...(response.headers ?? {}) });
      res.end(payload);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server has no port');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kubedeck-ops-'));
  const kubeconfig = path.join(dir, 'config');
  await writeFile(kubeconfig, kubeconfigJson(`http://127.0.0.1:${address.port}`, user), 'utf8');
  try {
    await fn({ target: { kubeconfig }, requests, dir });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
}

const VERSION = { gitVersion: 'v1.30.0+k3s1' };

function node(name: string, ready: boolean) {
  return {
    metadata: { name },
    status: { conditions: [{ type: 'Ready', status: ready ? 'True' : 'False' }] },
  };
}

function pod(name: string, phase: string, waitingReason?: string) {
  return {
    metadata: { name },
    status: {
      phase,
      containerStatuses: waitingReason ? [{ state: { waiting: { reason: waitingReason } } }] : [],
    },
  };
}

function clusterHandler(options: { nodes?: unknown[]; pods?: unknown[]; events?: unknown[] } = {}): Handler {
  const nodes = options.nodes ?? [node('node-1', true), node('node-2', true)];
  const pods = options.pods ?? [pod('a', 'Running'), pod('b', 'Succeeded')];
  const events = options.events ?? [];
  return (request) => {
    if (request.method === 'GET' && request.url.pathname === '/version') return { body: VERSION };
    if (request.method === 'GET' && request.url.pathname === '/api/v1/nodes') return { body: { items: nodes } };
    if (request.method === 'GET' && request.url.pathname === '/api/v1/pods') return { body: { items: pods } };
    if (request.method === 'GET' && request.url.pathname === '/api/v1/events') return { body: { items: events } };
    return undefined;
  };
}

test('getClusterSummary: healthy cluster uses bearer token and detects k3s', async () => {
  await withCluster(clusterHandler(), async ({ target, requests }) => {
    const summary = await getClusterSummary(target);
    assert.equal(summary.reachable, true);
    assert.equal(summary.severity, 'ok');
    assert.equal(summary.error, undefined);
    assert.equal(summary.version, 'v1.30.0+k3s1');
    assert.equal(summary.distribution, 'k3s');
    assert.equal(summary.contextName, 'test');
    assert.deepEqual(summary.nodes, { total: 2, ready: 2 });
    assert.equal(summary.pods.total, 2);
    assert.equal(summary.pods.running, 1);
    assert.equal(summary.pods.issues, 0);
    assert.equal(summary.warnings, 0);
    assert.ok(requests.length >= 4);
    assert.ok(requests.every((r) => r.headers.authorization === 'Bearer test-token'));
    const eventsRequest = requests.find((r) => r.url.pathname === '/api/v1/events');
    assert.equal(eventsRequest?.url.searchParams.get('fieldSelector'), 'type=Warning');
  });
});

test('getClusterSummary: pending, crashloop and recent warnings give warn; old events are ignored', async () => {
  const recent = new Date().toISOString();
  const old = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const events = [
    { type: 'Warning', lastTimestamp: recent },
    { type: 'Warning', lastTimestamp: old },
    { type: 'Normal', lastTimestamp: recent },
  ];
  const pods = [
    pod('a', 'Running'),
    pod('b', 'Running', 'CrashLoopBackOff'),
    pod('c', 'Pending'),
    pod('d', 'Succeeded'),
  ];
  await withCluster(clusterHandler({ pods, events }), async ({ target }) => {
    const summary = await getClusterSummary(target);
    assert.equal(summary.severity, 'warn');
    assert.equal(summary.pods.total, 4);
    assert.equal(summary.pods.running, 2);
    assert.equal(summary.pods.pending, 1);
    assert.equal(summary.pods.issues, 2);
    assert.equal(summary.warnings, 1);
  });
});

test('getClusterSummary: not-ready node or failed pod gives error', async () => {
  await withCluster(clusterHandler({ nodes: [node('node-1', true), node('node-2', false)] }), async ({ target }) => {
    const summary = await getClusterSummary(target);
    assert.equal(summary.severity, 'error');
    assert.deepEqual(summary.nodes, { total: 2, ready: 1 });
  });
  await withCluster(clusterHandler({ pods: [pod('a', 'Running'), pod('bad', 'Failed')] }), async ({ target }) => {
    const summary = await getClusterSummary(target);
    assert.equal(summary.severity, 'error');
    assert.equal(summary.pods.failed, 1);
    assert.equal(summary.pods.issues, 1);
  });
});

test('getClusterSummary: pagination follows metadata.continue', async () => {
  let podCalls = 0;
  const handler: Handler = (request) => {
    if (request.url.pathname === '/api/v1/pods') {
      podCalls += 1;
      if (podCalls === 1) return { body: { items: [pod('a', 'Running')], metadata: { continue: 'tok-1' } } };
      assert.equal(request.url.searchParams.get('continue'), 'tok-1');
      return { body: { items: [pod('b', 'Running')] } };
    }
    return clusterHandler()(request);
  };
  await withCluster(handler, async ({ target }) => {
    const summary = await getClusterSummary(target);
    assert.equal(summary.pods.total, 2);
    assert.equal(summary.severity, 'ok');
  });
});

test('getClusterSummary reports unreachable API and missing kubeconfig without throwing', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kubedeck-ops-'));
  try {
    const kubeconfig = path.join(dir, 'config');
    await writeFile(kubeconfig, kubeconfigJson('http://127.0.0.1:1'), 'utf8');
    const summary = await getClusterSummary({ kubeconfig });
    assert.equal(summary.reachable, false);
    assert.equal(summary.severity, 'error');
    assert.match(summary.error ?? '', /Connessione rifiutata|Errore di rete/);
    assert.equal(summary.contextName, 'test');

    const missing = await getClusterSummary({ kubeconfig: path.join(dir, 'missing.yaml') });
    assert.equal(missing.reachable, false);
    assert.match(missing.error ?? '', /non trovato/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('exec credential plugin supplies the bearer token', async () => {
  const script = "console.log(JSON.stringify({apiVersion:'client.authentication.k8s.io/v1beta1',kind:'ExecCredential',status:{token:'exec-token',expirationTimestamp:new Date(Date.now()+300000).toISOString()}}))";
  const user = { exec: { apiVersion: 'client.authentication.k8s.io/v1beta1', command: process.execPath, args: ['-e', script] } };
  await withCluster(
    (request) => {
      assert.equal(request.headers.authorization, 'Bearer exec-token');
      return clusterHandler()(request);
    },
    async ({ target }) => {
      const summary = await getClusterSummary(target);
      assert.equal(summary.reachable, true);
      assert.equal(summary.severity, 'ok');
    },
    user,
  );
});

test('restartDeployment sends a merge patch bumping the restartedAt annotation', async () => {
  await withCluster(
    (request) => {
      if (request.method === 'PATCH' && request.url.pathname === '/apis/apps/v1/namespaces/apps/deployments/api') {
        return { body: { metadata: { name: 'api' } } };
      }
      return undefined;
    },
    async ({ target, requests }) => {
      const result = await restartDeployment(target, 'api');
      assert.equal(result.namespace, 'apps');
      assert.equal(result.deployment, 'api');
      assert.ok(!Number.isNaN(Date.parse(result.restartedAt)));
      const patch = requests.find((r) => r.method === 'PATCH');
      assert.ok(patch);
      assert.match(String(patch.headers['content-type']), /^application\/merge-patch\+json/);
      assert.equal(patch.body.spec.template.metadata.annotations['kubectl.kubernetes.io/restartedAt'], result.restartedAt);
    },
  );
});

test('restartDeployment surfaces 403 and 404 errors and rejects invalid names', async () => {
  await withCluster(
    (request) => {
      if (request.url.pathname.endsWith('/forbidden')) {
        return { status: 403, body: { kind: 'Status', reason: 'Forbidden', message: 'deployments.apps "forbidden" is forbidden' } };
      }
      return undefined;
    },
    async ({ target }) => {
      await assert.rejects(
        () => restartDeployment(target, 'forbidden'),
        (error: unknown) => error instanceof KubeApiError && error.statusCode === 403 && /Permessi insufficienti/.test(error.message),
      );
      await assert.rejects(
        () => restartDeployment(target, 'missing'),
        (error: unknown) => error instanceof KubeApiError && error.statusCode === 404 && /non trovata/.test(error.message),
      );
      await assert.rejects(() => restartDeployment(target, 'Bad_Name'), OperationInputError);
    },
  );
});

test('scaleDeployment computes up/down/set and never goes below zero', async () => {
  let replicas = 3;
  await withCluster(
    (request) => {
      if (request.url.pathname === '/apis/apps/v1/namespaces/apps/deployments/web') {
        if (request.method === 'GET') return { body: { metadata: { name: 'web' }, spec: { replicas } } };
        if (request.method === 'PATCH') {
          replicas = request.body.spec.replicas;
          return { body: { metadata: { name: 'web' }, spec: { replicas } } };
        }
      }
      return undefined;
    },
    async ({ target, requests }) => {
      const up = await scaleDeployment(target, 'web', { mode: 'up', step: 2 });
      assert.deepEqual({ previous: up.previous, replicas: up.replicas }, { previous: 3, replicas: 5 });

      const down = await scaleDeployment(target, 'web', { mode: 'down', step: 10 });
      assert.deepEqual({ previous: down.previous, replicas: down.replicas }, { previous: 5, replicas: 0 });

      const set = await scaleDeployment(target, 'web', { mode: 'set', replicas: 7 });
      assert.deepEqual({ previous: set.previous, replicas: set.replicas }, { previous: 0, replicas: 7 });

      const patches = requests.filter((r) => r.method === 'PATCH');
      assert.equal(patches.length, 3);
      assert.deepEqual(patches.map((p) => p.body), [{ spec: { replicas: 5 } }, { spec: { replicas: 0 } }, { spec: { replicas: 7 } }]);
      assert.ok(patches.every((p) => /^application\/merge-patch\+json/.test(String(p.headers['content-type']))));

      await assert.rejects(() => scaleDeployment(target, 'web', { mode: 'up', step: 0 }), OperationInputError);
      await assert.rejects(() => scaleDeployment(target, 'web', { mode: 'set', replicas: -1 }), OperationInputError);
    },
  );
});

test('CronJob suspend toggle patches spec.suspend; trigger creates a Job from jobTemplate', async () => {
  let suspended = false;
  const templateSpec = {
    template: {
      spec: {
        restartPolicy: 'OnFailure',
        containers: [{ name: 'backup', image: 'busybox:1.36', command: ['sh', '-c', 'echo ok'] }],
      },
    },
  };
  await withCluster(
    (request) => {
      if (request.url.pathname === '/apis/batch/v1/namespaces/apps/cronjobs/nightly') {
        if (request.method === 'GET') {
          return {
            body: {
              metadata: { name: 'nightly' },
              spec: { suspend: suspended, jobTemplate: { metadata: { labels: { app: 'backup' } }, spec: templateSpec } },
            },
          };
        }
        if (request.method === 'PATCH') {
          suspended = request.body.spec.suspend;
          return { body: { metadata: { name: 'nightly' }, spec: { suspend: suspended } } };
        }
      }
      if (request.method === 'POST' && request.url.pathname === '/apis/batch/v1/namespaces/apps/jobs') {
        return { status: 201, body: { metadata: { name: 'nightly-manual-abcde' } } };
      }
      return undefined;
    },
    async ({ target, requests }) => {
      const first = await toggleCronJobSuspend(target, 'nightly');
      assert.equal(first.suspended, true);
      const second = await toggleCronJobSuspend(target, 'nightly');
      assert.equal(second.suspended, false);

      const run = await triggerCronJob(target, 'nightly');
      assert.equal(run.jobName, 'nightly-manual-abcde');

      const patches = requests.filter((r) => r.method === 'PATCH');
      assert.deepEqual(patches.map((p) => p.body), [{ spec: { suspend: true } }, { spec: { suspend: false } }]);
      const post = requests.find((r) => r.method === 'POST');
      assert.ok(post);
      assert.equal(post.body.kind, 'Job');
      assert.equal(post.body.apiVersion, 'batch/v1');
      assert.equal(post.body.metadata.generateName, 'nightly-manual-');
      assert.deepEqual(post.body.metadata.labels, { app: 'backup' });
      assert.deepEqual(post.body.spec, templateSpec);
    },
  );
});

test('KubeClient.fromData rejects proxy-url explicitly', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kubedeck-ops-'));
  try {
    const kubeconfig = path.join(dir, 'config');
    const raw = JSON.parse(kubeconfigJson('https://proxy.example.test'));
    raw.clusters[0].cluster['proxy-url'] = 'http://localhost:8080';
    await writeFile(kubeconfig, JSON.stringify(raw), 'utf8');
    await assert.rejects(() => KubeClient.load({ kubeconfig }), /proxy-url/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
