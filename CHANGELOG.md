# Changelog

All notable changes to KubeDeck are documented here.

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
