import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const NIMI_READY_PREFIX = '__NIMI_DONETICK_READY__=';

const BACKEND_PROXY_PREFIXES = [
  '/api/',
  '/eapi/',
] as const;

const BACKEND_PROXY_EXACT_PATHS = new Set<string>([
  '/api',
  '/health',
]);

const FORWARDED_REQUEST_HEADERS = [
  'content-type',
  'accept',
  'accept-language',
  'authorization',
  'secretkey',
  'x-impersonate-user-id',
  'cache-control',
  'last-event-id',
  'range',
  'if-none-match',
  'if-modified-since',
] as const;

export function shouldProxyToBackend(pathname: string): boolean {
  if (BACKEND_PROXY_EXACT_PATHS.has(pathname)) {
    return true;
  }
  return BACKEND_PROXY_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function isSandboxProtectedBackendPath(pathname: string): boolean {
  return pathname === '/api'
    || pathname.startsWith('/api/')
    || pathname.startsWith('/eapi/');
}

export function parseReadyPortLine(line: string): number | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith(NIMI_READY_PREFIX)) {
    return null;
  }
  try {
    const payload = JSON.parse(trimmed.slice(NIMI_READY_PREFIX.length)) as { ready?: unknown };
    if (typeof payload.ready === 'number' && Number.isInteger(payload.ready) && payload.ready > 0 && payload.ready <= 65535) {
      return payload.ready;
    }
  } catch {
    return null;
  }
  return null;
}

export interface DonetickBackendConfigOptions {
  readonly jwtSecret: string;
  readonly storageDir: string;
}

function normalizePosixPath(targetPath: string): string {
  return targetPath.replace(/\\/gu, '/');
}

export function buildDonetickSelfhostedYaml(options: DonetickBackendConfigOptions): string {
  const storagePath = normalizePosixPath(options.storageDir);
  return [
    'name: "selfhosted"',
    'is_done_tick_dot_com: false',
    'is_user_creation_disabled: true',
    'single_circle_instance: true',
    'disable_password_auth: false',
    'telegram:',
    '  token: ""',
    'pushover:',
    '  token: ""',
    'database:',
    '  type: "sqlite"',
    '  migration: true',
    'jwt:',
    `  secret: "${options.jwtSecret}"`,
    '  session_time: 720h',
    '  max_refresh: 2160h',
    'server:',
    '  port: 2021',
    '  read_timeout: 30s',
    '  write_timeout: 30s',
    '  rate_period: 60s',
    '  rate_limit: 3000',
    '  cors_allow_origins:',
    '    - "http://127.0.0.1:4434"',
    '    - "https://donetick.invalid"',
    '  serve_frontend: false',
    '  serve_swagger: false',
    '  public_host: ""',
    'logging:',
    '  level: "warn"',
    '  encoding: "console"',
    '  development: false',
    'scheduler_jobs:',
    '  due_job: 30m',
    '  overdue_job: 3h',
    '  pre_due_job: 3h',
    'storage:',
    '  storage_type: "local"',
    `  base_path: "${storagePath}"`,
    '  max_user_storage: 10737418240',
    '  max_file_size: 20971520',
    'realtime:',
    '  enabled: true',
    '  websocket_enabled: false',
    '  sse_enabled: true',
    '  heartbeat_interval: 60s',
    '  connection_timeout: 120s',
    '  max_connections: 64',
    '  max_connections_per_user: 8',
    '  event_queue_size: 512',
    '  cleanup_interval: 2m',
    '  stale_threshold: 5m',
    '  enable_compression: true',
    '  enable_stats: false',
    '  allowed_origins:',
    '    - "http://127.0.0.1:4434"',
    '    - "https://donetick.invalid"',
    'webhook:',
    '  timeout: 5s',
    '  queue_size: 16',
    '  block_private_networks: true',
    '  allow_loopback: false',
    '  require_https: true',
    'bridge:',
    '  enabled: false',
    '  base_url: ""',
    '  instance_id: ""',
    '  instance_token: ""',
    'mcp:',
    '  enabled: false',
    '',
  ].join('\n');
}

