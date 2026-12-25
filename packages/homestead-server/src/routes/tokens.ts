/**
 * `/api/tokens/*` — personal access token (PAT) management built on
 * `myhomestead/homestead`'s native token attenuation (`POST /v1/tokens:attenuate`)
 * and session sign-out revocation (`POST /v1/auth:signOut`).
 */

import { Hono } from 'hono';
import { authenticate, type AuthResult } from '@rambleraptor/homestead-core/server/aepbase';
import { serverClient } from '@rambleraptor/homestead-core/server/client';
import { USERS, PERSONAL_ACCESS_TOKENS } from '@rambleraptor/homestead-core/resources/builtins';
import { META_COLLECTION, type AdapterRegistry } from '../adapter/registry';
import type { MyHomesteadBackend } from '../backend/process';
import {
  decryptText,
  encryptText,
  encryptionEnabled,
  isEncryptedText,
} from '../security/crypto';

export type AuthFn = (request: Request) => Promise<AuthResult | null>;

/** Resolves app slugs to the resource singulars owned by that app (and its children). */
export interface AppScopeLookup {
  hasApp(appId: string): boolean;
  resourceSingularsForApp(appId: string): string[];
}

const CAPABILITIES = new Set(['read', 'write', 'manage']);
const TOKEN_SCOPES = new Set(['all', 'app', 'collection']);
const PAT_REVOKE_PREFIX = 'pat-revoke-';
/** Non-matching scope passed to `myhomestead` when a token has zero effective grants (inert). */
const INERT_SCOPE = '__none__:read';

interface TokenScope {
  capability: string;
  target_scope: string;
  target_app?: string;
  resource_type?: string;
  filter?: string;
  effect?: string;
}

function scopeError(s: unknown): string | null {
  if (!s || typeof s !== 'object') return 'each scope must be an object';
  const scope = s as Record<string, unknown>;
  if (typeof scope.capability !== 'string' || !CAPABILITIES.has(scope.capability)) {
    return 'scope.capability must be one of read, write, manage';
  }
  if (typeof scope.target_scope !== 'string' || !TOKEN_SCOPES.has(scope.target_scope)) {
    return 'scope.target_scope must be one of all, app, collection';
  }
  if (scope.target_scope === 'app' && typeof scope.target_app !== 'string') {
    return "an 'app' scope needs target_app";
  }
  if (scope.target_scope === 'collection' && typeof scope.resource_type !== 'string') {
    return "a 'collection' scope needs resource_type";
  }
  return null;
}

function normalizeExpiry(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Collect a resource's backend collection key plus any nested child collection keys. */
function collectWithChildren(singular: string, registry: AdapterRegistry, target: Set<string>): void {
  const reg = registry.getBySingular(singular);
  if (!reg) {
    target.add(singular);
    return;
  }
  target.add(reg.backendCollectionKey);
  for (const child of registry.childrenOf(singular)) {
    collectWithChildren(child.def.singular, registry, target);
  }
}

export function mapToMyHomesteadScopes(
  scopes: TokenScope[],
  registry: AdapterRegistry,
  appLookup?: AppScopeLookup,
): { scopes: string[]; error?: string } {
  const allowAllRead = scopes.some(
    (s) => s.effect !== 'deny' && s.target_scope === 'all',
  );
  const allowAllWrite = scopes.some(
    (s) =>
      s.effect !== 'deny' &&
      s.target_scope === 'all' &&
      (s.capability === 'write' || s.capability === 'manage'),
  );

  const deniedRead = new Set<string>();
  const deniedWrite = new Set<string>();
  const allowRead = new Set<string>();
  const allowWrite = new Set<string>();

  const resolveScopeCollections = (s: TokenScope): { colls: Set<string>; error?: string } => {
    const colls = new Set<string>();
    if (s.target_scope === 'collection' && s.resource_type) {
      collectWithChildren(s.resource_type, registry, colls);
      return { colls };
    }
    if (s.target_scope === 'app' && s.target_app) {
      if (appLookup && !appLookup.hasApp(s.target_app)) {
        return { colls, error: `unknown app "${s.target_app}"` };
      }
      const singulars = appLookup?.resourceSingularsForApp(s.target_app) ?? [];
      for (const singular of singulars) {
        collectWithChildren(singular, registry, colls);
      }
      return { colls };
    }
    return { colls };
  };

  for (const s of scopes) {
    if (s.target_scope === 'all') {
      if (s.effect === 'deny') {
        for (const reg of registry.all()) {
          if (s.capability === 'read') {
            deniedRead.add(reg.backendCollectionKey);
            deniedWrite.add(reg.backendCollectionKey);
          } else {
            deniedWrite.add(reg.backendCollectionKey);
          }
        }
      }
      continue;
    }

    const { colls, error } = resolveScopeCollections(s);
    if (error) return { scopes: [], error };

    const isWrite = s.capability === 'write' || s.capability === 'manage';
    if (s.effect === 'deny') {
      for (const c of colls) {
        if (s.capability === 'read') {
          deniedRead.add(c);
          deniedWrite.add(c);
        } else {
          deniedWrite.add(c);
        }
      }
    } else {
      for (const c of colls) {
        allowRead.add(c);
        if (isWrite) allowWrite.add(c);
      }
    }
  }

  const out = new Set<string>();
  const hasDenies = deniedRead.size > 0 || deniedWrite.size > 0;

  if ((allowAllRead || allowAllWrite) && !hasDenies) {
    if (allowAllWrite) {
      out.add('*:read');
      out.add('*:write');
    } else if (allowAllRead) {
      out.add('*:read');
    }
  } else {
    if (allowAllRead || allowAllWrite) {
      for (const reg of registry.all()) {
        if (allowAllRead) allowRead.add(reg.backendCollectionKey);
        if (allowAllWrite) allowWrite.add(reg.backendCollectionKey);
      }
    }
    for (const c of allowRead) {
      if (!deniedRead.has(c)) out.add(`${c}:read`);
    }
    for (const c of allowWrite) {
      if (!deniedWrite.has(c)) out.add(`${c}:write`);
    }
  }

  return { scopes: out.size > 0 ? [...out] : [INERT_SCOPE] };
}

function revokeMetaId(patRecordId: string): string {
  return `${PAT_REVOKE_PREFIX}${patRecordId}`;
}

async function storeRevocationHandle(
  backend: MyHomesteadBackend,
  patRecordId: string,
  mintedToken: string,
): Promise<void> {
  const id = revokeMetaId(patRecordId);
  const stored = encryptionEnabled()
    ? encryptText(mintedToken, `pat-revoke/${patRecordId}`)
    : mintedToken;
  const payload = JSON.stringify({ value: stored });
  const res = await backend.rawFetch(`/v1/${META_COLLECTION}?id=${encodeURIComponent(id)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
  });
  if (res.status === 409) {
    await backend.rawFetch(`/v1/${META_COLLECTION}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    });
  }
}

