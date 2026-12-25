/**
 * Thin `/api/aep` adapter & gateway backed by `myhomestead/homestead`.
 *
 * Replaces the entire in-process TypeScript AEP engine (`src/engine/*`):
 *  - Standard CRUD (top-level & nested AEP-122 collections) forwards directly
 *    to `myhomestead` `/v1/*` with the caller's bearer token.
 *  - Bridges `rambleraptor`-specific features on top without touching
 *    `myhomestead`: field encryption/secrets, multipart ↔ `/v1/blobs`,
 *    open objects/variants JSON encoding, `created_by` aliasing, `?include=`
 *    resolution, cross-record `onDelete`, `groups`/`group-memberships` →
 *    `/v1/groups`, `access-grants` → `/v1/grants` mirroring, `operations` →
 *    `homestead-operations`, and AEP-136 custom-method dispatch.
 */

import { Hono } from 'hono';
import { authenticate } from '@rambleraptor/homestead-core/server/aepbase';
import { operationStore } from '@rambleraptor/homestead-core/server/operations';
import { dispatchCustomMethod } from '@rambleraptor/homestead-core/resources/custom-methods/dispatcher';
import {
  allBulkImportCustomMethods,
  bulkImportCustomMethod,
} from '@rambleraptor/homestead-core/server/bulk-import/method';
import {
  allBulkExportCustomMethods,
  bulkExportCustomMethod,
} from '@rambleraptor/homestead-core/server/bulk-export/method';
import {
  allSyncNowCustomMethods,
  syncNowCustomMethod,
} from '@rambleraptor/homestead-core/server/sync-now/method';
import { getResourceCustomMethod, getAllResourceCustomMethods } from '../app-registry';
import type { MyHomesteadBackend } from '../backend/process';
import { handleCrudWithIndexing } from '../routes/file-index-trigger';
import { injectCustomMethods } from '../routes/openapi-custom-methods';
import { validatePassword } from '../security/password';
import { ensureAepId, generateId } from '../security/time';
import { isSystemWrite, overrideOwnerId } from './context';
import {
  AdapterValidationError,
  downloadBlobFromBackend,
  findStoredFileMeta,
  parseMultipartWrite,
  prepareWritePayload,
  transformReadRecord,
  translateFilterFields,
  versionedUpdateTime,
} from './fields';
import { filterRecordsLocally, needsLocalFilter } from './filter';
import {
  bareId,
  mapBackendUser,
  type AdapterPermissions,
  type UserSummary,
} from './permissions';
import {
  mapBackendPathToPublic,
  type AdapterRegistry,
  type RegisteredResource,
} from './registry';
import { ADMINS_GROUP_ID, HOUSEHOLD_GROUP_ID } from './schema';

const PREFIX = '/api/aep';

function extractBearer(req: Request): string {
  const h = req.headers.get('authorization') ?? '';
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m ? m[1]!.trim() : '';
}

function errorJson(status: number, message: string): Response {
  return Response.json({ error: { code: status, message } }, { status });
}

function resolveMethod(plural: string, verb: string) {
  return (
    getResourceCustomMethod(plural, verb) ??
    bulkImportCustomMethod(plural, verb) ??
    bulkExportCustomMethod(plural, verb) ??
    syncNowCustomMethod(plural, verb)
  );
}

/** Convert a `myhomestead` RFC 9457 Problem Details error to `rambleraptor`'s `{ error: { code, message } }` shape. */
async function mapBackendError(res: Response): Promise<Response> {
  const text = await res.text().catch(() => '');
  try {
    const parsed = JSON.parse(text) as {
      detail?: string;
      title?: string;
      error?: { message?: string } | string;
    };
    const msg =
      parsed.detail ||
      parsed.title ||
      (typeof parsed.error === 'string' ? parsed.error : parsed.error?.message) ||
      text ||
      `request failed (${res.status})`;
    return errorJson(res.status, msg);
  } catch {
    return errorJson(res.status, text || `request failed (${res.status})`);
  }
}

export interface AepAdapterDeps {
  backend: MyHomesteadBackend;
  registry: AdapterRegistry;
  permissions: AdapterPermissions;
  /** Optional observer invoked after a committed create/update/delete (used by local pull-sync triggers). */
  onRecordChanged?: (event: {
    op: 'create' | 'update' | 'delete';
    singular: string;
    path: string;
    record?: Record<string, unknown>;
    origin?: string;
  }) => void;
}

export class MyHomesteadAdapter {
  readonly backend: MyHomesteadBackend;
  readonly registry: AdapterRegistry;
  readonly permissions: AdapterPermissions;
  private onRecordChanged?: AepAdapterDeps['onRecordChanged'];
  private readonly inFlightWrites = new Set<Promise<unknown>>();
  private readonly recentWrites = new Map<
    string,
    { actor?: string; actorName?: string; origin?: string; at: number }
  >();

  constructor(deps: AepAdapterDeps) {
    this.backend = deps.backend;
    this.registry = deps.registry;
    this.permissions = deps.permissions;
    this.onRecordChanged = deps.onRecordChanged;
  }

  setChangeObserver(fn: AepAdapterDeps['onRecordChanged']): void {
    this.onRecordChanged = fn;
  }

  recordRecentWrite(
    publicPath: string,
    actor?: string,
    actorName?: string,
    origin?: string,
  ): void {
    const now = Date.now();
    this.recentWrites.set(publicPath, { actor, actorName, origin, at: now });
    if (this.recentWrites.size > 500) {
      for (const [k, v] of this.recentWrites) {
        if (now - v.at > 30_000) this.recentWrites.delete(k);
      }
    }
  }

  lookupRecentWrite(
    publicPath: string,
  ): { actor?: string; actorName?: string; origin?: string } | undefined {
    const entry = this.recentWrites.get(publicPath);
    if (!entry) return undefined;
    if (Date.now() - entry.at > 30_000) {
      this.recentWrites.delete(publicPath);
      return undefined;
    }
    return { actor: entry.actor, actorName: entry.actorName, origin: entry.origin };
  }

