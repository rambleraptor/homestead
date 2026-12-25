/**
 * Bridges `rambleraptor/homestead`'s permissions, household directory, and
 * in-process secret-reading seams onto `myhomestead/homestead`.
 *
 * - Groups & memberships map directly to `myhomestead` `/v1/groups` and
 *   `/v1/groups/{id}/members`.
 * - Group-to-role bindings live in `homestead-meta` (`group-roles`).
 * - `access-grants` records mirror onto native `myhomestead` `/v1/grants` so
 *   Permissions v2 enforces record & collection shares across REST, Search,
 *   SSE, and MCP.
 * - Keeps synchronous in-memory snapshots for `householdMembers()` and
 *   `readSecret()` (refreshed on boot and on writes through the adapter).
 */

import type { HouseholdMember } from '@rambleraptor/homestead-core/household/types';
import type { CollectionAccess } from '@rambleraptor/homestead-core/resources/model-tools';
import type { MyHomesteadBackend } from '../backend/process';
import { unwrapSecretValue } from './fields';
import { META_COLLECTION, type AdapterRegistry } from './registry';
import {
  ADMINS_GROUP_ID,
  GUESTS_GROUP_ID,
  HOUSEHOLD_GROUP_ID,
  MEMBERS_GROUP_ID,
} from './schema';

export interface UserSummary {
  id: string;
  path: string;
  email: string;
  display_name?: string;
  type: 'superuser' | 'regular';
  create_time: string;
  update_time: string;
}

export interface PermissionContextGrant {
  subject: { type: string; id?: string };
  capability: 'read' | 'write' | 'manage';
  effect: 'allow' | 'deny';
  target: {
    scope: string;
    app?: string;
    resource_type?: string;
    resource_id?: string;
    filter?: string;
  };
}

export interface PermissionContextResponse {
  enforced: boolean;
  userId: string;
  groupIds: string[];
  grants: PermissionContextGrant[];
}

interface BackendGroup {
  id: string;
  path: string;
  display_name: string;
  description: string;
  create_time: string;
  update_time: string;
}

interface BackendGroupMember {
  group: string;
  member: string;
  role: string;
  create_time: string;
}

interface RoleRecord {
  id: string;
  grants?: Array<{
    target_scope: string;
    target_app?: string;
    resource_type?: string;
    resource_id?: string;
    filter?: string;
    capability: 'read' | 'write' | 'manage';
    effect?: 'allow' | 'deny';
  }>;
}

interface AccessGrantRecord {
  id: string;
  subject_type: string;
  subject_id?: string;
  target_scope: string;
  target_app?: string;
  resource_type?: string;
  resource_id?: string;
  filter?: string;
  capability: 'read' | 'write' | 'manage';
  effect?: 'allow' | 'deny';
  role?: string;
}

const GROUP_ROLES_META_ID = 'group-roles';

const DEFAULT_GROUP_ROLES: Record<string, string> = {
  [ADMINS_GROUP_ID]: 'admin',
  [MEMBERS_GROUP_ID]: 'member',
  [GUESTS_GROUP_ID]: 'guest',
};

/** Extract bare user ID from `users/u1` or `u1`. */
export function bareId(ref: string): string {
  const idx = ref.lastIndexOf('/');
  return idx === -1 ? ref : ref.slice(idx + 1);
}

/** Map a `myhomestead` `users/{id}` record to `rambleraptor`'s `UserSummary`. */
export function mapBackendUser(raw: Record<string, unknown>): UserSummary {
  const id = String(raw.id ?? '');
  const type = raw.type === 'superuser' ? 'superuser' : 'regular';
  return {
    id,
    path: `users/${id}`,
    email: String(raw.email ?? ''),
    display_name: typeof raw.display_name === 'string' ? raw.display_name : undefined,
    type,
    create_time: String(raw.create_time ?? ''),
    update_time: String(raw.update_time ?? ''),
  };
}

