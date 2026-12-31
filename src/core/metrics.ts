/**
 * Cluster metrics for the local web dashboard.
 *
 * CPU, RAM and disk come from Prometheus (node-exporter), queried through the
 * Kubernetes API server's service proxy (`/api/v1/namespaces/.../services/.../proxy`).
 * Node readiness and the Kubernetes version come straight from the API server.
 * Nothing is installed or exposed in the cluster.
 */
import { KubeClient, type KubeTarget } from './client.js';

export interface PrometheusOptions {
  namespace?: string;
  service?: string;
  port?: number;
}

export interface DashboardMetrics {
  ok: boolean;
  timestamp: string;
  refreshSeconds: number;
  cluster: {
    context: string;
    clusterName: string;
    server: string;
    version: string | null;
    distribution: 'k3s' | 'kubernetes' | null;
  } | null;
  metrics: {
    cpuPercent: number | null;
    ramPercent: number | null;
    diskPercent: number | null;
    /** Pods in phase Running right now (kube-state-metrics kube_pod_status_phase). */
    podsRunning: number | null;
    nodes: { ready: number; total: number };
  };
  source: {
    prometheus: string;
    kubeconfig: string;
  };
  errors: string[];
  /** Metrics kept from an earlier successful read because the latest fetch could not refresh them. */
  stale?: Partial<Record<'cpu' | 'ram' | 'disk' | 'pods' | 'nodes', boolean>>;
}

export const DEFAULT_PROMETHEUS: Required<PrometheusOptions> = {
  namespace: 'monitoring',
  service: 'monitoring-kube-prometheus-prometheus',
  port: 9090,
};

export const DASHBOARD_REFRESH_SECONDS = 2;

export const PROMETHEUS_QUERIES = {
  /**
   * CPU busy percentage across the whole cluster, instant rate: irate looks only at the
   * last two node-exporter scrapes (~30 s), so it reacts on every new sample instead of
   * smoothing over a longer window. The 2m lookback simply tolerates a missed scrape.
   */
  cpu: '100 * sum(irate(node_cpu_seconds_total{mode!="idle"}[2m])) / sum(irate(node_cpu_seconds_total[2m]))',
  /** Used memory percentage across all nodes. */
  ram: '100 * (1 - sum(node_memory_MemAvailable_bytes) / sum(node_memory_MemTotal_bytes))',
  /** Root filesystem usage, weighted by size across all nodes. */
  disk: '100 * (1 - sum(node_filesystem_avail_bytes{mountpoint="/"}) / sum(node_filesystem_size_bytes{mountpoint="/"}))',
  /**
   * Number of pods in Running phase right now.
   * The second branch returns 0 when kube-state-metrics is present but no pod is Running;
   * if kube-state-metrics is missing entirely the query is empty (metric unavailable, not 0).
   */
  pods: 'count(kube_pod_status_phase{phase="Running"} == 1) or (count(kube_pod_status_phase) * 0)',
} as const;

interface PrometheusResponse {
  status?: string;
  error?: string;
  errorType?: string;
  data?: {
    resultType?: string;
    result?: Array<{ metric?: Record<string, string>; value?: [number, string] }>;
  };
}

interface VersionInfo {
  gitVersion?: string;
}

interface KubeNode {
  status?: { conditions?: Array<{ type?: string; status?: string }> };
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) throw new Error('valore non numerico');
  return Math.round(Math.min(100, Math.max(0, value)) * 100) / 100;
}

export function parsePrometheusNumber(payload: PrometheusResponse): number {
  if (!payload || payload.status !== 'success') {
    throw new Error(payload?.error ?? `risposta Prometheus non valida (${payload?.status ?? 'vuota'})`);
  }
  const result = payload.data?.result ?? [];
  const raw = result[0]?.value?.[1];
  if (raw === undefined) throw new Error('nessun dato restituito da Prometheus');
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) throw new Error(`valore Prometheus non numerico: ${raw}`);
  return value;
}

export function parsePrometheusScalar(payload: PrometheusResponse): number {
  return clampPercent(parsePrometheusNumber(payload));
}

export async function queryPrometheus(
  client: KubeClient,
  query: string,
  options: PrometheusOptions = {},
): Promise<number> {
  const namespace = options.namespace?.trim() || DEFAULT_PROMETHEUS.namespace;
  const service = options.service?.trim() || DEFAULT_PROMETHEUS.service;
  const port = options.port ?? DEFAULT_PROMETHEUS.port;
  const path =
    `/api/v1/namespaces/${encodeURIComponent(namespace)}/services/${encodeURIComponent(service)}:${port}` +
    `/proxy/api/v1/query?query=${encodeURIComponent(query)}`;
  const payload = await client.request<PrometheusResponse>('GET', path);
  return parsePrometheusScalar(payload);
}

export async function queryPrometheusCount(
  client: KubeClient,
  query: string,
  options: PrometheusOptions = {},
): Promise<number> {
  const namespace = options.namespace?.trim() || DEFAULT_PROMETHEUS.namespace;
  const service = options.service?.trim() || DEFAULT_PROMETHEUS.service;
  const port = options.port ?? DEFAULT_PROMETHEUS.port;
  const path =
    `/api/v1/namespaces/${encodeURIComponent(namespace)}/services/${encodeURIComponent(service)}:${port}` +
    `/proxy/api/v1/query?query=${encodeURIComponent(query)}`;
  const payload = await client.request<PrometheusResponse>('GET', path);
  const value = parsePrometheusNumber(payload);
  if (value < 0) throw new Error(`valore Prometheus negativo: ${value}`);
  return Math.round(value);
}

/**
 * Merge a fresh (possibly partial) metrics result with the last good one.
 * A metric that is missing in `next` keeps its previous value and is marked stale.
 * Zero is a valid value and is never overwritten by an older value.
 */
