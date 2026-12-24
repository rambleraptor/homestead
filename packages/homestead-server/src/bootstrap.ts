/**
 * First-visit setup & admin token helpers backed by `myhomestead/homestead`.
 *
 * Replaces direct SQLite `_users` / `_tokens` / `_homestead_meta` manipulation:
 *  - Setup state lives in `myhomestead`'s `homestead-meta/setup-claimed` record
 *    (and falls back to checking whether any user exists in `/v1/users`).
 *  - Claiming setup creates the first household admin account in `/v1/users`
 *    with `type: 'superuser'` and adds it to `groups/admins` + `groups/household`.
 *  - Platform jobs (schema sync, crons, pull syncs) use the backend's service
 *    superuser token; user-scoped tokens for tests use `/v1/users/{id}:impersonate`.
 */

import type { AdapterPermissions, UserSummary } from './adapter/permissions';
import { mapBackendUser } from './adapter/permissions';
import { META_COLLECTION } from './adapter/registry';
import type { MyHomesteadBackend } from './backend/process';
import { generateToken } from './security/time';

export const DEFAULT_SUPERUSER_EMAIL = 'admin@example.com';

const SETUP_META_ID = 'setup-claimed';

export class AlreadyClaimedError extends Error {
  constructor() {
    super('instance is already set up');
    this.name = 'AlreadyClaimedError';
  }
}

export interface AdminToken {
  token: string;
  userId: string;
  revoke: () => void;
}

/** True while the instance has no claimed admin user yet. */
export async function needsSetup(backend: MyHomesteadBackend): Promise<boolean> {
  try {
    const meta = await backend.rawFetch(`/v1/${META_COLLECTION}/${SETUP_META_ID}`);
    if (meta.ok) {
      const rec = (await meta.json()) as { value?: string };
      return rec.value !== '1';
    }
  } catch {
    // Collection may not exist yet; fall through to checking `/v1/users`.
  }
  try {
    const users = await backend.json<{ results?: unknown[] }>('/v1/users?max_page_size=1');
    return (users.results ?? []).length === 0;
  } catch {
    return true;
  }
}

async function writeClaimedFlag(backend: MyHomesteadBackend, value: '0' | '1'): Promise<void> {
  const payload = JSON.stringify({ value });
  const res = await backend.rawFetch(`/v1/${META_COLLECTION}/${SETUP_META_ID}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
  });
  if (res.status === 404) {
    await backend.rawFetch(`/v1/${META_COLLECTION}?id=${SETUP_META_ID}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    });
  }
}

/** Determine initial setup state on boot (`'pending'` when no users exist yet). */
export async function ensureSuperuser(
  backend: MyHomesteadBackend,
): Promise<'pending' | 'claimed'> {
  return (await needsSetup(backend)) ? 'pending' : 'claimed';
}

let claimInFlight = false;

/**
 * Claim the instance (one-shot): create the first household admin user in
 * `myhomestead` `/v1/users`, place them in `groups/admins` + `groups/household`,
 * and mark `setup-claimed = 1`.
 */
export async function claimSetup(
  backend: MyHomesteadBackend,
  permissions: AdapterPermissions,
  email: string,
  password: string,
  displayName?: string,
): Promise<UserSummary> {
  if (claimInFlight) throw new AlreadyClaimedError();
  claimInFlight = true;
  try {
    if (!(await needsSetup(backend))) {
      throw new AlreadyClaimedError();
    }
    const created = await createSuperuser(backend, permissions, email, password, displayName);
    await writeClaimedFlag(backend, '1');
    return created;
  } finally {
    claimInFlight = false;
  }
}

/** Create a household admin user (`type: 'superuser'`) in `myhomestead`. */
export async function createSuperuser(
  backend: MyHomesteadBackend,
  permissions: AdapterPermissions,
  email: string,
  password: string,
  displayName?: string,
): Promise<UserSummary> {
  const raw = await backend.json<Record<string, unknown>>('/v1/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: email.trim(),
      password,
      display_name: displayName?.trim() || 'Admin',
      type: 'superuser',
    }),
  });
  const user = mapBackendUser(raw);
  await permissions.syncHouseholdMembershipForUser(user.id);
  return user;
}

/**
 * Reset a household admin user's password via `myhomestead`
 * `POST /v1/users/{id}:setPassword` and revoke their existing sessions.
 */
export async function resetSuperuserPassword(
  backend: MyHomesteadBackend,
  email?: string,
): Promise<{ email: string; password: string }> {
  const usersRes = await backend.json<{ results?: Array<Record<string, unknown>> }>(
    '/v1/users?max_page_size=200',
  );
  const users = (usersRes.results ?? []).map(mapBackendUser);
  const target = email
    ? users.find((u) => u.email.toLowerCase() === email.toLowerCase() && u.type === 'superuser')
    : users.find((u) => u.type === 'superuser') ?? users[0];
  if (!target) {
    throw new Error(email ? `no superuser with email ${email}` : 'no superuser exists');
  }
  const password = generateToken().slice(0, 16);
  await backend.json(`/v1/users/${encodeURIComponent(target.id)}:setPassword`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password, revoke_sessions: true }),
  });
  await writeClaimedFlag(backend, '1');
  return { email: target.email, password };
}

/**
 * Return the backend's service superuser token for privileged server jobs
 * (schema sync, crons, migrations, pull syncs).
 */
export function mintAdminToken(backend: MyHomesteadBackend): AdminToken {
  return {
    token: backend.serviceToken,
    userId: 'service',
    revoke: () => {
      // Service token stays alive for the lifetime of the server process.
    },
  };
}

/**
 * Mint an audited session token for an existing `users/{id}` via `myhomestead`
 * `POST /v1/users/{id}:impersonate` (used by test harness and session re-issue).
 */
export async function mintTokenForUser(
  backend: MyHomesteadBackend,
  userId: string,
  ttlSeconds = 3600,
): Promise<AdminToken> {
  const res = await backend.json<{ token: string }>(
    `/v1/users/${encodeURIComponent(userId)}:impersonate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl_seconds: ttlSeconds }),
    },
  );
  return {
    token: res.token,
    userId,
    revoke: () => {
      void backend.rawFetch('/v1/auth:signOut', {
        method: 'POST',
        token: res.token,
      });
    },
  };
}
