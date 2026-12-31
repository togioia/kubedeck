import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRESET_PATH = path.join(root, 'presets/d200-kubernetes.json');
const SCRIPT = path.join(root, 'scripts/setup-d200.mjs');

const PLUGIN_ID = 'com.algios.ulanzideck.kubedeck';
const ACTIONS = [
  'com.algios.ulanzideck.kubedeck.clusterstatus',
  'com.algios.ulanzideck.kubedeck.clusterdashboard',
  'com.algios.ulanzideck.kubedeck.metric.cpu',
  'com.algios.ulanzideck.kubedeck.metric.ram',
  'com.algios.ulanzideck.kubedeck.metric.disk',
  'com.algios.ulanzideck.kubedeck.metric.nodes',
  'com.algios.ulanzideck.kubedeck.metric.pods',
];

interface FakeState {
  calls: Array<{ name: string; args: any }>;
  overview: any;
  plugins: any[];
}

function presetKeysSummary() {
  return [
    { index: 0, kind: 'action', text: 'Back', actions: ['back'] },
    { index: 1, kind: 'basic', text: 'Kubernetes', actions: [] },
    { index: 2, kind: 'action', text: null, actions: [`plugin:${PLUGIN_ID}.metric.cpu`] },
    { index: 3, kind: 'action', text: null, actions: [`plugin:${PLUGIN_ID}.metric.ram`] },
    { index: 4, kind: 'action', text: null, actions: [`plugin:${PLUGIN_ID}.metric.disk`] },
    { index: 5, kind: 'action', text: null, actions: [`plugin:${PLUGIN_ID}.metric.pods`] },
    { index: 13, kind: 'action', text: null, actions: [`plugin:${PLUGIN_ID}.metric.nodes`] },
  ];
}

function makeOverview(pages: any[]): any {
  return {
    docks: [
      {
        id: 'dock-1',
        name: 'Ulanzi D200',
        model: 'Ulanzi D200',
        connected: true,
        profiles: [
          {
            id: 'prof-1',
            name: 'Default',
            active: true,
            home_page: 'home-1',
            pages: [{ id: 'home-1', name: 'Home', keys: [{ index: 0, kind: 'action', text: 'Discord', actions: ['open_page'] }] }, ...pages],
          },
        ],
      },
    ],
  };
}

function emptyState(pages: any[] = []): FakeState {
  return {
    calls: [],
    overview: makeOverview(pages),
    plugins: [{ id: PLUGIN_ID, name: 'KubeDeck', actions: ACTIONS.map((action) => ({ action })) }],
  };
}

async function withFakeMcp(
  state: FakeState,
  fn: (env: Record<string, string>) => Promise<void>,
): Promise<void> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body.method === 'initialize') {
        state.calls.push({ name: 'initialize', args: body.params || {} });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fake-taurilanzi', version: '1.0.0' } } }));
        return;
      }
      const params = body.params || {};
      const name = params.name;
      const args = params.arguments || {};
      state.calls.push({ name, args });
      let payload: any;
      if (name === 'get_overview') payload = state.overview;
      else if (name === 'list_plugins') payload = state.plugins;
      else if (name === 'import_icon') {
        payload = {
          asset: 'icon.svg',
          layer: { type: 'image', asset: 'icon.svg', fit: 'contain', inset: 0.22, tint: { r: 255, g: 255, b: 255 }, icon: args.icon, source: 'icon.svg', crop: null },
        };
      } else if (name === 'apply_changes') {
        const changes = args.changes || [];
        const created: Record<string, string> = {};
        const profile = state.overview.docks[0].profiles[0];
        for (const change of changes) {
          if (change.op === 'create_page') {
            created[change.name] = 'page-new';
            profile.pages.push({ id: 'page-new', name: change.page_name, keys: [{ index: 0, kind: 'action', text: 'Back', actions: ['back'] }] });
          } else if (change.op === 'update_page') {
            const page = profile.pages.find((item: any) => item.id === change.page);
            if (page) page.name = change.page_name;
          }
        }
        payload = { applied: true, created };
      } else if (name === 'render_page') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'image', data: Buffer.from('png').toString('base64'), mimeType: 'image/png' }] } }));
        return;
      } else {
        payload = { error: `unknown tool ${name}` };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kubedeck-setup-test-'));
  await writeFile(path.join(dir, 'secrets.json'), JSON.stringify({ 'mcp:token': 'test-token' }), 'utf8');
  try {
    await fn({
      KUBEDECK_TAURILANZI_DIR: dir,
      KUBEDECK_MCP_URL: `http://127.0.0.1:${address.port}/mcp`,
      KUBEDECK_MCP_TOKEN: '',
    });
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    await rm(dir, { recursive: true, force: true });
  }
}

