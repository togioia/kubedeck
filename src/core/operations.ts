/**
 * Kubernetes operations used by the deck plugin and the CLI.
 * All functions work against any Kubernetes cluster (k3s, kind, EKS, GKE, ...).
 */
import { KubeClient, KubeApiError, type KubeTarget } from './client.js';
import { KubeconfigError } from './kubeconfig.js';

export type Severity = 'ok' | 'warn' | 'error';

export interface ClusterSummary {
  reachable: boolean;
  severity: Severity;
  error?: string;
  contextName: string | null;
  clusterName: string | null;
  server: string | null;
  version: string | null;
  distribution: 'k3s' | 'kubernetes' | null;
  nodes: { total: number; ready: number };
  pods: { total: number; running: number; pending: number; failed: number; unknown: number; issues: number };
  warnings: number;
  checkedAt: string;
}

export interface RestartResult {
  namespace: string;
  deployment: string;
  restartedAt: string;
}

export interface ScaleResult {
  namespace: string;
  deployment: string;
  previous: number;
  replicas: number;
}

export interface CronJobResult {
  namespace: string;
  cronjob: string;
  suspended: boolean;
}

export interface TriggerResult {
  namespace: string;
  cronjob: string;
  jobName: string;
}

export class OperationInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OperationInputError';
  }
}

const WARNING_WINDOW_MS = 15 * 60 * 1000;
const PAGE_LIMIT = 500;
const MAX_PAGES = 40;
const BAD_WAITING_REASONS = new Set([
  'CrashLoopBackOff',
  'ImagePullBackOff',
  'ErrImagePull',
  'CreateContainerConfigError',
  'CreateContainerError',
  'InvalidImageName',
  'RunContainerError',
]);

const DNS_SUBDOMAIN = /^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/;

function assertName(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new OperationInputError(`${label} mancante nelle impostazioni del tasto.`);
  if (text.length > 253 || !DNS_SUBDOMAIN.test(text)) {
    throw new OperationInputError(`${label} non valido: "${text}" (ammessi a-z, 0-9, "-" e ".").`);
  }
  return text;
}

function enc(segment: string): string {
  return encodeURIComponent(segment);
}

interface ListResponse<T> {
  items?: T[];
  metadata?: { continue?: string };
}

async function listAll<T>(
  client: KubeClient,
  apiPath: string,
  query: Record<string, string> = {},
): Promise<T[]> {
  const items: T[] = [];
  let continueToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const params = new URLSearchParams({ limit: String(PAGE_LIMIT), ...query });
    if (continueToken) params.set('continue', continueToken);
    const response = await client.request<ListResponse<T>>('GET', `${apiPath}?${params.toString()}`);
    if (Array.isArray(response?.items)) items.push(...response.items);
    continueToken = response?.metadata?.continue;
    if (!continueToken) break;
  }
  return items;
}

interface VersionInfo {
  gitVersion?: string;
  major?: string;
  minor?: string;
}

interface KubeNode {
  metadata?: { name?: string };
  status?: {
    conditions?: Array<{ type?: string; status?: string }>;
  };
}

interface KubePod {
  metadata?: { name?: string; namespace?: string };
  status?: {
    phase?: string;
    containerStatuses?: Array<{ state?: { waiting?: { reason?: string } } }>;
    initContainerStatuses?: Array<{ state?: { waiting?: { reason?: string } } }>;
  };
}

interface KubeEvent {
  type?: string;
  lastTimestamp?: string;
  eventTime?: string;
  firstTimestamp?: string;
  series?: { lastObservedTime?: string };
  metadata?: { creationTimestamp?: string };
}

interface KubeDeployment {
  metadata?: { name?: string };
  spec?: { replicas?: number };
}

interface KubeCronJob {
  metadata?: { name?: string };
  spec?: {
    suspend?: boolean;
    jobTemplate?: {
      metadata?: { labels?: Record<string, string>; annotations?: Record<string, string> };
      spec?: Record<string, unknown>;
    };
  };
}

function nodeIsReady(node: KubeNode): boolean {
  return (node.status?.conditions ?? []).some((c) => c.type === 'Ready' && c.status === 'True');
}

function podHasBadWaiting(pod: KubePod): boolean {
  const statuses = [...(pod.status?.containerStatuses ?? []), ...(pod.status?.initContainerStatuses ?? [])];
  return statuses.some((cs) => {
    const reason = cs.state?.waiting?.reason;
    return typeof reason === 'string' && BAD_WAITING_REASONS.has(reason);
  });
}

