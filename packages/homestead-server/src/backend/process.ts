/**
 * `myhomestead/homestead` backend connection & optional process supervisor.
 *
 * `rambleraptor/homestead` runs as a thin application layer on top of a
 * `myhomestead/homestead` BaaS server. Two connection modes are supported:
 *
 *  1. **External mode** (`MYHOMESTEAD_URL` / `HOMESTEAD_BACKEND_URL` or
 *     `opts.url` set): connects directly to an already-running `myhomestead`
 *     instance using `MYHOMESTEAD_ADMIN_TOKEN`, or signs in with
 *     `MYHOMESTEAD_SUPERUSER_EMAIL` + `MYHOMESTEAD_SUPERUSER_PASSWORD`.
 *  2. **Managed mode** (default): spawns the `myhomestead` Rust binary
 *     (`homestead serve`) on a local loopback port backed by
 *     `<dataDir>/myhomestead/data/homestead.db`, bootstrapping a service
 *     superuser via `HOMESTEAD_SUPERUSER_EMAIL` + `HOMESTEAD_SUPERUSER_PASSWORD`.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '../log';
import { generateToken } from '../security/time';

const log = createLogger('myhomestead');

const SERVICE_CREDS_FILE = 'myhomestead-service.json';
const DEFAULT_SERVICE_EMAIL = 'homestead-layer@internal.local';
const READY_TIMEOUT_MS = 15_000;

export interface BackendOptions {
  /** Data directory for this Homestead instance. */
  dataDir: string;
  /** External `myhomestead` base URL (skips spawning a local binary). */
  url?: string;
  /** Explicit path to the `myhomestead` binary (overrides auto-discovery). */
  binaryPath?: string;
  /** Explicit DB path when spawning `myhomestead` (defaults to `<dataDir>/myhomestead/data/homestead.db`). */
  dbPath?: string;
  /** Service superuser credentials (defaults to env or persisted file in `dataDir`). */
  superuserEmail?: string;
  superuserPassword?: string;
  /** Pre-existing superuser/admin token for external mode. */
  serviceToken?: string;
  /** Optional custom fetch implementation (defaults to global `fetch`). */
  fetchImpl?: typeof fetch;
}

interface StoredServiceCreds {
  email: string;
  password: string;
}

export interface MyHomesteadBackend {
  /** Base URL of the `myhomestead` server, e.g. `http://127.0.0.1:41234` (no trailing slash). */
  readonly url: string;
  /** Whether this process spawned and owns the `myhomestead` child process. */
  readonly managed: boolean;
  /** Path to the `myhomestead` SQLite database when managed. */
  readonly dbPath: string | null;
  /** Active service superuser bearer token (used for schema sync, worker setup, system ops). */
  serviceToken: string;
  /** Low-level fetch against `myhomestead` (prepends `this.url`). */
  rawFetch(path: string, init?: RequestInit & { token?: string }): Promise<Response>;
  /** JSON helper against `myhomestead` `/v1/*`; throws on non-2xx. */
  json<T = unknown>(path: string, init?: RequestInit & { token?: string }): Promise<T>;
  /** Probes `myhomestead` readiness (`GET /v1/auth/config`). */
  healthCheck(): Promise<boolean>;
  /** Re-authenticates the service superuser if its token expires or was rotated. */
  refreshServiceToken(): Promise<string>;
  /** Stops the managed `myhomestead` child process (no-op in external mode). */
  close(): Promise<void>;
}

/** Find a free TCP port on 127.0.0.1. */
function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('could not allocate loopback port'));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

/**
 * Locate the `myhomestead` Rust binary. Checks:
 *  1. `explicit` argument / `MYHOMESTEAD_BIN` / `HOMESTEAD_BACKEND_BIN`
 *  2. Sibling workspace checkouts (`../../../myhomestead/homestead/target/{release,debug}/homestead`)
 *  3. `homestead` on `PATH`
 */
