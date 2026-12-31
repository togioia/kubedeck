/**
 * KubeDeck — Ulanzi Studio / Taurilanzi plugin entry point.
 *
 * Runs as a local Node.js process started by the deck host. It never installs
 * anything in the cluster: it only reads the computer's kubeconfig and calls
 * the Kubernetes API server.
 */
// @ts-ignore Ulanzi's Node SDK ships as plain ESM JavaScript.
import UlanziApi from '../../plugin/vendor/ulanzi-node/index.js';
import {
  getClusterSummary,
  restartDeployment,
  scaleDeployment,
  toggleCronJobSuspend,
  triggerCronJob,
  type ClusterSummary,
} from '../core/operations.js';
import {
  DASHBOARD_REFRESH_SECONDS,
  getDashboardMetrics,
  mergeDashboardMetrics,
  type DashboardMetrics,
} from '../core/metrics.js';
import { testConnection } from '../core/diagnostics.js';
import { listKubeconfigContexts } from '../core/kubeconfig.js';
import {
  clipText,
  renderActionCard,
  renderDashboardCard,
  renderMetricTile,
  renderStatusCard,
  svgToDataUrl,
  type ActionIcon,
  type MetricKind,
} from '../core/render.js';

const PLUGIN_UUID = 'com.algios.ulanzideck.kubedeck';

const ACTION_UUID = {
  status: `${PLUGIN_UUID}.clusterstatus`,
  dashboard: `${PLUGIN_UUID}.clusterdashboard`,
  cpu: `${PLUGIN_UUID}.metric.cpu`,
  ram: `${PLUGIN_UUID}.metric.ram`,
  disk: `${PLUGIN_UUID}.metric.disk`,
  nodes: `${PLUGIN_UUID}.metric.nodes`,
  pods: `${PLUGIN_UUID}.metric.pods`,
  restart: `${PLUGIN_UUID}.restartdeployment`,
  scale: `${PLUGIN_UUID}.scaledeployment`,
  cronjob: `${PLUGIN_UUID}.cronjob`,
} as const;

type ActionKind = keyof typeof ACTION_UUID;

const KIND_BY_UUID = new Map<string, ActionKind>(
  (Object.entries(ACTION_UUID) as Array<[ActionKind, string]>).map(([kind, uuid]) => [uuid, kind]),
);

function isMetricKind(kind: ActionKind): kind is MetricKind {
  return kind === 'cpu' || kind === 'ram' || kind === 'disk' || kind === 'nodes' || kind === 'pods';
}

interface BaseSettings {
  kubeconfig: string;
  context: string;
  namespace: string;
}

interface PollingSettings extends BaseSettings {
  layout: 'auto' | 'square' | 'wide';
  refreshSeconds: number;
}

interface StatusSettings extends PollingSettings {}

interface DashboardSettings extends PollingSettings {
  promNamespace: string;
  promService: string;
  promPort: number;
}

interface RestartSettings extends BaseSettings {
  deployment: string;
  holdMs: number;
}

interface ScaleSettings extends BaseSettings {
  deployment: string;
  mode: 'up' | 'down' | 'set';
  step: number;
  replicas: number;
}

interface CronJobSettings extends BaseSettings {
  cronjob: string;
  operation: 'toggle' | 'trigger';
  holdMs: number;
}

type Settings = StatusSettings | DashboardSettings | RestartSettings | ScaleSettings | CronJobSettings;

function log(...args: unknown[]): void {
  console.log('[kubedeck]', ...args);
}

function settingsText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value === undefined || value === null ? '' : String(value).trim();
}

function settingsInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

function settingsChoice<T extends string>(value: unknown, choices: readonly T[], fallback: T): T {
  const text = settingsText(value).toLowerCase();
  return (choices as readonly string[]).includes(text) ? (text as T) : fallback;
}

function baseSettings(raw: Record<string, unknown>): BaseSettings {
  return {
    kubeconfig: settingsText(raw.kubeconfig),
    context: settingsText(raw.context),
    namespace: settingsText(raw.namespace),
  };
}

