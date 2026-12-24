/**
 * `homestead tokens <list|create|revoke>` — manage Personal Access Tokens
 * (PATs) against a running Homestead server.
 *
 * Uses the saved `homestead login` profile by default (which holds a normal
 * interactive session token, as `POST /api/tokens` requires). Also accepts
 * `--profile`, `--server`/`--server-url`, `--token`, or `--email`+`--password`.
 */

import { getProfile } from './credentials.ts';
import { normalizeServer } from './login.ts';

export type ScopeCapability = 'read' | 'write' | 'manage';
export type ScopeTarget = 'all' | 'app' | 'collection';
export type ScopeEffect = 'allow' | 'deny';

export interface TokenScope {
  capability: ScopeCapability;
  target_scope: ScopeTarget;
  target_app?: string;
  resource_type?: string;
  filter?: string;
  effect?: ScopeEffect;
}

export interface PersonalAccessTokenRecord {
  id: string;
  name: string;
  token_prefix?: string;
  expires_at?: string;
  last_used_at?: string;
  scopes?: TokenScope[];
}

export interface TokenAuthOptions {
  profile?: string;
  server?: string;
  token?: string;
  email?: string;
  password?: string;
}

export interface CreateTokenOptions extends TokenAuthOptions {
  name?: string;
  scopes?: string[];
  expires?: string;
  json?: boolean;
  raw?: boolean;
}

export interface ListTokensOptions extends TokenAuthOptions {
  json?: boolean;
}

export interface RevokeTokenOptions extends TokenAuthOptions {
  id?: string;
  json?: boolean;
}

export interface TokenDeps {
  fetchFn?: typeof fetch;
  now?: () => Date;
  log?: (line: string) => void;
  error?: (line: string) => void;
}

const CAPABILITIES = new Set<string>(['read', 'write', 'manage']);

/**
 * Parse a CLI `--scope` specification into a `TokenScope` object.
 *
 * Accepted forms:
 *   - `[deny:]<capability>:all`
 *   - `[deny:]<capability>:app:<app-slug>`
 *   - `[deny:]<capability>:collection:<resource-type>[:<filter>]`
 *
 * Examples:
 *   `write:all`
 *   `read:app:groceries`
 *   `write:collection:grocery`
 *   `deny:write:collection:credential`
 *   `read:collection:grocery:checked=false`
 */
export function parseScopeSpec(raw: string): TokenScope {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('empty --scope value');
  }

  let rest = trimmed;
  let effect: ScopeEffect | undefined;
  if (rest.startsWith('deny:')) {
    effect = 'deny';
    rest = rest.slice('deny:'.length);
  } else if (rest.startsWith('allow:')) {
    effect = 'allow';
    rest = rest.slice('allow:'.length);
  }

  const firstColon = rest.indexOf(':');
  if (firstColon === -1) {
    throw new Error(
      `invalid --scope ${JSON.stringify(raw)} — expected <read|write|manage>:<all|app:<slug>|collection:<type>>`,
    );
  }

  const capability = rest.slice(0, firstColon).toLowerCase();
  if (!CAPABILITIES.has(capability)) {
    throw new Error(
      `invalid capability ${JSON.stringify(capability)} in --scope ${JSON.stringify(raw)} (expected read, write, or manage)`,
    );
  }

  const target = rest.slice(firstColon + 1).trim();
  if (target === 'all') {
    return {
      capability: capability as ScopeCapability,
      target_scope: 'all',
      ...(effect ? { effect } : {}),
    };
  }

  if (target.startsWith('app:')) {
    const appSlug = target.slice('app:'.length).trim();
    if (!appSlug) {
      throw new Error(`missing app slug in --scope ${JSON.stringify(raw)} (e.g. ${capability}:app:chat)`);
    }
    return {
      capability: capability as ScopeCapability,
      target_scope: 'app',
      target_app: appSlug,
      ...(effect ? { effect } : {}),
    };
  }

  if (target.startsWith('collection:')) {
    const after = target.slice('collection:'.length);
    const filterSep = after.indexOf(':');
    const resourceType = (filterSep === -1 ? after : after.slice(0, filterSep)).trim();
    const filter = filterSep === -1 ? undefined : after.slice(filterSep + 1).trim() || undefined;
    if (!resourceType) {
      throw new Error(
        `missing resource type in --scope ${JSON.stringify(raw)} (e.g. ${capability}:collection:grocery)`,
      );
    }
    return {
      capability: capability as ScopeCapability,
      target_scope: 'collection',
      resource_type: resourceType,
      ...(filter ? { filter } : {}),
      ...(effect ? { effect } : {}),
    };
  }

  throw new Error(
    `invalid target ${JSON.stringify(target)} in --scope ${JSON.stringify(raw)} — expected "all", "app:<slug>", or "collection:<resource>"`,
  );
}

