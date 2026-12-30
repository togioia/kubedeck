/**
 * Minimal Kubernetes API client.
 *
 * Talks directly to the cluster's API server using the kubeconfig:
 * client certificates, bearer tokens, token files, basic auth and exec
 * credential plugins (aws eks get-token, gke-gcloud-auth-plugin, ...).
 * Nothing is installed in the cluster.
 */
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import { promisify } from 'node:util';
import {
  KubeconfigError,
  loadKubeconfig,
  selectContext,
  type ExecConfig,
  type KubeconfigData,
  type NamedCluster,
  type NamedContext,
  type NamedUser,
} from './kubeconfig.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;

export class KubeApiError extends Error {
  readonly statusCode?: number;
  readonly reason?: string;

  constructor(message: string, options: { statusCode?: number; reason?: string; cause?: unknown } = {}) {
    super(message);
    this.name = 'KubeApiError';
    this.statusCode = options.statusCode;
    this.reason = options.reason;
    if (options.cause !== undefined) (this as Error & { cause?: unknown }).cause = options.cause;
  }
}

export interface KubeTarget {
  /** Explicit kubeconfig file. Empty/undefined uses KUBECONFIG or ~/.kube/config. */
  kubeconfig?: string;
  /** Context name. Empty/undefined uses current-context. */
  context?: string;
  /** Namespace; empty/undefined uses the context namespace or "default". */
  namespace?: string;
}

export interface RequestOptions {
  body?: unknown;
  contentType?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface KubeClientOptions {
  requestTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

interface ExecCredential {
  apiVersion?: string;
  kind?: string;
  status?: {
    expirationTimestamp?: string;
    token?: string;
    clientCertificateData?: string;
    clientKeyData?: string;
  };
}

interface AuthContext {
  headers: Record<string, string>;
  ca?: Buffer;
  cert?: Buffer;
  key?: Buffer;
  rejectUnauthorized: boolean;
  servername?: string;
}

interface ExecCache {
  token?: string;
  cert?: Buffer;
  key?: Buffer;
  reuseUntil: number;
}

export class KubeClient {
  readonly contextName: string;
  readonly clusterName: string;
  readonly userName: string;
  readonly server: string;
  readonly defaultNamespace: string;
  readonly kubeconfigFiles: string[];

  private readonly context: NamedContext;
  private readonly cluster: NamedCluster;
  private readonly user?: NamedUser;
  private readonly requestTimeoutMs: number;
  private execCache?: ExecCache;

  private constructor(
    data: KubeconfigData,
    context: NamedContext,
    cluster: NamedCluster,
    user: NamedUser | undefined,
    defaultNamespace: string,
    options: KubeClientOptions,
  ) {
    this.context = context;
    this.cluster = cluster;
    this.user = user;
    this.contextName = context.name;
    this.clusterName = cluster.name;
    this.userName = context.user || '(anonymous)';
    this.server = cluster.server;
    this.defaultNamespace = defaultNamespace;
    this.kubeconfigFiles = data.files;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  static async load(target: KubeTarget = {}, options: KubeClientOptions = {}): Promise<KubeClient> {
    const home = options.home ?? os.homedir();
    const env = options.env ?? process.env;
    const data = await loadKubeconfig(target.kubeconfig, env, home);
    return KubeClient.fromData(data, target, options);
  }

  static fromData(
    data: KubeconfigData,
    target: Pick<KubeTarget, 'context' | 'namespace'> = {},
    options: KubeClientOptions = {},
  ): KubeClient {
    const selected = selectContext(data, target.context);
    if (selected.cluster.proxyUrl) {
      throw new KubeconfigError(
        `Il cluster "${selected.cluster.name}" usa proxy-url, non ancora supportato da KubeDeck.`,
      );
    }
    const namespace = target.namespace?.trim() || selected.namespace?.trim() || 'default';
    const context: NamedContext = {
      name: selected.name,
      cluster: selected.cluster.name,
      user: selected.user?.name ?? '',
      namespace: selected.namespace,
    };
    return new KubeClient(data, context, selected.cluster, selected.user, namespace, options);
  }

  /** Resolve a namespace option against the context/default namespace. */
  namespaceOr(namespace?: string): string {
    return namespace?.trim() || this.defaultNamespace;
  }

  async request<T = unknown>(method: string, apiPath: string, options: RequestOptions = {}): Promise<T> {
    const url = buildApiUrl(this.cluster.server, apiPath);
    const auth = await this.authContext();
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'kubedeck/0.4.0',
      ...auth.headers,
      ...(options.headers ?? {}),
    };

    let body: Buffer | string | undefined;
    if (options.body !== undefined) {
      if (typeof options.body === 'string' || Buffer.isBuffer(options.body)) {
        body = options.body;
      } else {
        body = JSON.stringify(options.body);
      }
      headers['Content-Type'] = options.contentType ?? 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(body));
    }

    const isHttps = url.protocol === 'https:';
    const transport = isHttps ? https : http;
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;

    return await new Promise<T>((resolve, reject) => {
      let settled = false;
      let timedOut = false;
      let timer: NodeJS.Timeout | undefined;
      const finish = (err: unknown, value?: T) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (err) reject(err);
        else resolve(value as T);
      };

      const requestOptions: https.RequestOptions = {
        method,
        headers,
        ...(isHttps && auth.ca ? { ca: auth.ca } : {}),
        ...(isHttps && auth.cert ? { cert: auth.cert } : {}),
        ...(isHttps && auth.key ? { key: auth.key } : {}),
        ...(isHttps ? { rejectUnauthorized: auth.rejectUnauthorized } : {}),
        ...(isHttps && auth.servername ? { servername: auth.servername } : {}),
      };

      const req = transport.request(url, requestOptions, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', (error) => finish(mapNetworkError(error, url)));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const status = res.statusCode ?? 0;
          const parsed = parseJsonOrText(text);
          if (status >= 200 && status < 300) {
            finish(null, parsed as T);
            return;
          }
          const failure = apiErrorFrom(status, statusText(res.statusMessage, status), parsed);
          finish(failure);
        });
      });

