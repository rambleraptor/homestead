/**
 * Pull scheduler — runs the inbound side of app-declared syncs
 * (`ResourceSync.pull`), backed by `myhomestead/homestead` with zero local
 * SQLite state (cursors & schedule persist in `homestead-meta`).
 */

import {
  createHomesteadClient,
  bearerToken,
  HomesteadError,
  type HomesteadClient,
} from '@rambleraptor/homestead-client';
import type { RegisteredResourceSync } from '@rambleraptor/homestead-core/apps/registry';
import {
  SYNC_STATUS_FIELD,
  type PullContext,
  type PullResult,
  type SyncPull,
  type SyncStatus,
} from '@rambleraptor/homestead-core/apps/sync';
import type { ResourceDefinition } from '@rambleraptor/homestead-core/resources/types';
import type { OperationLogEntry, OperationStore } from '@rambleraptor/homestead-core/resources/operations';
import {
  operationRunner,
  operationTimeoutMs,
  withTimeout,
} from '@rambleraptor/homestead-core/resources/operation-runner';
import type { PullTriggerResult } from '@rambleraptor/homestead-core/server/sync-pulls';
import { runAsOwner, runAsSystemWrite } from './adapter/context';
import type { MyHomesteadAdapter } from './adapter/gateway';
import { META_COLLECTION } from './adapter/registry';
import type { MyHomesteadBackend } from './backend/process';
import { mintAdminToken } from './bootstrap';
import { createLogger } from './log';
import { decryptText, encryptionEnabled, encryptText } from './security/crypto';
import { nowRFC3339 } from './security/time';
import type { SyncDispatcher, SyncDispatchInput } from './sync';
import { syncWriteOrigin } from './sync';

const pullLog = createLogger('sync-pull');

const SYNC_STATE_META_ID = 'homestead-sync-pull-state';
const CURSOR_KEY_ID = '_homestead_sync_state';
const MAX_PAGES_PER_RUN = 500;
const MAX_ERROR_LENGTH = 500;

const DEFAULT_RETRY_MS = [
  60_000,
  5 * 60_000,
  30 * 60_000,
  2 * 3_600_000,
  6 * 3_600_000,
  12 * 3_600_000,
];

function retryMs(): number[] {
  const raw = process.env.HOMESTEAD_SYNC_REDELIVERY_MS;
  if (raw === undefined) return DEFAULT_RETRY_MS;
  const parsed = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '')
    .map(Number)
    .filter((n) => Number.isFinite(n) && n >= 0);
  return parsed.length > 0 ? parsed : DEFAULT_RETRY_MS;
}

export function syncStatusOrigin(id: string): string {
  return `sync-status:${id}`;
}

export function pullOperationMethod(id: string): string {
  return `sync:${id}:pull`;
}

export interface PullSchedulerOptions {
  now?: () => number;
}

export interface PullScheduler extends SyncDispatcher {
  start(): Promise<void>;
  stop(): void;
  trigger(connectionResource: string, path: string): PullTriggerResult;
  idle(): Promise<void>;
}

interface StateRow {
  sync_id: string;
  connection: string;
  cursor: string | null;
  failures: number;
  next_run_at: number;
  last_success_time: string | null;
  last_error: string | null;
  update_time: string;
}

interface Puller {
  sync: RegisteredResourceSync;
  pull: SyncPull;
  connections: Pick<ResourceDefinition, 'singular' | 'plural' | 'parents'> | null;
}

function sealCursor(cursor: string | null): string | null {
  if (cursor === null) return null;
  return encryptionEnabled() ? encryptText(cursor, CURSOR_KEY_ID) : cursor;
}

function openCursor(stored: string | null): string | null {
  return stored === null ? null : decryptText(stored, CURSOR_KEY_ID);
}

function messageOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH)}…` : message;
}

function isResyncRequired(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { resyncRequired?: unknown }).resyncRequired === true
  );
}

function unref(timer: ReturnType<typeof setTimeout>): void {
  if (typeof (timer as { unref?: () => void }).unref === 'function') {
    (timer as { unref: () => void }).unref();
  }
}

const stateKey = (syncId: string, connection: string): string => `${syncId}\u0000${connection}`;

function adapterClient(
  adapter: MyHomesteadAdapter,
  token: string,
  origin: string,
  owner?: string,
  onWrite?: () => void,
): HomesteadClient {
  return createHomesteadClient({
    baseUrl: 'http://homestead.internal',
    auth: bearerToken(token),
    origin,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input : input.url,
      );
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      const path = (url.pathname.replace(/^\/api\/aep/, '') || '/') + url.search;
      const send = () => adapter.handleAepRequest(new Request(url, init), path);
      const res = await (owner ? runAsOwner(owner, send) : send());
      if (res.ok && (method === 'POST' || method === 'PATCH' || method === 'PUT' || method === 'DELETE')) {
        onWrite?.();
      }
      return res;
    }) as typeof fetch,
  });
}

export function createPullScheduler(
  backend: MyHomesteadBackend,
  adapter: MyHomesteadAdapter,
  syncs: RegisteredResourceSync[],
  defs: readonly Pick<ResourceDefinition, 'singular' | 'plural' | 'parents'>[],
  operations: OperationStore,
  options: PullSchedulerOptions = {},
): PullScheduler {
  const now = options.now ?? Date.now;
  const defBySingular = new Map(defs.map((d) => [d.singular, d]));
  const pullers = new Map<string, Puller>();
  const byConnectionResource = new Map<string, Puller>();

  for (const sync of syncs) {
    if (!sync.pull) continue;
    const connections = sync.pull.connections
      ? defBySingular.get(sync.pull.connections) ?? null
      : null;
    if (sync.pull.connections && !connections) {
      pullLog.error('connection resource not declared; pull disabled', {
        sync: sync.id,
        resource: sync.pull.connections,
      });
      continue;
    }
    const puller: Puller = { sync, pull: sync.pull, connections };
    pullers.set(sync.id, puller);
    if (connections) byConnectionResource.set(connections.singular, puller);
  }

  const stateMap = new Map<string, StateRow>();
  const writesBySync = new Map<string, number>();
  const running = new Map<string, { again: boolean; reset: boolean }>();
  let started = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const idleWaiters: Array<() => void> = [];

  async function loadStateFromBackend(): Promise<void> {
    try {
      const res = await backend.rawFetch(`/v1/${META_COLLECTION}/${SYNC_STATE_META_ID}`);
      if (!res.ok) return;
      const rec = (await res.json()) as { value?: string };
      if (!rec.value) return;
      const rows = JSON.parse(rec.value) as StateRow[];
      stateMap.clear();
      for (const row of rows) {
        stateMap.set(stateKey(row.sync_id, row.connection), row);
      }
    } catch {
      // No saved state yet.
    }
  }

  async function saveStateToBackend(): Promise<void> {
    const payload = JSON.stringify({ value: JSON.stringify([...stateMap.values()]) });
    try {
      const res = await backend.rawFetch(`/v1/${META_COLLECTION}/${SYNC_STATE_META_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
      });
      if (res.status === 404) {
        await backend.rawFetch(`/v1/${META_COLLECTION}?id=${SYNC_STATE_META_ID}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        });
      }
    } catch {
      // Best-effort persistence.
    }
  }

  function checkIdle(): void {
    if (running.size > 0) return;
    const due = [...stateMap.values()].some((r) => r.next_run_at <= now());
    if (due) return;
    while (idleWaiters.length > 0) idleWaiters.shift()!();
  }

  function scheduleNext(): void {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (stopped || !started) {
      checkIdle();
      return;
    }
    let earliest: number | null = null;
    for (const row of stateMap.values()) {
      if (running.has(stateKey(row.sync_id, row.connection))) continue;
      if (earliest === null || row.next_run_at < earliest) earliest = row.next_run_at;
    }
    if (earliest === null) {
      checkIdle();
      return;
    }
    const delay = Math.max(0, earliest - now());
    timer = setTimeout(() => {
      timer = null;
      drainDue();
    }, delay);
    unref(timer);
    if (delay > 0) checkIdle();
  }

  function drainDue(): void {
    if (stopped || !started) return;
    const t = now();
    for (const row of [...stateMap.values()]) {
      if (row.next_run_at > t) continue;
      const puller = pullers.get(row.sync_id);
      if (!puller) continue;
      const key = stateKey(row.sync_id, row.connection);
      if (running.has(key)) continue;
      void runOne(puller, row.connection);
    }
    scheduleNext();
  }

  async function listConnectionPaths(puller: Puller, token: string): Promise<string[]> {
    const def = puller.connections;
    if (!def) return [''];
    const reg = adapter.registry.getBySingular(def.singular);
    if (!reg) return [];
    const collParts = reg.backendCollectionKey.split('/');
    const wildcardPath =
      collParts.length === 1
        ? collParts[0]!
        : collParts.map((seg, i) => (i < collParts.length - 1 ? `${seg}/-` : seg)).join('/');
    const res = await backend.rawFetch(`/v1/${wildcardPath}?max_page_size=200`, { token });
    if (!res.ok) return [];
    const data = (await res.json()) as { results?: Array<{ path?: string }> };
    return (data.results ?? []).map((r) => String(r.path ?? '')).filter(Boolean);
  }

  async function writeSyncStatus(
    puller: Puller,
    connectionPath: string,
    token: string,
    status: SyncStatus,
  ): Promise<void> {
    if (!connectionPath) return;
    try {
      await runAsSystemWrite(() =>
        adapter.handleAepRequest(
          new Request(`http://homestead.internal/api/aep/${connectionPath}`, {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/merge-patch+json',
              'X-Homestead-Client': syncStatusOrigin(puller.sync.id),
            },
            body: JSON.stringify({ [SYNC_STATUS_FIELD]: status }),
          }),
          `/${connectionPath}`,
        ),
      );
    } catch {
      // Connection may have been deleted while pull ran.
    }
  }

  async function runOne(puller: Puller, connectionPath: string): Promise<void> {
    const key = stateKey(puller.sync.id, connectionPath);
    running.set(key, { again: false, reset: false });
    const admin = mintAdminToken(backend);
    const logs: OperationLogEntry[] = [];
    const appendLog = async (message: string) => {
      logs.push({ time: nowRFC3339(), message });
    };

    try {
      let connection: Record<string, unknown> | null = null;
      if (connectionPath) {
        const res = await adapter.handleAepRequest(
          new Request(`http://homestead.internal/api/aep/${connectionPath}`, {
            headers: { Authorization: `Bearer ${admin.token}` },
          }),
          `/${connectionPath}`,
        );
        if (res.status === 404) {
          stateMap.delete(key);
          await saveStateToBackend();
          return;
        }
        if (res.ok) connection = (await res.json()) as Record<string, unknown>;
      }

      const row = stateMap.get(key) ?? {
        sync_id: puller.sync.id,
        connection: connectionPath,
        cursor: null,
        failures: 0,
        next_run_at: now(),
        last_success_time: null,
        last_error: null,
        update_time: nowRFC3339(),
      };
      stateMap.set(key, row);

      let cursor = openCursor(row.cursor);
      const origin = syncWriteOrigin(puller.sync.id);
      writesBySync.set(puller.sync.id, 0);

      const mod = await puller.pull.load();
      let pages = 0;
      let retriedReset = false;

      await operationRunner.submit(async () => {
        while (pages < MAX_PAGES_PER_RUN && !stopped) {
          pages += 1;
          const ctx: PullContext = {
            id: puller.sync.id,
            appId: puller.sync.appId,
            resource: puller.sync.resource,
            connection,
            cursor,
            page: pages,
            ownedBy: (userId: string) =>
              adapterClient(adapter, admin.token, origin, userId, () => {
                writesBySync.set(puller.sync.id, (writesBySync.get(puller.sync.id) ?? 0) + 1);
              }),
            token: admin.token,
            writeOrigin: origin,
            firedAt: nowRFC3339(),
            log: appendLog,
          };
          let result: PullResult | void;
          try {
            result = await withTimeout(
              mod.default(ctx),
              operationTimeoutMs(),
              `pull "${puller.sync.id}"`,
            );
          } catch (err) {
            if (isResyncRequired(err) && !retriedReset) {
              retriedReset = true;
              cursor = null;
              row.cursor = null;
              await saveStateToBackend();
              continue;
            }
            throw err;
          }

          if (result && 'cursor' in result) {
            cursor = result.cursor ?? null;
            row.cursor = sealCursor(cursor);
            row.update_time = nowRFC3339();
            await saveStateToBackend();
          }
          if (!result?.more) break;
        }
      });

      const finishedAt = nowRFC3339();
      row.failures = 0;
      row.last_success_time = finishedAt;
      row.last_error = null;
      row.next_run_at = now() + puller.pull.every * 1000;
      row.update_time = finishedAt;
      await saveStateToBackend();

      await writeSyncStatus(puller, connectionPath, admin.token, {
        state: 'ok',
        last_attempt_time: finishedAt,
        last_success_time: finishedAt,
        next_time: new Date(row.next_run_at).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      });

      if ((writesBySync.get(puller.sync.id) ?? 0) > 0) {
        try {
          const op = await operations.create({
            token: admin.token,
            method: pullOperationMethod(puller.sync.id),
            title: puller.sync.title ?? puller.sync.id,
            createdBy: admin.userId,
            status: 'running',
          });
          await operations.complete({
            token: admin.token,
            id: op.id,
            response: { pages },
          });
        } catch {
          // Best-effort op log.
        }
      }
    } catch (err) {
      if (err instanceof HomesteadError && err.code === 404) {
        stateMap.delete(key);
        await saveStateToBackend();
        return;
      }
      const message = messageOf(err);
      pullLog.error('pull failed', { sync: puller.sync.id, connection: connectionPath, err });
      const row = stateMap.get(key);
      if (row) {
        const schedule = retryMs();
        const delay = schedule[Math.min(row.failures, schedule.length - 1)]!;
        const failedAt = nowRFC3339();
        row.failures += 1;
        row.last_error = message;
        row.next_run_at = now() + delay;
        row.update_time = failedAt;
        await saveStateToBackend();
        await writeSyncStatus(puller, connectionPath, admin.token, {
          state: 'error',
          last_attempt_time: failedAt,
          last_success_time: row.last_success_time ?? undefined,
          last_error: message,
          next_time: new Date(row.next_run_at).toISOString().replace(/\.\d{3}Z$/, 'Z'),
        });
      }
    } finally {
      admin.revoke();
      const pending = running.get(key);
      running.delete(key);
      if (pending?.again && !stopped) {
        const row = stateMap.get(key);
        if (row && pending.reset) {
          row.cursor = null;
          await saveStateToBackend();
        }
        void runOne(puller, connectionPath);
      } else {
        scheduleNext();
      }
    }
  }

  function queueConnection(puller: Puller, connectionPath: string, resetCursor = false): void {
    const key = stateKey(puller.sync.id, connectionPath);
    const active = running.get(key);
    if (active) {
      active.again = true;
      if (resetCursor) active.reset = true;
      return;
    }
    const existing = stateMap.get(key);
    stateMap.set(key, {
      sync_id: puller.sync.id,
      connection: connectionPath,
      cursor: resetCursor ? null : (existing?.cursor ?? null),
      failures: 0,
      next_run_at: now(),
      last_success_time: existing?.last_success_time ?? null,
      last_error: null,
      update_time: nowRFC3339(),
    });
    void saveStateToBackend();
    if (started && !stopped) drainDue();
  }

  return {
    dispatch(input: SyncDispatchInput) {
      if (input.origin) {
        for (const puller of pullers.values()) {
          if (input.origin === syncWriteOrigin(puller.sync.id)) {
            writesBySync.set(puller.sync.id, (writesBySync.get(puller.sync.id) ?? 0) + 1);
          }
        }
      }
      const puller = byConnectionResource.get(input.resource);
      if (!puller) return;
      if (input.origin === syncStatusOrigin(puller.sync.id)) return;
      const path =
        typeof input.record?.path === 'string'
          ? input.record.path
          : `${puller.connections?.plural ?? input.resource}/${input.recordId}`;
      if (input.event === 'delete') {
        stateMap.delete(stateKey(puller.sync.id, path));
        void saveStateToBackend();
        return;
      }
      queueConnection(puller, path, input.event === 'update');
    },
    async start() {
      if (started || stopped) return;
      started = true;
      await loadStateFromBackend();
      const admin = mintAdminToken(backend);
      try {
        for (const puller of pullers.values()) {
          const paths = await listConnectionPaths(puller, admin.token);
          for (const p of paths) {
            const key = stateKey(puller.sync.id, p);
            if (!stateMap.has(key)) {
              stateMap.set(key, {
                sync_id: puller.sync.id,
                connection: p,
                cursor: null,
                failures: 0,
                next_run_at: now(),
                last_success_time: null,
                last_error: null,
                update_time: nowRFC3339(),
              });
            }
          }
        }
        await saveStateToBackend();
      } finally {
        admin.revoke();
      }
      drainDue();
    },
    stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      checkIdle();
    },
    trigger(connectionResource: string, path: string): PullTriggerResult {
      const puller = byConnectionResource.get(connectionResource);
      if (!puller) return 'unknown';
      queueConnection(puller, path, false);
      return 'queued';
    },
    async idle() {
      if (running.size === 0 && ![...stateMap.values()].some((r) => r.next_run_at <= now())) {
        return;
      }
      await new Promise<void>((resolveIdle) => idleWaiters.push(resolveIdle));
    },
  };
}
