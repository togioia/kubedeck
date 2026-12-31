/**
 * Read-only diagnostics used by the property inspector "Test connection" button.
 * It never writes to the cluster and never returns tokens or credentials.
 */
import { KubeClient, type KubeTarget } from './client.js';
import {
  PROMETHEUS_QUERIES,
  queryPrometheus,
  queryPrometheusCount,
  type PrometheusOptions,
} from './metrics.js';

export type DiagnosticStepId = 'kubeconfig' | 'api' | 'prometheus';
export type DiagnosticMetricId = 'cpu' | 'ram' | 'storage' | 'pods';

export interface DiagnosticStep {
  id: DiagnosticStepId;
  ok: boolean;
  message: string;
}

export interface DiagnosticMetric {
  id: DiagnosticMetricId;
  ok: boolean;
  value?: number;
  error?: string;
}

export interface ConnectionTestResult {
  ok: boolean;
  contextName?: string;
  clusterName?: string;
  server?: string;
  version?: string;
  steps: DiagnosticStep[];
  metrics?: DiagnosticMetric[];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function testConnection(
  target: KubeTarget,
  options: { prometheus?: PrometheusOptions } = {},
): Promise<ConnectionTestResult> {
  const steps: DiagnosticStep[] = [];
  let client: KubeClient;
  try {
    client = await KubeClient.load(target);
  } catch (error) {
    steps.push({ id: 'kubeconfig', ok: false, message: messageOf(error) });
    return { ok: false, steps };
  }

  steps.push({
    id: 'kubeconfig',
    ok: true,
    message: `Context "${client.contextName}" → cluster "${client.clusterName}" (${client.server})`,
  });

  let version: string | undefined;
  let apiOk = true;
  let apiMessage = '';
  try {
    const info = await client.request<{ gitVersion?: string }>('GET', '/version');
    version = info?.gitVersion;
  } catch (error) {
    apiOk = false;
    apiMessage = messageOf(error);
  }
  if (apiOk) {
    try {
      await client.request('GET', '/api/v1/nodes?limit=1');
      apiMessage = `Connected · Kubernetes ${version ?? 'unknown version'}`;
    } catch (error) {
      apiOk = false;
      apiMessage = messageOf(error);
    }
  }
  steps.push({ id: 'api', ok: apiOk, message: apiMessage });

  let metrics: DiagnosticMetric[] | undefined;
  if (options.prometheus && !apiOk) {
    steps.push({
      id: 'prometheus',
      ok: false,
      message: 'Metrics not checked: the Kubernetes API is not reachable through this context',
    });
  } else if (options.prometheus) {
    const settled = await Promise.allSettled([
      queryPrometheus(client, PROMETHEUS_QUERIES.cpu, options.prometheus),
      queryPrometheus(client, PROMETHEUS_QUERIES.ram, options.prometheus),
      queryPrometheus(client, PROMETHEUS_QUERIES.disk, options.prometheus),
      queryPrometheusCount(client, PROMETHEUS_QUERIES.pods, options.prometheus),
    ]);
    const ids: DiagnosticMetricId[] = ['cpu', 'ram', 'storage', 'pods'];
    metrics = settled.map((result, index) =>
      result.status === 'fulfilled'
        ? { id: ids[index], ok: true, value: result.value }
        : { id: ids[index], ok: false, error: messageOf(result.reason) },
    );
    const failing = metrics.filter((metric) => !metric.ok).map((metric) => metric.id);
    steps.push({
      id: 'prometheus',
      ok: failing.length === 0,
      message:
        failing.length === 0
          ? 'All four metrics answered'
          : failing.length === metrics.length
            ? 'Prometheus unreachable or missing node-exporter / kube-state-metrics'
            : `Some metrics unavailable: ${failing.join(', ')}`,
    });
  }

  return {
    ok: steps.every((step) => step.ok),
    contextName: client.contextName,
    clusterName: client.clusterName,
    server: client.server,
    version,
    steps,
    metrics,
  };
}