      timer = setTimeout(() => {
        timedOut = true;
        req.destroy();
      }, timeoutMs);
      timer.unref?.();

      req.on('error', (error) => {
        if (timedOut) {
          finish(new KubeApiError(`Timeout: l'API server non ha risposto entro ${Math.round(timeoutMs / 1000)}s.`));
        } else {
          finish(mapNetworkError(error, url));
        }
      });
      req.on('close', () => {
        if (!settled && timedOut) {
          finish(new KubeApiError(`Timeout: l'API server non ha risposto entro ${Math.round(timeoutMs / 1000)}s.`));
        }
      });

      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  // ---------------------------------------------------------------- credentials

  private async authContext(): Promise<AuthContext> {
    const headers: Record<string, string> = {};
    let ca: Buffer | undefined;
    let cert: Buffer | undefined;
    let key: Buffer | undefined;

    if (this.cluster.certificateAuthorityData) {
      ca = decodeBase64(this.cluster.certificateAuthorityData);
    } else if (this.cluster.certificateAuthority) {
      ca = await readFileOrThrow(this.cluster.certificateAuthority, 'certificate-authority');
    }

    const user = this.user;
    if (user) {
      try {
        if (user.clientCertificateData) {
          cert = decodeBase64(user.clientCertificateData);
        } else if (user.clientCertificate) {
          cert = await readFileOrThrow(user.clientCertificate, 'client-certificate');
        }
        if (user.clientKeyData) {
          key = decodeBase64(user.clientKeyData);
        } else if (user.clientKey) {
          key = await readFileOrThrow(user.clientKey, 'client-key');
        }
      } catch (error) {
        if (error instanceof KubeApiError) throw error;
        throw new KubeconfigError((error as Error).message);
      }
    }

    let bearerToken = user?.token;
    if (!bearerToken && user?.tokenFile) {
      try {
        bearerToken = (await fs.readFile(user.tokenFile, 'utf8')).trim();
      } catch (error) {
        throw new KubeApiError(`Impossibile leggere tokenFile ${user.tokenFile}: ${(error as Error).message}`);
      }
    }

    if (!bearerToken && user?.exec) {
      const exec = await this.execCredentials(user.exec);
      bearerToken = exec.token;
      if (exec.cert) cert = exec.cert;
      if (exec.key) key = exec.key;
    }

    if (!bearerToken && !cert && user?.authProvider) {
      throw new KubeApiError(
        `Il kubeconfig usa ${user.authProvider}, non supportato. Usa un contesto con token, certificati o exec credential plugin.`,
      );
    }

    if (bearerToken) {
      headers.Authorization = `Bearer ${bearerToken}`;
    } else if (user?.username !== undefined) {
      headers.Authorization =
        'Basic ' + Buffer.from(`${user.username}:${user.password ?? ''}`, 'utf8').toString('base64');
    }

    return {
      headers,
      ca,
      cert,
      key,
      rejectUnauthorized: !this.cluster.insecureSkipTlsVerify,
      servername: this.cluster.tlsServerName,
    };
  }