function normalizeSettings(kind: ActionKind, param: unknown): Settings {
  const raw = (param && typeof param === 'object' ? param : {}) as Record<string, unknown>;
  const base = baseSettings(raw);
  switch (kind) {
    case 'status':
      return {
        ...base,
        layout: settingsChoice(raw.layout, ['auto', 'square', 'wide'] as const, 'auto'),
        refreshSeconds: settingsInt(raw.refreshSeconds, 15, 5, 300),
      };
    case 'dashboard':
    case 'cpu':
    case 'ram':
    case 'disk':
    case 'nodes':
    case 'pods':
      return {
        ...base,
        layout: settingsChoice(raw.layout, ['auto', 'square', 'wide'] as const, 'auto'),
        refreshSeconds: settingsInt(raw.refreshSeconds, 2, 2, 300),
        promNamespace: settingsText(raw.promNamespace),
        promService: settingsText(raw.promService),
        promPort: settingsInt(raw.promPort, 9090, 1, 65535),
      };
    case 'restart':
      return {
        ...base,
        deployment: settingsText(raw.deployment),
        holdMs: settingsInt(raw.holdMs, 700, 400, 3000),
      };
    case 'scale':
      return {
        ...base,
        deployment: settingsText(raw.deployment),
        mode: settingsChoice(raw.mode, ['up', 'down', 'set'] as const, 'up'),
        step: settingsInt(raw.step, 1, 1, 1000),
        replicas: settingsInt(raw.replicas, 1, 0, 10_000),
      };
    case 'cronjob':
      return {
        ...base,
        cronjob: settingsText(raw.cronjob),
        operation: settingsChoice(raw.operation, ['toggle', 'trigger'] as const, 'toggle'),
        holdMs: settingsInt(raw.holdMs, 700, 400, 3000),
      };
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatHold(ms: number): string {
  const seconds = ms / 1000;
  return `${Number.isInteger(seconds) ? seconds.toFixed(0) : seconds.toFixed(1)}s`;
}

// One shared poller per configuration feeds all metric tiles of the current page
// (CPU, RAM, Storage, Nodes, Pods, Dashboard): one request at a time, no overlapping
// fetches, and polling stops when every tile of that configuration is hidden.
interface MetricsWatcher {
  refreshSeconds(): number;
  applyMetrics(data: DashboardMetrics): void;
}

class MetricsGroup {
  private readonly watchers = new Set<MetricsWatcher>();
  private timer?: NodeJS.Timeout;
  private inflight: Promise<DashboardMetrics> | null = null;
  private last?: DashboardMetrics;
  private intervalMs = 0;

  constructor(
    readonly key: string,
    private readonly settings: DashboardSettings,
  ) {}

  subscribe(watcher: MetricsWatcher): void {
    const wasEmpty = this.watchers.size === 0;
    this.watchers.add(watcher);
    this.reschedule();
    if (this.last) {
      watcher.applyMetrics(this.last);
    } else if (wasEmpty || !this.inflight) {
      void this.refresh();
    }
  }

  unsubscribe(watcher: MetricsWatcher): void {
    if (!this.watchers.delete(watcher)) return;
    if (this.watchers.size === 0) {
      this.stop();
      this.last = undefined;
      if (metricsGroups.get(this.key) === this) metricsGroups.delete(this.key);
    } else {
      this.reschedule();
    }
  }

  refresh(): Promise<DashboardMetrics> {
    if (this.inflight) return this.inflight;
    const settings = this.settings;
    const request = getDashboardMetrics(
      { kubeconfig: settings.kubeconfig || undefined, context: settings.context || undefined },
      {
        namespace: settings.promNamespace || undefined,
        service: settings.promService || undefined,
        port: settings.promPort || undefined,
      },
    )
      .then((data) => {
        const merged = mergeDashboardMetrics(this.last, data);
        this.last = merged;
        for (const watcher of [...this.watchers]) watcher.applyMetrics(merged);
        return merged;
      })
      .catch((error) => {
        log('metrics refresh failed:', errorMessage(error));
        const fallback: DashboardMetrics = {
          ok: false,
          timestamp: new Date().toISOString(),
          refreshSeconds: DASHBOARD_REFRESH_SECONDS,
          cluster: this.last?.cluster ?? null,
          metrics: { cpuPercent: null, ramPercent: null, diskPercent: null, podsRunning: null, nodes: { ready: 0, total: 0 } },
          source: { prometheus: '', kubeconfig: '' },
          errors: [errorMessage(error)],
        };
        const merged = mergeDashboardMetrics(this.last, fallback);
        this.last = merged;
        for (const watcher of [...this.watchers]) watcher.applyMetrics(merged);
        return merged;
      })
      .finally(() => {
        this.inflight = null;
      });
    this.inflight = request;
    return request;
  }

  private reschedule(): void {
    if (this.watchers.size === 0) {
      this.stop();
      return;
    }
    const minSeconds = Math.min(...[...this.watchers].map((watcher) => watcher.refreshSeconds()));
    const intervalMs = Math.max(2_000, Math.round(minSeconds * 1000));
    if (this.timer && intervalMs === this.intervalMs) return;
    if (this.timer) clearInterval(this.timer);
    this.intervalMs = intervalMs;
    this.timer = setInterval(() => {
      if (this.watchers.size > 0) void this.refresh();
      else this.stop();
    }, intervalMs);
    this.timer.unref?.();
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.intervalMs = 0;
  }
}

const metricsGroups = new Map<string, MetricsGroup>();

function metricsGroupFor(settings: DashboardSettings): MetricsGroup {
  const key = [
    settings.kubeconfig,
    settings.context,
    settings.promNamespace,
    settings.promService,
    settings.promPort,
  ].join('|');
  let group = metricsGroups.get(key);
  if (!group) {
    group = new MetricsGroup(key, settings);
    metricsGroups.set(key, group);
  }
  return group;
}

class DeckAction {
  private readonly api: any;
  private readonly context: string;
  private readonly kind: ActionKind;
  private readonly key: string;
  private settings: Settings;
  private active = true;
  private destroyed = false;
  private pollTimer?: NodeJS.Timeout;
  private revertTimer?: NodeJS.Timeout;
  private transientTimer?: NodeJS.Timeout;
  private refreshing: Promise<void> | null = null;
  private metricsGroup?: MetricsGroup;
  private busy = false;
  private downAt?: number;
  private lastSummary?: ClusterSummary;
  private lastDashboard?: DashboardMetrics;

  private isMetricsKind(): boolean {
    return this.kind === 'dashboard' || isMetricKind(this.kind);
  }

  constructor(api: any, context: string, kind: ActionKind, key: string) {
    this.api = api;
    this.context = context;
    this.kind = kind;
    this.key = key;
    this.settings = normalizeSettings(kind, {});
  }

  init(param: unknown): void {
    this.settings = normalizeSettings(this.kind, param);
    this.active = true;
    if (this.kind === 'status') {
      this.startPolling();
    } else if (this.isMetricsKind()) {
      this.subscribeMetrics();
    } else {
      this.renderIdle();
    }
  }

  updateSettings(param: unknown): void {
    if (this.destroyed) return;
    this.settings = normalizeSettings(this.kind, param);
    this.clearTransient();
    this.downAt = undefined;
    if (this.kind === 'status') {
      this.lastSummary = undefined;
      this.startPolling();
    } else if (this.isMetricsKind()) {
      this.unsubscribeMetrics();
      this.lastDashboard = undefined;
      this.subscribeMetrics();
    } else {
      this.renderIdle();
    }
  }

  setActive(active: boolean): void {
    if (this.destroyed) return;
    this.active = active;
    if (this.kind === 'status') {
      if (active) this.startPolling();
      else this.stopPolling();
    } else if (this.isMetricsKind()) {
      if (active) this.subscribeMetrics();
      else this.unsubscribeMetrics();
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.stopPolling();
    this.unsubscribeMetrics();
    this.clearTransient();
    if (this.transientTimer) clearTimeout(this.transientTimer);
    if (this.revertTimer) clearTimeout(this.revertTimer);
    this.transientTimer = undefined;
    this.revertTimer = undefined;
  }

  // ------------------------------------------------------------------ events

  onRun(): void {
    if (this.destroyed || this.busy) return;
    if (this.kind === 'status') {
      void this.refreshStatus(true);
    } else if (this.isMetricsKind()) {
      this.requestMetricsRefresh();
    } else if (this.kind === 'scale') {
      void this.performScale();
    } else if (this.kind === 'cronjob' && (this.settings as CronJobSettings).operation === 'toggle') {
      void this.performCronJobToggle();
    }
    // restart and cronjob-trigger run on release after a long press (keydown/keyup).
  }

  onKeyDown(): void {
    if (this.destroyed || !this.requiresHold()) return;
    this.downAt = Date.now();
    this.clearTransient();
    this.renderHolding();
  }

  onKeyUp(): void {
    if (this.destroyed || !this.requiresHold()) return;
    const downAt = this.downAt;
    this.downAt = undefined;
    const held = downAt ? Date.now() - downAt : 0;
    const holdMs = this.holdMs();
    if (held < holdMs) {
      this.renderShortPressHint();
      return;
    }
    if (this.kind === 'restart') {
      void this.performRestart();
    } else if (this.kind === 'cronjob') {
      void this.performCronJobTrigger();
    }
  }

  // ------------------------------------------------------------- status poll

  private startPolling(): void {
    this.stopPolling();
    if (this.destroyed || this.kind !== 'status') return;
    if (!this.active) return;
    const settings = this.settings as StatusSettings;
    this.pollTimer = setInterval(() => {
      if (this.active) void this.refreshStatus(false);
    }, settings.refreshSeconds * 1000);
    this.pollTimer.unref?.();
    void this.refreshStatus(false);
  }

  // -------------------------------------------------------- shared metrics poll

  refreshSeconds(): number {
    return this.isMetricsKind() ? (this.settings as DashboardSettings).refreshSeconds : 2;
  }

  applyMetrics(data: DashboardMetrics): void {
    if (this.destroyed) return;
    this.lastDashboard = data;
    if (this.kind === 'dashboard') {
      this.sendSvg(renderDashboardCard({ data, wide: this.isWide(), now: new Date() }));
    } else if (isMetricKind(this.kind)) {
      this.sendSvg(renderMetricTile({ metric: this.kind, data, wide: this.isWide(), now: new Date() }));
    }
  }

  private subscribeMetrics(): void {
    if (this.destroyed || !this.active || !this.isMetricsKind() || this.metricsGroup) return;
    const group = metricsGroupFor(this.settings as DashboardSettings);
    this.metricsGroup = group;
    group.subscribe(this);
  }

  private unsubscribeMetrics(): void {
    if (!this.metricsGroup) return;
    this.metricsGroup.unsubscribe(this);
    this.metricsGroup = undefined;
  }

  private requestMetricsRefresh(): void {
    if (!this.metricsGroup) this.subscribeMetrics();
    if (!this.metricsGroup) return;
    void this.metricsGroup.refresh().then((data) => {
      if (!this.destroyed && data.errors.length > 0) {
        this.api.toast(`KubeDeck: ${clipText(data.errors[0], 90)}`);
      }
    });
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  private refreshStatus(manual: boolean): Promise<void> {
    if (this.destroyed) return Promise.resolve();
    if (this.refreshing) return this.refreshing;
    const settings = this.settings as StatusSettings;
    const promise = (async () => {
      const summary = await getClusterSummary({
        kubeconfig: settings.kubeconfig || undefined,
        context: settings.context || undefined,
        namespace: settings.namespace || undefined,
      });
      if (this.destroyed) return;
      this.lastSummary = summary;
      this.sendSvg(renderStatusCard({ summary, wide: this.isWide(), now: new Date() }));
      if (manual && summary.error) {
        this.api.toast(`KubeDeck: ${clipText(summary.error, 90)}`);
      }
    })()
      .catch((error) => {
        log('status refresh failed:', errorMessage(error));
      })
      .finally(() => {
        this.refreshing = null;
      });
    this.refreshing = promise;
    return promise;
  }

  // ---------------------------------------------------------------- actions

  private requiresHold(): boolean {
    if (this.kind === 'restart') return true;
    if (this.kind === 'cronjob') return (this.settings as CronJobSettings).operation === 'trigger';
    return false;
  }

  private holdMs(): number {
    if (this.kind === 'restart') return (this.settings as RestartSettings).holdMs;
    if (this.kind === 'cronjob') return (this.settings as CronJobSettings).holdMs;
    return 700;
  }

  private target() {
    const settings = this.settings;
    return {
      kubeconfig: settings.kubeconfig || undefined,
      context: settings.context || undefined,
      namespace: settings.namespace || undefined,
    };
  }

  private namespaceLabel(): string {
    return this.settings.namespace || 'context namespace';
  }

  private renderHolding(): void {
    const hold = formatHold(this.holdMs());
    if (this.kind === 'restart') {
      const settings = this.settings as RestartSettings;
      this.sendCard({
        icon: 'restart',
        title: 'RESTART',
        subtitle: settings.deployment || 'Not configured',
        footer: 'Release to confirm',
        tone: 'holding',
      });
    } else if (this.kind === 'cronjob') {
      const settings = this.settings as CronJobSettings;
      this.sendCard({
        icon: 'cronjob-trigger',
        title: 'RUN CRONJOB',
        subtitle: settings.cronjob || 'Not configured',
        footer: `Keep holding ${hold}…`,
        tone: 'holding',
      });
    }
  }

  private renderShortPressHint(): void {
    if (this.kind === 'restart') {
      const settings = this.settings as RestartSettings;
      this.sendCard({
        icon: 'restart',
        title: 'HOLD TO RESTART',
        subtitle: settings.deployment || 'Not configured',
        footer: `Hold ${formatHold(settings.holdMs)} to confirm`,
        tone: 'warn',
      });
    } else if (this.kind === 'cronjob') {
      const settings = this.settings as CronJobSettings;
      this.sendCard({
        icon: 'cronjob-trigger',
        title: 'HOLD TO RUN',
        subtitle: settings.cronjob || 'Not configured',
        footer: `Hold ${formatHold(settings.holdMs)} to confirm`,
        tone: 'warn',
      });
    }
    this.scheduleRevert(1600);
  }

  private renderIdle(): void {
    if (this.destroyed) return;
    if (this.kind === 'status') {
      if (this.lastSummary) {
        this.sendSvg(renderStatusCard({ summary: this.lastSummary, wide: this.isWide(), now: new Date() }));
      }
      return;
    }
    if (this.kind === 'dashboard') {
      if (this.lastDashboard) {
        this.sendSvg(renderDashboardCard({ data: this.lastDashboard, wide: this.isWide(), now: new Date() }));
      }
      return;
    }
    if (isMetricKind(this.kind)) {
      if (this.lastDashboard) {
        this.sendSvg(renderMetricTile({ metric: this.kind, data: this.lastDashboard, wide: this.isWide(), now: new Date() }));
      }
      return;
    }
    if (this.kind === 'restart') {
      const settings = this.settings as RestartSettings;
      if (!settings.deployment) {
        this.sendMissing('RESTART', 'Set the deployment in settings', 'restart');
        return;
      }
      this.sendCard({
        icon: 'restart',
        title: 'RESTART',
        subtitle: settings.deployment,
        footer: `Hold ${formatHold(settings.holdMs)} · ${this.namespaceLabel()}`,
        tone: 'idle',
      });
      return;
    }
    if (this.kind === 'scale') {
      const settings = this.settings as ScaleSettings;
      if (!settings.deployment) {
        this.sendMissing('SCALE', 'Set the deployment in settings', 'scale-set');
        return;
      }
      const icon = settings.mode === 'up' ? 'scale-up' : settings.mode === 'down' ? 'scale-down' : 'scale-set';
      const title = settings.mode === 'up' ? 'SCALE UP' : settings.mode === 'down' ? 'SCALE DOWN' : 'SET REPLICAS';
      const footer =
        settings.mode === 'set'
          ? `Tap → ${settings.replicas} replicas · ${this.namespaceLabel()}`
          : `Tap · +${settings.mode === 'up' ? settings.step : -settings.step} · ${this.namespaceLabel()}`;
      this.sendCard({ icon, title, subtitle: settings.deployment, footer, tone: 'idle' });
      return;
    }
    if (this.kind === 'cronjob') {
      const settings = this.settings as CronJobSettings;
      if (!settings.cronjob) {
        this.sendMissing('CRONJOB', 'Set the cronjob in settings', 'cronjob');
        return;
      }
      if (settings.operation === 'toggle') {
        this.sendCard({
          icon: 'cronjob',
          title: 'CRONJOB',
          subtitle: settings.cronjob,
          footer: `Tap: suspend / resume · ${this.namespaceLabel()}`,
          tone: 'idle',
        });
      } else {
        this.sendCard({
          icon: 'cronjob-trigger',
          title: 'RUN CRONJOB',
          subtitle: settings.cronjob,
          footer: `Hold ${formatHold(settings.holdMs)} · ${this.namespaceLabel()}`,
          tone: 'idle',
        });
      }
    }
  }

  private sendMissing(title: string, hint: string, icon: ActionIcon): void {
    this.sendCard({ icon, title, subtitle: 'NOT CONFIGURED', footer: hint, tone: 'warn' });
  }

  private async performRestart(): Promise<void> {
    const settings = this.settings as RestartSettings;
    if (!settings.deployment) {
      this.showMissing('restart');
      return;
    }
    await this.runBusy(
      () => restartDeployment(this.target(), settings.deployment, settings.namespace || undefined),
      (result) => {
        this.sendCard({
          icon: 'restart',
          title: 'RESTARTED',
          subtitle: result.deployment,
          footer: `Rollout restarted · ${result.namespace}`,
          tone: 'ok',
        });
        this.api.toast(`KubeDeck: rollout restart ${result.namespace}/${result.deployment}`);
      },
      (error) => this.showFailure('restart', settings.deployment, error),
      {
        icon: 'restart',
        title: 'RESTARTING…',
        subtitle: settings.deployment,
        footer: 'Contacting API server',
        tone: 'holding',
      },
    );
  }

  private async performScale(): Promise<void> {
    const settings = this.settings as ScaleSettings;
    if (!settings.deployment) {
      this.showMissing('scale');
      return;
    }
    const icon = settings.mode === 'up' ? 'scale-up' : settings.mode === 'down' ? 'scale-down' : 'scale-set';
    await this.runBusy(
      () =>
        scaleDeployment(
          this.target(),
          settings.deployment,
          { mode: settings.mode, step: settings.step, replicas: settings.replicas },
          settings.namespace || undefined,
        ),
      (result) => {
        this.sendCard({
          icon,
          title: 'SCALED',
          subtitle: result.deployment,
          footer: `${result.previous} → ${result.replicas} replicas · ${result.namespace}`,
          tone: 'ok',
        });
        this.api.toast(`KubeDeck: ${result.namespace}/${result.deployment} → ${result.replicas} replicas`);
      },
      (error) => this.showFailure('scale', settings.deployment, error),
      {
        icon,
        title: 'SCALING…',
        subtitle: settings.deployment,
        footer: 'Contacting API server',
        tone: 'holding',
      },
    );
  }

  private async performCronJobToggle(): Promise<void> {
    const settings = this.settings as CronJobSettings;
    if (!settings.cronjob) {
      this.showMissing('cronjob');
      return;
    }
    await this.runBusy(
      () => toggleCronJobSuspend(this.target(), settings.cronjob, settings.namespace || undefined),
      (result) => {
        this.sendCard({
          icon: 'cronjob',
          title: result.suspended ? 'SUSPENDED' : 'RESUMED',
          subtitle: result.cronjob,
          footer: `CronJob ${result.suspended ? 'suspended' : 'active'} · ${result.namespace}`,
          tone: 'ok',
        });
        this.api.toast(`KubeDeck: ${result.namespace}/${result.cronjob} ${result.suspended ? 'suspended' : 'resumed'}`);
      },
      (error) => this.showFailure('cronjob', settings.cronjob, error),
      {
        icon: 'cronjob',
        title: 'UPDATING…',
        subtitle: settings.cronjob,
        footer: 'Contacting API server',
        tone: 'holding',
      },
    );
  }

  private async performCronJobTrigger(): Promise<void> {
    const settings = this.settings as CronJobSettings;
    if (!settings.cronjob) {
      this.showMissing('cronjob');
      return;
    }
    await this.runBusy(
      () => triggerCronJob(this.target(), settings.cronjob, settings.namespace || undefined),
      (result) => {
        this.sendCard({
          icon: 'cronjob-trigger',
          title: 'JOB STARTED',
          subtitle: result.jobName,
          footer: `Manual run of ${result.cronjob} · ${result.namespace}`,
          tone: 'ok',
        });
        this.api.toast(`KubeDeck: job ${result.jobName} created`);
      },
      (error) => this.showFailure('cronjob', settings.cronjob, error),
      {
        icon: 'cronjob-trigger',
        title: 'STARTING JOB…',
        subtitle: settings.cronjob,
        footer: 'Contacting API server',
        tone: 'holding',
      },
    );
  }

  private async runBusy<T>(
    operation: () => Promise<T>,
    onSuccess: (value: T) => void,
    onError: (error: unknown) => void,
    working: Parameters<DeckAction['sendCard']>[0],
  ): Promise<void> {
    if (this.busy || this.destroyed) return;
    this.busy = true;
    this.clearTransient();
    this.sendCard(working);
    try {
      const result = await operation();
      if (!this.destroyed) {
        onSuccess(result);
        this.scheduleRevert(3500);
      }
    } catch (error) {
      log(`${this.kind} failed:`, errorMessage(error));
      if (!this.destroyed) {
        onError(error);
        this.scheduleRevert(5000);
      }
    } finally {
      this.busy = false;
    }
  }

  private showFailure(kind: 'restart' | 'scale' | 'cronjob', subject: string, error: unknown): void {
    const message = errorMessage(error);
    const icon = kind === 'restart' ? 'restart' : kind === 'scale' ? 'scale-set' : 'cronjob';
    this.sendCard({
      icon,
      title: 'FAILED',
      subtitle: message,
      footer: subject,
      tone: 'error',
    });
    this.api.toast(`KubeDeck: ${clipText(message, 90)}`);
  }

  private showMissing(kind: 'restart' | 'scale' | 'cronjob'): void {
    this.sendCard({
      icon: kind === 'restart' ? 'restart' : kind === 'scale' ? 'scale-set' : 'cronjob',
      title: 'NOT CONFIGURED',
      subtitle: 'Open the key settings',
      footer: '',
      tone: 'warn',
    });
    this.api.toast('KubeDeck: configure the action in Taurilanzi / Ulanzi Studio');
  }

  private clearTransient(): void {
    if (this.revertTimer) {
      clearTimeout(this.revertTimer);
      this.revertTimer = undefined;
    }
    if (this.transientTimer) {
      clearTimeout(this.transientTimer);
      this.transientTimer = undefined;
    }
  }

  private scheduleRevert(ms: number): void {
    if (this.revertTimer) clearTimeout(this.revertTimer);
    this.revertTimer = setTimeout(() => {
      this.revertTimer = undefined;
      if (!this.destroyed && !this.busy && !this.downAt) this.renderIdle();
    }, ms);
    this.revertTimer.unref?.();
  }

  private sendCard(options: Omit<Parameters<typeof renderActionCard>[0], 'wide'>): void {
    if (this.destroyed) return;
    this.sendSvg(renderActionCard({ ...options, wide: this.isWide() }));
  }

  private sendSvg(svg: string): void {
    if (this.destroyed) return;
    try {
      this.api.setBaseDataIcon(this.context, svgToDataUrl(svg));
    } catch (error) {
      log('could not send image to host:', errorMessage(error));
    }
  }

  private isWide(): boolean {
    if (this.kind === 'status' || this.kind === 'dashboard' || isMetricKind(this.kind)) {
      const layout = (this.settings as PollingSettings).layout;
      if (layout === 'wide') return true;
      if (layout === 'square') return false;
    }
    // Ulanzi Studio / Taurilanzi name keys `column_row`; on the D200 the wide key
    // (index 13) spans columns 3-4 of row 2 and is reported as "3_2".
    return this.key === '13' || this.key === '3_2' || /(?:^|_)13$/.test(this.key);
  }
}

// ------------------------------------------------------------------ bootstrap

function kindOf(uuid: string | undefined, context: string | undefined): ActionKind | undefined {
  if (uuid && KIND_BY_UUID.has(uuid)) return KIND_BY_UUID.get(uuid);
  const fromContext = context?.split('___')[0];
  if (fromContext && KIND_BY_UUID.has(fromContext)) return KIND_BY_UUID.get(fromContext);
  return undefined;
}

function main(): void {
  const api = new UlanziApi();
  const actions = new Map<string, DeckAction>();

  const ensureAction = (message: any, param?: unknown): DeckAction | undefined => {
    const context = typeof message?.context === 'string' ? message.context : '';
    if (!context) return undefined;
    const existing = actions.get(context);
    if (existing) return existing;
    const kind = kindOf(message?.uuid, context);
    if (!kind) {
      log('ignoring message for unknown action', message?.uuid);
      return undefined;
    }
    let key = typeof message?.key === 'string' ? message.key : '';
    if (!key) {
      try {
        key = api.decodeContext(context)?.key ?? '';
      } catch {
        key = '';
      }
    }
    const action = new DeckAction(api, context, kind, key);
    actions.set(context, action);
    action.init(param ?? message?.param ?? {});
    return action;
  };

  api.on('add', (message: any) => {
    const existing = actions.get(message.context);
    if (existing) {
      existing.updateSettings(message.param ?? {});
      return;
    }
    const action = ensureAction(message, message.param ?? {});
    if (action) log('action added:', message.uuid ?? '?', message.key ?? '?');
  });

  api.on('paramfromplugin', (message: any) => {
    const action = actions.get(message.context) ?? ensureAction(message, message.param);
    if (action) action.updateSettings(message.param ?? {});
  });

  api.on('paramfromapp', (message: any) => {
    const action = actions.get(message.context) ?? ensureAction(message, message.param);
    if (action) action.updateSettings(message.param ?? {});
  });

  api.on('setactive', (message: any) => {
    actions.get(message.context)?.setActive(message.active !== false);
  });

  api.on('clear', (message: any) => {
    const list = Array.isArray(message?.param) ? message.param : [];
    for (const item of list) {
      const context = typeof item?.context === 'string' ? item.context : '';
      const action = actions.get(context);
      if (action) {
        action.destroy();
        actions.delete(context);
      }
    }
  });

  api.on('run', (message: any) => {
    actions.get(message.context)?.onRun();
  });
  api.on('keydown', (message: any) => {
    actions.get(message.context)?.onKeyDown();
  });
  api.on('keyup', (message: any) => {
    actions.get(message.context)?.onKeyUp();
  });

  async function handleInspectorRequest(message: any): Promise<void> {
    const context = typeof message?.context === 'string' ? message.context : '';
    if (!context) return;
    const payload = (message.payload && typeof message.payload === 'object' ? message.payload : {}) as Record<string, unknown>;
    if (payload.cmd === 'contexts') {
      try {
        const info = await listKubeconfigContexts(settingsText(payload.kubeconfig) || undefined);
        api.sendToPropertyInspector(
          { cmd: 'contexts', ok: true, contexts: info.contexts, current: info.currentContext ?? null },
          context,
        );
      } catch (error) {
        api.sendToPropertyInspector({ cmd: 'contexts', ok: false, contexts: [], error: errorMessage(error) }, context);
      }
      return;
    }
    if (payload.cmd === 'test') {
      try {
        const target = {
          kubeconfig: settingsText(payload.kubeconfig) || undefined,
          context: settingsText(payload.context) || undefined,
        };
        const withMetrics = Object.prototype.hasOwnProperty.call(payload, 'promService');
        const result = await testConnection(
          target,
          withMetrics
            ? {
                prometheus: {
                  namespace: settingsText(payload.promNamespace) || undefined,
                  service: settingsText(payload.promService) || undefined,
                  port: settingsInt(payload.promPort, 9090, 1, 65535),
                },
              }
            : {},
        );
        api.sendToPropertyInspector({ cmd: 'test-result', ...result }, context);
      } catch (error) {
        api.sendToPropertyInspector(
          { cmd: 'test-result', ok: false, steps: [], error: errorMessage(error) },
          context,
        );
      }
    }
  }

  api.on('sendToPlugin', (message: any) => {
    void handleInspectorRequest(message);
  });

  api.on('connected', () => log('connected to deck host'));
  api.on('close', () => {
    log('connection closed');
    for (const action of actions.values()) action.destroy();
    actions.clear();
  });
  api.on('error', (error: unknown) => log('websocket error:', typeof error === 'string' ? error : errorMessage(error)));

  api.connect(PLUGIN_UUID);
}

main();
