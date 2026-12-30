/**
 * Kubeconfig resolution and parsing.
 *
 * Resolution order (same spirit as kubectl):
 *   1. explicit path from the action settings
 *   2. the KUBECONFIG environment variable (one or more files)
 *   3. ~/.kube/config
 *
 * Multiple kubeconfig files are merged: the first file that defines a
 * context, cluster or user wins; current-context is taken from the first
 * file that sets it.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

export class KubeconfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KubeconfigError';
  }
}

export interface ExecConfig {
  command: string;
  args: string[];
  env: Record<string, string>;
  apiVersion?: string;
  provideClusterInfo: boolean;
  interactiveMode?: string;
  installHint?: string;
}

export interface NamedCluster {
  name: string;
  server: string;
  certificateAuthorityData?: string;
  certificateAuthority?: string;
  insecureSkipTlsVerify: boolean;
  tlsServerName?: string;
  proxyUrl?: string;
}

export interface NamedUser {
  name: string;
  clientCertificateData?: string;
  clientCertificate?: string;
  clientKeyData?: string;
  clientKey?: string;
  token?: string;
  tokenFile?: string;
  username?: string;
  password?: string;
  exec?: ExecConfig;
  authProvider?: string;
}

export interface NamedContext {
  name: string;
  cluster: string;
  user: string;
  namespace?: string;
}

export interface KubeconfigData {
  contexts: Map<string, NamedContext>;
  clusters: Map<string, NamedCluster>;
  users: Map<string, NamedUser>;
  currentContext?: string;
  files: string[];
}

interface RawKubeconfig {
  'current-context'?: unknown;
  clusters?: unknown;
  users?: unknown;
  contexts?: unknown;
}

export function expandHome(input: string, home = os.homedir()): string {
  const value = input.trim();
  if (value === '~') return home;
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(home, value.slice(2));
  return value;
}

function resolveAgainst(baseDir: string, value: unknown, home = os.homedir()): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  const expanded = expandHome(value, home);
  return path.isAbsolute(expanded) ? expanded : path.resolve(baseDir, expanded);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

async function fileExists(file: string): Promise<boolean> {
  try {
    const st = await fs.stat(file);
    return st.isFile();
  } catch {
    return false;
  }
}

/**
 * The files kubectl would read for the current environment, before checking
 * that they exist.
 */
export function configuredKubeconfigPaths(
  explicit?: string,
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
): string[] {
  const chosen = explicit?.trim();
  if (chosen) {
    const expanded = expandHome(chosen, home);
    return [path.isAbsolute(expanded) ? expanded : path.resolve(home, expanded)];
  }
  const fromEnv = (env.KUBECONFIG ?? '')
    .split(path.delimiter)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => expandHome(part, home));
  if (fromEnv.length > 0) return fromEnv;
  return [path.join(home, '.kube', 'config')];
}

export async function resolveKubeconfigFiles(
  explicit?: string,
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
): Promise<string[]> {
  const candidates = configuredKubeconfigPaths(explicit, env, home);
  const existing: string[] = [];
  for (const candidate of candidates) {
    if (await fileExists(candidate)) existing.push(candidate);
  }
  if (existing.length === 0) {
    const hint = explicit?.trim()
      ? `Kubeconfig non trovato: ${candidates[0]}`
      : `Nessun kubeconfig trovato (${candidates.join(', ')}). Imposta KUBECONFIG oppure indica un percorso nelle impostazioni del tasto.`;
    throw new KubeconfigError(hint);
  }
  return existing;
}

function normalizeCluster(raw: unknown, baseDir: string, home: string): NamedCluster | undefined {
  const entry = record(raw);
  const name = optionalString(entry.name);
  const cluster = record(entry.cluster);
  const server = optionalString(cluster.server);
  if (!name || !server) return undefined;
  return {
    name,
    server,
    certificateAuthorityData: optionalString(cluster['certificate-authority-data']),
    certificateAuthority: resolveAgainst(baseDir, cluster['certificate-authority'], home),
    insecureSkipTlsVerify: cluster['insecure-skip-tls-verify'] === true,
    tlsServerName: optionalString(cluster['tls-server-name']),
    proxyUrl: optionalString(cluster['proxy-url']),
  };
}

function normalizeExec(raw: unknown): ExecConfig | undefined {
  const exec = record(raw);
  const command = optionalString(exec.command);
  if (!command) return undefined;
  const env: Record<string, string> = {};
  for (const item of array(exec.env)) {
    const pair = record(item);
    const name = optionalString(pair.name);
    const value = typeof pair.value === 'string' ? pair.value : undefined;
    if (name && value !== undefined) env[name] = value;
  }
  return {
    command,
    args: array(exec.args).filter((arg): arg is string => typeof arg === 'string'),
    env,
    apiVersion: optionalString(exec.apiVersion),
    provideClusterInfo: exec.provideClusterInfo === true,
    interactiveMode: optionalString(exec.interactiveMode),
    installHint: optionalString(exec.installHint),
  };
}