export class AdapterPermissions {
  private householdCache: HouseholdMember[] = [];
  /** Cached display names for all users (including non-household/guests), keyed by bare user id. */
  private userNames = new Map<string, string>();
  /** Cached raw secret column values keyed by `${path}::${field}`. */
  private secretCache = new Map<string, string>();
  private groupRolesCache: Record<string, string> = { ...DEFAULT_GROUP_ROLES };
  private reconcileInFlight: Promise<void> | null = null;

  constructor(
    private readonly backend: MyHomesteadBackend,
    private readonly registry: AdapterRegistry,
  ) {}

  // -------------------------------------------------------------------------
  // Group ↔ Role bindings (stored in `homestead-meta/group-roles`)
  // -------------------------------------------------------------------------

  async loadGroupRoles(): Promise<Record<string, string>> {
    try {
      const rec = await this.backend.json<{ value?: string }>(
        `/v1/${META_COLLECTION}/${GROUP_ROLES_META_ID}`,
      );
      if (rec.value) {
        this.groupRolesCache = {
          ...DEFAULT_GROUP_ROLES,
          ...(JSON.parse(rec.value) as Record<string, string>),
        };
      }
    } catch {
      // Meta record not created yet; defaults apply.
    }
    return this.groupRolesCache;
  }

  async setGroupRole(groupId: string, roleId: string | null | undefined): Promise<void> {
    await this.loadGroupRoles();
    if (roleId) {
      this.groupRolesCache[groupId] = roleId;
    } else {
      delete this.groupRolesCache[groupId];
    }
    const payload = JSON.stringify({ value: JSON.stringify(this.groupRolesCache) });
    const res = await this.backend.rawFetch(`/v1/${META_COLLECTION}/${GROUP_ROLES_META_ID}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    });
    if (res.status === 404) {
      await this.backend.json(`/v1/${META_COLLECTION}?id=${GROUP_ROLES_META_ID}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
      });
    }
  }

  getGroupRoleSync(groupId: string): string | undefined {
    return this.groupRolesCache[groupId];
  }

  /** List non-`household` group ids containing `userPath`, querying memberships in parallel. */
  private async listUserGroupIds(userPath: string): Promise<string[]> {
    const groupsRes = await this.backend
      .json<{ results?: BackendGroup[] }>('/v1/groups')
      .catch(() => ({ results: [] as BackendGroup[] }));
    const candidates = (groupsRes.results ?? []).filter((g) => g.id !== HOUSEHOLD_GROUP_ID);
    const results = await Promise.all(
      candidates.map(async (g) => {
        const members = await this.listBackendGroupMembers(g.id);
        return members.some((m) => m.member === userPath) ? g.id : null;
      }),
    );
    return results.filter((id): id is string => id !== null);
  }

  /**
   * Keep `groups/household` membership aligned with users who are superusers or
   * belong to any group conferring the `admin` or `member` role.
   */
  async syncHouseholdMembershipForUser(userId: string): Promise<void> {
    const userPath = `users/${bareId(userId)}`;
    const [userRes, rolesMap] = await Promise.all([
      this.backend.rawFetch(`/v1/${userPath}`),
      this.loadGroupRoles(),
    ]);
    if (!userRes.ok) return;
    const user = (await userRes.json()) as Record<string, unknown>;
    let shouldBeHousehold = user.type === 'superuser';
    let shouldBeAdmin = user.type === 'superuser';

    if (!shouldBeHousehold) {
      const groupIds = await this.listUserGroupIds(userPath);
      for (const gid of groupIds) {
        const role = rolesMap[gid];
        if (role === 'admin' || gid === ADMINS_GROUP_ID) {
          shouldBeAdmin = true;
          shouldBeHousehold = true;
        } else if (role === 'member' || gid === MEMBERS_GROUP_ID) {
          shouldBeHousehold = true;
        }
      }
    }

    await this.ensureGroupMembership(HOUSEHOLD_GROUP_ID, userPath, shouldBeHousehold);
    if (shouldBeAdmin) {
      await this.ensureGroupMembership(ADMINS_GROUP_ID, userPath, true);
    }
    await this.refreshHouseholdCache();
  }

  private async ensureGroupMembership(
    groupId: string,
    memberPath: string,
    present: boolean,
  ): Promise<void> {
    if (present) {
      const res = await this.backend.rawFetch(`/v1/groups/${encodeURIComponent(groupId)}/members`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ member: memberPath, role: 'member' }),
      });
      if (!res.ok && res.status !== 409) {
        // Ignore non-fatal conflict; log others silently.
      }
    } else {
      await this.backend.rawFetch(
        `/v1/groups/${encodeURIComponent(groupId)}/members?member=${encodeURIComponent(memberPath)}`,
        { method: 'DELETE' },
      );
    }
  }

  async listBackendGroupMembers(groupId: string): Promise<BackendGroupMember[]> {
    const res = await this.backend.rawFetch(
      `/v1/groups/${encodeURIComponent(groupId)}/members`,
    );
    if (!res.ok) return [];
    const data = (await res.json()) as { results?: BackendGroupMember[] };
    return data.results ?? [];
  }

  // -------------------------------------------------------------------------
  // Synchronous Household Directory cache (for `householdMembers()`)
  // -------------------------------------------------------------------------

  householdMembers(): HouseholdMember[] {
    return this.householdCache;
  }

  /** Synchronous display-name lookup for SSE `actor_name` enrichment (accepts `users/<id>` or `<id>`). */
  displayNameForUser(userRef: string): string | undefined {
    if (!userRef || userRef.startsWith('superusers/')) return undefined;
    return this.userNames.get(bareId(userRef));
  }

  async refreshHouseholdCache(): Promise<HouseholdMember[]> {
    try {
      const [usersRes, hhMembers] = await Promise.all([
        this.backend.json<{ results?: Array<Record<string, unknown>> }>(
          '/v1/users?max_page_size=200',
        ),
        this.listBackendGroupMembers(HOUSEHOLD_GROUP_ID),
      ]);
      const hhSet = new Set(hhMembers.map((m) => bareId(m.member)));
      const members: HouseholdMember[] = [];
      const names = new Map<string, string>();
      for (const raw of usersRes.results ?? []) {
        const u = mapBackendUser(raw);
        if (u.display_name) names.set(u.id, u.display_name);
        if (u.type === 'superuser' || hhSet.has(u.id)) {
          members.push({
            id: u.id,
            name: u.display_name || u.email,
            admin: u.type === 'superuser',
          });
        }
      }
      members.sort((a, b) => a.name.localeCompare(b.name));
      this.userNames = names;
      this.householdCache = members;
    } catch {
      // Backend might still be initializing.
    }
    return this.householdCache;
  }

  // -------------------------------------------------------------------------
  // Synchronous Secret Reader cache (for `readSecret(resource, path, field)`)
  // -------------------------------------------------------------------------

  cacheSecretRaw(publicPath: string, field: string, storedValue: string | null): void {
    const key = `${publicPath}::${field}`;
    if (storedValue === null || storedValue === '') {
      this.secretCache.delete(key);
    } else {
      this.secretCache.set(key, storedValue);
    }
  }

  evictSecretsForPath(publicPath: string): void {
    const prefix = `${publicPath}::`;
    for (const k of this.secretCache.keys()) {
      if (k.startsWith(prefix)) this.secretCache.delete(k);
    }
  }

  async refreshSecretsCache(): Promise<void> {
    for (const reg of this.registry.all()) {
      if (reg.secretFields.size === 0) continue;
      try {
        const list = await this.backend.json<{ results?: Array<Record<string, unknown>> }>(
          `/v1/${reg.backendCollectionKey}?max_page_size=200`,
        );
        for (const rec of list.results ?? []) {
          const path = String(rec.path ?? '');
          for (const fieldName of reg.secretFields.keys()) {
            const val = rec[fieldName];
            this.cacheSecretRaw(path, fieldName, typeof val === 'string' ? val : null);
          }
        }
      } catch {
        // Collection may not exist yet before schema sync.
      }
    }
  }

  readSecret(resource: string, path: string, field: string): unknown {
    const reg = this.registry.getBySingular(resource);
    if (!reg || !reg.secretFields.has(field)) {
      throw new Error(`"${resource}.${field}" is not a secret field`);
    }
    const stored = this.secretCache.get(`${path}::${field}`);
    if (!stored) return null;
    const fieldDef = reg.def.fields[field]!;
    return unwrapSecretValue(stored, path, fieldDef);
  }

  // -------------------------------------------------------------------------
  // Declarative reconciliation: `access-grants` ↔ native `myhomestead` `/v1/grants`
  // -------------------------------------------------------------------------

  /**
   * Reconcile all `access-grants` records into native `myhomestead` `/v1/grants`.
   * Stateless and restart-safe: creates missing native grants and deletes stale
   * ones whose backing `access-grant` was updated or removed (via SPA, CLI, or MCP).
   */
  async reconcileNativeGrants(): Promise<void> {
    if (this.reconcileInFlight) {
      await this.reconcileInFlight;
    }
    const run = this.doReconcileNativeGrants();
    this.reconcileInFlight = run;
    try {
      await run;
    } finally {
      if (this.reconcileInFlight === run) {
        this.reconcileInFlight = null;
      }
    }
  }

  private async doReconcileNativeGrants(): Promise<void> {
    interface NativeGrantRow {
      id: string;
      subject: string;
      resource: string;
      verbs?: string[];
      effect?: string;
      condition?: string;
    }

    const [accessGrantsRes, nativeGrantsRes] = await Promise.all([
      this.backend
        .json<{ results?: Array<Record<string, unknown>> }>('/v1/access-grants?max_page_size=200')
        .catch(() => null),
      this.backend
        .json<{ results?: NativeGrantRow[] }>('/v1/grants?max_page_size=200')
        .catch(() => null),
    ]);
    if (!accessGrantsRes || !nativeGrantsRes) return;

    const grantKey = (g: {
      subject: string;
      resource: string;
      verbs: string[];
      effect: string;
      condition?: string;
    }): string =>
      JSON.stringify([
        g.subject,
        g.resource,
        [...g.verbs].sort(),
        g.effect || 'allow',
        g.condition ?? '',
      ]);

    const desired = new Map<string, NonNullable<ReturnType<AdapterPermissions['toNativeGrantInput']>>>();
    for (const raw of accessGrantsRes.results ?? []) {
      if (raw.delete_time) continue;
      const mapped = this.toNativeGrantInput(raw as unknown as AccessGrantRecord);
      if (!mapped) continue;
      desired.set(grantKey(mapped), mapped);
    }

    const existing = new Map<string, string[]>();
    for (const row of nativeGrantsRes.results ?? []) {
      const key = grantKey({
        subject: row.subject,
        resource: row.resource,
        verbs: row.verbs ?? [],
        effect: row.effect ?? 'allow',
        condition: row.condition,
      });
      const list = existing.get(key) ?? [];
      list.push(row.id);
      existing.set(key, list);
    }

    // Delete stale or duplicate native grants.
    for (const [key, ids] of existing) {
      const toDelete = desired.has(key) ? ids.slice(1) : ids;
      for (const id of toDelete) {
        await this.backend
          .rawFetch(`/v1/grants/${encodeURIComponent(id)}`, { method: 'DELETE' })
          .catch(() => {});
      }
    }

    // Create missing native grants.
    for (const [key, spec] of desired) {
      if (existing.has(key)) continue;
      await this.backend
        .rawFetch('/v1/grants', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(spec),
        })
        .catch(() => {});
    }
  }

  private toNativeGrantInput(
    grant: AccessGrantRecord,
  ): {
    subject: string;
    resource: string;
    verbs: string[];
    effect: 'allow' | 'deny';
    condition?: string;
  } | null {
    let subject: string;
    if (grant.subject_type === 'everyone') {
      subject = '*';
    } else if (grant.subject_type === 'user' && grant.subject_id) {
      subject = `users/${bareId(grant.subject_id)}`;
    } else if (grant.subject_type === 'group' && grant.subject_id) {
      subject = `groups/${bareId(grant.subject_id)}`;
    } else {
      return null;
    }

    let resource: string;
    if (grant.target_scope === 'all') {
      resource = '*';
    } else if (grant.target_scope === 'collection' && grant.resource_type) {
      const reg = this.registry.getBySingular(grant.resource_type);
      if (!reg) return null;
      resource = reg.backendCollectionKey;
    } else if (grant.target_scope === 'record' && grant.resource_type && grant.resource_id) {
      const reg = this.registry.getBySingular(grant.resource_type);
      if (!reg) return null;
      resource = grant.resource_id.includes('/')
        ? grant.resource_id
        : `${reg.backendCollectionKey}/${grant.resource_id}`;
    } else {
      return null;
    }

    const verbs =
      grant.capability === 'read'
        ? ['read']
        : ['read', 'create', 'update', 'delete'];
    const effect = grant.effect === 'deny' ? 'deny' : 'allow';
    const condition =
      effect === 'deny'
        ? '!(actor.is_superuser || in_group(actor, "groups/admins"))'
        : undefined;
    return { subject, resource, verbs, effect, ...(condition ? { condition } : {}) };
  }

  // -------------------------------------------------------------------------
  // Permission context (`/api/permissions/me`, `/api/permissions/user/:id`)
  // and model-tool access resolution
  // -------------------------------------------------------------------------

  async permissionContextForUser(
    userId: string,
    knownGroups?: string[],
  ): Promise<PermissionContextResponse> {
    const cleanUserId = bareId(userId);
    const userPath = `users/${cleanUserId}`;
    const [rolesMap, groupIds, rolesListRes, grantsListRes] = await Promise.all([
      this.loadGroupRoles(),
      knownGroups !== undefined
        ? Promise.resolve(
            knownGroups.map(bareId).filter((gid) => gid !== HOUSEHOLD_GROUP_ID),
          )
        : this.listUserGroupIds(userPath),
      this.backend
        .json<{ results?: Array<Record<string, unknown>> }>('/v1/roles?max_page_size=200')
        .catch(() => ({ results: [] })),
      this.backend
        .json<{ results?: Array<Record<string, unknown>> }>('/v1/access-grants?max_page_size=200')
        .catch(() => ({ results: [] })),
    ]);

    const rolesById = new Map<string, RoleRecord>();
    for (const raw of rolesListRes.results ?? []) {
      let parsedGrants = raw.grants;
      if (typeof parsedGrants === 'string') {
        try {
          parsedGrants = JSON.parse(parsedGrants);
        } catch {
          parsedGrants = [];
        }
      }
      rolesById.set(String(raw.id), {
        id: String(raw.id),
        grants: Array.isArray(parsedGrants) ? (parsedGrants as RoleRecord['grants']) : [],
      });
    }

    const groupSet = new Set(groupIds);
    const grants: PermissionContextGrant[] = [];
    const pushGrant = (
      subject: PermissionContextGrant['subject'],
      spec: {
        capability: 'read' | 'write' | 'manage';
        effect?: 'allow' | 'deny';
        target_scope: string;
        target_app?: string;
        resource_type?: string;
        resource_id?: string;
        filter?: string;
      },
    ): void => {
      grants.push({
        subject,
        capability: spec.capability,
        effect: spec.effect === 'deny' ? 'deny' : 'allow',
        target: {
          scope: spec.target_scope,
          app: spec.target_app,
          resource_type: spec.resource_type,
          resource_id: spec.resource_id,
          filter: spec.filter,
        },
      });
    };

    // Expand role grants conferred by each group the user belongs to.
    for (const gid of groupIds) {
      const roleId = rolesMap[gid];
      if (!roleId) continue;
      for (const rg of rolesById.get(roleId)?.grants ?? []) {
        pushGrant({ type: 'group', id: gid }, rg);
      }
    }

    // Add direct, group, and everyone grants from `access-grants`.
    for (const raw of grantsListRes.results ?? []) {
      const g = raw as unknown as AccessGrantRecord;
      const applies =
        g.subject_type === 'everyone' ||
        (g.subject_type === 'user' && bareId(g.subject_id ?? '') === cleanUserId) ||
        (g.subject_type === 'group' && groupSet.has(bareId(g.subject_id ?? '')));
      if (!applies) continue;

      const subject = {
        type: g.subject_type,
        id: g.subject_id ? bareId(g.subject_id) : undefined,
      };
      if (g.role) {
        for (const rg of rolesById.get(bareId(g.role))?.grants ?? []) {
          pushGrant(subject, rg);
        }
        continue;
      }
      pushGrant(subject, g);
    }

    return {
      enforced: true,
      userId: cleanUserId,
      groupIds,
      grants,
    };
  }

  /**
   * Resolve collection-level read/write reach for a caller token using
   * `myhomestead` `/v1/auth/me`, attenuated token scopes, roles, and `access-grants`.
   */
  async collectionAccessForToken(
    token: string,
  ): Promise<ReadonlyMap<string, CollectionAccess> | null> {
    const meRes = await this.backend.rawFetch('/v1/auth/me', { token });
    if (!meRes.ok) return null;
    const me = (await meRes.json()) as {
      principal: string;
      acting_for?: string;
      acting_for_role?: string;
      is_superuser: boolean;
      groups?: string[];
      scopes?: string[];
      user?: Record<string, unknown>;
    };
    const effectivePrincipal =
      typeof me.acting_for === 'string' && me.acting_for ? me.acting_for : me.principal;
    const isAdmin =
      me.is_superuser ||
      me.acting_for_role === 'admin' ||
      me.user?.type === 'superuser' ||
      (me.groups ?? []).includes(`groups/${ADMINS_GROUP_ID}`);

    const userId = bareId(effectivePrincipal);
    // Reuse `me.groups` directly from `/v1/auth/me` to avoid N+1 group lookups.
    const knownGroups =
      typeof me.acting_for === 'string' && me.acting_for ? undefined : (me.groups ?? []);
    const ctx = isAdmin ? null : await this.permissionContextForUser(userId, knownGroups);
    const tokenScopes = Array.isArray(me.scopes) && me.scopes.length > 0 ? me.scopes : null;

    const scopeAllows = (backendColl: string, level: 'read' | 'write'): boolean => {
      if (!tokenScopes) return true;
      for (const s of tokenScopes) {
        const [pat, perm] = s.split(':');
        if (!pat || !perm) continue;
        const permOk = level === 'read' ? perm === 'read' || perm === 'write' : perm === 'write';
        if (!permOk) continue;
        if (pat === '*' || pat === backendColl || (pat.endsWith('/*') && backendColl.startsWith(pat.slice(0, -1)))) {
          return true;
        }
      }
      return false;
    };

    const grantMatch = (
      singular: string,
      parents: readonly string[],
      need: 'read' | 'write',
    ): { allowed: boolean; denied: boolean } => {
      let allowed = false;
      let denied = false;
      for (const g of ctx?.grants ?? []) {
        if (g.target.scope === 'record') continue;
        if (
          g.target.scope === 'collection' &&
          g.target.resource_type !== singular &&
          !(g.target.resource_type && parents.includes(g.target.resource_type))
        ) {
          continue;
        }
        const capMatches =
          need === 'read'
            ? g.capability === 'read' || g.capability === 'write' || g.capability === 'manage'
            : g.capability === 'write' || g.capability === 'manage';
        if (!capMatches) continue;
        if (g.effect === 'deny') denied = true;
        else allowed = true;
      }
      return { allowed, denied };
    };

    const map = new Map<string, CollectionAccess>();
    for (const reg of this.registry.all()) {
      const singular = reg.def.singular;
      const parents = reg.def.parents ?? [];
      const model = reg.def.access?.model ?? 'shared';
      if (isAdmin) {
        map.set(singular, {
          read: scopeAllows(reg.backendCollectionKey, 'read'),
          write: scopeAllows(reg.backendCollectionKey, 'write'),
        });
        continue;
      }

      const r = grantMatch(singular, parents, 'read');
      const w = grantMatch(singular, parents, 'write');

      let canRead: boolean;
      let canWrite: boolean;
      if (model === 'superusers') {
        canRead = r.allowed && !r.denied;
        canWrite = false;
      } else if (reg.def.superuser_write) {
        canRead = r.allowed && !r.denied;
        canWrite = false;
      } else if (parents[0] === 'user') {
        canRead = !r.denied;
        canWrite = !w.denied;
      } else {
        canRead = r.allowed && !r.denied;
        canWrite = w.allowed && !w.denied;
      }

      map.set(singular, {
        read: canRead && scopeAllows(reg.backendCollectionKey, 'read'),
        write: canWrite && scopeAllows(reg.backendCollectionKey, 'write'),
      });
    }
    return map;
  }

  /**
   * Evaluate whether `actorPrincipal` (e.g. `users/u1`) may perform `verb` on
   * a specific record path using `myhomestead`'s `POST /v1/policies:explain`,
   * falling back to explicit `access-grants` for `superuser_write` / `superusers`
   * capability checks (e.g. MCP server tool execution under a `write` share).
   */
  async explainRecordAccess(
    actorPrincipal: string,
    resourcePath: string,
    verb: 'read' | 'write',
  ): Promise<boolean> {
    try {
      const res = await this.backend.json<{ decision: string }>('/v1/policies:explain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actor: actorPrincipal,
          verb: verb === 'write' ? 'update' : 'read',
          resource: resourcePath,
        }),
      });
      if (res.decision === 'allow') return true;
    } catch {
      // fall through
    }

    // For `superuser_write` / `superusers` resources (such as `mcp-servers`),
    // `myhomestead`'s `update` policy keeps mutations admin-only, while an
    // explicit `write`/`manage` grant in `access-grants` authorizes record-level
    // actions (like invoking `allow`/`ask` MCP tools).
    if (verb === 'write') {
      const cleanPath = resourcePath.replace(/^\/+/, '');
      const resolved = this.registry.resolvePath(`/${cleanPath}`);
      const reg = resolved?.resource;
      if (reg && (reg.def.access?.model === 'superusers' || reg.def.superuser_write)) {
        const ctx = await this.permissionContextForUser(bareId(actorPrincipal));
        let allowed = false;
        let denied = false;
        for (const g of ctx.grants) {
          if (g.capability !== 'write' && g.capability !== 'manage') continue;
          const matchesTarget =
            g.target.scope === 'all' ||
            (g.target.scope === 'collection' && g.target.resource_type === reg.def.singular) ||
            (g.target.scope === 'record' &&
              g.target.resource_type === reg.def.singular &&
              (g.target.resource_id === resolved.recordId || g.target.resource_id === cleanPath));
          if (!matchesTarget) continue;
          if (g.effect === 'deny') denied = true;
          else allowed = true;
        }
        return allowed && !denied;
      }
    }

    return false;
  }
}
