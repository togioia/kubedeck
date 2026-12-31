# Changelog

All notable changes to KubeDeck are documented here.

## [0.5.0] — 2026-12-31

### Added

- **D200 preset & `npm run setup:d200`:** creates the recommended **Kubernetes** page through Taurilanzi MCP (Back, logo, CPU, RAM, Storage, Pods, wide Nodes), with `--dry-run`, `--home-slot`, `--render`, conflict-safe `--replace` (timestamped backup) and idempotent re-runs.
- **Test connection** in every property inspector: read-only checks for kubeconfig/context, Kubernetes API access and each Prometheus metric.
- **Context picker** populated from the kubeconfig (with `Current context` default).
- Shared `MetricsGroup` poller in the plugin: one request at a time per configuration, watchers joined into a single cycle, polling stops when tiles are hidden.
- Stale metric handling: last good values stay visible with a `non aggiornato` warning; `0`, `—` and stale values are now distinct.
- Diagnostics core module and new tests (`diagnostics.test.ts`, `setup-d200.test.ts`), plus smoke coverage for contexts/test protocol and shared metrics polling.

### Changed

- Pods query now distinguishes a real zero from missing kube-state-metrics: `count(kube_pod_status_phase{phase="Running"} == 1) or (count(kube_pod_status_phase) * 0)`.
- `npm run package` now builds before packaging.
- Fixed `User-Agent` version; aligned `package-lock.json` version/license.

## [0.4.0] — 2026-12-31

### Added

- **Pods** action / **POD ATTIVI** counter tile: number of pods in phase `Running` right now, read from `kube_pod_status_phase` via Prometheus. Includes wide variant with description and update time.
- Active-pods metric in the shared metrics core and optional web dashboard API.

### Changed

- Metric tiles refresh every **2 s** by default (configurable 2–300 s), sharing one metrics fetch per cycle.
- CPU now uses an instant rate over the last two scrapes (`irate(...[2m])`, ~30 s) instead of a fixed 1-minute window.
- Metric values are rounded integers (no decimals); labels: `CPU`, `RAM`, `STORAGE`, `NODI RUNNING`, `POD ATTIVI`.
- Disk tile renamed to **Storage** (action UUID unchanged).
- Repository polish: banner, screenshots, README, CI workflow, contributing/security docs, changelog, third-party notices.
- Removed cluster-specific examples from docs, metadata, banner, screenshot and test fixtures (neutral demo values and reserved example domains); corrected tile metadata and documentation wording.

## [0.3.4] — 2026-12-30

### Changed

- Renamed **Dischi / Disk** to **Storage** across the tile, action metadata, icons and docs.

## [0.3.3] — 2026-12-30

### Changed

- CPU metric switched from a 1-minute `rate` to `irate` over the last two scrapes (~30 s) for faster reaction; labels updated to “ultimi 30 s”.

## [0.3.2] — 2026-12-30

### Changed

- Removed decimal percentages from metric tiles (rounded integers).
- Default metric refresh set to **2 s**; shared metrics cache reduced to 1.2 s.

## [0.3.1] — 2026-12-30

### Added

- One-decimal metric values, 5 s refresh, 1-minute CPU rate (later superseded by 0.3.2/0.3.3).

## [0.3.0] — 2026-12-30

### Added

- Dedicated single-metric actions with ring gauges: **CPU**, **RAM**, **Disk** (now Storage), **Nodes** (wide layout with node dots).
- Shared metrics fetch across metric tiles.

## [0.2.0] — 2026-12-30

### Added

- **Cluster Dashboard** action: Kubernetes logo + CPU %, RAM %, Storage % and nodes Ready/total on one card.
- D200 “Kubernetes” page and local Kubernetes logo badge.

## [0.1.0] — 2026-12-30

### Added

- Initial KubeDeck plugin: **Cluster Status**, **Restart Deployment** (hold to confirm), **Scale Deployment**, **CronJob** (suspend/resume, run now).
- Generic kubeconfig loading (`$KUBECONFIG`, `~/.kube/config`, explicit path), context selection, exec credential plugins.
- Minimal Kubernetes API client (client certs, tokens, basic auth, TLS options).
- CLI (`kubedeck status`, `kubedeck contexts`), fake Kubernetes API tests and plugin protocol smoke test.