function normalizeUser(raw: unknown, baseDir: string, home: string): NamedUser | undefined {
  const entry = record(raw);
  const name = optionalString(entry.name);
  const user = record(entry.user);
  if (!name) return undefined;
  return {
    name,
    clientCertificateData: optionalString(user['client-certificate-data']),
    clientCertificate: resolveAgainst(baseDir, user['client-certificate'], home),
    clientKeyData: optionalString(user['client-key-data']),
    clientKey: resolveAgainst(baseDir, user['client-key'], home),
    token: optionalString(user.token),
    tokenFile: resolveAgainst(baseDir, user.tokenFile ?? user['token-file'], home),
    username: optionalString(user.username),
    password: typeof user.password === 'string' ? user.password : undefined,
    exec: normalizeExec(user.exec),
    authProvider: optionalString(record(user['auth-provider']).name)
      ? `auth-provider:${optionalString(record(user['auth-provider']).name)}`
      : undefined,
  };
}

function normalizeContext(raw: unknown): NamedContext | undefined {
  const entry = record(raw);
  const name = optionalString(entry.name);
  const context = record(entry.context);
  const cluster = optionalString(context.cluster);
  if (!name || !cluster) return undefined;
  return {
    name,
    cluster,
    user: optionalString(context.user) ?? '',
    namespace: optionalString(context.namespace),
  };
}

interface ParsedFile {
  file: string;
  currentContext?: string;
  contexts: NamedContext[];
  clusters: NamedCluster[];
  users: NamedUser[];
}

async function parseKubeconfigFile(file: string, home: string): Promise<ParsedFile> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    throw new KubeconfigError(`Impossibile leggere il kubeconfig ${file}: ${(error as Error).message}`);
  }
  let raw: RawKubeconfig;
  try {
    raw = (parseYaml(text) ?? {}) as RawKubeconfig;
  } catch (error) {
    throw new KubeconfigError(`Kubeconfig non valido (${file}): ${(error as Error).message}`);
  }
  if (!raw || typeof raw !== 'object') {
    throw new KubeconfigError(`Kubeconfig vuoto o non valido: ${file}`);
  }
  const baseDir = path.dirname(file);
  return {
    file,
    currentContext: optionalString(raw['current-context']),
    clusters: array(raw.clusters)
      .map((entry) => normalizeCluster(entry, baseDir, home))
      .filter((entry): entry is NamedCluster => Boolean(entry)),
    users: array(raw.users)
      .map((entry) => normalizeUser(entry, baseDir, home))
      .filter((entry): entry is NamedUser => Boolean(entry)),
    contexts: array(raw.contexts)
      .map(normalizeContext)
      .filter((entry): entry is NamedContext => Boolean(entry)),
  };
}

export async function loadKubeconfig(
  explicit?: string,
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
): Promise<KubeconfigData> {
  const files = await resolveKubeconfigFiles(explicit, env, home);
  const data: KubeconfigData = {
    contexts: new Map(),
    clusters: new Map(),
    users: new Map(),
    currentContext: undefined,
    files,
  };
  for (const file of files) {
    const parsed = await parseKubeconfigFile(file, home);
    if (!data.currentContext && parsed.currentContext) data.currentContext = parsed.currentContext;
    for (const cluster of parsed.clusters) {
      if (!data.clusters.has(cluster.name)) data.clusters.set(cluster.name, cluster);
    }
    for (const user of parsed.users) {
      if (!data.users.has(user.name)) data.users.set(user.name, user);
    }
    for (const context of parsed.contexts) {
      if (!data.contexts.has(context.name)) data.contexts.set(context.name, context);
    }
  }
  return data;
}

export interface SelectedContext {
  name: string;
  cluster: NamedCluster;
  user?: NamedUser;
  namespace?: string;
}

export function selectContext(data: KubeconfigData, override?: string): SelectedContext {
  const name = override?.trim() || data.currentContext?.trim();
  if (!name) {
    throw new KubeconfigError(
      'Nessun contesto selezionato: imposta current-context nel kubeconfig oppure indica un contesto nelle impostazioni.',
    );
  }
  const context = data.contexts.get(name);
  if (!context) {
    const available = [...data.contexts.keys()].sort().join(', ') || '(nessuno)';
    throw new KubeconfigError(`Contesto "${name}" non trovato nel kubeconfig. Disponibili: ${available}`);
  }
  const cluster = data.clusters.get(context.cluster);
  if (!cluster) {
    throw new KubeconfigError(
      `Il contesto "${name}" punta al cluster "${context.cluster}", assente nel kubeconfig.`,
    );
  }
  return {
    name: context.name,
    cluster,
    user: context.user ? data.users.get(context.user) : undefined,
    namespace: context.namespace,
  };
}

export async function listKubeconfigContexts(
  explicit?: string,
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
): Promise<{ files: string[]; currentContext?: string; contexts: string[] }> {
  const data = await loadKubeconfig(explicit, env, home);
  return {
    files: data.files,
    currentContext: data.currentContext,
    contexts: [...data.contexts.keys()].sort(),
  };
}