export interface DonetickBackendEnvOptions {
  readonly dataDir: string;
  readonly hostKey: string;
  readonly baseEnv?: NodeJS.ProcessEnv;
}

export function buildDonetickBackendEnv(options: DonetickBackendEnvOptions): Record<string, string | undefined> {
  const baseEnv = options.baseEnv ?? process.env;
  const dbPath = normalizePosixPath(path.join(options.dataDir, 'donetick.db'));

  return {
    HOME: baseEnv.HOME,
    USERPROFILE: baseEnv.USERPROFILE,
    SYSTEMROOT: baseEnv.SYSTEMROOT,
    TEMP: baseEnv.TEMP,
    TMPDIR: baseEnv.TMPDIR,
    PATH: baseEnv.PATH,
    TZ: baseEnv.TZ || 'UTC',
    DT_ENV: 'selfhosted',
    DT_SQLITE_PATH: `${dbPath}?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)`,
    DONETICK_NIMI_HOST_KEY: options.hostKey,
    DONETICK_NIMI_READY_STDOUT: '1',
    DONETICK_NIMI_LISTEN_ADDR: '127.0.0.1:0',
  };
}

const diskWriteQueues = new Map<string, Promise<void>>();

export function runSerializedForPath<T>(targetPath: string, task: () => Promise<T>): Promise<T> {
  const canonicalKey = path.resolve(targetPath);
  const previous = diskWriteQueues.get(canonicalKey) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  diskWriteQueues.set(canonicalKey, tail);
  void tail.finally(() => {
    if (diskWriteQueues.get(canonicalKey) === tail) {
      diskWriteQueues.delete(canonicalKey);
    }
  });
  return next;
}

