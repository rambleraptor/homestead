/**
 * One fully-booted `myhomestead` template database per worker, built on the
 * first `bootHomestead()`.
 *
 * Spawns an ephemeral `myhomestead` binary, runs schema sync + migrations +
 * permissions seed, claims the admin account, creates the member & Sam
 * accounts, mints pre-authenticated tokens, and shuts `myhomestead` down
 * cleanly so SQLite checkpoints into `homestead.db`. Every test then copies
 * the template database + service credentials and launches a fresh ephemeral
 * `myhomestead` over it.
 */

import { copyFile, mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '@rambleraptor/homestead-server/src/app';
import { mintTokenForUser } from '@rambleraptor/homestead-server/src/bootstrap';
import { nativeFetch, setActiveHandler } from './fetch-shim';
import { VM_ORIGIN } from './origin';
import {
  readCachedTemplate,
  templateCacheEnabled,
  templateCacheKey,
  writeCachedTemplate,
} from './template-cache';

export interface VmUser {
  id: string;
  email: string;
  password: string;
  token: string;
}

export interface VmTemplate {
  dbPath: string;
  admin: VmUser;
  member: VmUser;
  householdMember: VmUser & { name: string };
  serviceEmail: string;
  servicePassword: string;
  serviceToken: string;
  workerToken: string | null;
}

const ADMIN = { email: 'admin@vm.test', password: 'vm-admin-password' };
const MEMBER = { email: 'member@vm.test', password: 'vm-member-password' };
const HOUSEHOLD_MEMBER = { email: 'sam@vm.test', password: 'vm-sam-password', name: 'Sam' };
const SERVICE_EMAIL = 'vm-service@internal.local';
const SERVICE_PASSWORD = 'vm-service-password-12345';
const MEMBER_GROUP_ID = 'members';

async function call<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Content-Type', 'application/json');
  if (init.token) headers.set('Authorization', `Bearer ${init.token}`);
  const res = await fetch(`${VM_ORIGIN}${path}`, { ...init, headers });
  if (!res.ok) throw new Error(`template: ${path} → ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

async function buildTemplate(): Promise<VmTemplate> {
  const root = await mkdtemp(join(tmpdir(), 'homestead-vm-template-'));
  const bootDir = join(root, 'boot');
  await mkdir(bootDir);
  const app = await createApp({
    dev: true,
    dataDir: bootDir,
    origin: VM_ORIGIN,
    backend: {
      superuserEmail: SERVICE_EMAIL,
      superuserPassword: SERVICE_PASSWORD,
      fetchImpl: nativeFetch,
    },
  });
  setActiveHandler(app.fetch);
  let users: {
    admin: VmUser;
    member: VmUser;
    householdMember: VmUser & { name: string };
  };
  let workerToken: string | null = null;
  const sourceDbPath = app.backend.dbPath!;
  const serviceToken = app.backend.serviceToken;
  try {
    const { syncSchema } = await import('@rambleraptor/homestead-server/src/schema-sync');
    await syncSchema(app.backend, app.registry, app.permissions, app.engineBase);
    workerToken = (await app.syncWorker.ensureHooks?.()) ?? null;

    await call('/api/setup', { method: 'POST', body: JSON.stringify(ADMIN) });
    const { token: adminToken } = await call<{ token: string }>('/api/aep/users/:login', {
      method: 'POST',
      body: JSON.stringify(ADMIN),
    });
    const admin = await call<{ id: string }>('/api/aep/users/me', { token: adminToken });

    const createMember = async (creds: { email: string; password: string }, displayName: string) => {
      const user = await call<{ id: string }>('/api/aep/users', {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ ...creds, display_name: displayName, type: 'regular' }),
      });
      await call(`/api/aep/groups/${MEMBER_GROUP_ID}/group-memberships`, {
        method: 'POST',
        token: adminToken,
        body: JSON.stringify({ user: user.id }),
      });
      return user;
    };
    const member = await createMember(MEMBER, 'VM Member');
    const sam = await createMember(HOUSEHOLD_MEMBER, HOUSEHOLD_MEMBER.name);

    const withToken = async (
      creds: { email: string; password: string },
      id: string,
    ): Promise<VmUser> => ({
      ...creds,
      id,
      token: (await mintTokenForUser(app.backend, id, 86_400)).token,
    });
    const { name, ...samCreds } = HOUSEHOLD_MEMBER;
    users = {
      admin: await withToken(ADMIN, admin.id),
      member: await withToken(MEMBER, member.id),
      householdMember: { ...(await withToken(samCreds, sam.id)), name },
    };
  } finally {
    setActiveHandler(null);
    await app.close();
  }

  // Flush SQLite WAL into the single main DB file so copying `template.db`
  // preserves every table, user, group, grant, and pre-minted token.
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(sourceDbPath);
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    db.exec('PRAGMA journal_mode = DELETE;');
  } finally {
    db.close();
  }

  const dbPath = join(root, 'template.db');
  await copyFile(sourceDbPath, dbPath);
  return {
    dbPath,
    ...users,
    serviceEmail: SERVICE_EMAIL,
    servicePassword: SERVICE_PASSWORD,
    serviceToken,
    workerToken,
  };
}

async function loadTemplate(): Promise<VmTemplate> {
  if (!templateCacheEnabled()) return buildTemplate();
  const key = await templateCacheKey();
  const cached = await readCachedTemplate<Omit<VmTemplate, 'dbPath'>>(key);
  if (cached) return cached;
  const { dbPath, ...meta } = await buildTemplate();
  await writeCachedTemplate(key, dbPath, meta);
  return { dbPath, ...meta };
}

let template: Promise<VmTemplate> | null = null;

export function workerTemplate(): Promise<VmTemplate> {
  template ??= loadTemplate();
  return template;
}