async function runSetup(env: Record<string, string>, args: string[]): Promise<{ status: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [SCRIPT, ...args], {
      cwd: root,
      env: { ...process.env, ...env },
      encoding: 'utf8',
      timeout: 15_000,
    });
    return { status: 0, stdout, stderr };
  } catch (error: any) {
    return {
      status: typeof error?.code === 'number' ? error.code : 1,
      stdout: String(error?.stdout ?? ''),
      stderr: String(error?.stderr ?? error?.message ?? error),
    };
  }
}

test('preset file describes the official D200 page and only existing actions', async () => {
  const preset = JSON.parse(await readFile(PRESET_PATH, 'utf8'));
  const manifest = JSON.parse(await readFile(path.join(root, 'plugin/manifest.json'), 'utf8'));
  const manifestActions = new Set(manifest.Actions.map((action: any) => action.UUID));
  assert.equal(preset.page.name, 'Kubernetes');
  assert.deepEqual(Object.keys(preset.page.keys).sort((a, b) => Number(a) - Number(b)), ['0', '1', '2', '3', '4', '5', '13']);
  for (const item of Object.values(preset.page.keys) as any[]) {
    if (item.type === 'plugin') assert.ok(manifestActions.has(item.action), `missing manifest action ${item.action}`);
  }
  const raw = JSON.stringify(preset);
  assert.ok(!/5\/5|\b218\b|\b219\b|\b\d{1,3}(\.\d{1,3}){3}\b/.test(raw), 'preset must not contain cluster-specific values or IP addresses');
});

test('setup:d200 --dry-run plans the page without changing anything', async () => {
  const state = emptyState();
  await withFakeMcp(state, async (env) => {
    const result = await runSetup(env, ['--dry-run']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Dry run: no changes were made/);
    assert.match(result.stdout, /Kubernetes/);
    assert.ok(!state.calls.some((call) => call.name === 'apply_changes'));
    assert.ok(!state.calls.some((call) => call.name === 'import_icon'));
    assert.ok(state.calls.some((call) => call.name === 'initialize'), 'MCP handshake performed');
  });
});

test('setup:d200 creates the page, six keys and optional Home launcher', async () => {
  const state = emptyState();
  await withFakeMcp(state, async (env) => {
    const result = await runSetup(env, ['--home-slot', '6']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Applied preset/);
    const apply = state.calls.find((call) => call.name === 'apply_changes');
    assert.ok(apply, 'apply_changes called');
    const changes = apply.args.changes;
    const create = changes.find((change: any) => change.op === 'create_page');
    assert.deepEqual(create, { op: 'create_page', profile: 'prof-1', page_name: 'Kubernetes', name: '$kubedeck' });
    const keyChanges = changes.filter((change: any) => change.op === 'set_key');
    assert.deepEqual(
      keyChanges.map((change: any) => `${change.page === '$kubedeck' ? 'page' : change.page}:${change.index}`),
      ['page:1', 'page:2', 'page:3', 'page:4', 'page:5', 'page:13', 'home-1:6'],
    );
    const logo = keyChanges.find((change: any) => change.index === 1 && change.page === '$kubedeck').key;
    assert.equal(logo.kind, 'basic');
    assert.equal(logo.appearance.layers.length, 2);
    assert.equal(logo.appearance.layers[1].content, 'Kubernetes');
    assert.deepEqual(
      keyChanges.filter((c: any) => c.page === '$kubedeck' && c.index >= 2).map((c: any) => c.key.actions[0].action),
      [
        'com.algios.ulanzideck.kubedeck.metric.cpu',
        'com.algios.ulanzideck.kubedeck.metric.ram',
        'com.algios.ulanzideck.kubedeck.metric.disk',
        'com.algios.ulanzideck.kubedeck.metric.pods',
        'com.algios.ulanzideck.kubedeck.metric.nodes',
      ],
    );
    for (const change of keyChanges.filter((c: any) => c.page === '$kubedeck' && c.index >= 2)) {
      const action = change.key.actions[0];
      assert.deepEqual(action, { type: 'plugin', action: action.action });
      assert.equal(change.key.kind, 'action');
      assert.deepEqual(change.key.appearance.layers, []);
    }
    const launcher = keyChanges[keyChanges.length - 1]!.key;
    assert.equal(launcher.kind, 'action');
    assert.deepEqual(launcher.actions, [{ type: 'open_page', page: '$kubedeck' }]);
  });
});

