#!/usr/bin/env node
/**
 * Apply the official KubeDeck D200 preset to a Taurilanzi profile through the
 * local MCP server.
 *
 *   npm run setup:d200 -- --dry-run
 *   npm run setup:d200
 *   npm run setup:d200 -- --home-slot 6
 *   npm run setup:d200 -- --replace
 *
 * Requires: Taurilanzi running with its local MCP server enabled and the
 * KubeDeck plugin already installed.
 */
import { readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRESET_PATH = path.join(ROOT, 'presets', 'd200-kubernetes.json');
const DATA_DIR_ENV = 'KUBEDECK_TAURILANZI_DIR';
const MCP_URL_ENV = 'KUBEDECK_MCP_URL';
const TOKEN_ENV = 'KUBEDECK_MCP_TOKEN';
const DEFAULT_MCP_URL = 'http://127.0.0.1:3917/mcp';

const EXIT_OK = 0;
const EXIT_ERROR = 1;
const EXIT_CONFLICT = 2;

class CliError extends Error {
  constructor(message, exitCode = EXIT_ERROR) {
    super(message);
    this.exitCode = exitCode;
  }
}

function parseArgs(argv) {
  const options = { dryRun: false, replace: false, homeSlot: null, profile: null, dock: null, render: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--replace') options.replace = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--render') {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        options.render = next;
        i += 1;
      } else options.render = 'kubedeck-d200-preview.png';
    } else if (arg.startsWith('--render=')) options.render = arg.slice('--render='.length);
    else if (arg === '--home-slot') options.homeSlot = parseSlot(argv[++i]);
    else if (arg.startsWith('--home-slot=')) options.homeSlot = parseSlot(arg.slice('--home-slot='.length));
    else if (arg === '--profile') options.profile = argv[++i] ?? null;
    else if (arg.startsWith('--profile=')) options.profile = arg.slice('--profile='.length);
    else if (arg === '--dock') options.dock = argv[++i] ?? null;
    else if (arg.startsWith('--dock=')) options.dock = arg.slice('--dock='.length);
    else throw new CliError(`Unknown argument: ${arg}\nRun with --help for usage.`);
  }
  return options;
}

function parseSlot(value) {
  const n = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isInteger(n) || n < 0 || n > 13) throw new CliError('--home-slot must be an integer between 0 and 13.');
  return n;
}

function usage() {
  return `KubeDeck D200 preset

Usage:
  npm run setup:d200 -- [options]

Options:
  --dry-run            Show what would be created; change nothing
  --replace            If a custom "Kubernetes" page exists, keep it as a backup and create the preset page
  --home-slot N        Also add a launcher on the profile Home page in slot N (0-13) if that slot is free
  --profile NAME|ID    Target Taurilanzi profile (default: active profile of the selected dock)
  --dock NAME|ID       Target Taurilanzi dock (default: the connected D200/D200X)
  --render [FILE]      Save a PNG preview via Taurilanzi (default: kubedeck-d200-preview.png)
  -h, --help           Show this help

Requirements:
  - Taurilanzi running with the local MCP server enabled in Settings
  - KubeDeck plugin installed in Taurilanzi

Environment overrides:
  ${DATA_DIR_ENV}       Taurilanzi data folder (for tests)
  ${MCP_URL_ENV}          MCP endpoint (default ${DEFAULT_MCP_URL})
  ${TOKEN_ENV}            MCP token (default: read from Taurilanzi secrets.json)`;
}

function candidateDataDirs() {
  if (process.env[DATA_DIR_ENV]) return [path.resolve(process.env[DATA_DIR_ENV])];
  const home = os.homedir();
  if (process.platform === 'darwin') return [path.join(home, 'Library', 'Application Support', 'com.taurilanzi.desktop')];
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return [path.join(appData, 'com.taurilanzi.desktop')];
  }
  const dataHome = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  return [path.join(dataHome, 'com.taurilanzi.desktop')];
}

async function readToken() {
  if (process.env[TOKEN_ENV]) return process.env[TOKEN_ENV];
  for (const dir of candidateDataDirs()) {
    try {
      const raw = await readFile(path.join(dir, 'secrets.json'), 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed['mcp:token'] === 'string' && parsed['mcp:token']) return parsed['mcp:token'];
    } catch {
      // try next candidate
    }
  }
  return null;
}

