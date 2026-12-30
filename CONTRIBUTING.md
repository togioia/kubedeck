# Contributing to KubeDeck

Thanks for taking the time to improve KubeDeck!

## Getting started

```bash
git clone https://github.com/togioia/kubedeck.git
cd kubedeck
npm ci
npm run typecheck
npm test
npm run build
```

- Use **Node.js 20 or newer** and TypeScript (strict mode).
- Tests must never talk to a real cluster for write operations: unit and smoke tests use fake HTTP Kubernetes APIs. `npm run test:live` is read-only and opt-in (`KUBEDECK_LIVE=1`).
- Keep the core (`src/core`) free of host-specific UI or plugin SDK code: it is reused by the plugin, CLI and optional dashboard.

## Pull requests

1. Open an issue for larger features so we can agree on the scope.
2. Keep changes focused and update tests/docs (`README.md`, `CHANGELOG.md`).
3. Run `npm run typecheck && npm test && npm run build` before pushing.
4. Describe what you tested (host, OS, cluster type) in the PR description.

## Adding or changing actions

- Manifest entries live in `plugin/manifest.json`, aligned with `plugin/en.json` actions.
- Action UUIDs must stay stable once released: `com.algios.ulanzideck.kubedeck.<action>`.
- Renderers live in `src/core/render.ts`; keep SVGs well-formed with escaped attributes and values, and keep wide (452×196) and square (196×196) layouts legible.
- Property inspectors live under `plugin/property-inspector/` and use the shared `common.js` helper.

## Security

Do not paste kubeconfigs, tokens, cluster secrets or personal cluster hostnames into issues or pull requests. See [SECURITY.md](SECURITY.md) for private reporting.

## License

By contributing, you agree that your contributions are licensed under the MIT License.