  private async execCredentials(exec: ExecConfig): Promise<{ token?: string; cert?: Buffer; key?: Buffer }> {
    if (this.execCache && Date.now() < this.execCache.reuseUntil) {
      return { token: this.execCache.token, cert: this.execCache.cert, key: this.execCache.key };
    }
    if (exec.interactiveMode === 'Always') {
      throw new KubeApiError(
        `Il plugin di autenticazione "${exec.command}" richiede input interattivo (interactiveMode: Always), non supportato in un plugin.`,
      );
    }
    const env: NodeJS.ProcessEnv = { ...process.env, ...exec.env };
    if (exec.provideClusterInfo) {
      const clusterInfo: Record<string, unknown> = {
        server: this.cluster.server,
        'insecure-skip-tls-verify': this.cluster.insecureSkipTlsVerify,
      };
      if (this.cluster.certificateAuthorityData) {
        clusterInfo['certificate-authority-data'] = this.cluster.certificateAuthorityData;
      } else if (this.cluster.certificateAuthority) {
        try {
          clusterInfo['certificate-authority-data'] = (await fs.readFile(this.cluster.certificateAuthority)).toString('base64');
        } catch {
          // the plugin may not need it
        }
      }
      if (this.cluster.tlsServerName) clusterInfo['tls-server-name'] = this.cluster.tlsServerName;
      env.KUBERNETES_EXEC_INFO = JSON.stringify({
        apiVersion: exec.apiVersion ?? 'client.authentication.k8s.io/v1beta1',
        kind: 'ExecCredential',
        spec: { interactive: false, cluster: clusterInfo },
      });
    }

    let stdout: string;
    try {
      const result = await execFileAsync(exec.command, exec.args, {
        env,
        timeout: 15_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      });
      stdout = result.stdout;
    } catch (error) {
      const err = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean };
      const details = err.stderr?.trim().split('\n').slice(0, 3).join(' ').slice(0, 300);
      const hint = err.code === 'ENOENT' && exec.installHint ? ` — ${exec.installHint}` : '';
      const reason =
        err.code === 'ENOENT'
          ? `comando non trovato: ${exec.command}${hint}`
          : err.killed
            ? `timeout dopo 15s`
            : details || err.message;
      throw new KubeApiError(`Exec credential plugin fallito (${exec.command}): ${reason}`);
    }

    let credential: ExecCredential;
    try {
      credential = JSON.parse(stdout) as ExecCredential;
    } catch {
      throw new KubeApiError(`Exec credential plugin (${exec.command}) non ha restituito JSON valido.`);
    }
    const status = credential.status ?? {};
    const token = typeof status.token === 'string' && status.token ? status.token : undefined;
    const cert = status.clientCertificateData ? Buffer.from(status.clientCertificateData, 'utf8') : undefined;
    const key = status.clientKeyData ? Buffer.from(status.clientKeyData, 'utf8') : undefined;
    if (!token && !cert) {
      throw new KubeApiError(`Exec credential plugin (${exec.command}) non ha restituito token o certificato.`);
    }