function makeMcpClient({ url, token }) {
  let nextId = 1;
  let sessionId = null;
  let handshake = null;

  function parseBody(raw) {
    try {
      return JSON.parse(raw);
    } catch {
      const dataLine = raw.split(/\r?\n/).find((line) => line.startsWith('data:'));
      if (!dataLine) throw new CliError(`Unexpected response from Taurilanzi MCP: ${raw.slice(0, 200)}`);
      return JSON.parse(dataLine.slice(5).trim());
    }
  }

  async function post(method, params) {
    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (sessionId) headers['mcp-session-id'] = sessionId;
    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new CliError(
        `Cannot reach Taurilanzi MCP at ${url} (${error?.cause?.code || error?.message || error}).\n` +
          'Open Taurilanzi → Settings and enable the local MCP server, then run this command again.',
      );
    }
    const sid = response.headers.get('mcp-session-id');
    if (sid) sessionId = sid;
    const raw = await response.text();
    if (!response.ok) {
      throw new CliError(`Taurilanzi MCP returned HTTP ${response.status}${raw ? `: ${raw.slice(0, 200)}` : ''}.`);
    }
    const payload = parseBody(raw);
    if (payload.error) throw new CliError(`MCP error: ${payload.error.message || JSON.stringify(payload.error)}`);
    return payload.result;
  }

  async function rpc(method, params) {
    if (method !== 'initialize') {
      if (!handshake) {
        handshake = post('initialize', {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'kubedeck-setup', version: '0.5.0' },
        });
      }
      await handshake;
    }
    return post(method, params);
  }

  async function toolText(name, args = {}) {
    const result = await rpc('tools/call', { name, arguments: args });
    const content = Array.isArray(result?.content) ? result.content : [];
    const text = content.filter((item) => item.type === 'text').map((item) => item.text).join('\n');
    if (result?.isError) throw new CliError(`${name}: ${text || 'tool failed'}`);
    return { text, result, content };
  }

  async function toolJson(name, args = {}) {
    const { text } = await toolText(name, args);
    try {
      return JSON.parse(text);
    } catch {
      throw new CliError(`${name} returned non-JSON output: ${text.slice(0, 200)}`);
    }
  }

  return { toolText, toolJson };
}

function findDock(overview, requested) {
  const docks = Array.isArray(overview?.docks) ? overview.docks : [];
  if (docks.length === 0) throw new CliError('Taurilanzi reports no docks/profiles. Create a profile in Taurilanzi first.');
  if (requested) {
    const match = docks.find((dock) => dock.id === requested || dock.name === requested || dock.model === requested);
    if (!match) throw new CliError(`Dock "${requested}" not found. Available: ${docks.map((dock) => `${dock.name || dock.model} (${dock.id})`).join(', ')}`);
    return match;
  }
  const matching = docks.filter((dock) => /d200/i.test(dock.model || ''));
  const connected = matching.filter((dock) => dock.connected);
  if (connected.length === 1) return connected[0];
  if (connected.length > 1) throw new CliError(`Several connected D200 docks found; pick one with --dock <id|name>: ${connected.map((dock) => dock.name || dock.id).join(', ')}`);
  if (matching.length === 1) return matching[0];
  if (docks.length === 1) return docks[0];
  throw new CliError(`Could not pick a D200/D200X dock. Use --dock <id|name>. Available: ${docks.map((dock) => `${dock.name || dock.model} (${dock.id})`).join(', ')}`);
}

function findProfile(dock, requested) {
  const profiles = Array.isArray(dock.profiles) ? dock.profiles : [];
  if (profiles.length === 0) throw new CliError(`Dock "${dock.name || dock.model}" has no profiles.`);
  if (requested) {
    const match = profiles.find((profile) => profile.id === requested || profile.name === requested);
    if (!match) throw new CliError(`Profile "${requested}" not found on dock "${dock.name || dock.model}". Available: ${profiles.map((p) => p.name).join(', ')}`);
    return match;
  }
  return profiles.find((profile) => profile.active) || profiles[0];
}

function assertPluginActions(plugins, preset) {
  const plugin = (Array.isArray(plugins) ? plugins : []).find((item) => item.id === preset.pluginId);
  if (!plugin) {
    throw new CliError(
      `Taurilanzi plugin "${preset.pluginId}" is not installed.\n` +
        'Install the KubeDeck plugin (copy the built com.algios.kubedeck.ulanziPlugin folder or the release zip into Taurilanzi) and restart Taurilanzi.',
    );
  }
  const installed = new Set((plugin.actions || []).map((action) => action.action));
  const missing = Object.values(preset.page.keys)
    .filter((item) => item.type === 'plugin')
    .map((item) => item.action)
    .filter((action) => !installed.has(action));
  if (missing.length > 0) {
    throw new CliError(`Installed KubeDeck is missing required actions: ${missing.join(', ')}. Update the plugin and try again.`);
  }
  return plugin;
}