export function resolveMyHomesteadBinary(explicit?: string): string {
  const fromEnv =
    explicit || process.env.MYHOMESTEAD_BIN || process.env.HOMESTEAD_BACKEND_BIN;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  const here = dirname(fileURLToPath(import.meta.url));
  // packages/homestead-server/src/backend -> repo root -> sibling myhomestead/homestead
  const repoRoot = resolve(here, '../../../..');
  const candidates = [
    resolve(repoRoot, '../../myhomestead/homestead/target/release/homestead'),
    resolve(repoRoot, '../../myhomestead/homestead/target/debug/homestead'),
    resolve(process.cwd(), '../myhomestead/homestead/target/release/homestead'),
    resolve(process.cwd(), '../myhomestead/homestead/target/debug/homestead'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }

  // Search PATH for `myhomestead` or `homestead`, skipping `node_modules/.bin`
  // where `@rambleraptor/homestead-cli`'s own `homestead` bin shim lives.
  const pathDirs = (process.env.PATH ?? '').split(':').filter(Boolean);
  for (const name of ['myhomestead', 'homestead']) {
    for (const dir of pathDirs) {
      if (dir.includes('node_modules/.bin')) continue;
      const full = join(dir, name);
      if (existsSync(full)) return full;
    }
  }
  return 'myhomestead';
}

function loadOrCreateServiceCreds(
  dataDir: string,
  explicitEmail?: string,
  explicitPassword?: string,
): StoredServiceCreds {
  const email =
    explicitEmail ||
    process.env.MYHOMESTEAD_SUPERUSER_EMAIL ||
    process.env.HOMESTEAD_SUPERUSER_EMAIL;
  const password =
    explicitPassword ||
    process.env.MYHOMESTEAD_SUPERUSER_PASSWORD ||
    process.env.HOMESTEAD_SUPERUSER_PASSWORD;
  if (email && password) return { email, password };

  mkdirSync(dataDir, { recursive: true });
  const filePath = join(dataDir, SERVICE_CREDS_FILE);
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<StoredServiceCreds>;
      if (parsed.email && parsed.password) {
        return { email: parsed.email, password: parsed.password };
      }
    } catch {
      // Fall through to regenerate.
    }
  }
  const fresh: StoredServiceCreds = {
    email: email || DEFAULT_SERVICE_EMAIL,
    password: password || generateToken().slice(0, 32),
  };
  writeFileSync(filePath, JSON.stringify(fresh, null, 2), { mode: 0o600 });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Best-effort on filesystems without POSIX perms.
  }
  return fresh;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function waitForReady(
  url: string,
  fetchImpl: typeof fetch,
  child: ChildProcess | null,
  stderrBuf: string[],
): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) {
      throw new Error(
        `myhomestead exited early (code ${child.exitCode}): ${stderrBuf.join('').trim()}`,
      );
    }
    try {
      const res = await fetchImpl(`${url}/v1/auth/config`);
      if (res.ok) return;
    } catch {
      // Not listening yet.
    }
    await sleep(50);
  }
  throw new Error(
    `timed out waiting for myhomestead at ${url}: ${stderrBuf.join('').trim()}`,
  );
}

async function signInSuperuser(
  url: string,
  fetchImpl: typeof fetch,
  creds: StoredServiceCreds,
): Promise<string> {
  const res = await fetchImpl(`${url}/v1/superusers:signInWithPassword`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: creds.email, password: creds.password }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(
      `myhomestead superuser sign-in failed (${res.status}): ${detail}`,
    );
  }
  const data = (await res.json()) as { token?: string };
  if (!data.token) {
    throw new Error('myhomestead superuser sign-in returned no token');
  }
  return data.token;
}

/**
 * Connect to an external `myhomestead` server or spawn and supervise a local
 * `homestead serve` process, returning a ready-to-use {@link MyHomesteadBackend}.
 */