    const expiry = status.expirationTimestamp ? Date.parse(status.expirationTimestamp) : Number.NaN;
    const now = Date.now();
    let reuseUntil: number;
    if (Number.isFinite(expiry)) {
      reuseUntil = Math.max(now, expiry - 30_000);
    } else {
      reuseUntil = now + 60_000;
    }
    this.execCache = { token, cert, key, reuseUntil };
    return { token, cert, key };
  }
}

function buildApiUrl(server: string, apiPath: string): URL {
  let base: URL;
  try {
    base = new URL(server);
  } catch {
    throw new KubeconfigError(`Server Kubernetes non valido nel kubeconfig: ${server}`);
  }
  if (base.protocol !== 'https:' && base.protocol !== 'http:') {
    throw new KubeconfigError(`Protocollo del server non supportato: ${base.protocol}`);
  }
  const suffix = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  const basePath = base.pathname.replace(/\/+$/, '');
  return new URL(`${base.origin}${basePath}${suffix}`);
}

function decodeBase64(value: string): Buffer {
  return Buffer.from(value.replace(/\s+/g, ''), 'base64');
}

async function readFileOrThrow(file: string, what: string): Promise<Buffer> {
  try {
    return await fs.readFile(file);
  } catch (error) {
    throw new KubeApiError(`Impossibile leggere ${what} (${file}): ${(error as Error).message}`);
  }
}

function parseJsonOrText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return text;
  }
}

function statusText(statusMessage: string | undefined, status: number): string {
  return statusMessage?.trim() || `HTTP ${status}`;
}

function apiErrorFrom(status: number, statusMessage: string, payload: unknown): KubeApiError {
  const body = (payload && typeof payload === 'object' ? payload : {}) as {
    message?: unknown;
    reason?: unknown;
  };
  const reason = typeof body.reason === 'string' ? body.reason : undefined;
  const rawMessage = typeof body.message === 'string' ? body.message : '';
  const message = rawMessage.trim() || statusMessage;
  let friendly: string;
  if (status === 401) {
    friendly = `Autenticazione rifiutata (401): ${message}`;
  } else if (status === 403) {
    friendly = `Permessi insufficienti (403): ${message}`;
  } else if (status === 404) {
    friendly = `Risorsa non trovata (404): ${message}`;
  } else {
    friendly = `Errore Kubernetes (${status}${reason ? ` ${reason}` : ''}): ${message}`;
  }
  return new KubeApiError(friendly, { statusCode: status, reason });
}

function mapNetworkError(error: unknown, url: URL): KubeApiError {
  const err = error as NodeJS.ErrnoException & { code?: string };
  const code = err.code ?? '';
  const host = url.host;
  const messages: Record<string, string> = {
    ECONNREFUSED: `Connessione rifiutata da ${host}. L'API server è acceso?`,
    ENOTFOUND: `Host non trovato: ${url.hostname}`,
    EAI_AGAIN: `DNS temporaneamente non disponibile per ${url.hostname}`,
    ETIMEDOUT: `Timeout di connessione verso ${host}`,
    EHOSTUNREACH: `Host non raggiungibile: ${host}`,
    ENETUNREACH: `Rete non raggiungibile per ${host}`,
    ECONNRESET: `Connessione interrotta da ${host}`,
    DEPTH_ZERO_SELF_SIGNED_CERT: 'Certificato TLS autofirmato non considerato attendibile (manca il CA nel kubeconfig)',
    SELF_SIGNED_CERT_IN_CHAIN: 'Certificato TLS della CA autofirmato non attendibile',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'Impossibile verificare il certificato TLS del server (CA mancante?)',
    CERT_HAS_EXPIRED: 'Certificato TLS scaduto',
    ERR_TLS_CERT_ALTNAME_INVALID: `Il certificato TLS non corrisponde a ${url.hostname}`,
  };
  const detail = messages[code] ?? `Errore di rete verso ${host}: ${error instanceof Error ? error.message : String(error)}`;
  return new KubeApiError(detail, { cause: error, reason: code || undefined });
}