function expectedSummaries(preset) {
  const out = new Map();
  for (const [index, item] of Object.entries(preset.page.keys)) {
    const i = Number(index);
    if (item.type === 'back') out.set(i, { action: 'back' });
    else if (item.type === 'logo') out.set(i, { logo: true });
    else if (item.type === 'plugin') out.set(i, { plugin: item.action });
  }
  return out;
}

/**
 * Structural check used to detect an already-installed preset and stay idempotent.
 * Appearance is not part of the overview; the slot map, key kinds and actions are.
 */
function pageMatchesPreset(page, preset) {
  const expected = expectedSummaries(preset);
  const keys = Array.isArray(page?.keys) ? page.keys : [];
  if (keys.length !== expected.size) return false;
  const seen = new Set();
  for (const key of keys) {
    const want = expected.get(key.index);
    if (!want || seen.has(key.index)) return false;
    seen.add(key.index);
    if (Array.isArray(key.widgets) && key.widgets.length > 0) return false;
    const actions = Array.isArray(key.actions) ? key.actions : [];
    if (want.action) {
      if (!actions.includes(want.action)) return false;
    } else if (want.plugin) {
      if (key.kind !== 'action' || actions.length !== 1 || actions[0] !== `plugin:${want.plugin}`) return false;
    } else if (want.logo) {
      if (key.kind !== 'basic' || actions.length !== 0) return false;
    }
  }
  return true;
}

function backupName(profile, baseName) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  let candidate = `${baseName} (backup ${stamp})`;
  let n = 2;
  const names = new Set(profile.pages.map((page) => page.name));
  while (names.has(candidate)) candidate = `${baseName} (backup ${stamp}-${n++})`;
  return candidate;
}

function logoKey(item, layer, actions = []) {
  return {
    kind: actions.length ? 'action' : 'basic',
    appearance: {
      background: { type: 'solid', color: item.background || { r: 50, g: 108, b: 229 } },
      layers: [
        layer,
        {
          type: 'text',
          content: item.label,
          font_family: 'Inter',
          font_weight: 700,
          size: item.textSize || 22,
          color: { r: 255, g: 255, b: 255 },
          position: 'bottom',
          outline: null,
        },
      ],
    },
    actions,
  };
}

/**
 * A plugin key follows Taurilanzi's recipe: plugin action alone, no explicit
 * placement id and no layers, so the host assigns a new id and the plugin's
 * default settings.
 */
function pluginKey(item) {
  const action = { type: 'plugin', action: item.action };
  if (item.settings && Object.keys(item.settings).length > 0) action.settings = item.settings;
  return {
    kind: 'action',
    appearance: { background: { type: 'solid', color: { r: 0, g: 0, b: 0 } }, layers: [] },
    actions: [action],
  };
}

function describeKey(index, item) {
  if (item.type === 'back') return `${index}: Back (automatic on new pages)`;
  if (item.type === 'logo') return `${index}: logo tile "${item.label}" (${item.icon})`;
  if (item.type === 'plugin') return `${index}: plugin action ${item.action}`;
  return `${index}: ${item.type}`;
}

