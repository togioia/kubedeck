import assert from 'node:assert/strict';
import test from 'node:test';
import { listKubeconfigContexts } from '../src/core/kubeconfig.js';
import { getClusterSummary } from '../src/core/operations.js';

const live = process.env.KUBEDECK_LIVE === '1';

test('live: default computer kubeconfig is readable and lists contexts', { skip: !live }, async () => {
  const info = await listKubeconfigContexts();
  console.log(`kubeconfig files: ${info.files.join(', ')}`);
  console.log(`current context: ${info.currentContext ?? '(none)'} — contexts: ${info.contexts.join(', ')}`);
  assert.ok(info.files.length > 0);
  assert.ok(info.contexts.length > 0);
});

test('live: read-only cluster summary against the current kubeconfig', { skip: !live }, async () => {
  const summary = await getClusterSummary({});
  console.log(JSON.stringify(summary, null, 2));
  assert.equal(summary.reachable, true, summary.error);
  assert.ok(summary.version, 'cluster version present');
  assert.ok(summary.nodes.total > 0, 'cluster has nodes');
  assert.equal(summary.nodes.ready, summary.nodes.total, 'all nodes Ready');
  assert.ok(summary.checkedAt);
});
