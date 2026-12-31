<div align="center">

<img src="docs/brand/banner.svg" alt="KubeDeck — Kubernetes and k3s control for Ulanzi Studio and Taurilanzi" width="100%" />

# KubeDeck

**Kubernetes &amp; k3s control for [Ulanzi Studio](https://www.ulanzi.com/pages/ulanzi-app) / [Taurilanzi](https://github.com/fstechlabs/taurilanzi) decks — Ulanzi D200 &amp; D200X.**

Live CPU, RAM, storage, node and pod tiles on your deck. Rollout restarts, scaling and CronJobs from a key. Uses the computer's kubeconfig. **Installs nothing in the cluster.**

[![CI](https://github.com/togioia/kubedeck/actions/workflows/ci.yml/badge.svg)](https://github.com/togioia/kubedeck/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-3b82f6.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-3c873a?logo=node.js&logoColor=white)](#development)
[![Kubernetes](https://img.shields.io/badge/kubernetes-k3s%20%7C%20k8s-326ce5?logo=kubernetes&logoColor=white)](#how-it-works)
[![Deck](https://img.shields.io/badge/deck-Ulanzi%20D200%20%2F%20D200X-0f172a)](#install)

<img src="docs/screenshots/d200-kubernetes.png" alt="KubeDeck page on a Ulanzi D200: Kubernetes logo, CPU, RAM, Storage, Nodes and Active Pods tiles" width="760" />

<sub>Illustrative render with demo values. On-deck captions are currently a short Italian/English mix (e.g. <code>NODI RUNNING</code>, <code>POD ATTIVI</code>, <code>aggiornato</code>).</sub>

</div>

## Why KubeDeck

- **Glanceable cluster status.** One key per metric: ring gauges for CPU %, RAM %, Storage % and nodes Ready/total, plus an **active pods** counter.
- **Operate without a terminal.** Hold-to-confirm rollout restarts, scale deployments up/down/set, suspend/resume CronJobs or run one immediately.
- **Zero footprint in the cluster.** No agent, no DaemonSet, no CRD, no Helm chart. KubeDeck runs as a local Node process inside the deck host and talks to the Kubernetes API with your kubeconfig.
- **Works with k3s and any Kubernetes.** kind, k3d, minikube, EKS, GKE, AKS, bare-metal — one plugin, generic `kubeconfig` resolution (`$KUBECONFIG`, `~/.kube/config`, or a per-key path).
- **2-second refresh.** Metric tiles and the dashboard share one coalesced poller (one request in flight per configuration); values are rounded integers and update within 2 s of each new Prometheus scrape.
- **Safe by default.** Restart Deployment and manual CronJob runs require holding the key (~0.7 s); Scale Deployment and CronJob suspend/resume act on tap. No credentials are stored in plugin settings; no telemetry.

## Actions

| Action | Gesture | What it shows / does |
| --- | --- | --- |
| **CPU** | tap | Cluster CPU busy % (instant rate over the last two node-exporter scrapes, ~30 s, `irate`). Cyan ring gauge. |
| **RAM** | tap | Memory used % across all nodes (`1 - MemAvailable / MemTotal`). Violet ring gauge. |
| **Storage** | tap | Root filesystem usage %, weighted by size across nodes (`mountpoint="/"`). Orange ring gauge. |
| **Nodes** | tap | Nodes Ready / total, with one dot per node on the wide key (green = Ready, red = not Ready). |
| **Pods** | tap | Active pods right now: pods in phase `Running`. Pink counter tile. |
| **Cluster Status** | tap | Health card: API reachability, nodes Ready/total, pods, issues, count of Warning events from the last 15 minutes, version. Compact on square keys, full card on the wide key. Refresh 15 s (5–300 s). |
| **Cluster Dashboard** | tap | One-card overview: Kubernetes logo + CPU, RAM, Storage and Nodes Ready/total. Ideal on the D200 wide key. |
| **Restart Deployment** | **hold ~0.7 s** | `kubectl rollout restart` equivalent (bumps `kubectl.kubernetes.io/restartedAt`). A short tap only shows a hint. |
| **Scale Deployment** | tap | Scale up/down by step, or set exact replicas (never below 0). |
| **CronJob** | tap *(Action = toggle)* / **hold ~0.7 s** *(Action = trigger)* | `toggle`: suspend/resume on tap. `trigger`: hold to create a Job from `jobTemplate` ("run now"). |

Metric tiles and the Cluster Dashboard refresh every **2 s** by default (configurable 2–300 s in the property inspector). Cluster Status refreshes every 15 s (5–300 s). Empty fields fall back to the computer's default kubeconfig and current context; where a **Namespace** field applies, empty uses the context namespace, then `default`.

**Test connection & context picker.** Every property inspector has a **Test connection** button that checks, read-only: kubeconfig/context resolution, Kubernetes API access, and (on metric/dashboard keys) each of the four Prometheus metrics. The **Context** field is populated from the kubeconfig, with `Current context` as the default option.

**Metric states.** Tiles distinguish `0` (a measured zero, e.g. no Running pods), `--` (metric unavailable) and stale values: if a refresh fails, the last valid reading stays on the key with a visible `non aggiornato` warning instead of silently disappearing.

## Install

### Taurilanzi (macOS, Windows)

```bash
git clone https://github.com/togioia/kubedeck.git
cd kubedeck
npm ci
npm run build

# macOS
cp -R dist/com.algios.kubedeck.ulanziPlugin \
  "$HOME/Library/Application Support/com.taurilanzi.desktop/plugins/"
```

On Windows use `%APPDATA%\com.taurilanzi.desktop\plugins` (or *Install plugin → from folder*). Restart Taurilanzi, open a key's settings and pick **KubeDeck → CPU / RAM / Storage / Nodes / Pods** or any other action.

### One-command D200 page (preset)

After the plugin is installed, the bundled preset builds the recommended **Kubernetes** page on a D200 / D200X: Back, Kubernetes logo, CPU, RAM, Storage, active Pods and the wide Nodes key. It uses the official [Taurilanzi MCP](https://github.com/fstechlabs/taurilanzi) endpoint, so enable the local MCP server in Taurilanzi's settings first.

```bash
npm run setup:d200 -- --dry-run        # show the plan, change nothing
npm run setup:d200                     # create/verify the page in Taurilanzi
npm run setup:d200 -- --home-slot 6    # also add a launcher in a free Home slot
npm run setup:d200 -- --render preview.png
npm run setup:d200 -- --replace        # keep a custom "Kubernetes" page as a backup and recreate the preset
```

- Preset file: [`presets/d200-kubernetes.json`](presets/d200-kubernetes.json). It contains no kubeconfig, cluster values or metrics; every key uses the user's default kubeconfig.
- The script is idempotent: if the preset page already matches, it does nothing. If a custom page named `Kubernetes` exists, it refuses to overwrite it unless `--replace` is passed (the old page is renamed with a timestamped `(backup …)` suffix).
- Requires Taurilanzi running with MCP enabled and the KubeDeck plugin installed; `--dry-run` makes no changes (no icon import, no page creation).

### Release zip for Ulanzi Studio

`npm run package` builds the plugin and creates `release/kubedeck-<version>.zip` with `manifest.json` at its root, formatted for upload to the Ulanzi Marketplace (`ugc.ulanzistudio.com` → *Upload works*). It has **not been submitted** yet; prebuilt zips are attached to [GitHub Releases](https://github.com/togioia/kubedeck/releases).

> KubeDeck uses the Ulanzi JS plugin protocol (v3.1). It is developed and tested on Taurilanzi; Ulanzi Studio compatibility has not been verified by the maintainer yet, and the Stream Deck protocol is not implemented.

### CLI and optional local web dashboard

```bash
node dist/cli.cjs contexts [--kubeconfig PATH] [--json]
node dist/cli.cjs status [--kubeconfig PATH] [--context NAME] [--json]
npm run dashboard                   # after build: http://127.0.0.1:8787
```

The optional web dashboard (`dashboard/index.html`, served by a separate `dist/dashboard.cjs` process using the same read-only core) binds to `127.0.0.1` only and shows CPU, RAM, Storage and Nodes. If port 8787 is busy it automatically picks the next free port and logs the URL.

## Configuration

Every action has its own property inspector. Leave fields empty for the defaults.

| Field | Used by | Default |
| --- | --- | --- |
| **Kubeconfig** | all | `$KUBECONFIG`, then `~/.kube/config` |
| **Context** | all | `current-context` from the kubeconfig |
| **Namespace** | Restart, Scale, CronJob | context namespace, then `default` |
| **Layout** | metric tiles, Status, Dashboard | `auto` (detects the D200 wide key, reported by the host as `3_2`) |
| **Refresh (s)** | metric tiles, Dashboard | `2` (2–300); Cluster Status default `15` (5–300) |
| **Prometheus ns / svc / port** | metric tiles, Dashboard | `monitoring` / `monitoring-kube-prometheus-prometheus` / `9090` |
| **Deployment** | Restart, Scale | required |
| **Mode / Step / Replicas** | Scale | `up` / `1` / `1` |
| **CronJob / Action** | CronJob | required / `toggle` (tap) or `trigger` (hold) |

### Metrics and Prometheus

CPU, RAM, Storage and Pods come from Prometheus through the **Kubernetes API service proxy** (`/api/v1/namespaces/<ns>/services/<svc>:<port>/proxy/api/v1/query`) — no port-forward and nothing installed in the cluster. Nodes and the Kubernetes version come directly from the API server.

| Tile | PromQL |
| --- | --- |
| CPU | `100 * sum(irate(node_cpu_seconds_total{mode!="idle"}[2m])) / sum(irate(node_cpu_seconds_total[2m]))` |
| RAM | `100 * (1 - sum(node_memory_MemAvailable_bytes) / sum(node_memory_MemTotal_bytes))` |
| Storage | `100 * (1 - sum(node_filesystem_avail_bytes{mountpoint="/"}) / sum(node_filesystem_size_bytes{mountpoint="/"}))` |
| Pods | `count(kube_pod_status_phase{phase="Running"} == 1) or (count(kube_pod_status_phase) * 0)` |

Defaults assume a **kube-prometheus-stack** release named `monitoring` in namespace `monitoring` (service `monitoring-kube-prometheus-prometheus`, port `9090`). Any Prometheus exposing the node-exporter and kube-state-metrics series works by changing the namespace/service/port per key. Cluster Status, Restart, Scale and CronJob work without Prometheus; the Nodes tile and the Cluster Dashboard node count come from the Kubernetes API. If kube-state-metrics is missing, the Pods tile shows `--` instead of a false `0`; if the suite is present but no pod is Running, it shows `0`.

## How it works

```mermaid
flowchart LR
  KC["kubeconfig<br/>$KUBECONFIG / ~/.kube/config"] --> CORE
  subgraph Host["Taurilanzi / Ulanzi Studio"]
    UI["Ulanzi JS plugin protocol<br/>property inspectors · key images"]
    P["KubeDeck plugin (Node.js)"]
    UI --- P
  end
  P --> CORE["Shared core (src/core)"]
  CLI["CLI · node dist/cli.cjs status / contexts"] --> CORE
  WEB["Optional web dashboard<br/>separate process · 127.0.0.1:8787"] --> CORE
  CORE -->|"HTTPS · client certs / token / exec plugin"| API["Kubernetes API server"]
  CORE -->|"Kubernetes API service proxy"| PROM["Prometheus<br/>node-exporter · kube-state-metrics"]
  API --- PROM
```

- **No cluster-side component.** Everything runs locally; the plugin only reads kubeconfig and makes API requests.
- **k3s is Kubernetes.** The same client works with standard Kubernetes distributions; k3s version strings (containing `k3s`, e.g. `v1.x.y+k3s1`) are detected and shown.
- **Kubeconfig resolution:** explicit per-key path, otherwise `$KUBECONFIG` (multiple files merged; first file wins per entry and for `current-context`), otherwise `~/.kube/config`. If an explicit or `$KUBECONFIG` path does not exist, KubeDeck reports an error instead of silently falling back.
- **Auth support:** client certificates/keys, bearer `token` and `tokenFile`, basic auth, and **exec credential plugins** (`aws eks get-token`, `gke-gcloud-auth-plugin`, `kubelogin`, …) with `provideClusterInfo`. Not supported yet: `proxy-url`, legacy `auth-provider`, interactive-only exec plugins.
- **Writes are explicit.** Restart uses a JSON merge patch on the pod template; scale patches `spec.replicas`; CronJob patches `spec.suspend` or creates a Job from the template. Restart Deployment and manual CronJob runs require hold-to-confirm; scaling and CronJob suspend/resume act on tap.

## Security

- KubeDeck reads your kubeconfig at runtime and stores **no credentials** in plugin settings; it ships no telemetry.
- Actions inherit the permissions of the kubeconfig you use. With a cluster-admin kubeconfig the plugin can do what you can do; use a least-privilege identity if you want a guardrail — an optional starter manifest is in [`docs/rbac-optional.yaml`](docs/rbac-optional.yaml).
- Restart Deployment and manual CronJob runs require holding the key (~0.7 s). Scale Deployment (down to 0) and CronJob suspend/resume act immediately on tap and are reversible.
- Scaling a Deployment managed by an HPA can be reverted by the HPA; that is standard Kubernetes behaviour.
- The optional web dashboard and metrics endpoint bind to `127.0.0.1` only.
- Report vulnerabilities privately — see [SECURITY.md](SECURITY.md).

## Development

Requires **Node.js 20 or newer**.

```bash
npm ci
npm run typecheck       # TypeScript
npm test                # unit + fake Kubernetes API + full plugin smoke test
npm run test:live       # read-only tests against your current kubeconfig
npm run build           # dist plugin folder + dist/cli.cjs + dist/dashboard.cjs
npm run package         # build + release/kubedeck-<version>.zip
```

Test strategy:

- `tests/kubeconfig.test.ts` — resolution order, merging, relative paths, errors.
- `tests/operations.test.ts` — fake Kubernetes API: summary, pagination, restart/scale/CronJob mutations, exec credentials, error mapping.
- `tests/metrics.test.ts` — Prometheus proxy parsing, counters, partial failures, stale-value merging.
- `tests/diagnostics.test.ts` — read-only connection test: kubeconfig, API access, per-metric Prometheus results.
- `tests/render.test.ts` — SVG generation for every card/tile (well-formed attributes, escaping, wide/square layouts, stale state).
- `tests/plugin-smoke.test.ts` — builds the plugin, launches it against a fake Ulanzi host and a fake Kubernetes API, checks protocol events, images, gestures, shared polling and the property-inspector protocol.
- `tests/setup-d200.test.ts` — fake Taurilanzi MCP: dry-run, apply, Home launcher, conflict/`--replace`, idempotence, missing token.
- `tests/live.test.ts` — optional read-only check against the real cluster (`KUBEDECK_LIVE=1`).

All test fixtures use reserved example domains and synthetic values; mutating operations are tested only against the fake API server.

Project layout:

```text
src/core/         kubeconfig · API client · operations · metrics · diagnostics · SVG renderer
src/plugin/       Ulanzi protocol adapter, polling, gestures, actions
src/cli/          kubedeck status / contexts
src/dashboard/    optional local HTTP dashboard server
presets/          D200 preset definition used by setup:d200
plugin/           manifest, icons, property inspectors, vendored Ulanzi SDKs
dashboard/        optional web dashboard page
docs/             RBAC example, brand banner, screenshots
tests/            node:test suites
scripts/          setup-d200, build (esbuild) and packaging
```

CI runs typecheck, tests and build on pushes to `main` and on all pull requests, on Node 20 and Node 22 via GitHub Actions.

## Roadmap

- [x] D200 preset page + `npm run setup:d200`
- [x] Test connection, context picker and clear unavailable/stale metric states
- [ ] Explicit target binding and safer confirmations for write actions (v0.6.0)
- [ ] StatefulSet / DaemonSet restart and scale
- [ ] On-deck label localisation (tiles currently use a short Italian/English mix)
- [ ] Pod logs / port-forward actions
- [ ] Argo CD / Flux status keys
- [ ] Submit the release zip to the Ulanzi Marketplace
- [ ] Verify and document Ulanzi Studio compatibility explicitly
- [ ] Stream Deck / OpenAction protocol adapter (same core)

## Credits & license

- **License:** [MIT](LICENSE) © Algios.
- Vendored **Ulanzi plugin SDKs** (`plugin/vendor/ulanzi-node`, `plugin/libs`) are Apache-2.0 — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Kubernetes wordmark/logo glyph from [Simple Icons](https://simpleicons.org/) (CC0); the Kubernetes trademark belongs to The Linux Foundation.
- Built with [TypeScript](https://www.typescriptlang.org/), [esbuild](https://esbuild.github.io/), [`yaml`](https://eemeli.org/yaml/) and [`ws`](https://github.com/websockets/ws).

Not affiliated with or endorsed by Ulanzi, Taurilanzi or the Kubernetes project.
