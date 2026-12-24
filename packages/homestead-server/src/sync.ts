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
import { transformReadRecord } from './adapter/fields';
import { mapBackendPathToPublic, type AdapterRegistry } from './adapter/registry';
import type { MyHomesteadBackend } from './backend/process';
import { mintAdminToken } from './bootstrap';
import { createLogger } from './log';
import type { RecentWriteMeta } from './routes/events';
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
  ensureHooks?(): Promise<string | null>;
  start?(existingToken?: string): Promise<void>;
  stop(): void;
}

interface WorkerInvocation {
  invocation_id: string;
  lease_token: string;
  kind: 'after_create' | 'after_update' | 'after_delete';
  hook?: string;
  collection?: string;
  path?: string;
  record_id?: string;
  record?: Record<string, unknown>;
  before?: Record<string, unknown>;
  attempt?: number;
  actor?: { path?: string; principal?: string };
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
  lookupWriteMeta?: (publicPath: string) => RecentWriteMeta | undefined,
): SyncDispatcher {
  const pushSyncs = syncs
    .map((sync) => ({ sync, push: syncPushOf(sync) }))
    .filter((entry): entry is { sync: RegisteredResourceSync; push: NonNullable<ReturnType<typeof syncPushOf>> } =>
      entry.push != null,
    );

  const byHookId = new Map<string, (typeof pushSyncs)[number] & { expectedCollection: string }>();
  let stopped = false;
  let abortController: AbortController | null = null;
  let workerToken: string | null = null;

  function collectionForSync(sync: RegisteredResourceSync): string | undefined {
    return sync.resource === 'user'
      ? 'users'
      : registry.getBySingular(sync.resource)?.backendCollectionKey;
  }

  function populateHookMap(): void {
    for (const entry of pushSyncs) {
      const { sync, push } = entry;
      const collection = collectionForSync(sync);
      if (!collection) continue;
      const events: SyncEvent[] = push.on ?? ['create', 'update', 'delete'];
      for (const ev of events) {
        const hookId = `sync-${sync.id}-${ev}`.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 63);
        const mapped = { ...entry, expectedCollection: collection };
        byHookId.set(`hooks/${hookId}`, mapped);
        byHookId.set(hookId, mapped);
      }
    }
  }
  populateHookMap();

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
      const collection = collectionForSync(sync);
      if (!collection) continue;

      // `myhomestead` validates top-level hook collection IDs without `/`;
      // nested collections (e.g. `users/notes`, `users/bookmark-inboxes`) use
      // wildcard `*` and filter by `inv.collection` in `handleInvocation`.
      const hookCollection = collection.includes('/') ? '*' : collection;

      const events: SyncEvent[] = push.on ?? ['create', 'update', 'delete'];
      for (const ev of events) {
        const hookEvent =
          ev === 'create'
            ? 'after_create'
            : ev === 'update'
              ? 'after_update'
              : 'after_delete';
        const hookId = `sync-${sync.id}-${ev}`.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 63);
        const mapped = { ...entry, expectedCollection: collection };
        byHookId.set(`hooks/${hookId}`, mapped);
        byHookId.set(hookId, mapped);

        if (existingHookIds.has(hookId)) continue;
        const res = await backend.rawFetch('/v1/hooks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: hookId,
            display_name: sync.title ?? sync.id,
            collection: hookCollection,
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

  async function completeOk(inv: WorkerInvocation, token: string, output: unknown): Promise<void> {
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
  }

  async function handleInvocation(inv: WorkerInvocation, token: string): Promise<void> {
    const entry = inv.hook ? byHookId.get(inv.hook) : undefined;
    if (!entry) {
      await completeOk(inv, token, { skipped: true });
      return;
    }

    if (
      entry.expectedCollection !== '*' &&
      inv.collection &&
      inv.collection !== entry.expectedCollection
    ) {
      await completeOk(inv, token, { skipped: 'collection-mismatch' });
      return;
    }

    const { sync, push } = entry;
    const event: SyncEvent =
      inv.kind === 'after_create'
        ? 'create'
        : inv.kind === 'after_update'
          ? 'update'
          : 'delete';

    const publicPath = inv.path ? mapBackendPathToPublic(inv.path) : '';
    const writeMeta = publicPath ? lookupWriteMeta?.(publicPath) : undefined;
    const origin = writeMeta?.origin ?? null;

    // Echo suppression: a sync never fires on its own writes.
    if (origin === syncWriteOrigin(sync.id)) {
      await completeOk(inv, token, { skipped: 'self-echo' });
      return;
    }

    const reg = registry.getBySingular(sync.resource);
    const transformedRecord =
      event === 'delete'
        ? null
        : inv.record
          ? reg
            ? transformReadRecord(reg, inv.record)
            : inv.record
          : null;
    const transformedBefore = inv.before
      ? reg
        ? transformReadRecord(reg, inv.before)
        : inv.before
      : null;

    const rawActor = writeMeta?.actor ?? inv.actor?.path ?? inv.actor?.principal ?? null;
    const actor =
      typeof rawActor === 'string' && rawActor
        ? rawActor.includes('/')
          ? rawActor.slice(rawActor.lastIndexOf('/') + 1)
          : rawActor
        : null;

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
            recordId: inv.record_id ?? String(transformedRecord?.id ?? ''),
            record: transformedRecord,
            previous: transformedBefore,
            actor,
            origin,
            delivery: inv.attempt ?? 1,
            token: admin.token,
            writeOrigin: syncWriteOrigin(sync.id),
            firedAt: nowRFC3339(),
            log,
          });
          return output;
        },
        timeoutLabel: `sync "${sync.id}"`,
      });

      await completeOk(inv, token, output);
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
    async ensureHooks() {
      return ensureWorkerAndHooks();
    },
    async start(existingToken?: string) {
      if (pushSyncs.length === 0) return;
      try {
        const tok = existingToken || (await ensureWorkerAndHooks());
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