export async function connectMyHomestead(
  opts: BackendOptions,
): Promise<MyHomesteadBackend> {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const externalUrl = (
    opts.url ||
    process.env.MYHOMESTEAD_URL ||
    process.env.HOMESTEAD_BACKEND_URL ||
    ''
  ).replace(/\/+$/, '');

  const creds = loadOrCreateServiceCreds(
    opts.dataDir,
    opts.superuserEmail,
    opts.superuserPassword,
  );

  let url = externalUrl;
  let child: ChildProcess | null = null;
  let dbPath: string | null = null;
  const stderrBuf: string[] = [];

  if (!url) {
    const bin = resolveMyHomesteadBinary(opts.binaryPath);
    const port = await getFreePort();
    url = `http://127.0.0.1:${port}`;
    const mhDir = join(opts.dataDir, 'myhomestead');
    mkdirSync(join(mhDir, 'data'), { recursive: true });
    dbPath = opts.dbPath ?? join(mhDir, 'data', 'homestead.db');

    const args = [
      'serve',
      '--dir',
      mhDir,
      '--db',
      dbPath,
      '--listen',
      `127.0.0.1:${port}`,
      '--origin',
      `http://localhost:${port}`,
    ];
    child = spawn(bin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        HOMESTEAD_SUPERUSER_EMAIL: creds.email,
        HOMESTEAD_SUPERUSER_PASSWORD: creds.password,
        HOMESTEAD_ALLOW_LOCAL_HOOK_URLS: '1',
      },
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const s = chunk.toString('utf8');
      if (stderrBuf.length < 50) stderrBuf.push(s);
    });
    child.on('error', (err) => {
      stderrBuf.push(String(err));
    });

    try {
      await waitForReady(url, fetchImpl, child, stderrBuf);
    } catch (err) {
      child.kill('SIGTERM');
      throw err;
    }
    log.info('managed myhomestead backend ready', { url, dbPath });
  } else {
    await waitForReady(url, fetchImpl, null, stderrBuf);
    log.info('connected to external myhomestead backend', { url });
  }

  let serviceToken =
    opts.serviceToken ||
    process.env.MYHOMESTEAD_ADMIN_TOKEN ||
    (await signInSuperuser(url, fetchImpl, creds));

  const backend: MyHomesteadBackend = {
    url,
    managed: child !== null,
    dbPath,
    get serviceToken() {
      return serviceToken;
    },
    set serviceToken(v: string) {
      serviceToken = v;
    },
    async rawFetch(path: string, init: RequestInit & { token?: string } = {}): Promise<Response> {
      const headers = new Headers(init.headers);
      const tok = init.token !== undefined ? init.token : serviceToken;
      if (tok && !headers.has('authorization')) {
        headers.set('Authorization', `Bearer ${tok}`);
      }
      const normalized = path.startsWith('/') ? path : `/${path}`;
      const { token: _unused, ...rest } = init;
      return fetchImpl(`${url}${normalized}`, { ...rest, headers });
    },
    async json<T = unknown>(
      path: string,
      init: RequestInit & { token?: string } = {},
    ): Promise<T> {
      const res = await backend.rawFetch(path, init);
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`myhomestead ${init.method ?? 'GET'} ${path} → ${res.status}: ${text}`);
      }
      return (await res.json()) as T;
    },
    async healthCheck(): Promise<boolean> {
      try {
        const res = await fetchImpl(`${url}/v1/auth/config`);
        return res.ok;
      } catch {
        return false;
      }
    },
    async refreshServiceToken(): Promise<string> {
      serviceToken = await signInSuperuser(url, fetchImpl, creds);
      return serviceToken;
    },
    async close(): Promise<void> {
      if (!child) return;
      const proc = child;
      child = null;
      if (proc.exitCode !== null || proc.killed) return;
      await new Promise<void>((resolveStop) => {
        const timer = setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // already gone
          }
          resolveStop();
        }, 3000);
        if (typeof timer.unref === 'function') timer.unref();
        proc.once('exit', () => {
          clearTimeout(timer);
          resolveStop();
        });
        try {
          proc.kill('SIGTERM');
        } catch {
          clearTimeout(timer);
          resolveStop();
        }
      });
    },
  };

  return backend;
}