test('setup:d200 refuses to overwrite a custom page without --replace', async () => {
  const custom = { id: 'custom-1', name: 'Kubernetes', keys: [{ index: 0, actions: ['back'] }, { index: 7, actions: ['open_url'] }] };
  const state = emptyState([custom]);
  await withFakeMcp(state, async (env) => {
    const result = await runSetup(env, []);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /already exists/);
    assert.ok(!state.calls.some((call) => call.name === 'apply_changes'));
  });
});

test('setup:d200 --replace keeps the old page as a backup and creates a new one', async () => {
  const custom = { id: 'custom-1', name: 'Kubernetes', keys: [{ index: 0, actions: ['back'] }, { index: 7, actions: ['open_url'] }] };
  const state = emptyState([custom]);
  await withFakeMcp(state, async (env) => {
    const result = await runSetup(env, ['--replace']);
    assert.equal(result.status, 0, result.stderr);
    const changes = state.calls.find((call) => call.name === 'apply_changes')!.args.changes;
    const rename = changes.find((change: any) => change.op === 'update_page')!;
    assert.equal(rename.page, 'custom-1');
    assert.match(rename.page_name, /^Kubernetes \(backup \d{8}-\d{4}\)$/);
    assert.ok(changes.some((change: any) => change.op === 'create_page'));
  });
});

test('setup:d200 is idempotent when the preset page already matches', async () => {
  const installed = { id: 'page-existing', name: 'Kubernetes', keys: presetKeysSummary() };
  const state = emptyState([installed]);
  await withFakeMcp(state, async (env) => {
    const result = await runSetup(env, []);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /already installed; nothing to do/);
    assert.ok(!state.calls.some((call) => call.name === 'apply_changes'));
  });
});

test('setup:d200 adds only the Home launcher when the preset page already exists', async () => {
  const installed = { id: 'page-existing', name: 'Kubernetes', keys: presetKeysSummary() };
  const state = emptyState([installed]);
  await withFakeMcp(state, async (env) => {
    const result = await runSetup(env, ['--home-slot', '6']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Home launcher added in slot 6/);
    const changes = state.calls.find((call) => call.name === 'apply_changes')!.args.changes;
    assert.equal(changes.length, 1);
    assert.deepEqual({ page: changes[0]!.page, index: changes[0]!.index }, { page: 'home-1', index: 6 });
    assert.deepEqual(changes[0]!.key.actions, [{ type: 'open_page', page: 'page-existing' }]);
  });
});

test('setup:d200 --render saves the rendered page after applying the preset', async () => {
  const state = emptyState();
  await withFakeMcp(state, async (env) => {
    const target = path.join(path.dirname(env.KUBEDECK_TAURILANZI_DIR), `kubedeck-preview-${process.pid}.png`);
    try {
      const result = await runSetup(env, ['--render', target]);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Preview saved:/);
      const render = state.calls.find((call) => call.name === 'render_page');
      assert.equal(render?.args.page, 'page-new');
      assert.equal(await readFile(target, 'utf8'), 'png');
    } finally {
      await rm(target, { force: true });
    }
  });
});

test('setup:d200 explains how to enable MCP when no token is available', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kubedeck-setup-empty-'));
  try {
    const result = await runSetup({ KUBEDECK_TAURILANZI_DIR: dir, KUBEDECK_MCP_TOKEN: '' }, []);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /MCP token|AI · MCP/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
