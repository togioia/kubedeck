import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  KubeconfigError,
  configuredKubeconfigPaths,
  listKubeconfigContexts,
  loadKubeconfig,
  selectContext,
} from '../src/core/kubeconfig.js';

async function tempDir(): Promise<string> {
  return await mkdtemp(path.join(os.tmpdir(), 'kubedeck-test-'));
}

const SAMPLE = `apiVersion: v1
kind: Config
current-context: prod
clusters:
  - name: prod-cluster
    cluster:
      server: https://prod.example.test:6443
      certificate-authority: certs/ca.crt
      tls-server-name: api.prod.example.test
  - name: dev-cluster
    cluster:
      server: http://127.0.0.1:18080
      insecure-skip-tls-verify: true
contexts:
  - name: prod
    context:
      cluster: prod-cluster
      user: prod-user
      namespace: apps
  - name: dev
    context:
      cluster: dev-cluster
      user: dev-user
users:
  - name: prod-user
    user:
      client-certificate: certs/client.crt
      client-key: certs/client.key
  - name: dev-user
    user:
      tokenFile: tokens/dev-token
`;

test('configuredKubeconfigPaths: explicit path wins over KUBECONFIG and ~/.kube/config', () => {
  const env = { KUBECONFIG: '/tmp/from-env.yaml:/tmp/other.yaml' };
  const explicit = configuredKubeconfigPaths('/tmp/explicit.yaml', env, '/home/tester');
  assert.deepEqual(explicit, ['/tmp/explicit.yaml']);
  const envPaths = configuredKubeconfigPaths(undefined, env, '/home/tester');
  assert.deepEqual(envPaths, ['/tmp/from-env.yaml', '/tmp/other.yaml']);
  const def = configuredKubeconfigPaths(undefined, {}, '/home/tester');
  assert.deepEqual(def, [path.join('/home/tester', '.kube/config')]);
  const tilde = configuredKubeconfigPaths('~/custom.yaml', {}, '/home/tester');
  assert.deepEqual(tilde, ['/home/tester/custom.yaml']);
});

test('loadKubeconfig parses contexts and resolves relative credential paths', async () => {
  const dir = await tempDir();
  try {
    const file = path.join(dir, 'config');
    await writeFile(file, SAMPLE, 'utf8');
    const data = await loadKubeconfig(file, {}, dir);
    assert.equal(data.currentContext, 'prod');
    assert.deepEqual([...data.contexts.keys()].sort(), ['dev', 'prod']);
    const prod = selectContext(data);
    assert.equal(prod.name, 'prod');
    assert.equal(prod.cluster.server, 'https://prod.example.test:6443');
    assert.equal(prod.cluster.certificateAuthority, path.join(dir, 'certs/ca.crt'));
    assert.equal(prod.cluster.tlsServerName, 'api.prod.example.test');
    assert.equal(prod.user?.clientCertificate, path.join(dir, 'certs/client.crt'));
    assert.equal(prod.user?.clientKey, path.join(dir, 'certs/client.key'));
    assert.equal(prod.namespace, 'apps');

    const dev = selectContext(data, 'dev');
    assert.equal(dev.cluster.server, 'http://127.0.0.1:18080');
    assert.equal(dev.cluster.insecureSkipTlsVerify, true);
    assert.equal(dev.user?.tokenFile, path.join(dir, 'tokens/dev-token'));

    const info = await listKubeconfigContexts(file, {}, dir);
    assert.equal(info.currentContext, 'prod');
    assert.deepEqual(info.contexts, ['dev', 'prod']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('loadKubeconfig merges multiple KUBECONFIG files with first file winning', async () => {
  const dir = await tempDir();
  try {
    const first = path.join(dir, 'first.yaml');
    const second = path.join(dir, 'second.yaml');
    await writeFile(
      first,
      `apiVersion: v1
kind: Config
current-context: one
clusters:
  - name: shared
    cluster: { server: "https://first.example.test" }
contexts:
  - name: one
    context: { cluster: shared, user: u1, namespace: first-ns }
users:
  - name: u1
    user: { token: first-token }
`,
      'utf8',
    );
    await writeFile(
      second,
      `apiVersion: v1
kind: Config
current-context: two
clusters:
  - name: shared
    cluster: { server: "https://second.example.test" }
  - name: extra
    cluster: { server: "https://extra.example.test" }
contexts:
  - name: two
    context: { cluster: extra, user: u2 }
users:
  - name: u2
    user: { token: second-token }
`,
      'utf8',
    );
    const data = await loadKubeconfig(undefined, { KUBECONFIG: `${first}${path.delimiter}${second}` }, dir);
    assert.equal(data.currentContext, 'one');
    assert.equal(data.files.length, 2);
    assert.equal(selectContext(data, 'one').cluster.server, 'https://first.example.test');
    assert.equal(selectContext(data, 'two').cluster.server, 'https://extra.example.test');
    assert.equal(data.users.get('u1')?.token, 'first-token');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('loadKubeconfig uses ~/.kube/config by default and reports missing files', async () => {
  const dir = await tempDir();
  try {
    await mkdir(path.join(dir, '.kube'), { recursive: true });
    await writeFile(path.join(dir, '.kube', 'config'), SAMPLE, 'utf8');
    const data = await loadKubeconfig(undefined, {}, dir);
    assert.equal(data.currentContext, 'prod');

    await assert.rejects(
      () => loadKubeconfig(path.join(dir, 'nope.yaml'), {}, dir),
      (error: unknown) => error instanceof KubeconfigError && /non trovato/i.test((error as Error).message),
    );
    await assert.rejects(() => loadKubeconfig(undefined, {}, path.join(dir, 'empty-home')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('selectContext reports unknown contexts and missing current-context', async () => {
  const dir = await tempDir();
  try {
    const file = path.join(dir, 'config');
    await writeFile(file, SAMPLE, 'utf8');
    const data = await loadKubeconfig(file, {}, dir);
    assert.throws(() => selectContext(data, 'missing'), /non trovato.*Disponibili: dev, prod/s);
    const emptyFile = path.join(dir, 'empty.yaml');
    await writeFile(emptyFile, 'apiVersion: v1\nkind: Config\ncontexts: []\n', 'utf8');
    const empty = await loadKubeconfig(emptyFile, {}, dir);
    assert.throws(() => selectContext(empty), /Nessun contesto selezionato/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
