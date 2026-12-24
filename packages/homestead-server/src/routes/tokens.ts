/**
 * `/api/tokens/*` — personal access token (PAT) management built on
 * `myhomestead/homestead`'s native token attenuation (`POST /v1/tokens:attenuate`).
 */

import { Hono } from 'hono';
import { authenticate, type AuthResult } from '@rambleraptor/homestead-core/server/aepbase';
import { serverClient } from '@rambleraptor/homestead-core/server/client';
import { USERS, PERSONAL_ACCESS_TOKENS } from '@rambleraptor/homestead-core/resources/builtins';
import type { AdapterRegistry } from '../adapter/registry';
import type { MyHomesteadBackend } from '../backend/process';

export type AuthFn = (request: Request) => Promise<AuthResult | null>;

const CAPABILITIES = new Set(['read', 'write', 'manage']);
const TOKEN_SCOPES = new Set(['all', 'app', 'collection']);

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

function mapToMyHomesteadScopes(scopes: TokenScope[], registry: AdapterRegistry): string[] {
  const out = new Set<string>();
  for (const s of scopes) {
    if (s.effect === 'deny') continue;
    const level = s.capability === 'read' ? 'read' : 'write';
    if (s.target_scope === 'all') {
      out.add(`*:${level}`);
    } else if (s.target_scope === 'collection' && s.resource_type) {
      const reg = registry.getBySingular(s.resource_type);
      const coll = reg ? reg.backendCollectionKey : s.resource_type;
      out.add(`${coll}:${level}`);
    } else if (s.target_scope === 'app') {
      out.add(`*:${level}`);
    }
  }
  return out.size > 0 ? [...out] : ['*:read'];
}

export function makeTokensRoute(
  backend: MyHomesteadBackend,
  registry: AdapterRegistry,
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

    // Mint an attenuated token directly in `myhomestead`.
    const mhScopes = mapToMyHomesteadScopes(scopes, registry);
    const attenuateRes = await backend.rawFetch('/v1/tokens:attenuate', {
      method: 'POST',
      token: auth.token,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scopes: mhScopes,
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
      return c.json(
        { error: `failed to record token metadata: ${err instanceof Error ? err.message : String(err)}` },
        403,
      );
    }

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

    await tokenRecord.delete();
    return c.json({});
  });

  return app;
}