/**
 * Parse `--expires`: either a relative duration (`30d`, `12h`, `1y`) or an
 * ISO-8601 date/datetime string. Returns an RFC3339 UTC string without millis.
 */
export function parseExpires(raw: string, now: Date = new Date()): string {
  const trimmed = raw.trim();
  const rel = /^(\d+)([hdwy])$/i.exec(trimmed);
  let target: Date;
  if (rel) {
    const amount = Number(rel[1]);
    const unit = rel[2]!.toLowerCase();
    const msPerUnit: Record<string, number> = {
      h: 3_600_000,
      d: 86_400_000,
      w: 7 * 86_400_000,
      y: 365 * 86_400_000,
    };
    target = new Date(now.getTime() + amount * msPerUnit[unit]!);
  } else {
    target = new Date(trimmed);
  }
  if (Number.isNaN(target.getTime())) {
    throw new Error(
      `invalid --expires ${JSON.stringify(raw)} — pass an ISO date (e.g. 2027-01-01) or relative duration (e.g. 30d, 1y)`,
    );
  }
  return target.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Format a scope concisely for terminal output. */
export function formatScope(scope: TokenScope): string {
  const prefix = scope.effect === 'deny' ? 'deny:' : '';
  if (scope.target_scope === 'all') return `${prefix}${scope.capability}:all`;
  if (scope.target_scope === 'app') return `${prefix}${scope.capability}:app:${scope.target_app ?? '?'}`;
  const filter = scope.filter ? `:${scope.filter}` : '';
  return `${prefix}${scope.capability}:collection:${scope.resource_type ?? '?'}${filter}`;
}

interface ResolvedSession {
  origin: string;
  token: string;
  userId?: string;
}

async function resolveSession(
  opts: TokenAuthOptions,
  fetchFn: typeof fetch,
): Promise<ResolvedSession> {
  const saved = getProfile(opts.profile);
  if (opts.profile && !saved) {
    throw new Error(`no such profile "${opts.profile}" — run \`homestead profiles\` to list saved profiles`);
  }

  const origin = opts.server
    ? normalizeServer(opts.server)
    : saved?.profile.server
      ? normalizeServer(saved.profile.server)
      : 'http://127.0.0.1:3000';

  if (opts.email !== undefined || opts.password !== undefined) {
    if (!opts.email || opts.password === undefined) {
      throw new Error('pass both --email and --password together');
    }
    let res: Response;
    try {
      res = await fetchFn(`${origin}/api/aep/users/:login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: opts.email, password: opts.password }),
      });
    } catch {
      throw new Error(`cannot reach ${origin} — is the server running and the URL correct?`);
    }
    if (res.status === 401) throw new Error('invalid email or password');
    if (!res.ok) {
      throw new Error(`login failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    }
    const body = (await res.json()) as { token?: string; user?: { id?: string } };
    if (!body.token) throw new Error('login response missing token');
    return { origin, token: body.token, userId: body.user?.id };
  }

  if (opts.token) {
    return { origin, token: opts.token };
  }

  if (!saved) {
    throw new Error(
      'not logged in — run `homestead login` first, or pass --email and --password',
    );
  }
  return { origin, token: saved.profile.token, userId: saved.profile.userId };
}

async function resolveUserId(session: ResolvedSession, fetchFn: typeof fetch): Promise<string> {
  if (session.userId) return session.userId;
  const res = await fetchFn(`${session.origin}/api/aep/users/me`, {
    headers: { Authorization: `Bearer ${session.token}` },
  });
  if (!res.ok) {
    throw new Error(`failed to resolve current user (${res.status})`);
  }
  const user = (await res.json()) as { id?: string };
  if (!user.id) throw new Error('whoami response missing user id');
  return user.id;
}

async function readErrorMessage(res: Response): Promise<string> {
  const text = await res.text();
  try {
    const parsed = JSON.parse(text) as { error?: string | { message?: string }; message?: string };
    if (typeof parsed.error === 'string') return parsed.error;
    if (parsed.error && typeof parsed.error.message === 'string') return parsed.error.message;
    if (typeof parsed.message === 'string') return parsed.message;
  } catch {
    // Plain text error body.
  }
  return text.slice(0, 200) || `HTTP ${res.status}`;
}

export async function createTokenCmd(
  opts: CreateTokenOptions,
  deps: TokenDeps = {},
): Promise<number> {
  const fetchFn = deps.fetchFn ?? fetch;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((l: string) => console.log(l));
  const errLog = deps.error ?? ((l: string) => console.error(l));

  const name = opts.name?.trim();
  if (!name) {
    errLog('a token name is required — e.g. `homestead tokens create "Fridge Display" --scope=write:all`');
    return 1;
  }

  let scopes: TokenScope[];
  try {
    scopes = (opts.scopes ?? []).map(parseScopeSpec);
  } catch (err) {
    errLog(err instanceof Error ? err.message : String(err));
    return 1;
  }

  if (scopes.length === 0) {
    errLog(
      'at least one --scope is required (a token with no scopes has no access) — e.g. `--scope=write:all` or `--scope=write:app:groceries`',
    );
    return 1;
  }

  let expiresAt: string | undefined;
  if (opts.expires) {
    try {
      expiresAt = parseExpires(opts.expires, now());
    } catch (err) {
      errLog(err instanceof Error ? err.message : String(err));
      return 1;
    }
  }

  let session: ResolvedSession;
  try {
    session = await resolveSession(opts, fetchFn);
  } catch (err) {
    errLog(err instanceof Error ? err.message : String(err));
    return 1;
  }

  let res: Response;
  try {
    res = await fetchFn(`${session.origin}/api/tokens`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name,
        ...(expiresAt ? { expires_at: expiresAt } : {}),
        scopes,
      }),
    });
  } catch {
    errLog(`cannot reach ${session.origin} — is the server running?`);
    return 1;
  }

  if (!res.ok) {
    errLog(`failed to create token (${res.status}): ${await readErrorMessage(res)}`);
    return 1;
  }

  const created = (await res.json()) as { id: string; token: string };
  if (opts.raw) {
    log(created.token);
    return 0;
  }
  if (opts.json) {
    log(JSON.stringify({ id: created.id, name, token: created.token, scopes, ...(expiresAt ? { expires_at: expiresAt } : {}) }, null, 2));
    return 0;
  }

  log(`Created personal access token "${name}" (id: ${created.id})`);
  log(`  Scopes  : ${scopes.map(formatScope).join(', ')}`);
  if (expiresAt) log(`  Expires : ${expiresAt}`);
  log(`  Token   : ${created.token}`);
  log('');
  log('Save this token now — it will not be shown again.');
  return 0;
}

