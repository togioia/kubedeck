# Security Policy

KubeDeck runs on your computer with access to your kubeconfig. Security matters.

## Reporting a vulnerability

Please do **not** open a public issue for security problems.
Use GitHub's private vulnerability reporting on this repository:
**Security → Report a vulnerability** (or open a private security advisory).

Include reproduction steps, affected version, and impact. We aim to acknowledge reports within a few days.

## Security model

- The plugin reads kubeconfig at runtime and keeps **no credentials** in plugin settings or logs.
- It installs nothing in the cluster; it talks to the Kubernetes API server directly using the permissions of the selected kubeconfig/context.
- Mutating actions (`Restart Deployment`, `CronJob run now`) require holding the key (~0.7 s) to avoid accidental presses. `Scale Deployment` is immediate by design, is bounded at 0 replicas and is reversible.
- Prometheus metrics are queried through the Kubernetes API service proxy over the same authenticated connection; no extra port or daemon is exposed.
- The optional local dashboard binds to `127.0.0.1` only.
- The plugin sends no telemetry and has no cloud component.

## Recommendations

- Use a dedicated, least-privilege ServiceAccount if you do not want the deck to inherit cluster-admin permissions; see [`docs/rbac-optional.yaml`](docs/rbac-optional.yaml).
- On macOS, grant Accessibility permission to the deck host only if you use keyboard-shortcut actions; KubeDeck itself does not need it.
- Never share your kubeconfig or client secrets in bug reports. Use the fake fixtures in `tests/` when describing issues.
