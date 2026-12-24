/**
 * Push resource-sync runner built on `myhomestead/homestead`'s native
 * Lifecycle Hooks (`after_create` / `after_update` / `after_delete`) and Pull
 * Workers (`POST /v1/workers/{id}:poll`).
 *
 * Replaces the old local SQLite `_sync_outbox` + retry drainer (`sync-outbox.ts`):
 * `myhomestead` enqueues every committed change into its transactional SQLite
 * `invocations` outbox atomically with the record write, handles leases,
 * exponential backoff retries, and dead-letter replay, and wakes this Pull
 * Worker immediately over long-poll.
 */

import type { RegisteredResourceSync } from '@rambleraptor/homestead-core/apps/registry';
import { syncPushOf, type SyncEvent } from '@rambleraptor/homestead-core/apps/sync';
import {
  makeOperationLogger,
  type Operation,
  type OperationLogger,
  type OperationStore,
} from '@rambleraptor/homestead-core/resources/operations';
import { runOperationJob } from '@rambleraptor/homestead-core/resources/operation-runner';
import type { AdapterRegistry } from './adapter/registry';
import type { MyHomesteadBackend } from './backend/process';
import { mintAdminToken } from './bootstrap';
import { createLogger } from './log';
import { nowRFC3339 } from './security/time';

const syncLog = createLogger('sync-worker');

export const SYNC_WORKER_ID = 'homestead-layer';

/** The `method` recorded on a sync delivery's operation. */
export function syncOperationMethod(id: string): string {
  return `sync:${id}`;
}

/** The write origin tag a sync's own writes carry (prevents echo loops). */
export function syncWriteOrigin(id: string): string {
  return `sync:${id}`;
}

export interface SyncDispatchInput {
  event: SyncEvent;
  resource: string;
  recordId: string;
  record: Record<string, unknown> | null;
  origin?: string;
}

export interface SyncDispatcher {
  dispatch(input: SyncDispatchInput): void;
  start?(): Promise<void>;
  stop(): void;
}

interface WorkerInvocation {
  invocation_id: string;
  lease_token: string;
  kind: 'after_create' | 'after_update' | 'after_delete';
  hook?: string;
  collection?: string;
  record_id?: string;
  record?: Record<string, unknown>;
  before?: Record<string, unknown>;
  actor?: { principal?: string };
}

/**
 * Registers the `homestead-layer` Pull Worker and durable `after_*` hooks in
 * `myhomestead` for every app-declared push sync, then long-polls for
 * invocations until `stop()` is called.
 */
