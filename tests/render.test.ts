import assert from 'node:assert/strict';
import test from 'node:test';
import type { ClusterSummary } from '../src/core/operations.js';
import {
  FONT,
  clipText,
  escapeXml,
  renderActionCard,
  renderDashboardCard,
  renderMetricTile,
  renderStatusCard,
  svgToDataUrl,
} from '../src/core/render.js';
import type { DashboardMetrics } from '../src/core/metrics.js';

function summary(overrides: Partial<ClusterSummary> = {}): ClusterSummary {
  return {
    reachable: true,
    severity: 'ok',
    contextName: 'demo',
    clusterName: 'demo',
    server: 'https://k8s.example.test:6443',
    version: 'v1.30.0+k3s1',
    distribution: 'k3s',
    nodes: { total: 3, ready: 3 },
    pods: { total: 42, running: 40, pending: 1, failed: 0, unknown: 0, issues: 1 },
    warnings: 2,
    checkedAt: new Date().toISOString(),
    ...overrides,
  };
}

test('renderStatusCard: square and wide cards contain the cluster metrics', () => {
  const square = renderStatusCard({ summary: summary(), wide: false });
  const wide = renderStatusCard({ summary: summary({ severity: 'warn' }), wide: true });
  for (const svg of [square, wide]) {
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.ok(svg.endsWith('</svg>'));
    assert.ok(svg.includes('CLUSTER'));
    assert.ok(svg.includes('3/3'));
    assert.ok(svg.includes('42'));
    assert.ok(svg.includes('v1.30.0+k3s1'));
    assert.ok(!/undefined|NaN/.test(svg));
  }
  assert.ok(square.includes('196'));
  assert.ok(wide.includes('452'));
  assert.ok(wide.includes('WARN'));
  assert.ok(square.includes('demo'));
});

test('renderStatusCard: error card handles offline state and escapes text', () => {
  const summary1 = summary({
    reachable: false,
    severity: 'error',
    error: 'Connessione rifiutata <script>alert(1)</script>',
    version: null,
    distribution: null,
  });
  const square = renderStatusCard({ summary: summary1, wide: false });
  const wide = renderStatusCard({ summary: summary1, wide: true });
  for (const svg of [square, wide]) {
    assert.ok(svg.includes('OFFLINE'));
    assert.ok(svg.includes('&lt;script&gt;'));
    assert.ok(!svg.includes('<script>'));
  }
});

test('renderStatusCard: context label is escaped and long labels are truncated', () => {
  const special = 'prod <x>&"chars"';
  const escaped = renderStatusCard({ summary: summary({ contextName: special, severity: 'error' }), wide: false });
  assert.ok(escaped.includes('prod &lt;x&gt;&amp;&quot;chars&quot;'));
  assert.ok(!escaped.includes('<x>'));

  const longName = 'a-very-long-cluster-context-name-that-must-be-truncated';
  const svg = renderStatusCard({ summary: summary({ contextName: longName, severity: 'error' }), wide: false });
  assert.ok(svg.includes('…'));
  assert.ok(!svg.includes(longName));
});

test('renderStatusCard: generated XML has well-formed attributes', () => {
  assert.ok(!/["<>&]/.test(FONT), 'font stack must be safe inside a double-quoted XML attribute');
  for (const wide of [false, true]) {
    const svg = renderStatusCard({ summary: summary(), wide });
    assert.ok(svg.includes(`font-family="${FONT}"`));
    // Every attribute value must not contain a raw double quote (which would break XML parsing).
    for (const match of svg.matchAll(/="([^"]*)"/g)) {
      assert.ok(!match[1].includes('"'));
    }
  }
});

test('renderActionCard: includes title, subtitle, footer and tone colour', () => {
  const card = renderActionCard({
    wide: false,
    icon: 'restart',
    title: 'RESTART',
    subtitle: 'api',
    footer: 'Hold 0.7s · apps',
    tone: 'holding',
  });
  assert.ok(card.includes('RESTART'));
  assert.ok(card.includes('api'));
  assert.ok(card.includes('Hold 0.7s · apps'));
  assert.ok(card.includes('#f59e0b'));

  const wide = renderActionCard({
    wide: true,
    icon: 'cronjob-trigger',
    title: 'JOB STARTED',
    subtitle: 'nightly-manual-abcde',
    footer: 'Manual run of nightly · backup',
    tone: 'ok',
  });
  assert.ok(wide.includes('JOB STARTED'));
  assert.ok(wide.includes('#22c55e'));
  assert.ok(wide.includes('width="452"'));
});

test('renderDashboardCard: Kubernetes logo, CPU/RAM/Storage percentages and nodes running', () => {
  const data: DashboardMetrics = {
    ok: true,
    timestamp: new Date().toISOString(),
    refreshSeconds: 2,
    cluster: {
      context: 'demo',
      clusterName: 'demo',
      server: 'https://k8s.example.test:6443',
      version: 'v1.30.0+k3s1',
      distribution: 'k3s',
    },
    metrics: { cpuPercent: 34.25, ramPercent: 57.6, diskPercent: 41.7, podsRunning: 42, nodes: { ready: 3, total: 3 } },
    source: { prometheus: 'monitoring/monitoring-kube-prometheus-prometheus:9090', kubeconfig: '~/.kube/config' },
    errors: [],
  };
  for (const wide of [false, true]) {
    const svg = renderDashboardCard({ data, wide, now: new Date('2026-12-30T21:55:00Z') });
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), 'valid svg root');
    assert.ok(svg.includes('KUBERNETES'));
    assert.ok(svg.includes('demo'));
    assert.ok(svg.includes('v1.30.0+k3s1'));
    assert.ok(svg.includes('34'));
    assert.ok(svg.includes('58'));
    assert.ok(svg.includes('42'));
    assert.ok(svg.includes('%'));
    assert.ok(svg.includes('3/3'));
    assert.ok(svg.includes('CPU'));
    assert.ok(svg.includes('RAM'));
    assert.ok(svg.includes('STORAGE'));
    assert.ok(svg.includes('NODES'));
    assert.ok(svg.includes('fill="url(#k8sblue)"'));
    assert.ok(!/undefined|NaN/.test(svg));
    assert.ok(svg.includes(wide ? 'width="452"' : 'width="196"'));
  }
  const degraded = renderDashboardCard({
    data: { ...data, ok: false, cluster: null, metrics: { cpuPercent: null, ramPercent: null, diskPercent: null, podsRunning: null, nodes: { ready: 0, total: 0 } }, errors: ['offline'] },
    wide: true,
  });
  assert.ok(degraded.includes('--'));
  assert.ok(degraded.includes('--/--'));
  assert.ok(degraded.includes('#f87171'));
});