function findPage(overview, dockId, profileId, pageName) {
  const dock = (overview?.docks || []).find((item) => item.id === dockId);
  const profile = (dock?.profiles || []).find((item) => item.id === profileId);
  return (profile?.pages || []).find((page) => page.name === pageName) || null;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return EXIT_OK;
  }

  const preset = JSON.parse(await readFile(PRESET_PATH, 'utf8'));
  const token = await readToken();
  if (!token) {
    throw new CliError(
      'No Taurilanzi MCP token found (secrets.json).\n' +
        'Open Taurilanzi → Settings and enable the local MCP server, then run this command again.',
    );
  }
  const mcp = makeMcpClient({ url: process.env[MCP_URL_ENV] || DEFAULT_MCP_URL, token });

  const overview = await mcp.toolJson('get_overview');
  const dock = findDock(overview, options.dock);
  const profile = findProfile(dock, options.profile);
  const plugins = await mcp.toolJson('list_plugins');
  assertPluginActions(plugins, preset);

  const pageName = preset.page.name;
  const existing = (profile.pages || []).find((page) => page.name === pageName) || null;
  const alreadyInstalled = existing ? pageMatchesPreset(existing, preset) : false;
  let backupPlan = null;
  if (existing && !alreadyInstalled && !options.replace) {
    throw new CliError(
      `A custom page named "${pageName}" already exists in profile "${profile.name}" (${existing.id}).\n` +
        'Nothing was changed. Re-run with --replace to keep the old page as a backup and create the KubeDeck preset page.',
      EXIT_CONFLICT,
    );
  }
  if (existing && !alreadyInstalled && options.replace) backupPlan = backupName(profile, pageName);

  const homeId = profile.home_page;
  let homeKey = null;
  if (options.homeSlot !== null && homeId) {
    const homePage = (profile.pages || []).find((page) => page.id === homeId);
    const occupied = Boolean(homePage?.keys?.some((key) => key.index === options.homeSlot));
    if (occupied) {
      console.log(`Note: Home slot ${options.homeSlot} is occupied; the launcher will not be added.`);
    } else {
      homeKey = { slot: options.homeSlot, page: homeId };
    }
  }

  const keyPlan = Object.entries(preset.page.keys)
    .map(([index, item]) => describeKey(Number(index), item))
    .sort((a, b) => Number(a.split(':')[0]) - Number(b.split(':')[0]));

  console.log(`KubeDeck preset: ${preset.name} (schema ${preset.schema})`);
  console.log(`Dock:    ${dock.name || dock.model} (${dock.model})`);
  console.log(`Profile: ${profile.name} (${profile.id})`);
  console.log(`Page:    ${pageName}`);
  for (const line of keyPlan) console.log(`  ${line}`);
  if (homeKey) console.log(`Home launcher: slot ${homeKey.slot} → opens "${pageName}"`);
  if (existing) console.log(alreadyInstalled ? 'Status: preset already installed; nothing to do.' : `Status: custom "${pageName}" page found → will be kept as "${backupPlan}".`);

  if (options.dryRun) {
    console.log('Dry run: no changes were made.');
    return EXIT_OK;
  }

  let pageId = alreadyInstalled ? existing?.id : undefined;
  if (!alreadyInstalled) {
    const iconData = await mcp.toolJson('import_icon', { icon: preset.page.keys['1'].icon });
    const layer = iconData.layer;
    if (!layer) throw new CliError('import_icon did not return an image layer.');
    const changes = [];
    if (backupPlan) changes.push({ op: 'update_page', page: existing.id, page_name: backupPlan });
    changes.push({ op: 'create_page', profile: profile.id, page_name: pageName, name: '$kubedeck' });
    for (const [indexString, item] of Object.entries(preset.page.keys)) {
      const index = Number(indexString);
      if (item.type === 'back') continue;
      let key;
      if (item.type === 'plugin') key = pluginKey(item);
      else if (item.type === 'logo') key = logoKey(item, layer, []);
      else throw new CliError(`Unsupported preset key type "${item.type}" at index ${index}.`);
      changes.push({ op: 'set_key', page: '$kubedeck', index, key });
    }
    if (homeKey) {
      changes.push({
        op: 'set_key',
        page: homeKey.page,
        index: homeKey.slot,
        key: logoKey(preset.page.keys['1'], layer, [{ type: 'open_page', page: '$kubedeck' }]),
      });
    }
    await mcp.toolJson('apply_changes', { changes });
    console.log('Applied preset. Undo in Taurilanzi reverts this change.');
    if (backupPlan) console.log(`Previous page kept as "${backupPlan}".`);
  } else if (homeKey && pageId) {
    // Preset page already exists: add only the missing Home launcher.
    const iconData = await mcp.toolJson('import_icon', { icon: preset.page.keys['1'].icon });
    const layer = iconData.layer;
    if (!layer) throw new CliError('import_icon did not return an image layer.');
    await mcp.toolJson('apply_changes', {
      changes: [
        {
          op: 'set_key',
          page: homeKey.page,
          index: homeKey.slot,
          key: logoKey(preset.page.keys['1'], layer, [{ type: 'open_page', page: pageId }]),
        },
      ],
    });
    console.log(`Home launcher added in slot ${homeKey.slot}. Undo in Taurilanzi reverts this change.`);
  }

  if (options.render) {
    if (!pageId) {
      const refreshed = await mcp.toolJson('get_overview');
      pageId = findPage(refreshed, dock.id, profile.id, pageName)?.id;
    }
    if (!pageId) throw new CliError(`Could not find the "${pageName}" page after applying the preset.`);
    const rendered = await mcp.toolText('render_page', { page: pageId });
    const image = (rendered.content || []).find((item) => item.type === 'image');
    if (!image?.data) throw new CliError('Taurilanzi did not return a rendered page image.');
    const target = path.resolve(process.cwd(), options.render);
    await writeFile(target, Buffer.from(image.data, 'base64'));
    console.log(`Preview saved: ${target}`);
  }

  return EXIT_OK;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(error instanceof CliError ? error.message : error?.stack || String(error));
    process.exitCode = error instanceof CliError ? error.exitCode : EXIT_ERROR;
  });