export function createSyncWorker(
  backend: MyHomesteadBackend,
  registry: AdapterRegistry,
  syncs: RegisteredResourceSync[],
  operations: OperationStore,
): SyncDispatcher {
  const pushSyncs = syncs
    .map((sync) => ({ sync, push: syncPushOf(sync) }))
    .filter((entry): entry is { sync: RegisteredResourceSync; push: NonNullable<ReturnType<typeof syncPushOf>> } =>
      entry.push !== null,
    );

  const byHookId = new Map<string, (typeof pushSyncs)[number]>();
  let stopped = false;
  let abortController: AbortController | null = null;
  let workerToken: string | null = null;

  async function ensureWorkerAndHooks(): Promise<string | null> {
    if (pushSyncs.length === 0) return null;

    // 1. Ensure Pull Worker exists and obtain a live `hbw_` token.
    const existingRes = await backend.rawFetch(`/v1/workers/${SYNC_WORKER_ID}`);
    if (existingRes.status === 404) {
      const created = await backend.json<{ token: string }>('/v1/workers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: SYNC_WORKER_ID,
          display_name: 'Homestead App Layer',
          description: 'Runs app-declared push syncs and background hooks.',
        }),
      });
      workerToken = created.token;
    } else if (existingRes.ok) {
      const rotated = await backend.json<{ token: string }>(
        `/v1/workers/${SYNC_WORKER_ID}:rotateToken`,
        { method: 'POST' },
      );
      workerToken = rotated.token;
    } else {
      throw new Error(`failed to inspect worker ${SYNC_WORKER_ID}: ${existingRes.status}`);
    }

    // 2. Register durable `after_*` hooks for each push sync.
    const existingHooks = await backend
      .json<{ results?: Array<{ id: string }> }>('/v1/hooks')
      .catch(() => ({ results: [] }));
    const existingHookIds = new Set((existingHooks.results ?? []).map((h) => h.id));

    for (const entry of pushSyncs) {
      const { sync, push } = entry;
      const collection =
        sync.resource === 'user'
          ? 'users'
          : registry.getBySingular(sync.resource)?.backendCollectionKey;
      if (!collection) continue;

      const events: SyncEvent[] = push.on ?? ['create', 'update', 'delete'];
      for (const ev of events) {
        const hookEvent =
          ev === 'create'
            ? 'after_create'
            : ev === 'update'
              ? 'after_update'
              : 'after_delete';
        const hookId = `sync-${sync.id}-${ev}`.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 63);
        byHookId.set(`hooks/${hookId}`, entry);
        byHookId.set(hookId, entry);

        if (existingHookIds.has(hookId)) continue;
        const res = await backend.rawFetch('/v1/hooks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: hookId,
            display_name: sync.title ?? sync.id,
            collection,
            event: hookEvent,
            transport: 'pull',
            worker_id: SYNC_WORKER_ID,
            token_mode: 'none',
            max_attempts: 7,
            timeout_ms: 30_000,
          }),
        });
        if (!res.ok && res.status !== 409) {
          syncLog.warn('failed to register push-sync hook', {
            hookId,
            status: res.status,
            detail: await res.text().catch(() => ''),
          });
        }
      }
    }

    return workerToken;
  }

  async function handleInvocation(inv: WorkerInvocation, token: string): Promise<void> {
    const entry = inv.hook ? byHookId.get(inv.hook) : undefined;
    if (!entry) {
      await backend.rawFetch(`/v1/invocations/${encodeURIComponent(inv.invocation_id)}:complete`, {
        method: 'POST',
        token,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lease_token: inv.lease_token,
          status: 'ok',
          output: { skipped: true },
        }),
      });
      return;
    }

    const { sync, push } = entry;
    const event: SyncEvent =
      inv.kind === 'after_create'
        ? 'create'
        : inv.kind === 'after_update'
          ? 'update'
          : 'delete';
    const admin = mintAdminToken(backend);

    let operation: Operation | undefined;
    try {
      operation = await operations.create({
        token: admin.token,
        method: syncOperationMethod(sync.id),
        title: sync.title ?? sync.id,
        createdBy: admin.userId,
        status: 'pending',
      });
    } catch {
      // Best-effort operation tracking.
    }
    const logger: OperationLogger | undefined = operation
      ? makeOperationLogger(operations, { token: admin.token, id: operation.id })
      : undefined;
    const log = logger ? (m: string) => logger.log(m) : async () => {};

    try {
      let output: unknown;
      await runOperationJob({
        store: operations,
        token: admin.token,
        operationId: operation?.id,
        log,
        work: async () => {
          const mod = await push.load();
          output = await mod.default({
            id: sync.id,
            appId: sync.appId,
            event,
            resource: sync.resource,
            recordId: inv.record_id ?? String(inv.record?.id ?? ''),
            record: event === 'delete' ? null : (inv.record ?? null),
            previous: inv.before ?? null,
            actor: inv.actor?.principal ?? null,
            origin: null,
            delivery: 1,
            token: admin.token,
            writeOrigin: syncWriteOrigin(sync.id),
            firedAt: nowRFC3339(),
            log,
          });
          return output;
        },
        timeoutLabel: `sync "${sync.id}"`,
      });

      await backend.rawFetch(`/v1/invocations/${encodeURIComponent(inv.invocation_id)}:complete`, {
        method: 'POST',
        token,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lease_token: inv.lease_token,
          status: 'ok',
          output: output && typeof output === 'object' ? output : { ok: true },
        }),
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      syncLog.error('push sync invocation failed', { sync: sync.id, err });
      await backend.rawFetch(`/v1/invocations/${encodeURIComponent(inv.invocation_id)}:fail`, {
        method: 'POST',
        token,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lease_token: inv.lease_token,
          retryable: true,
          detail,
        }),
      });
    } finally {
      admin.revoke();
    }
  }

  async function pollLoop(token: string): Promise<void> {
    while (!stopped) {
      abortController = new AbortController();
      try {
        const res = await backend.rawFetch(`/v1/workers/${SYNC_WORKER_ID}:poll`, {
          method: 'POST',
          token,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ wait_ms: 25_000, max_items: 8 }),
          signal: abortController.signal,
        });
        if (!res.ok) {
          await new Promise((r) => setTimeout(r, 2000));
          continue;
        }
        const data = (await res.json()) as { invocations?: WorkerInvocation[] };
        for (const inv of data.invocations ?? []) {
          if (stopped) break;
          await handleInvocation(inv, token);
        }
      } catch {
        if (stopped) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  return {
    dispatch() {
      // No-op: `myhomestead` enqueues `after_*` invocations atomically on commit.
    },
    async start() {
      if (pushSyncs.length === 0) return;
      try {
        const tok = await ensureWorkerAndHooks();
        if (tok && !stopped) {
          void pollLoop(tok);
          syncLog.info('myhomestead push-sync pull worker started', {
            syncs: pushSyncs.length,
          });
        }
      } catch (err) {
        syncLog.error('failed to start push-sync pull worker', { err });
      }
    },
    stop() {
      stopped = true;
      abortController?.abort();
    },
  };
}