test('renderMetricTile: one metric per key, square ring gauge and wide nodes card', () => {
  const data: DashboardMetrics = {
    ok: true,
    timestamp: new Date().toISOString(),
    refreshSeconds: 2,
    cluster: { context: 'demo', clusterName: 'demo', server: 'https://k8s.example.test:6443', version: 'v1.30.0+k3s1', distribution: 'k3s' },
    metrics: { cpuPercent: 34.25, ramPercent: 57.6, diskPercent: 41.7, podsRunning: 42, nodes: { ready: 3, total: 3 } },
    source: { prometheus: 'monitoring/prom:9090', kubeconfig: '~/.kube/config' },
    errors: [],
  };
  const cpu = renderMetricTile({ metric: 'cpu', data, wide: false });
  assert.ok(cpu.includes('CPU'));
  assert.ok(cpu.includes('34%'));
  assert.ok(cpu.includes('#38bdf8'));
  assert.ok(cpu.includes('stroke-dasharray='));
  assert.ok(cpu.includes('width="196"'));
  assert.ok(!cpu.includes('RAM') && !cpu.includes('STORAGE'));

  const ram = renderMetricTile({ metric: 'ram', data, wide: false });
  assert.ok(ram.includes('RAM') && ram.includes('58%') && ram.includes('#a78bfa'));

  const disk = renderMetricTile({ metric: 'disk', data, wide: false });
  assert.ok(disk.includes('STORAGE') && disk.includes('42%') && disk.includes('#fb923c'));

  const nodes = renderMetricTile({ metric: 'nodes', data, wide: true, now: new Date('2026-12-30T22:00:00Z') });
  assert.ok(nodes.includes('NODI RUNNING'));
  assert.ok(nodes.includes('3/3'));
  assert.ok(nodes.includes('3 nodi su 3 sono Ready'));
  assert.ok(nodes.includes('width="452"'));
  assert.ok(nodes.includes('#34d399'));
  assert.ok(!/undefined|NaN/.test(nodes));

  const pods = renderMetricTile({ metric: 'pods', data, wide: false });
  assert.ok(pods.includes('POD ATTIVI'));
  assert.ok(pods.includes('42'));
  assert.ok(pods.includes('in esecuzione ora'));
  assert.ok(pods.includes('#f472b6'));
  assert.ok(pods.includes('width="196"'));
  const podsWide = renderMetricTile({ metric: 'pods', data, wide: true });
  assert.ok(podsWide.includes('POD ATTIVI') && podsWide.includes('42') && podsWide.includes('width="452"'));

  const staleRam = renderMetricTile({ metric: 'ram', data: { ...data, stale: { ram: true } }, wide: false });
  assert.ok(staleRam.includes('58%'));
  assert.ok(staleRam.includes('non aggiornato'));
  const staleNodes = renderMetricTile({ metric: 'nodes', data: { ...data, stale: { nodes: true } }, wide: true });
  assert.ok(staleNodes.includes('3/3'));
  assert.ok(staleNodes.includes('non aggiornato'));

  const offline = renderMetricTile({
    metric: 'cpu',
    data: { ...data, ok: false, metrics: { cpuPercent: null, ramPercent: null, diskPercent: null, podsRunning: null, nodes: { ready: 0, total: 0 } }, errors: ['offline'] },
    wide: false,
  });
  assert.ok(offline.includes('--'));
});

test('helpers: escaping, clipping and data URL', () => {
  assert.equal(escapeXml(`<a href="x">&'`), '&lt;a href=&quot;x&quot;&gt;&amp;&apos;');
  assert.equal(clipText('short', 10), 'short');
  assert.equal(clipText('0123456789abcdef', 10), '012345678…');
  const dataUrl = svgToDataUrl('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  assert.match(dataUrl, /^data:image\/svg\+xml;base64,/);
  const decoded = Buffer.from(dataUrl.split(',')[1], 'base64').toString('utf8');
  assert.equal(decoded, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
});