  /** Authenticate a bearer token against `myhomestead` `/v1/auth/me`. */
  async authenticateToken(token: string): Promise<{
    user: UserSummary;
    isSuperuser: boolean;
    isAdmin: boolean;
    principal: string;
    groups: string[];
  } | null> {
    if (!token) return null;
    const res = await this.backend.rawFetch('/v1/auth/me', { token });
    if (!res.ok) return null;
    const me = (await res.json()) as {
      kind: string;
      principal: string;
      acting_for?: string;
      acting_for_role?: string;
      is_superuser: boolean;
      groups?: string[];
      user?: Record<string, unknown>;
      superuser?: {
        id: string;
        email: string;
        display_name?: string;
        create_time?: string;
        update_time?: string;
      };
    };
    const effectivePrincipal =
      typeof me.acting_for === 'string' && me.acting_for ? me.acting_for : me.principal;
    let rawUser = me.user;
    // Attenuated tokens (`hst_...`) come back as `Principal::App` with `acting_for`
    // and omit `me.user`; resolve the underlying user record with the service token.
    if (!rawUser && effectivePrincipal?.startsWith('users/')) {
      const uRes = await this.backend.rawFetch(`/v1/${effectivePrincipal}`);
      if (uRes.ok) {
        rawUser = (await uRes.json()) as Record<string, unknown>;
      }
    }
    if (rawUser) {
      const user = mapBackendUser(rawUser);
      const groups = me.groups ?? [];
      const isAdmin =
        me.is_superuser ||
        me.acting_for_role === 'admin' ||
        user.type === 'superuser' ||
        groups.includes(`groups/${ADMINS_GROUP_ID}`);
      return {
        user: isAdmin ? { ...user, type: 'superuser' } : user,
        isSuperuser: me.is_superuser || me.acting_for_role === 'admin',
        isAdmin,
        principal: effectivePrincipal,
        groups,
      };
    }
    if (me.superuser) {
      const su = me.superuser;
      return {
        user: {
          id: su.id,
          path: `users/${su.id}`,
          email: su.email,
          display_name: su.display_name || 'Admin',
          type: 'superuser',
          create_time: su.create_time ?? '',
          update_time: su.update_time ?? '',
        },
        isSuperuser: true,
        isAdmin: true,
        principal: effectivePrincipal,
        groups: me.groups ?? [`groups/${ADMINS_GROUP_ID}`, `groups/${HOUSEHOLD_GROUP_ID}`],
      };
    }
    if (effectivePrincipal?.startsWith('superusers/')) {
      const suId = bareId(effectivePrincipal);
      return {
        user: {
          id: suId,
          path: `users/${suId}`,
          email: '',
          display_name: 'Admin',
          type: 'superuser',
          create_time: '',
          update_time: '',
        },
        isSuperuser: true,
        isAdmin: true,
        principal: effectivePrincipal,
        groups: me.groups ?? [`groups/${ADMINS_GROUP_ID}`, `groups/${HOUSEHOLD_GROUP_ID}`],
      };
    }
    if (effectivePrincipal?.startsWith('apps/')) {
      const appId = bareId(effectivePrincipal);
      const groups = me.groups ?? [];
      const isAdmin =
        me.is_superuser ||
        groups.includes(`groups/${ADMINS_GROUP_ID}`);
      return {
        user: {
          id: appId,
          path: effectivePrincipal,
          email: '',
          display_name: appId,
          type: isAdmin ? 'superuser' : 'regular',
          create_time: '',
          update_time: '',
        },
        isSuperuser: me.is_superuser,
        isAdmin,
        principal: effectivePrincipal,
        groups,
      };
    }
    return null;
  }

  /** Read a single household app flag from `app-flags` singleton (for `defaultFromFlag`). */
  async readAppFlag(app: string, key: string): Promise<string | undefined> {
    const col = `${app.replace(/-/g, '_')}__${key}`;
    try {
      const res = await this.backend.rawFetch('/v1/app-flags?max_page_size=1');
      if (!res.ok) return undefined;
      const data = (await res.json()) as { results?: Array<Record<string, unknown>> };
      const row = data.results?.[0];
      const val = row?.[col];
      return typeof val === 'string' && val !== '' ? val : undefined;
    } catch {
      return undefined;
    }
  }

  /** Handle any raw `/api/aep/...` request (after custom-method dispatch). */
  async handleAepRequest(request: Request, relativePathWithQuery: string): Promise<Response> {
    const method = request.method.toUpperCase();
    const isMutating = method === 'POST' || method === 'PATCH' || method === 'PUT' || method === 'DELETE';

    // Read-your-writes barrier: ensure optimistic UI mutations finish committing
    // in `myhomestead` before any concurrent `GET` reads them back.
    if (!isMutating && this.inFlightWrites.size > 0) {
      await Promise.allSettled([...this.inFlightWrites]);
    }

    const work = this.dispatchAepRequest(request, relativePathWithQuery);
    if (isMutating) {
      this.inFlightWrites.add(work);
      work.finally(() => this.inFlightWrites.delete(work));
    }
    return work;
  }