export async function listTokensCmd(
  opts: ListTokensOptions,
  deps: TokenDeps = {},
): Promise<number> {
  const fetchFn = deps.fetchFn ?? fetch;
  const log = deps.log ?? ((l: string) => console.log(l));
  const errLog = deps.error ?? ((l: string) => console.error(l));

  let session: ResolvedSession;
  let userId: string;
  try {
    session = await resolveSession(opts, fetchFn);
    userId = await resolveUserId(session, fetchFn);
  } catch (err) {
    errLog(err instanceof Error ? err.message : String(err));
    return 1;
  }

  let res: Response;
  try {
    res = await fetchFn(
      `${session.origin}/api/aep/users/${encodeURIComponent(userId)}/personal-access-tokens`,
      { headers: { Authorization: `Bearer ${session.token}` } },
    );
  } catch {
    errLog(`cannot reach ${session.origin} — is the server running?`);
    return 1;
  }

  if (!res.ok) {
    errLog(`failed to list tokens (${res.status}): ${await readErrorMessage(res)}`);
    return 1;
  }

  const body = (await res.json()) as { results?: PersonalAccessTokenRecord[] };
  const tokens = body.results ?? [];

  if (opts.json) {
    log(JSON.stringify(tokens, null, 2));
    return 0;
  }

  if (tokens.length === 0) {
    log('No personal access tokens.');
    return 0;
  }

  for (const t of tokens) {
    const scopeText = (t.scopes ?? []).map(formatScope).join(', ') || '(none)';
    const prefix = t.token_prefix ?? '';
    const expires = t.expires_at ? `expires ${t.expires_at.slice(0, 10)}` : 'never expires';
    log(`${t.id}  ${prefix.padEnd(18)}  ${t.name.padEnd(20)}  ${expires.padEnd(18)}  ${scopeText}`);
  }
  return 0;
}

export async function revokeTokenCmd(
  opts: RevokeTokenOptions,
  deps: TokenDeps = {},
): Promise<number> {
  const fetchFn = deps.fetchFn ?? fetch;
  const log = deps.log ?? ((l: string) => console.log(l));
  const errLog = deps.error ?? ((l: string) => console.error(l));

  const id = opts.id?.trim();
  if (!id) {
    errLog('a token id is required — e.g. `homestead tokens revoke <id>`');
    return 1;
  }

  let session: ResolvedSession;
  try {
    session = await resolveSession(opts, fetchFn);
  } catch (err) {
    errLog(err instanceof Error ? err.message : String(err));
    return 1;
  }

  let res: Response;
  try {
    res = await fetchFn(`${session.origin}/api/tokens/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${session.token}` },
    });
  } catch {
    errLog(`cannot reach ${session.origin} — is the server running?`);
    return 1;
  }

  if (!res.ok) {
    errLog(`failed to revoke token (${res.status}): ${await readErrorMessage(res)}`);
    return 1;
  }

  if (opts.json) {
    log(JSON.stringify({ revoked: id }, null, 2));
    return 0;
  }
  log(`Revoked personal access token ${id}.`);
  return 0;
}