export async function writeFileAtomically(
  targetPath: string,
  content: string,
  mode = 0o600,
): Promise<void> {
  await runSerializedForPath(targetPath, async () => {
    const tempPath = `${targetPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(tempPath, content, { encoding: 'utf8', mode });
      await rename(tempPath, targetPath);
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
  });
}

async function ensurePersistentJwtSecret(dataDir: string): Promise<string> {
  const secretPath = path.join(dataDir, 'jwt.secret');
  return runSerializedForPath(secretPath, async () => {
    try {
      const existing = (await readFile(secretPath, 'utf8')).trim();
      if (/^[0-9a-f]{64,}$/iu.test(existing)) {
        return existing;
      }
    } catch {
      // Generate a new per-profile JWT secret below.
    }
    const generated = randomBytes(32).toString('hex');
    const tempPath = `${secretPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(tempPath, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
      await rename(tempPath, secretPath);
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
    return generated;
  });
}

export class DonetickBackend {
  private child?: ChildProcessWithoutNullStreams;
  private exitPromise?: Promise<void>;
  private readyTimeout?: ReturnType<typeof setTimeout>;
  private readonly lifetime = new AbortController();
  private readonly hostKey = randomBytes(32).toString('hex');
  private readonly ready: Promise<number>;

  constructor(
    private readonly appRoot: string,
    private readonly userDataDir: string,
    private readonly packaged: boolean,
  ) {
    this.ready = this.start();
    this.ready.catch(() => this.stop());
  }

  private resolveBinaryPath(): string {
    const exeName = process.platform === 'win32' ? 'donetick.exe' : 'donetick';
    if (this.packaged) {
      return path.join(process.resourcesPath, 'donetick-backend', exeName);
    }
    return path.join(this.appRoot, '.nimi', 'local', 'backend', exeName);
  }

  private async start(): Promise<number> {
    const dataDir = path.join(this.userDataDir, 'donetick-data');
    const configDir = path.join(dataDir, 'config');
    const storageDir = path.join(dataDir, 'storage');

    await mkdir(configDir, { recursive: true, mode: 0o700 });
    await mkdir(storageDir, { recursive: true, mode: 0o700 });
    this.lifetime.signal.throwIfAborted();

    const jwtSecret = await ensurePersistentJwtSecret(dataDir);
    const configPath = path.join(configDir, 'selfhosted.yaml');
    const yamlContent = buildDonetickSelfhostedYaml({
      jwtSecret,
      storageDir,
    });
    await writeFileAtomically(configPath, yamlContent, 0o600);
    this.lifetime.signal.throwIfAborted();

    const binaryPath = this.resolveBinaryPath();
    if (!existsSync(binaryPath)) {
      throw new Error(`Donetick Go companion binary not found at ${binaryPath}. Run pnpm run build:backend first.`);
    }

    const env = buildDonetickBackendEnv({
      dataDir,
      hostKey: this.hostKey,
    });

    const child = spawn(
      binaryPath,
      [],
      {
        cwd: dataDir,
        stdio: 'pipe',
        windowsHide: true,
        env,
      },
    );
    this.child = child;
    this.exitPromise = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      const finish = () => {
        child.removeListener('exit', finish);
        child.removeListener('error', finish);
        resolve();
      };
      child.once('exit', finish);
      child.once('error', finish);
    });
    child.stderr.pipe(process.stderr, { end: false });

    return new Promise<number>((resolve, reject) => {
      let settled = false;
      const clearReadyTimer = () => {
        if (this.readyTimeout) {
          clearTimeout(this.readyTimeout);
          this.readyTimeout = undefined;
        }
      };
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        clearReadyTimer();
        reject(error);
        this.stop();
      };

      const timeout = setTimeout(() => {
        fail(new Error('Donetick companion backend startup timed out after 30s.'));
      }, 30_000);
      timeout.unref?.();
      this.readyTimeout = timeout;

      if (this.lifetime.signal.aborted) {
        fail(new Error('Donetick companion backend stopped during startup.'));
        return;
      }
      this.lifetime.signal.addEventListener(
        'abort',
        () => fail(new Error('Donetick companion backend stopped during startup.')),
        { once: true },
      );

      child.once('error', fail);
      child.once('exit', (code, signal) => {
        fail(new Error(`Donetick companion backend exited unexpectedly (${signal || `code ${String(code)}`}).`));
      });

      let buffered = '';
      child.stdout.on('data', (chunk: Buffer) => {
        if (settled) return;
        buffered += chunk.toString('utf8');
        let newlineIdx: number;
        while ((newlineIdx = buffered.indexOf('\n')) !== -1) {
          const line = buffered.slice(0, newlineIdx);
          buffered = buffered.slice(newlineIdx + 1);
          const port = parseReadyPortLine(line);
          if (port !== null) {
            settled = true;
            clearReadyTimer();
            resolve(port);
            return;
          }
        }
      });
    });
  }

  async waitForPort(): Promise<number> {
    return this.ready;
  }

  async proxyRequest(pathname: string, search: string, request: Request): Promise<Response> {
    const port = await this.ready;
    const signal = AbortSignal.any([request.signal, this.lifetime.signal]);
    signal.throwIfAborted();

    const targetUrl = new URL(`http://127.0.0.1:${port}`);
    targetUrl.pathname = pathname;
    targetUrl.search = search;

    const headers = new Headers();
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = request.headers.get(name);
      if (value) {
        headers.set(name, value);
      }
    }
    headers.set('x-nimi-host-key', this.hostKey);

    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    const upstream = await fetch(targetUrl, {
      method: request.method,
      headers,
      ...(hasBody ? { body: request.body, duplex: 'half' } : {}),
      signal,
      redirect: 'manual',
    } as RequestInit);

    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.delete('set-cookie');
    responseHeaders.delete('content-encoding');
    responseHeaders.delete('content-length');
    responseHeaders.delete('transfer-encoding');
    responseHeaders.set('x-content-type-options', 'nosniff');
    if (isSandboxProtectedBackendPath(pathname)) {
      responseHeaders.set('content-security-policy', "sandbox; default-src 'none'");
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  }

  stop(): void {
    if (this.readyTimeout) {
      clearTimeout(this.readyTimeout);
      this.readyTimeout = undefined;
    }
    if (this.lifetime.signal.aborted) {
      return;
    }
    this.lifetime.abort();
    if (this.child && !this.child.killed) {
      this.child.kill();
    }
  }

  async stopAndWait(timeoutMs = 2000): Promise<void> {
    this.stop();
    const waitExit = this.exitPromise;
    if (!waitExit) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        waitExit,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }
}
