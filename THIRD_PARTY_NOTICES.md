# Third-party notices

KubeDeck is licensed under the MIT License (see `LICENSE`). It includes or depends on the following third-party components:

| Component | Where | License |
| --- | --- | --- |
| Ulanzi plugin SDK for Node.js / HTML (`UlanziTechnology/plugin-common-node`, `plugin-common-html`) | `plugin/vendor/ulanzi-node/`, `plugin/libs/` (bundled into the plugin at build time) | Apache-2.0 — license texts kept in `plugin/vendor/ulanzi-node/LICENSE` and `plugin/libs/LICENSE` |
| Simple Icons — Kubernetes glyph | `dashboard/kubernetes.svg`, `src/core/k8s-logo.ts`, rendered in tiles/banner | CC0-1.0 — https://simpleicons.org/ |
| `yaml` | build/runtime dependency | ISC |
| `ws` | build/runtime dependency (bundled) | MIT |
| esbuild, TypeScript, tsx | development dependencies | MIT / Apache-2.0 |

The Kubernetes name and logo are trademarks of The Linux Foundation. Ulanzi and Taurilanzi are names of their respective owners. KubeDeck is an independent project and is not affiliated with or endorsed by them.
