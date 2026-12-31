import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_UUID = 'com.algios.ulanzideck.kubedeck';
const STATUS = `${PLUGIN_UUID}.clusterstatus`;
const DASHBOARD = `${PLUGIN_UUID}.clusterdashboard`;
const METRIC_CPU = `${PLUGIN_UUID}.metric.cpu`;
const METRIC_RAM = `${PLUGIN_UUID}.metric.ram`;
const METRIC_DISK = `${PLUGIN_UUID}.metric.disk`;
const METRIC_NODES = `${PLUGIN_UUID}.metric.nodes`;
const METRIC_PODS = `${PLUGIN_UUID}.metric.pods`;
const RESTART = `${PLUGIN_UUID}.restartdeployment`;
const SCALE = `${PLUGIN_UUID}.scaledeployment`;
const CRONJOB = `${PLUGIN_UUID}.cronjob`;

interface HostMessage {
  cmd?: string;
  uuid?: string;
  key?: string;
  actionid?: string;
  [k: string]: unknown;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function kubeconfigJson(server: string): string {
  return JSON.stringify({
    apiVersion: 'v1',
    kind: 'Config',
    'current-context': 'test',
    clusters: [{ name: 'test-cluster', cluster: { server } }],
    contexts: [{ name: 'test', context: { cluster: 'test-cluster', user: 'test-user', namespace: 'apps' } }],
    users: [{ name: 'test-user', user: { token: 'smoke-token' } }],
  });
}

function dataUriToSvg(data: string): string {
  const match = /^data:image\/svg\+xml;base64,(.*)$/s.exec(data);
  assert.ok(match, 'state data should be a base64 SVG data URL');
  return Buffer.from(match[1], 'base64').toString('utf8');
}

test('built plugin speaks Ulanzi protocol end to end against a fake host and fake Kubernetes API', { timeout: 25_000 }, async () => {
  execFileSync(process.execPath, [path.join(root, 'scripts/build.mjs')], { cwd: root, stdio: 'pipe' });

  const patches: Array<{ path: string; body: any }> = [];
  const promQueries: string[] = [];
  const kube = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      let body: any;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw) body = JSON.parse(raw);
      let payload: unknown = { items: [] };
      let status = 200;
      if (url.pathname === '/version') payload = { gitVersion: 'v1.30.0+k3s1' };
      else if (url.pathname === '/api/v1/nodes') {
        payload = {
          items: [1, 2].map((n) => ({ metadata: { name: `n${n}` }, status: { conditions: [{ type: 'Ready', status: 'True' }] } })),
        };
      } else if (url.pathname === '/api/v1/pods') {
        payload = {
          items: [1, 2, 3].map((n) => ({ metadata: { name: `p${n}` }, status: { phase: 'Running', containerStatuses: [] } })),
        };
      } else if (url.pathname === '/api/v1/events') payload = { items: [] };
      else if (url.pathname === '/apis/apps/v1/namespaces/apps/deployments/web') {
        if (req.method === 'PATCH') {
          patches.push({ path: url.pathname, body });
          payload = { metadata: { name: 'web' }, spec: { replicas: body.spec.replicas } };
        } else payload = { metadata: { name: 'web' }, spec: { replicas: 3 } };
      } else if (url.pathname === '/apis/apps/v1/namespaces/apps/deployments/api') {
        if (req.method === 'PATCH') {
          patches.push({ path: url.pathname, body });
          payload = { metadata: { name: 'api' } };
        } else payload = { metadata: { name: 'api' } };
      } else if (url.pathname === '/api/v1/namespaces/monitoring/services/monitoring-kube-prometheus-prometheus:9090/proxy/api/v1/query') {
        const query = url.searchParams.get('query') ?? '';
        promQueries.push(query);
        let value = '0';
        if (query.includes('node_cpu_seconds_total')) value = '34.2';
        else if (query.includes('node_memory_MemAvailable_bytes')) value = '58.4';
        else if (query.includes('node_filesystem_avail_bytes')) value = '41.6';
        else if (query.includes('kube_pod_status_phase')) value = '12';
        payload = { status: 'success', data: { resultType: 'vector', result: [{ metric: {}, value: [1700000000, value] }] } };
      } else status = 404;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
  });
  await new Promise<void>((resolve) => kube.listen(0, '127.0.0.1', resolve));
  const kubeAddress = kube.address();
  if (!kubeAddress || typeof kubeAddress === 'string') throw new Error('no kube port');
  const kubeconfig = path.join(await mkdtemp(path.join(os.tmpdir(), 'kubedeck-smoke-')), 'config');
  await writeFile(kubeconfig, kubeconfigJson(`http://127.0.0.1:${kubeAddress.port}`), 'utf8');

  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
  const wsAddress = wss.address();
  if (!wsAddress || typeof wsAddress === 'string') throw new Error('no ws port');
  const received: HostMessage[] = [];
  const sockets: WebSocket[] = [];
  wss.on('connection', (socket) => {
    sockets.push(socket);
    socket.on('message', (raw) => {
      try {
        received.push(JSON.parse(raw.toString()) as HostMessage);
      } catch {
        // ignore malformed
      }
    });
  });

  const pluginEntry = path.join(root, 'dist/com.algios.kubedeck.ulanziPlugin/plugin/app.js');
  const child = spawn(process.execPath, [pluginEntry, '127.0.0.1', String(wsAddress.port), 'en-US', '3.3.9'], {
    cwd: path.dirname(path.dirname(pluginEntry)),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout?.on('data', (d: Buffer) => (logs += d.toString()));
  child.stderr?.on('data', (d: Buffer) => (logs += d.toString()));

  const send = (socket: WebSocket, msg: Record<string, unknown>) => socket.send(JSON.stringify(msg));

  async function waitForState(actionid: string, predicate: (svg: string) => boolean, timeoutMs = 6000): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    let last = '';
    while (Date.now() < deadline) {
      for (let i = received.length - 1; i >= 0; i -= 1) {
        const message = received[i];
        if (message.cmd !== 'state') continue;
        const list = (message.param as { statelist?: Array<Record<string, any>> } | undefined)?.statelist ?? [];
        const entry = list.find((item) => item.actionid === actionid);
        if (!entry || entry.type !== 1 || typeof entry.data !== 'string') continue;
        const svg = dataUriToSvg(entry.data);
        last = svg;
        if (predicate(svg)) return svg;
      }
      await sleep(30);
    }
    throw new Error(`state for ${actionid} not matched. Last SVG: ${last.slice(0, 300)}\nlogs:\n${logs.slice(-2000)}`);
  }

  async function waitForHost(predicate: (message: HostMessage) => boolean, timeoutMs = 6000): Promise<any> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (let i = received.length - 1; i >= 0; i -= 1) {
        if (predicate(received[i])) return received[i];
      }
      await sleep(30);
    }
    throw new Error(`expected host message not received\nlogs:\n${logs.slice(-2000)}`);
  }

  try {
    // Wait for plugin connection and registration.
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (received.some((m) => m.cmd === 'connected' && m.uuid === PLUGIN_UUID)) break;
      await sleep(30);
    }
    assert.ok(received.some((m) => m.cmd === 'connected' && m.uuid === PLUGIN_UUID), `plugin did not connect. logs:\n${logs}`);
    assert.equal(sockets.length, 1);
    const host = sockets[0];

    // 1) Cluster status: square and wide cards.
    send(host, { cmd: 'add', uuid: STATUS, actionid: 'status-square', key: '0_7', device: 'D200', controller: 'Keypad', param: { kubeconfig } });
    const square = await waitForState('status-square', (svg) => svg.includes('2/2') && svg.includes('width="196"'));
    assert.ok(square.includes('v1.30.0+k3s1'));
    assert.ok(square.includes('3'));

    send(host, { cmd: 'add', uuid: STATUS, actionid: 'status-wide', key: '0_13', device: 'D200', controller: 'Keypad', param: { kubeconfig } });
    const wide = await waitForState('status-wide', (svg) => svg.includes('2/2') && svg.includes('width="452"'));
    assert.ok(wide.includes('All nodes Ready'));

    // 1b) Cluster Dashboard: K8s logo + CPU / RAM / Storage % + nodes 2/2, wide key detected as 3_2.
    send(host, { cmd: 'add', uuid: DASHBOARD, actionid: 'dash-1', key: '3_2', device: 'D200', controller: 'Keypad', param: { kubeconfig, refreshSeconds: 30 } });
    const dash = await waitForState(
      'dash-1',
      (svg) =>
        svg.includes('KUBERNETES') &&
        svg.includes('>34<') &&
        svg.includes('>58<') &&
        svg.includes('>42<') &&
        svg.includes('2/2') &&
        svg.includes('width="452"'),
    );
    assert.ok(dash.includes('CPU') && dash.includes('RAM') && dash.includes('STORAGE') && dash.includes('NODES'));
    assert.ok(dash.includes('fill="url(#k8sblue)"'));

    // 1c) One metric per key: CPU, RAM, Disk on square keys, Nodes on the wide key (3_2).
    send(host, { cmd: 'add', uuid: METRIC_CPU, actionid: 'cpu-1', key: '0_2', device: 'D200', controller: 'Keypad', param: { kubeconfig, refreshSeconds: 30 } });
    const cpuTile = await waitForState('cpu-1', (svg) => svg.includes('CPU') && svg.includes('34%') && svg.includes('width="196"'));
    assert.ok(cpuTile.includes('#38bdf8'));
    send(host, { cmd: 'add', uuid: METRIC_RAM, actionid: 'ram-1', key: '0_3', device: 'D200', controller: 'Keypad', param: { kubeconfig, refreshSeconds: 30 } });
    const ramTile = await waitForState('ram-1', (svg) => svg.includes('RAM') && svg.includes('58%') && svg.includes('width="196"'));
    assert.ok(ramTile.includes('#a78bfa'));
    send(host, { cmd: 'add', uuid: METRIC_DISK, actionid: 'disk-1', key: '0_4', device: 'D200', controller: 'Keypad', param: { kubeconfig, refreshSeconds: 30 } });
    const diskTile = await waitForState('disk-1', (svg) => svg.includes('STORAGE') && svg.includes('42%') && svg.includes('width="196"'));
    assert.ok(diskTile.includes('#fb923c'));
    send(host, { cmd: 'add', uuid: METRIC_NODES, actionid: 'nodes-1', key: '3_2', device: 'D200', controller: 'Keypad', param: { kubeconfig, refreshSeconds: 30 } });
    const nodesTile = await waitForState('nodes-1', (svg) => svg.includes('NODI RUNNING') && svg.includes('2/2') && svg.includes('width="452"'));
    assert.ok(nodesTile.includes('2 nodi su 2 sono Ready'));
    assert.ok(nodesTile.includes('#34d399'));
    send(host, { cmd: 'add', uuid: METRIC_PODS, actionid: 'pods-1', key: '0_5', device: 'D200', controller: 'Keypad', param: { kubeconfig, refreshSeconds: 30 } });
    const podsTile = await waitForState('pods-1', (svg) => svg.includes('POD ATTIVI') && svg.includes('12') && svg.includes('width="196"'));
    assert.ok(podsTile.includes('in esecuzione ora'));
    assert.ok(podsTile.includes('#f472b6'));
    assert.equal(promQueries.length, 4, 'all metric tiles share one set of Prometheus queries');

    // 1d) Property inspector protocol: contexts and read-only connection test.
    send(host, { cmd: 'sendToPlugin', uuid: STATUS, key: '0_7', actionid: 'status-square', payload: { cmd: 'contexts', kubeconfig } });
    const contextsReply = await waitForHost((m) => m.cmd === 'sendToPropertyInspector' && (m as any).payload?.cmd === 'contexts');
    assert.equal((contextsReply as any).payload.ok, true);
    assert.deepEqual((contextsReply as any).payload.contexts, ['test']);
    assert.equal((contextsReply as any).payload.current, 'test');

    send(host, { cmd: 'sendToPlugin', uuid: STATUS, key: '0_7', actionid: 'status-square', payload: { cmd: 'test', kubeconfig, context: '', promNamespace: '', promService: '', promPort: '' } });
    const testReply = await waitForHost((m) => m.cmd === 'sendToPropertyInspector' && (m as any).payload?.cmd === 'test-result');
    const testPayload = (testReply as any).payload;
    assert.equal(testPayload.ok, true, JSON.stringify(testPayload));
    assert.equal(testPayload.steps.length, 3);
    assert.equal(testPayload.metrics.length, 4);
    assert.ok(testPayload.metrics.every((metric: any) => metric.ok));

    // 2) Scale: idle card, then run -> optimistic update and result card.
    send(host, { cmd: 'add', uuid: SCALE, actionid: 'scale-1', key: '0_8', device: 'D200', controller: 'Keypad', param: { kubeconfig, deployment: 'web', mode: 'up', step: 1 } });
    const scaleIdle = await waitForState('scale-1', (svg) => svg.includes('SCALE UP') && svg.includes('web'));
    assert.ok(scaleIdle.includes('Tap'));
    send(host, { cmd: 'run', uuid: SCALE, actionid: 'scale-1', key: '0_8' });
    const scaled = await waitForState('scale-1', (svg) => svg.includes('SCALED') && svg.includes('4 replicas'));
    assert.ok(scaled.includes('3 → 4'));
    assert.deepEqual(patches.at(-1)?.body, { spec: { replicas: 4 } });

    // 3) Restart: quick tap is harmless, long press restarts.
    send(host, { cmd: 'add', uuid: RESTART, actionid: 'restart-1', key: '0_9', device: 'D200', controller: 'Keypad', param: { kubeconfig, deployment: 'api' } });
    await waitForState('restart-1', (svg) => svg.includes('RESTART') && svg.includes('Hold 0.7s'));
    send(host, { cmd: 'keydown', uuid: RESTART, actionid: 'restart-1', key: '0_9' });
    await sleep(40);
    send(host, { cmd: 'keyup', uuid: RESTART, actionid: 'restart-1', key: '0_9' });
    await waitForState('restart-1', (svg) => svg.includes('HOLD TO RESTART'));
    assert.equal(patches.some((p) => p.path.endsWith('/deployments/api')), false);

    send(host, { cmd: 'keydown', uuid: RESTART, actionid: 'restart-1', key: '0_9' });
    await sleep(850);
    send(host, { cmd: 'keyup', uuid: RESTART, actionid: 'restart-1', key: '0_9' });
    const restarted = await waitForState('restart-1', (svg) => svg.includes('RESTARTED') && svg.includes('api'));
    assert.ok(restarted.includes('apps'));
    const apiPatch = patches.find((p) => p.path.endsWith('/deployments/api'));
    assert.ok(apiPatch);
    assert.ok(apiPatch.body.spec.template.metadata.annotations['kubectl.kubernetes.io/restartedAt']);

    // 4) Settings update through paramfromplugin (what the property inspector sends).
    send(host, { cmd: 'paramfromplugin', uuid: SCALE, actionid: 'scale-1', key: '0_8', param: { kubeconfig, deployment: 'web2', mode: 'set', replicas: 5 } });
    await waitForState('scale-1', (svg) => svg.includes('SET REPLICAS') && svg.includes('web2') && svg.includes('5 replicas'));
  } finally {
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => child.once('exit', () => resolve()));
    for (const socket of sockets) socket.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => kube.close(() => resolve()));
    await rm(path.dirname(kubeconfig), { recursive: true, force: true });
  }
});