  private async dispatchAepRequest(
    request: Request,
    relativePathWithQuery: string,
  ): Promise<Response> {
    const url = new URL(`http://adapter.local${relativePathWithQuery}`);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    try {
      // 1. OpenAPI 3.1 document from `myhomestead` (normalize `/v1/...` -> `/...`
      //    and `x-aep-resource` schema/parent names for `aep-lib-ts` + custom methods).
      if (method === 'GET' && pathname === '/openapi.json') {
        const res = await this.backend.rawFetch('/v1/openapi.json', {
          token: extractBearer(request) || this.backend.serviceToken,
        });
        if (!res.ok) return mapBackendError(res);
        const doc = (await res.json()) as {
          paths?: Record<string, unknown>;
          components?: { schemas?: Record<string, Record<string, unknown>> };
          [key: string]: unknown;
        };
        if (doc.paths && typeof doc.paths === 'object') {
          const normalizedPaths: Record<string, unknown> = {};
          for (const [rawPath, item] of Object.entries(doc.paths)) {
            let p = rawPath.startsWith('/v1/') ? rawPath.slice(3) : rawPath;
            if (p === '/homestead-operations' || p.startsWith('/homestead-operations/')) {
              p = p.replace(/^\/homestead-operations/, '/operations');
            }
            if (p.includes(':') && item && typeof item === 'object') {
              const postOp = (item as Record<string, unknown>).post as
                | Record<string, unknown>
                | undefined;
              if (postOp && typeof postOp === 'object' && !postOp.requestBody) {
                postOp.requestBody = {
                  required: false,
                  content: { 'application/json': { schema: { type: 'object' } } },
                };
              }
            }
            normalizedPaths[p] = item;
          }
          doc.paths = normalizedPaths;
        }
        const schemas = doc.components?.schemas;
        if (schemas && typeof schemas === 'object') {
          const aliases: Record<string, Record<string, unknown>> = {};
          for (const schema of Object.values(schemas)) {
            if (!schema || typeof schema !== 'object') continue;
            const xAep = schema['x-aep-resource'] as
              | {
                  singular?: string;
                  plural?: string;
                  parents?: string[];
                  patterns?: string[];
                }
              | undefined;
            if (!xAep) continue;
            if (xAep.plural === 'homestead-operations') {
              xAep.plural = 'operations';
              xAep.singular = 'operation';
            }
            if (Array.isArray(xAep.parents)) {
              xAep.parents = xAep.parents.map((p) =>
                p.includes('/') ? p.slice(p.lastIndexOf('/') + 1) : p,
              );
            }
            if (Array.isArray(xAep.patterns)) {
              xAep.patterns = xAep.patterns.map((pat) =>
                pat.replace(/^\/?v1\//, '').replace(/^\/?homestead-operations\//, 'operations/'),
              );
            }
            if (xAep.singular && !(xAep.singular in schemas)) {
              aliases[xAep.singular] = schema;
            }
          }
          for (const [k, v] of Object.entries(aliases)) {
            schemas[k] = v;
          }
          if (!('operation' in schemas)) {
            const opSchema = schemas.Operation ?? schemas.HomesteadOperation;
            if (opSchema) schemas.operation = opSchema;
          }
        }
        return Response.json(doc);
      }

      // 2. Legacy `/users/:login` (CLI / tests)
      if (method === 'POST' && (pathname === '/users/:login' || pathname === '/users:login')) {
        return await this.handleUserLogin(request);
      }

      // 3. `/users/me` whoami
      if (method === 'GET' && pathname === '/users/me') {
        const token = extractBearer(request);
        const caller = await this.authenticateToken(token);
        if (!caller) return errorJson(401, 'authentication required');
        return Response.json(caller.user);
      }

      // 4. `/users` and `/users/{id}` (top-level user accounts; nested `users/{id}/...` fall through to CRUD)
      if (pathname === '/users' || /^\/users\/[^/]+$/.test(pathname)) {
        return await this.handleUsersRoute(request, pathname, url.searchParams);
      }

      // 5. `/groups`, `/groups/{id}`, and `/groups/{id}/group-memberships*`
      if (
        pathname === '/groups' ||
        /^\/groups\/[^/]+$/.test(pathname) ||
        /^\/groups\/[^/]+\/group-memberships(\/[^/]+)?$/.test(pathname)
      ) {
        return await this.handleGroupsRoute(request, pathname);
      }

      // 6. Legacy `/aep-resource-definitions*` read/write compatibility shim
      if (
        pathname === '/aep-resource-definitions' ||
        pathname.startsWith('/aep-resource-definitions/')
      ) {
        return await this.handleDefinitionsShim(request, pathname);
      }

      // 7. File `:download` custom method (`GET` or `POST /{resourcePath}:download`)
      if ((method === 'GET' || method === 'POST') && pathname.endsWith(':download')) {
        return await this.handleFileDownload(
          request,
          pathname.slice(0, -':download'.length),
          url.searchParams,
        );
      }

      // 8. Unified FTS5 + semantic hybrid search (`GET /api/aep/search`)
      if (method === 'GET' && pathname === '/search') {
        const token = extractBearer(request);
        if (!token) return errorJson(401, 'authentication required');
        const qs = url.searchParams.toString();
        const res = await this.backend.rawFetch(`/v1/search${qs ? `?${qs}` : ''}`, {
          method: 'GET',
          token,
        });
        if (!res.ok) return mapBackendError(res);
        const data = (await res.json()) as {
          results?: Array<Record<string, unknown>>;
          mode_used?: string;
        };
        return Response.json({
          mode_used: data.mode_used,
          results: (data.results ?? []).map((hit) => ({
            ...hit,
            path: typeof hit.path === 'string' ? mapBackendPathToPublic(hit.path) : hit.path,
          })),
        });
      }

      // 9. Standard CRUD (top-level or nested AEP-122 collection/record)
      return await this.handleCrud(request, pathname, url.searchParams);
    } catch (err) {
      if (err instanceof AdapterValidationError) {
        return errorJson(err.status, err.message);
      }
      const message = err instanceof Error ? err.message : String(err);
      return errorJson(500, message);
    }
  }

  // -------------------------------------------------------------------------
  // Auth / Users
  // -------------------------------------------------------------------------

  private async handleUserLogin(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => null)) as {
      email?: string;
      password?: string;
    } | null;
    if (!body?.email || !body?.password) {
      return errorJson(400, 'email and password are required');
    }
    const res = await this.backend.rawFetch('/v1/auth:signInWithPassword', {
      method: 'POST',
      token: '',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: body.email.trim(), password: body.password }),
    });
    if (!res.ok) return mapBackendError(res);
    const data = (await res.json()) as {
      token: string;
      user?: Record<string, unknown>;
    };
    return Response.json({
      token: data.token,
      user: data.user ? mapBackendUser(data.user) : undefined,
    });
  }

  private async handleUsersRoute(
    request: Request,
    pathname: string,
    searchParams: URLSearchParams,
  ): Promise<Response> {
    const token = extractBearer(request);
    const caller = await this.authenticateToken(token);
    if (!caller) return errorJson(401, 'authentication required');
    const method = request.method.toUpperCase();

    if (pathname === '/users' && method === 'GET') {
      const qs = searchParams.toString();
      const res = await this.backend.rawFetch(`/v1/users${qs ? `?${qs}` : ''}`, { token });
      if (!res.ok) return mapBackendError(res);
      const data = (await res.json()) as {
        results?: Array<Record<string, unknown>>;
        next_page_token?: string;
      };
      return Response.json({
        results: (data.results ?? []).map(mapBackendUser),
        ...(data.next_page_token ? { next_page_token: data.next_page_token } : {}),
      });
    }

    if (pathname === '/users' && method === 'POST') {
      if (!caller.isAdmin) return errorJson(403, 'superuser required');
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body || typeof body.email !== 'string' || !body.email.trim()) {
        return errorJson(400, 'email is required');
      }
      if (body.password !== undefined) {
        const check = validatePassword(body.password);
        if (!check.ok) return errorJson(400, check.error);
      }
      const userType = body.type === 'superuser' ? 'superuser' : 'regular';
      const displayName =
        typeof body.display_name === 'string' && body.display_name.trim()
          ? body.display_name.trim()
          : body.email.trim().split('@')[0]!;
      const createPayload: Record<string, unknown> = {
        email: body.email.trim(),
        display_name: displayName,
        type: userType,
      };
      if (typeof body.password === 'string') createPayload.password = body.password;
      const reqId = searchParams.get('id');
      const idQs = reqId ? `?id=${encodeURIComponent(ensureAepId(reqId))}` : '';
      // Use service token because `myhomestead`'s `create_user_admin` requires a superuser principal.
      const res = await this.backend.rawFetch(`/v1/users${idQs}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(createPayload),
      });
      if (!res.ok) return mapBackendError(res);
      const created = (await res.json()) as Record<string, unknown>;
      const mapped = mapBackendUser(created);
      if (userType === 'superuser') {
        await this.permissions.syncHouseholdMembershipForUser(mapped.id);
      } else {
        await this.permissions.refreshHouseholdCache();
      }
      return Response.json(mapped, { status: 201 });
    }

    const userId = decodeURIComponent(pathname.slice('/users/'.length));
    if (method === 'GET') {
      const res = await this.backend.rawFetch(`/v1/users/${encodeURIComponent(userId)}`, { token });
      if (!res.ok) return mapBackendError(res);
      return Response.json(mapBackendUser((await res.json()) as Record<string, unknown>));
    }

    if (method === 'PATCH') {
      const isSelf = caller.user.id === userId;
      if (!isSelf && !caller.isAdmin) return errorJson(403, 'permission denied');
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body) return errorJson(400, 'invalid JSON body');

      if (typeof body.password === 'string' && body.password !== '') {
        if (!caller.isAdmin) return errorJson(403, 'superuser required to reset password');
        const check = validatePassword(body.password);
        if (!check.ok) return errorJson(400, check.error);
        const pwRes = await this.backend.rawFetch(
          `/v1/users/${encodeURIComponent(userId)}:setPassword`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: check.password, revoke_sessions: true }),
          },
        );
        if (!pwRes.ok) return mapBackendError(pwRes);
      }

      const patch: Record<string, unknown> = {};
      if (typeof body.display_name === 'string') patch.display_name = body.display_name;
      if (typeof body.email === 'string' && caller.isAdmin) patch.email = body.email.trim();
      if ((body.type === 'superuser' || body.type === 'regular') && caller.isAdmin) {
        patch.type = body.type;
      }
      if (typeof body.disabled === 'boolean' && caller.isAdmin) patch.disabled = body.disabled;

      let updated: Record<string, unknown>;
      if (Object.keys(patch).length > 0) {
        const res = await this.backend.rawFetch(`/v1/users/${encodeURIComponent(userId)}`, {
          method: 'PATCH',
          token: caller.isAdmin ? this.backend.serviceToken : token,
          headers: { 'Content-Type': 'application/merge-patch+json' },
          body: JSON.stringify(patch),
        });
        if (!res.ok) return mapBackendError(res);
        updated = (await res.json()) as Record<string, unknown>;
      } else {
        updated = await this.backend.json<Record<string, unknown>>(
          `/v1/users/${encodeURIComponent(userId)}`,
        );
      }
      await this.permissions.syncHouseholdMembershipForUser(userId);
      return Response.json(mapBackendUser(updated));
    }

    if (method === 'DELETE') {
      if (!caller.isAdmin) return errorJson(403, 'superuser required');
      const res = await this.backend.rawFetch(
        `/v1/users/${encodeURIComponent(userId)}?force=true`,
        { method: 'DELETE' },
      );
      if (!res.ok) return mapBackendError(res);
      await this.permissions.refreshHouseholdCache();
      return Response.json({});
    }

    return errorJson(405, 'method not allowed');
  }

  // -------------------------------------------------------------------------
  // Groups & Group Memberships (backed directly by `myhomestead` `/v1/groups`)
  // -------------------------------------------------------------------------

  private async handleGroupsRoute(request: Request, pathname: string): Promise<Response> {
    const token = extractBearer(request);
    const caller = await this.authenticateToken(token);
    if (!caller) return errorJson(401, 'authentication required');
    const method = request.method.toUpperCase();
    const rolesMap = await this.permissions.loadGroupRoles();

    const formatGroup = (g: Record<string, unknown>) => ({
      id: g.id,
      path: `groups/${g.id}`,
      name: g.display_name ?? g.id,
      display_name: g.display_name ?? g.id,
      description: g.description ?? '',
      role: rolesMap[String(g.id)] ?? undefined,
      create_time: g.create_time ?? '',
      update_time: g.update_time ?? '',
    });

    if (pathname === '/groups' && method === 'GET') {
      const res = await this.backend.rawFetch('/v1/groups', { token });
      if (!res.ok) return mapBackendError(res);
      const data = (await res.json()) as { results?: Array<Record<string, unknown>> };
      const filtered = (data.results ?? []).filter((g) => g.id !== HOUSEHOLD_GROUP_ID);
      return Response.json({ results: filtered.map(formatGroup) });
    }

    if (pathname === '/groups' && method === 'POST') {
      if (!caller.isAdmin) return errorJson(403, 'admin required');
      const url = new URL(request.url);
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body) return errorJson(400, 'invalid JSON body');
      const reqId = url.searchParams.get('id') || (typeof body.id === 'string' ? body.id : undefined);
      const displayName = String(body.name ?? body.display_name ?? reqId ?? 'Group');
      const res = await this.backend.rawFetch('/v1/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(reqId ? { id: ensureAepId(reqId) } : {}),
          display_name: displayName,
          description: typeof body.description === 'string' ? body.description : '',
        }),
      });
      if (!res.ok) return mapBackendError(res);
      const created = (await res.json()) as Record<string, unknown>;
      if (typeof body.role === 'string' && body.role) {
        await this.permissions.setGroupRole(String(created.id), bareId(body.role));
      }
      await this.permissions.loadGroupRoles();
      return Response.json(
        { ...formatGroup(created), role: typeof body.role === 'string' ? bareId(body.role) : undefined },
        { status: 201 },
      );
    }

    const singleMatch = /^\/groups\/([^/]+)$/.exec(pathname);
    if (singleMatch) {
      const groupId = decodeURIComponent(singleMatch[1]!);
      if (method === 'GET') {
        const res = await this.backend.rawFetch(`/v1/groups/${encodeURIComponent(groupId)}`, {
          token,
        });
        if (!res.ok) return mapBackendError(res);
        return Response.json(formatGroup((await res.json()) as Record<string, unknown>));
      }
      if (method === 'PATCH') {
        if (!caller.isAdmin) return errorJson(403, 'admin required');
        const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        if (!body) return errorJson(400, 'invalid JSON body');
        const patch: Record<string, unknown> = {};
        if (typeof body.name === 'string') patch.display_name = body.name;
        if (typeof body.display_name === 'string') patch.display_name = body.display_name;
        if (typeof body.description === 'string') patch.description = body.description;
        let updated: Record<string, unknown>;
        if (Object.keys(patch).length > 0) {
          const res = await this.backend.rawFetch(`/v1/groups/${encodeURIComponent(groupId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
          });
          if (!res.ok) return mapBackendError(res);
          updated = (await res.json()) as Record<string, unknown>;
        } else {
          updated = await this.backend.json<Record<string, unknown>>(
            `/v1/groups/${encodeURIComponent(groupId)}`,
          );
        }
        if ('role' in body) {
          await this.permissions.setGroupRole(
            groupId,
            typeof body.role === 'string' && body.role ? bareId(body.role) : null,
          );
        }
        return Response.json(formatGroup(updated));
      }
      if (method === 'DELETE') {
        if (!caller.isAdmin) return errorJson(403, 'admin required');
        const res = await this.backend.rawFetch(`/v1/groups/${encodeURIComponent(groupId)}`, {
          method: 'DELETE',
        });
        if (!res.ok) return mapBackendError(res);
        await this.permissions.setGroupRole(groupId, null);
        return Response.json({});
      }
    }

    const memMatch = /^\/groups\/([^/]+)\/group-memberships(?:\/([^/]+))?$/.exec(pathname);
    if (memMatch) {
      const groupId = decodeURIComponent(memMatch[1]!);
      const memberId = memMatch[2] ? decodeURIComponent(memMatch[2]) : undefined;

      if (!memberId && method === 'GET') {
        const res = await this.backend.rawFetch(
          `/v1/groups/${encodeURIComponent(groupId)}/members`,
          { token },
        );
        if (!res.ok) return mapBackendError(res);
        const data = (await res.json()) as {
          results?: Array<{ member: string; create_time?: string }>;
        };
        const results = (data.results ?? []).map((m) => {
          const uid = bareId(m.member);
          return {
            id: uid,
            path: `groups/${groupId}/group-memberships/${uid}`,
            user: uid,
            create_time: m.create_time ?? '',
            update_time: m.create_time ?? '',
          };
        });
        return Response.json({ results });
      }

      if (!memberId && method === 'POST') {
        if (!caller.isAdmin) return errorJson(403, 'admin required');
        const body = (await request.json().catch(() => null)) as { user?: string } | null;
        if (!body?.user) return errorJson(400, 'user is required');
        const uid = bareId(body.user);
        const res = await this.backend.rawFetch(
          `/v1/groups/${encodeURIComponent(groupId)}/members`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ member: `users/${uid}`, role: 'member' }),
          },
        );
        if (!res.ok && res.status !== 409) return mapBackendError(res);
        await this.permissions.syncHouseholdMembershipForUser(uid);
        const now = new Date().toISOString();
        return Response.json(
          {
            id: uid,
            path: `groups/${groupId}/group-memberships/${uid}`,
            user: uid,
            create_time: now,
            update_time: now,
          },
          { status: 201 },
        );
      }

      if (memberId && method === 'DELETE') {
        if (!caller.isAdmin) return errorJson(403, 'admin required');
        const uid = bareId(memberId);
        const res = await this.backend.rawFetch(
          `/v1/groups/${encodeURIComponent(groupId)}/members?member=${encodeURIComponent(`users/${uid}`)}`,
          { method: 'DELETE' },
        );
        if (!res.ok && res.status !== 404) return mapBackendError(res);
        await this.permissions.syncHouseholdMembershipForUser(uid);
        return Response.json({});
      }
    }

    return errorJson(405, 'method not allowed');
  }

  // -------------------------------------------------------------------------
  // Legacy `/aep-resource-definitions` compatibility shim
  // -------------------------------------------------------------------------

  private async handleDefinitionsShim(request: Request, pathname: string): Promise<Response> {
    const formatDefinition = (reg: RegisteredResource) => {
      const properties: Record<string, Record<string, unknown>> = {};
      for (const [name, field] of Object.entries(reg.def.fields)) {
        const prop: Record<string, unknown> = {
          type:
            field.type === 'boolean' ||
            field.type === 'number' ||
            field.type === 'integer' ||
            field.type === 'array' ||
            field.type === 'object'
              ? field.type
              : 'string',
        };
        if (field.description) prop.description = field.description;
        if (field.default !== undefined) prop.default = field.default;
        if (field.enum && field.enum.length > 0) prop.enum = field.enum;
        properties[name] = prop;
      }
      return {
        id: reg.def.singular,
        path: `aep-resource-definitions/${reg.def.singular}`,
        singular: reg.def.singular,
        plural: reg.def.plural,
        description: reg.def.description ?? '',
        parents: reg.def.parents ?? [],
        schema: {
          type: 'object',
          properties,
        },
      };
    };

    const method = request.method.toUpperCase();
    if (method === 'GET' && pathname === '/aep-resource-definitions') {
      const results = this.registry.all().map(formatDefinition);
      return Response.json({ results });
    }
    if (method === 'GET') {
      const singular = pathname.slice('/aep-resource-definitions/'.length);
      const reg = this.registry.getBySingular(singular);
      if (!reg) return errorJson(404, `resource definition "${singular}" not found`);
      const typeCheck = await this.backend.rawFetch(
        `/v1/types/${encodeURIComponent(reg.backendCollectionKey)}`,
      );
      if (!typeCheck.ok) {
        return errorJson(404, `resource definition "${singular}" not synced yet`);
      }
      return Response.json(formatDefinition(reg));
    }
    // Schema sync is driven directly by `syncSchemasToMyHomestead()`.
    return Response.json({ ok: true });
  }

  // -------------------------------------------------------------------------
  // File downloads (`GET /{resourcePath}:download`)
  // -------------------------------------------------------------------------

  private async handleFileDownload(
    request: Request,
    resourcePathname: string,
    searchParams: URLSearchParams,
  ): Promise<Response> {
    const token = extractBearer(request);
    if (!token) return errorJson(401, 'authentication required');
    const resolved = this.registry.resolvePath(resourcePathname);
    if (!resolved || resolved.isCollection || !resolved.resource) {
      return errorJson(404, 'resource not found');
    }

    let field = searchParams.get('field') ?? undefined;
    let fileId = searchParams.get('file') ?? undefined;
    if (request.method.toUpperCase() === 'POST') {
      const body = (await request.json().catch(() => null)) as
        | { field?: string; file?: string }
        | null;
      if (body && typeof body === 'object') {
        if (typeof body.field === 'string') field = body.field;
        if (typeof body.file === 'string') fileId = body.file;
      }
    }

    const res = await this.backend.rawFetch(`/v1/${resolved.backendPath}`, { token });
    if (!res.ok) return this.mapRecordNotFoundOrError(res, resolved.backendPath);
    const raw = (await res.json()) as Record<string, unknown>;
    if (raw.delete_time) return errorJson(404, 'record not found');
    const meta = findStoredFileMeta(resolved.resource, raw, { field, fileId });
    if (!meta) return errorJson(404, 'file not found');
    return downloadBlobFromBackend(this.backend, token, meta, resolved.publicPath);
  }

  // -------------------------------------------------------------------------
  // Standard CRUD + `?include=` + `onDelete`
  // -------------------------------------------------------------------------

  private async handleCrud(
    request: Request,
    pathname: string,
    searchParams: URLSearchParams,
  ): Promise<Response> {
    const token = extractBearer(request);
    if (!token) return errorJson(401, 'authentication required');
    const resolved = this.registry.resolvePath(pathname);
    if (!resolved) return errorJson(404, 'not found');
    const reg = resolved.resource;
    if (!reg) {
      // Unregistered collection — forward transparently to `myhomestead` `/v1/*`.
      const qs = searchParams.toString();
      const fwd = await this.backend.rawFetch(
        `/v1/${resolved.backendPath}${qs ? `?${qs}` : ''}`,
        {
          method: request.method,
          token,
          headers: request.headers.get('content-type')
            ? { 'Content-Type': request.headers.get('content-type')! }
            : undefined,
          body:
            request.method !== 'GET' && request.method !== 'HEAD'
              ? await request.arrayBuffer()
              : undefined,
        },
      );
      return fwd.ok ? fwd : mapBackendError(fwd);
    }

    const method = request.method.toUpperCase();
    const originHeader = request.headers.get('x-homestead-client') ?? undefined;

    // --- LIST ---
    if (method === 'GET' && resolved.isCollection) {
      if (reg.def.parents?.[0] === 'user') {
        const userParentMatch = /^users\/([^/]+)\//.exec(resolved.publicPath);
        if (userParentMatch && userParentMatch[1] !== '-') {
          const caller = await this.authenticateToken(token);
          if (!caller) return errorJson(401, 'authentication required');
          const ownerId = decodeURIComponent(userParentMatch[1]!);
          if (ownerId !== caller.user.id && !caller.isAdmin) {
            return errorJson(403, 'permission denied');
          }
        }
      } else if (reg.def.parents && reg.def.parents.length > 0) {
        const parentSingular = reg.def.parents[reg.def.parents.length - 1]!;
        const parentReg = this.registry.getBySingular(parentSingular);
        if (parentReg?.def.access?.model === 'private') {
          const lastSlash = resolved.backendPath.lastIndexOf('/');
          const parentPath = lastSlash > 0 ? resolved.backendPath.slice(0, lastSlash) : '';
          if (parentPath && !parentPath.includes('/-/')) {
            const pRes = await this.backend.rawFetch(`/v1/${parentPath}`, { token });
            if (!pRes.ok) {
              return errorJson(403, 'permission denied');
            }
            const pRaw = (await pRes.json().catch(() => null)) as Record<string, unknown> | null;
            if (!pRaw || pRaw.delete_time) {
              return errorJson(403, 'permission denied');
            }
          }
        }
      }

      const includeRaw = searchParams.get('include');
      const rawFilter = searchParams.get('filter') ?? '';
      const runFilterLocally = Boolean(rawFilter) && needsLocalFilter(rawFilter, reg);

      let results: Array<Record<string, unknown>> = [];
      let nextPageToken: string | undefined;

      if (runFilterLocally) {
        let pageToken = '';
        for (let page = 0; page < 20; page++) {
          const params = new URLSearchParams({ max_page_size: '200' });
          const orderBy = searchParams.get('order_by');
          if (orderBy) params.set('order_by', translateFilterFields(orderBy));
          if (pageToken) params.set('page_token', pageToken);
          const res = await this.backend.rawFetch(
            `/v1/${resolved.backendPath}?${params.toString()}`,
            { token },
          );
          if (!res.ok) return mapBackendError(res);
          const data = (await res.json()) as {
            results?: Array<Record<string, unknown>>;
            next_page_token?: string;
          };
          for (const r of data.results ?? []) {
            results.push(transformReadRecord(reg, r));
          }
          if (!data.next_page_token) break;
          pageToken = data.next_page_token;
        }
        results = filterRecordsLocally(results, rawFilter);
      } else {
        const forwardParams = new URLSearchParams();
        searchParams.forEach((v, k) => {
          if (k === 'include') return;
          if (k === 'filter' || k === 'order_by') {
            forwardParams.set(k, translateFilterFields(v));
          } else {
            forwardParams.set(k, v);
          }
        });
        const qs = forwardParams.toString();
        const res = await this.backend.rawFetch(
          `/v1/${resolved.backendPath}${qs ? `?${qs}` : ''}`,
          { token },
        );
        if (!res.ok) return mapBackendError(res);
        const data = (await res.json()) as {
          results?: Array<Record<string, unknown>>;
          next_page_token?: string;
        };
        results = (data.results ?? []).map((r) => transformReadRecord(reg, r));
        nextPageToken = data.next_page_token;
      }

      if (includeRaw && results.length > 0) {
        await this.attachIncludes(reg, results, includeRaw, token);
      }
      return Response.json({
        results,
        ...(nextPageToken ? { next_page_token: nextPageToken } : {}),
      });
    }

    // --- GET ---
    if (method === 'GET' && !resolved.isCollection) {
      const includeRaw = searchParams.get('include');
      const showDeleted = searchParams.get('show_deleted') === 'true';
      const res = await this.backend.rawFetch(`/v1/${resolved.backendPath}`, { token });
      if (!res.ok) return this.mapRecordNotFoundOrError(res, resolved.backendPath);
      const raw = (await res.json()) as Record<string, unknown>;
      if (!showDeleted && raw.delete_time) {
        return errorJson(404, 'record not found');
      }
      const record = transformReadRecord(reg, raw);
      if (includeRaw) {
        await this.attachIncludes(reg, [record], includeRaw, token);
      }
      return Response.json(record);
    }

    // --- CREATE ---
    if (method === 'POST' && resolved.isCollection) {
      const caller = await this.authenticateToken(token);
      if (!caller) return errorJson(401, 'authentication required');
      const reqId = searchParams.get('id');
      const chosenId = reqId ? ensureAepId(reqId) : generateId('r');
      const publicPath = `${resolved.publicPath}/${chosenId}`;

      const contentType = request.headers.get('content-type') ?? '';
      let rawBody: Record<string, unknown>;
      if (contentType.includes('multipart/form-data')) {
        const defaultOwner = await this.resolveOwnerForCreate(
          reg,
          {},
          caller.principal,
          resolved.backendPath,
        );
        rawBody = await parseMultipartWrite(
          request,
          reg,
          this.backend,
          token,
          publicPath,
          defaultOwner,
        );
      } else {
        const parsed = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        if (!parsed || typeof parsed !== 'object') {
          return errorJson(400, 'invalid JSON body');
        }
        rawBody = parsed;
      }

      const owner = await this.resolveOwnerForCreate(
        reg,
        rawBody,
        caller.principal,
        resolved.backendPath,
      );
      const prepared = await prepareWritePayload({
        reg,
        mode: 'create',
        keyId: publicPath,
        body: { ...rawBody, owner },
        isSystemWrite: isSystemWrite(),
        readAppFlag: (app, key) => this.readAppFlag(app, key),
      });

      this.recordRecentWrite(publicPath, caller.user.id, caller.user.display_name, originHeader);
      let res = await this.backend.rawFetch(
        `/v1/${resolved.backendPath}?id=${encodeURIComponent(chosenId)}`,
        {
          method: 'POST',
          token,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(prepared),
        },
      );

      // Re-creating a soft-deleted record under the same explicit `?id=` (e.g.
      // undo-delete) returns 409 in `myhomestead`; revive via `:undelete` + `PATCH`.
      if (res.status === 409 && reqId) {
        const recordBackendPath = `${resolved.backendPath}/${encodeURIComponent(chosenId)}`;
        const probe = await this.backend.rawFetch(`/v1/${recordBackendPath}`);
        if (probe.ok) {
          const existing = (await probe.json()) as Record<string, unknown>;
          if (existing.delete_time) {
            const undeleteRes = await this.backend.rawFetch(`/v1/${recordBackendPath}:undelete`, {
              method: 'POST',
              token,
              headers: { 'Content-Type': 'application/json' },
              body: '{}',
            });
            if (undeleteRes.ok) {
              const patchBody: Record<string, unknown> = { ...prepared };
              for (const fieldName of Object.keys(reg.def.fields)) {
                if (!(fieldName in patchBody) && fieldName in existing && existing[fieldName] !== null) {
                  patchBody[fieldName] = null;
                }
              }
              res = await this.backend.rawFetch(`/v1/${recordBackendPath}`, {
                method: 'PATCH',
                token,
                headers: { 'Content-Type': 'application/merge-patch+json' },
                body: JSON.stringify(patchBody),
              });
            }
          }
        }
      }

      if (!res.ok) return mapBackendError(res);
      const createdRaw = (await res.json()) as Record<string, unknown>;

      for (const secretField of reg.secretFields.keys()) {
        if (secretField in prepared) {
          this.permissions.cacheSecretRaw(
            publicPath,
            secretField,
            typeof prepared[secretField] === 'string' ? (prepared[secretField] as string) : null,
          );
        }
      }

      if (reg.def.singular === 'access-grant') {
        await this.permissions.mirrorAccessGrantCreate(
          chosenId,
          createdRaw as never,
        );
      }

      const transformed = transformReadRecord(reg, createdRaw);
      this.onRecordChanged?.({
        op: 'create',
        singular: reg.def.singular,
        path: publicPath,
        record: transformed,
        origin: originHeader,
      });
      return Response.json(transformed, { status: 201 });
    }

    // --- UPDATE (PATCH / PUT) ---
    if ((method === 'PATCH' || method === 'PUT') && !resolved.isCollection) {
      const caller = await this.authenticateToken(token);
      if (!caller) return errorJson(401, 'authentication required');

      // Fetch existing raw record when needed for immutable checks, If-Match,
      // secrets, or RFC 7396 merge-patching of JSON-encoded object fields.
      const ifMatch = request.headers.get('if-match');
      let existingRaw: Record<string, unknown> | null = null;
      if (
        ifMatch ||
        reg.immutableFields.size > 0 ||
        reg.secretFields.size > 0 ||
        reg.jsonEncodedFields.size > 0
      ) {
        const curRes = await this.backend.rawFetch(`/v1/${resolved.backendPath}`, { token });
        if (!curRes.ok) return this.mapRecordNotFoundOrError(curRes, resolved.backendPath);
        existingRaw = (await curRes.json()) as Record<string, unknown>;
        if (ifMatch) {
          const cleanMatch = ifMatch.replace(/^W\//, '').replace(/^"|"$/g, '');
          const curEtag = String(existingRaw.etag ?? '').replace(/^W\//, '').replace(/^"|"$/g, '');
          const curUpdate = versionedUpdateTime(existingRaw) ?? '';
          if (cleanMatch !== '*' && cleanMatch !== curEtag && cleanMatch !== curUpdate) {
            return errorJson(412, 'precondition failed: record was modified');
          }
        }
      }

      const contentType = request.headers.get('content-type') ?? '';
      let rawBody: Record<string, unknown>;
      if (contentType.includes('multipart/form-data')) {
        rawBody = await parseMultipartWrite(
          request,
          reg,
          this.backend,
          token,
          resolved.publicPath,
        );
      } else {
        const parsed = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        if (!parsed || typeof parsed !== 'object') {
          return errorJson(400, 'invalid JSON body');
        }
        rawBody = parsed;
      }

      const prepared = await prepareWritePayload({
        reg,
        mode: 'update',
        keyId: resolved.publicPath,
        body: rawBody,
        existing: existingRaw,
        isSystemWrite: isSystemWrite(),
      });

      this.recordRecentWrite(
        resolved.publicPath,
        caller.user.id,
        caller.user.display_name,
        originHeader,
      );
      const res = await this.backend.rawFetch(`/v1/${resolved.backendPath}`, {
        method: 'PATCH',
        token,
        headers: { 'Content-Type': 'application/merge-patch+json' },
        body: JSON.stringify(prepared),
      });
      if (!res.ok) return this.mapRecordNotFoundOrError(res, resolved.backendPath);
      const updatedRaw = (await res.json()) as Record<string, unknown>;

      for (const secretField of reg.secretFields.keys()) {
        if (secretField in prepared) {
          this.permissions.cacheSecretRaw(
            resolved.publicPath,
            secretField,
            typeof prepared[secretField] === 'string' ? (prepared[secretField] as string) : null,
          );
        }
      }

      const transformed = transformReadRecord(reg, updatedRaw);
      this.onRecordChanged?.({
        op: 'update',
        singular: reg.def.singular,
        path: resolved.publicPath,
        record: transformed,
        origin: originHeader,
      });
      return Response.json(transformed);
    }

    // --- DELETE ---
    if (method === 'DELETE' && !resolved.isCollection) {
      const recordId = resolved.recordId!;
      const caller = await this.authenticateToken(token);
      await this.enforceOnDeleteReferences(reg, recordId, resolved.publicPath, token);

      this.recordRecentWrite(
        resolved.publicPath,
        caller?.user.id,
        caller?.user.display_name,
        originHeader,
      );
      const res = await this.backend.rawFetch(`/v1/${resolved.backendPath}?force=true`, {
        method: 'DELETE',
        token,
      });
      if (!res.ok) return this.mapRecordNotFoundOrError(res, resolved.backendPath);

      this.permissions.evictSecretsForPath(resolved.publicPath);
      if (reg.def.singular === 'access-grant') {
        await this.permissions.mirrorAccessGrantDelete(recordId);
      }

      this.onRecordChanged?.({
        op: 'delete',
        singular: reg.def.singular,
        path: resolved.publicPath,
        origin: originHeader,
      });
      return Response.json({});
    }

    return errorJson(405, 'method not allowed');
  }

  private async resolveOwnerForCreate(
    reg: RegisteredResource,
    body: Record<string, unknown>,
    callerRef: string,
    collectionBackendPath?: string,
  ): Promise<string> {
    const ownerOverride = overrideOwnerId();
    if (ownerOverride) return `users/${bareId(ownerOverride)}`;
    const callerOwner = callerRef.includes('/') ? callerRef : `users/${callerRef}`;
    if (reg.def.parents?.[0] === 'user') {
      const m = collectionBackendPath && /^users\/([^/]+)\//.exec(collectionBackendPath);
      if (m && m[1] && m[1] !== '-') {
        return `users/${decodeURIComponent(m[1])}`;
      }
      return callerOwner;
    }
    const access = reg.def.access;
    if (access?.model === 'private') return callerOwner;
    if (access?.model === 'per-record') {
      const val = body[access.field] ?? reg.def.fields[access.field]?.default;
      return val === access.sharedValue ? HOUSEHOLD_GROUP_ID : callerOwner;
    }
    // Nested child resources without their own `access` model (e.g. `bookmark-page`
    // under `bookmark`, `message` under `conversation`) inherit their parent's owner.
    if (reg.def.parents && reg.def.parents.length > 0 && collectionBackendPath) {
      const lastSlash = collectionBackendPath.lastIndexOf('/');
      const parentPath = lastSlash > 0 ? collectionBackendPath.slice(0, lastSlash) : '';
      if (parentPath && !parentPath.includes('/-/')) {
        try {
          const pRes = await this.backend.rawFetch(`/v1/${parentPath}`);
          if (pRes.ok) {
            const parent = (await pRes.json()) as { owner?: unknown };
            if (typeof parent.owner === 'string' && parent.owner) {
              return parent.owner;
            }
          }
        } catch {
          // fall through to household default
        }
      }
    }
    return HOUSEHOLD_GROUP_ID;
  }

  /** Enforce `reference.onDelete` (`restrict`, `set-null`, `cascade`) across collections. */
  private async enforceOnDeleteReferences(
    targetReg: RegisteredResource,
    targetId: string,
    targetPath: string,
    _token: string,
  ): Promise<void> {
    const inbound = this.registry.inboundReferencesTo(targetReg.def.singular);
    for (const ref of inbound) {
      if (!ref.onDelete) continue;
      const fromReg = this.registry.getBySingular(ref.fromSingular);
      if (!fromReg) continue;

      // Wildcard path for nested referrers so every parent is scanned.
      const listUrl = `/v1/${toWildcardCollectionPath(fromReg.backendCollectionKey)}?max_page_size=200`;
      const res = await this.backend.rawFetch(listUrl);
      if (!res.ok) continue;
      const data = (await res.json()) as { results?: Array<Record<string, unknown>> };
      const matching = (data.results ?? []).filter((row) => {
        const val = row[ref.field];
        if (ref.isArray && Array.isArray(val)) {
          return val.some((x) => x === targetId || x === targetPath);
        }
        return val === targetId || val === targetPath;
      });
      if (matching.length === 0) continue;

      if (ref.onDelete === 'restrict') {
        throw new AdapterValidationError(
          409,
          `cannot delete ${targetReg.def.singular} "${targetId}": referenced by ${fromReg.def.plural}.${ref.field}`,
        );
      }
      if (ref.onDelete === 'set-null') {
        for (const row of matching) {
          const patch = ref.isArray
            ? {
                [ref.field]: (row[ref.field] as unknown[]).filter(
                  (x) => x !== targetId && x !== targetPath,
                ),
              }
            : { [ref.field]: null };
          await this.backend.rawFetch(`/v1/${String(row.path)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/merge-patch+json' },
            body: JSON.stringify(patch),
          });
        }
      }
      if (ref.onDelete === 'cascade') {
        for (const row of matching) {
          await this.backend.rawFetch(`/v1/${String(row.path)}?force=true`, {
            method: 'DELETE',
          });
        }
      }
    }
  }

  /**
   * `myhomestead` returns `404` when a caller lacks access to a record (hiding
   * existence); `rambleraptor` expects `403` when the live record exists and is
   * denied. Check existence under the service token on `404`.
   */
  private async mapRecordNotFoundOrError(
    res: Response,
    backendPath: string,
  ): Promise<Response> {
    if (res.status === 404) {
      try {
        const probe = await this.backend.rawFetch(`/v1/${backendPath}`);
        if (probe.ok) {
          const raw = (await probe.json()) as Record<string, unknown>;
          if (!raw.delete_time) {
            return errorJson(403, 'permission denied');
          }
        }
      } catch {
        // fall through to original 404
      }
    }
    return mapBackendError(res);
  }

  /**
   * Attach `?include=link1,link2` directly onto each record as `record.$included`:
   *   - Single outbound ref → target record or `null`
   *   - Array outbound ref / inbound ref / child collection → `{ results, more }`
   */
  private async attachIncludes(
    reg: RegisteredResource,
    records: Array<Record<string, unknown>>,
    includeRaw: string,
    token: string,
  ): Promise<void> {
    const names = includeRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 3);
    if (names.length === 0 || records.length === 0) return;

    const links = new Map(this.registry.linksFor(reg.def.singular).map((l) => [l.name, l]));
    const MAX_PER_LINK = 25;

    const ensureInc = (rec: Record<string, unknown>): Record<string, unknown> => {
      if (!rec.$included || typeof rec.$included !== 'object') {
        rec.$included = {};
      }
      return rec.$included as Record<string, unknown>;
    };

    for (const name of names) {
      const link = links.get(name);
      if (!link) continue;
      const targetReg = this.registry.getBySingular(link.targetSingular);

      if (link.direction === 'outbound' && link.field) {
        const ids = new Set<string>();
        for (const rec of records) {
          const val = rec[link.field];
          if (Array.isArray(val)) {
            for (const item of val) {
              if (typeof item === 'string' && item) ids.add(bareId(item));
            }
          } else if (typeof val === 'string' && val) {
            ids.add(bareId(val));
          }
        }
        const byId = new Map<string, Record<string, unknown>>();
        for (const id of ids) {
          const res = await this.backend.rawFetch(
            `/v1/${link.targetCollectionKey}/${encodeURIComponent(id)}`,
            { token },
          );
          if (!res.ok) continue;
          const raw = (await res.json()) as Record<string, unknown>;
          if (raw.delete_time) continue;
          const mapped = targetReg
            ? transformReadRecord(targetReg, raw)
            : link.targetSingular === 'user'
              ? (mapBackendUser(raw) as unknown as Record<string, unknown>)
              : raw;
          byId.set(id, mapped);
        }
        for (const rec of records) {
          const inc = ensureInc(rec);
          const val = rec[link.field];
          if (link.isArray) {
            const list: Array<Record<string, unknown>> = [];
            if (Array.isArray(val)) {
              for (const item of val) {
                if (typeof item !== 'string' || !item) continue;
                const hit = byId.get(bareId(item));
                if (hit) list.push(hit);
              }
            }
            inc[name] = {
              results: list.slice(0, MAX_PER_LINK),
              more: list.length > MAX_PER_LINK,
            };
          } else if (typeof val === 'string' && val) {
            inc[name] = byId.get(bareId(val)) ?? null;
          } else {
            inc[name] = null;
          }
        }
      } else if (link.direction === 'inbound' && link.field && targetReg) {
        const wildcard = toWildcardCollectionPath(link.targetCollectionKey);
        const candidates: Array<Record<string, unknown>> = [];
        let pageToken = '';
        for (let page = 0; page < 10; page++) {
          const qs = pageToken
            ? `max_page_size=200&page_token=${encodeURIComponent(pageToken)}`
            : 'max_page_size=200';
          const res = await this.backend.rawFetch(`/v1/${wildcard}?${qs}`, { token });
          if (!res.ok) break;
          const data = (await res.json()) as {
            results?: Array<Record<string, unknown>>;
            next_page_token?: string;
          };
          for (const raw of data.results ?? []) {
            if (raw.delete_time) continue;
            candidates.push(transformReadRecord(targetReg, raw));
          }
          if (!data.next_page_token) break;
          pageToken = data.next_page_token;
        }
        for (const rec of records) {
          const recId = String(rec.id ?? '');
          const matched = candidates.filter((cand) => {
            const v = cand[link.field!];
            if (Array.isArray(v)) {
              return v.some((item) => typeof item === 'string' && bareId(item) === recId);
            }
            return typeof v === 'string' && bareId(v) === recId;
          });
          ensureInc(rec)[name] = {
            results: matched.slice(0, MAX_PER_LINK),
            more: matched.length > MAX_PER_LINK,
          };
        }
      } else if (link.direction === 'children' && targetReg) {
        for (const rec of records) {
          const p = String(rec.path ?? '');
          if (!p) continue;
          const res = await this.backend.rawFetch(
            `/v1/${p}/${targetReg.def.plural}?max_page_size=${MAX_PER_LINK + 1}`,
            { token },
          );
          if (!res.ok) {
            ensureInc(rec)[name] = { results: [], more: false };
            continue;
          }
          const data = (await res.json()) as {
            results?: Array<Record<string, unknown>>;
            next_page_token?: string;
          };
          const mapped = (data.results ?? []).map((c) => transformReadRecord(targetReg, c));
          ensureInc(rec)[name] = {
            results: mapped.slice(0, MAX_PER_LINK),
            more: mapped.length > MAX_PER_LINK || Boolean(data.next_page_token),
          };
        }
      }
    }
  }
}

function toWildcardCollectionPath(collectionKey: string): string {
  const parts = collectionKey.split('/');
  if (parts.length <= 1) return collectionKey;
  const segs: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    segs.push(parts[i]!);
    if (i < parts.length - 1) segs.push('-');
  }
  return segs.join('/');
}

/**
 * Build the Hono sub-app mounted at `/api/aep`, composing:
 *  - OpenAPI custom-method injection
 *  - AI file-field text-extraction trigger (writes `<field>_text` for `myhomestead` hybrid search)
 *  - AEP-136 custom-method dispatcher
 *  - `MyHomesteadAdapter` passthrough to `myhomestead/homestead`
 */
export function makeAepGateway(adapter: MyHomesteadAdapter): Hono {
  const gateway = new Hono();

  const passthrough = (request: Request, path: string): Promise<Response> =>
    adapter.handleAepRequest(request, path);

  gateway.all('/*', async (c) => {
    const url = new URL(c.req.url);
    const path = url.pathname.slice(PREFIX.length) + url.search;

    if (
      c.req.method === 'GET' &&
      url.pathname.slice(PREFIX.length).split('?')[0] === '/openapi.json'
    ) {
      const res = await passthrough(c.req.raw, path);
      if (!res.ok) return res;
      const doc = (await res.json()) as Parameters<typeof injectCustomMethods>[0];
      injectCustomMethods(doc, {
        ...allBulkImportCustomMethods(),
        ...allBulkExportCustomMethods(),
        ...allSyncNowCustomMethods(),
        ...getAllResourceCustomMethods(),
      });
      return Response.json(doc);
    }

    const indexed = await handleCrudWithIndexing(c.req.raw, path, passthrough);
    if (indexed) return indexed;

    return dispatchCustomMethod({
      request: c.req.raw,
      path,
      resolveMethod,
      authenticate,
      passthrough,
      operations: operationStore,
    });
  });

  return gateway;
}