async function revokeStoredToken(
  backend: MyHomesteadBackend,
  patRecordId: string,
): Promise<void> {
  const id = revokeMetaId(patRecordId);
  const res = await backend.rawFetch(`/v1/${META_COLLECTION}/${encodeURIComponent(id)}`);
  if (res.ok) {
    const rec = (await res.json().catch(() => null)) as { value?: string } | null;
    if (rec?.value) {
      let rawToken = rec.value;
      if (isEncryptedText(rawToken)) {
        try {
          rawToken = decryptText(rawToken, `pat-revoke/${patRecordId}`);
        } catch {
          rawToken = '';
        }
      }
      if (rawToken) {
        await backend
          .rawFetch('/v1/auth:signOut', {
            method: 'POST',
            token: rawToken,
          })
          .catch(() => {});
      }
    }
    await backend
      .rawFetch(`/v1/${META_COLLECTION}/${encodeURIComponent(id)}?force=true`, {
        method: 'DELETE',
      })
      .catch(() => {});
  }
}

export function makeTokensRoute(
  backend: MyHomesteadBackend,
  registry: AdapterRegistry,
  appLookup?: AppScopeLookup,
  authFn: AuthFn = authenticate,
): Hono {
  const app = new Hono();

  app.post('/', async (c) => {
    const auth = await authFn(c.req.raw);
    if (!auth) return c.json({ error: 'authentication required' }, 401);

    let body: { name?: unknown; expires_at?: unknown; scopes?: unknown };
    try {
      body = (await c.req.json()) as typeof body;
    } catch {
      return c.json({ error: 'invalid JSON body' }, 400);
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return c.json({ error: 'name is required' }, 400);

    const rawScopes = Array.isArray(body.scopes) ? body.scopes : [];
    for (const s of rawScopes) {
      const err = scopeError(s);
      if (err) return c.json({ error: err }, 400);
    }
    const scopes = rawScopes as TokenScope[];
    const expiresAt = normalizeExpiry(body.expires_at);

    const mapped = mapToMyHomesteadScopes(scopes, registry, appLookup);
    if (mapped.error) {
      return c.json({ error: mapped.error }, 400);
    }

    // Mint an attenuated token directly in `myhomestead`.
    const attenuateRes = await backend.rawFetch('/v1/tokens:attenuate', {
      method: 'POST',
      token: auth.token,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scopes: mapped.scopes,
        ...(expiresAt ? { expire_time: expiresAt } : { ttl_seconds: 86_400 }),
      }),
    });
    if (!attenuateRes.ok) {
      const detail = await attenuateRes.text().catch(() => '');
      return c.json({ error: `failed to mint token: ${detail}` }, attenuateRes.status as 400 | 403);
    }
    const minted = (await attenuateRes.json()) as { token: string; expire_time?: string };

    const hs = serverClient(auth.token);
    let record: { id: string };
    try {
      record = (await hs
        .collection(USERS)
        .record(auth.user.id)
        .collection<{ id: string }>(PERSONAL_ACCESS_TOKENS)
        .create({
          name,
          token_prefix: minted.token.slice(0, 12),
          expires_at: minted.expire_time ?? expiresAt ?? undefined,
          scopes,
        })) as { id: string };
    } catch (err) {
      // Avoid leaking a live attenuated token if recording metadata fails.
      await backend
        .rawFetch('/v1/auth:signOut', {
          method: 'POST',
          token: minted.token,
        })
        .catch(() => {});
      return c.json(
        { error: `failed to record token metadata: ${err instanceof Error ? err.message : String(err)}` },
        403,
      );
    }

    await storeRevocationHandle(backend, record.id, minted.token);

    return c.json({ token: minted.token, id: record.id }, 201);
  });

  app.delete('/:id', async (c) => {
    const auth = await authFn(c.req.raw);
    if (!auth) return c.json({ error: 'authentication required' }, 401);
    const id = c.req.param('id');

    const hs = serverClient(auth.token);
    const tokenRecord = hs
      .collection(USERS)
      .record(auth.user.id)
      .collection(PERSONAL_ACCESS_TOKENS)
      .record(id);

    try {
      await tokenRecord.get();
    } catch {
      return c.json({ error: 'token not found' }, 404);
    }

    await revokeStoredToken(backend, id);
    await tokenRecord.delete();
    return c.json({});
  });

  return app;
}