export function mergeDashboardMetrics(
  previous: DashboardMetrics | undefined,
  next: DashboardMetrics,
): DashboardMetrics {
  if (!previous) return next;
  const metrics = {
    ...next.metrics,
    nodes: { ...next.metrics.nodes },
  };
  const stale: NonNullable<DashboardMetrics['stale']> = {};
  if (next.metrics.cpuPercent === null && previous.metrics.cpuPercent !== null) {
    metrics.cpuPercent = previous.metrics.cpuPercent;
    stale.cpu = true;
  }
  if (next.metrics.ramPercent === null && previous.metrics.ramPercent !== null) {
    metrics.ramPercent = previous.metrics.ramPercent;
    stale.ram = true;
  }
  if (next.metrics.diskPercent === null && previous.metrics.diskPercent !== null) {
    metrics.diskPercent = previous.metrics.diskPercent;
    stale.disk = true;
  }
  if (next.metrics.podsRunning === null && previous.metrics.podsRunning !== null) {
    metrics.podsRunning = previous.metrics.podsRunning;
    stale.pods = true;
  }
  if (next.metrics.nodes.total === 0 && previous.metrics.nodes.total > 0) {
    metrics.nodes = { ...previous.metrics.nodes };
    stale.nodes = true;
  }
  const merged: DashboardMetrics = {
    ...next,
    cluster: next.cluster ?? previous.cluster,
    metrics,
  };
  if (Object.keys(stale).length > 0) merged.stale = stale;
  else delete merged.stale;
  return merged;
}

function isNodeReady(node: KubeNode): boolean {
  return (node.status?.conditions ?? []).some((c) => c.type === 'Ready' && c.status === 'True');
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function emptyMetrics(): DashboardMetrics['metrics'] {
  return { cpuPercent: null, ramPercent: null, diskPercent: null, podsRunning: null, nodes: { ready: 0, total: 0 } };
}

/**
 * Collects everything the dashboard shows. Never throws: load errors and
 * partial failures are reported in `errors`.
 */
export async function getDashboardMetrics(
  target: KubeTarget = {},
  prometheus: PrometheusOptions = {},
): Promise<DashboardMetrics> {
  const namespace = prometheus.namespace?.trim() || DEFAULT_PROMETHEUS.namespace;
  const service = prometheus.service?.trim() || DEFAULT_PROMETHEUS.service;
  const port = prometheus.port ?? DEFAULT_PROMETHEUS.port;
  const source = {
    prometheus: `${namespace}/${service}:${port}`,
    kubeconfig: target.kubeconfig?.trim() || process.env.KUBECONFIG?.trim() || '~/.kube/config',
  };
  const base: DashboardMetrics = {
    ok: false,
    timestamp: new Date().toISOString(),
    refreshSeconds: DASHBOARD_REFRESH_SECONDS,
    cluster: null,
    metrics: emptyMetrics(),
    source,
    errors: [],
  };

  let client: KubeClient;
  try {
    client = await KubeClient.load(target);
  } catch (error) {
    base.errors.push(errorText(error));
    return base;
  }
  base.cluster = {
    context: client.contextName,
    clusterName: client.clusterName,
    server: client.server,
    version: null,
    distribution: null,
  };
  base.source.kubeconfig = client.kubeconfigFiles.join(', ') || source.kubeconfig;

  const [versionResult, nodesResult, cpuResult, ramResult, diskResult, podsResult] = await Promise.allSettled([
    client.request<VersionInfo>('GET', '/version'),
    client.request<{ items?: KubeNode[] }>('GET', '/api/v1/nodes'),
    queryPrometheus(client, PROMETHEUS_QUERIES.cpu, prometheus),
    queryPrometheus(client, PROMETHEUS_QUERIES.ram, prometheus),
    queryPrometheus(client, PROMETHEUS_QUERIES.disk, prometheus),
    queryPrometheusCount(client, PROMETHEUS_QUERIES.pods, prometheus),
  ]);

  if (versionResult.status === 'fulfilled') {
    const version = versionResult.value?.gitVersion ?? null;
    base.cluster.version = version;
    base.cluster.distribution = version && /k3s/i.test(version) ? 'k3s' : 'kubernetes';
  } else {
    base.errors.push(`Versione cluster: ${errorText(versionResult.reason)}`);
  }

  if (nodesResult.status === 'fulfilled') {
    const nodes = nodesResult.value?.items ?? [];
    base.metrics.nodes.total = nodes.length;
    base.metrics.nodes.ready = nodes.filter(isNodeReady).length;
  } else {
    base.errors.push(`Nodi: ${errorText(nodesResult.reason)}`);
  }

  const assign = (label: string, result: PromiseSettledResult<number>, key: 'cpuPercent' | 'ramPercent' | 'diskPercent') => {
    if (result.status === 'fulfilled') base.metrics[key] = result.value;
    else base.errors.push(`${label}: ${errorText(result.reason)}`);
  };
  assign('CPU', cpuResult, 'cpuPercent');
  assign('RAM', ramResult, 'ramPercent');
  assign('Disco', diskResult, 'diskPercent');
  if (podsResult.status === 'fulfilled') base.metrics.podsRunning = podsResult.value;
  else base.errors.push(`Pod attivi: ${errorText(podsResult.reason)}`);

  base.ok =
    base.errors.length === 0 &&
    base.metrics.cpuPercent !== null &&
    base.metrics.ramPercent !== null &&
    base.metrics.diskPercent !== null &&
    base.metrics.podsRunning !== null &&
    base.metrics.nodes.total > 0;
  base.timestamp = new Date().toISOString();
  return base;
}