function eventTimestamp(event: KubeEvent): number | undefined {
  const candidates = [
    event.lastTimestamp,
    event.series?.lastObservedTime,
    event.eventTime,
    event.firstTimestamp,
    event.metadata?.creationTimestamp,
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const parsed = Date.parse(candidate);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function friendlyLoadError(error: unknown): string {
  if (error instanceof KubeconfigError) return error.message;
  return error instanceof Error ? error.message : String(error);
}

function baseSummary(): ClusterSummary {
  return {
    reachable: false,
    severity: 'error',
    contextName: null,
    clusterName: null,
    server: null,
    version: null,
    distribution: null,
    nodes: { total: 0, ready: 0 },
    pods: { total: 0, running: 0, pending: 0, failed: 0, unknown: 0, issues: 0 },
    warnings: 0,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Read-only health snapshot. Never throws: failures are reported inside the summary.
 */
export async function getClusterSummary(target: KubeTarget = {}): Promise<ClusterSummary> {
  const summary = baseSummary();
  let client: KubeClient;
  try {
    client = await KubeClient.load(target);
  } catch (error) {
    summary.error = friendlyLoadError(error);
    return summary;
  }
  summary.contextName = client.contextName;
  summary.clusterName = client.clusterName;
  summary.server = client.server;

  let versionInfo: VersionInfo;
  try {
    versionInfo = await client.request<VersionInfo>('GET', '/version');
  } catch (error) {
    summary.error = error instanceof Error ? error.message : String(error);
    return summary;
  }
  summary.reachable = true;
  summary.version = versionInfo?.gitVersion ?? null;
  summary.distribution = summary.version && /k3s/i.test(summary.version) ? 'k3s' : 'kubernetes';

  const [nodesResult, podsResult, eventsResult] = await Promise.allSettled([
    listAll<KubeNode>(client, '/api/v1/nodes'),
    listAll<KubePod>(client, '/api/v1/pods'),
    listAll<KubeEvent>(client, '/api/v1/events', { fieldSelector: 'type=Warning' }),
  ]);

  const degraded: string[] = [];
  if (nodesResult.status === 'fulfilled') {
    const nodes = nodesResult.value;
    summary.nodes.total = nodes.length;
    summary.nodes.ready = nodes.filter(nodeIsReady).length;
  } else {
    degraded.push(`nodi: ${nodesResult.reason instanceof Error ? nodesResult.reason.message : String(nodesResult.reason)}`);
  }

  if (podsResult.status === 'fulfilled') {
    const pods = podsResult.value;
    summary.pods.total = pods.length;
    let issues = 0;
    for (const pod of pods) {
      const phase = pod.status?.phase ?? 'Unknown';
      if (phase === 'Running') summary.pods.running += 1;
      else if (phase === 'Pending') summary.pods.pending += 1;
      else if (phase === 'Failed') summary.pods.failed += 1;
      else if (phase === 'Unknown') summary.pods.unknown += 1;
      const abnormalPhase = phase === 'Pending' || phase === 'Failed' || phase === 'Unknown';
      if (abnormalPhase || podHasBadWaiting(pod)) issues += 1;
    }
    summary.pods.issues = issues;
  } else {
    degraded.push(`pod: ${podsResult.reason instanceof Error ? podsResult.reason.message : String(podsResult.reason)}`);
  }

  if (eventsResult.status === 'fulfilled') {
    const now = Date.now();
    summary.warnings = eventsResult.value.filter((event) => {
      if (event.type !== undefined && event.type !== 'Warning') return false;
      const ts = eventTimestamp(event);
      return ts === undefined || now - ts <= WARNING_WINDOW_MS;
    }).length;
  } else {
    degraded.push(`eventi: ${eventsResult.reason instanceof Error ? eventsResult.reason.message : String(eventsResult.reason)}`);
  }

  summary.checkedAt = new Date().toISOString();

  if (degraded.length > 0) {
    summary.severity = 'warn';
    summary.error = `Dati parziali (${degraded.join('; ')})`;
  } else if (summary.nodes.total === 0) {
    summary.severity = 'error';
    summary.error = 'Nessun nodo restituito dal cluster.';
  } else if (summary.nodes.ready < summary.nodes.total) {
    summary.severity = 'error';
  } else if (summary.pods.failed > 0) {
    summary.severity = 'error';
  } else if (summary.pods.issues > 0 || summary.warnings > 0) {
    summary.severity = 'warn';
  } else {
    summary.severity = 'ok';
  }

  return summary;
}

/**
 * kubectl rollout restart equivalent: bumps the restartedAt annotation on the pod template.
 */
export async function restartDeployment(
  target: KubeTarget,
  deploymentInput: string,
  namespaceInput?: string,
): Promise<RestartResult> {
  const deployment = assertName(deploymentInput, 'Deployment');
  const client = await KubeClient.load(target);
  const namespace = assertName(client.namespaceOr(namespaceInput), 'Namespace');
  const restartedAt = new Date().toISOString();
  await client.request(
    'PATCH',
    `/apis/apps/v1/namespaces/${enc(namespace)}/deployments/${enc(deployment)}`,
    {
      contentType: 'application/merge-patch+json',
      body: {
        spec: {
          template: {
            metadata: {
              annotations: { 'kubectl.kubernetes.io/restartedAt': restartedAt },
            },
          },
        },
      },
    },
  );
  return { namespace, deployment, restartedAt };
}

export interface ScaleOptions {
  mode: 'up' | 'down' | 'set';
  step?: number;
  replicas?: number;
}

export async function scaleDeployment(
  target: KubeTarget,
  deploymentInput: string,
  options: ScaleOptions,
  namespaceInput?: string,
): Promise<ScaleResult> {
  const deployment = assertName(deploymentInput, 'Deployment');
  const client = await KubeClient.load(target);
  const namespace = assertName(client.namespaceOr(namespaceInput), 'Namespace');
  const path = `/apis/apps/v1/namespaces/${enc(namespace)}/deployments/${enc(deployment)}`;
  const current = await client.request<KubeDeployment>('GET', path);
  const previous = typeof current?.spec?.replicas === 'number' ? current.spec.replicas : 1;
  let replicas: number;
  if (options.mode === 'set') {
    const value = Number(options.replicas);
    if (!Number.isInteger(value) || value < 0 || value > 10_000) {
      throw new OperationInputError('Repliche non valide: usa un intero tra 0 e 10000.');
    }
    replicas = value;
  } else {
    const step = options.step === undefined ? 1 : Number(options.step);
    if (!Number.isInteger(step) || step < 1 || step > 1_000) {
      throw new OperationInputError('Step non valido: usa un intero tra 1 e 1000.');
    }
    replicas = options.mode === 'up' ? previous + step : Math.max(0, previous - step);
  }
  await client.request<string | KubeDeployment>('PATCH', path, {
    contentType: 'application/merge-patch+json',
    body: { spec: { replicas } },
  });
  return { namespace, deployment, previous, replicas };
}

export async function toggleCronJobSuspend(
  target: KubeTarget,
  cronjobInput: string,
  namespaceInput?: string,
): Promise<CronJobResult> {
  const cronjob = assertName(cronjobInput, 'CronJob');
  const client = await KubeClient.load(target);
  const namespace = assertName(client.namespaceOr(namespaceInput), 'Namespace');
  const path = `/apis/batch/v1/namespaces/${enc(namespace)}/cronjobs/${enc(cronjob)}`;
  const current = await client.request<KubeCronJob>('GET', path);
  const suspended = current?.spec?.suspend === true;
  const next = !suspended;
  await client.request('PATCH', path, {
    contentType: 'application/merge-patch+json',
    body: { spec: { suspend: next } },
  });
  return { namespace, cronjob, suspended: next };
}

/**
 * kubectl create job --from=cronjob/<name> equivalent.
 */
export async function triggerCronJob(
  target: KubeTarget,
  cronjobInput: string,
  namespaceInput?: string,
): Promise<TriggerResult> {
  const cronjob = assertName(cronjobInput, 'CronJob');
  const client = await KubeClient.load(target);
  const namespace = assertName(client.namespaceOr(namespaceInput), 'Namespace');
  const path = `/apis/batch/v1/namespaces/${enc(namespace)}/cronjobs/${enc(cronjob)}`;
  const current = await client.request<KubeCronJob>('GET', path);
  const template = current?.spec?.jobTemplate;
  if (!template?.spec) {
    throw new KubeApiError(`Il CronJob "${cronjob}" non ha jobTemplate.spec.`);
  }
  const metadata: Record<string, unknown> = {
    generateName: `${cronjob}-manual-`,
    namespace,
  };
  if (template.metadata?.labels && Object.keys(template.metadata.labels).length > 0) {
    metadata.labels = template.metadata.labels;
  }
  const job = await client.request<{ metadata?: { name?: string } }>(
    'POST',
    `/apis/batch/v1/namespaces/${enc(namespace)}/jobs`,
    {
      body: {
        apiVersion: 'batch/v1',
        kind: 'Job',
        metadata,
        spec: template.spec,
      },
    },
  );
  return { namespace, cronjob, jobName: job?.metadata?.name ?? `${cronjob}-manual-*` };
}
