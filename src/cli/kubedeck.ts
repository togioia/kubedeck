#!/usr/bin/env node
/**
 * Small CLI around the same core used by the deck plugin. Handy to verify
 * kubeconfig access without touching Taurilanzi.
 *
 *   kubedeck status [--kubeconfig PATH] [--context NAME] [--json]
 *   kubedeck contexts [--kubeconfig PATH] [--json]
 */
import { listKubeconfigContexts } from '../core/kubeconfig.js';
import { getClusterSummary } from '../core/operations.js';

interface Args {
  command: string;
  kubeconfig?: string;
  context?: string;
  json: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { command: argv[0] ?? 'status', json: false };
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') args.json = true;
    else if (arg === '--kubeconfig' || arg === '-k') args.kubeconfig = argv[++i];
    else if (arg.startsWith('--kubeconfig=')) args.kubeconfig = arg.slice('--kubeconfig='.length);
    else if (arg === '--context') args.context = argv[++i];
    else if (arg.startsWith('--context=')) args.context = arg.slice('--context='.length);
    else if (arg === '--help' || arg === '-h') args.command = 'help';
  }
  return args;
}

function usage(): void {
  console.log(`Usage:
  kubedeck status   [--kubeconfig PATH] [--context NAME] [--json]
  kubedeck contexts [--kubeconfig PATH] [--json]

Without --kubeconfig the CLI uses $KUBECONFIG or ~/.kube/config.`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === 'help') {
    usage();
    return;
  }
  if (args.command === 'contexts') {
    const info = await listKubeconfigContexts(args.kubeconfig);
    if (args.json) {
      console.log(JSON.stringify(info, null, 2));
      return;
    }
    console.log(`Kubeconfig: ${info.files.join(', ')}`);
    for (const context of info.contexts) {
      const marker = context === info.currentContext ? '*' : ' ';
      console.log(`${marker} ${context}${context === info.currentContext ? ' (current)' : ''}`);
    }
    return;
  }
  if (args.command !== 'status') {
    console.error(`Unknown command: ${args.command}`);
    usage();
    process.exitCode = 2;
    return;
  }

  const summary = await getClusterSummary({ kubeconfig: args.kubeconfig, context: args.context });
  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
    if (!summary.reachable || summary.severity === 'error') process.exitCode = 1;
    return;
  }
  const label = summary.severity.toUpperCase();
  console.log(`Status:    ${label}${summary.error ? ` — ${summary.error}` : ''}`);
  console.log(`Context:   ${summary.contextName ?? '-'} (cluster ${summary.clusterName ?? '-'})`);
  console.log(`Server:    ${summary.server ?? '-'}`);
  console.log(`Version:   ${summary.version ?? '-'}${summary.distribution ? ` (${summary.distribution})` : ''}`);
  if (summary.reachable) {
    console.log(`Nodes:     ${summary.nodes.ready}/${summary.nodes.total} Ready`);
    console.log(
      `Pods:      ${summary.pods.total} total · ${summary.pods.running} running · ${summary.pods.pending} pending · ${summary.pods.failed} failed · ${summary.pods.issues} issues`,
    );
    console.log(`Warnings:  ${summary.warnings} (last 15 minutes)`);
  }
  if (!summary.reachable || summary.severity === 'error') process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
