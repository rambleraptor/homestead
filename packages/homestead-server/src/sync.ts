/**
 * Unified `homestead-layer` Pull Worker built on `myhomestead/homestead`'s
 * native Lifecycle Hooks (`after_create` / `after_update` / `after_delete`)
 * and Pull Workers (`POST /v1/workers/{id}:poll`).
 *
 * Handles every background side-effect durably via `myhomestead`'s
 * transactional SQLite `invocations` outbox (with leases, exponential backoff
 * retries, and dead-letter replay) so writes from the SPA, CLI, and MCP all
 * behave identically:
 *  1. App-declared push syncs (`AppConfig.syncs` / `homestead.config.ts`)
 *  2. Inbound pull-sync connection triggers (`SyncPull.connections`)
 *  3. AI file-field text extraction (`<field>_text`) + `content_hash` stamping
 *  4. Cross-collection `reference.onDelete` (`set-null` / `cascade`) cleanup
 *  5. Declarative `access-grants` → native `/v1/grants` reconciliation
 */

import type { RegisteredResourceSync } from '@rambleraptor/homestead-core/apps/registry';
import { syncPushOf, type SyncEvent } from '@rambleraptor/homestead-core/apps/sync';
import {
  aiFileFields,
  companionTextField,
  resolveEmbedOptions,
} from '@rambleraptor/homestead-core/resources/ai-fields';
import {
  makeOperationLogger,
  type Operation,
  type OperationLogger,
  type OperationStore,
} from '@rambleraptor/homestead-core/resources/operations';
import { runOperationJob } from '@rambleraptor/homestead-core/resources/operation-runner';
import { serverClient } from '@rambleraptor/homestead-core/server/client';
import { sha256Hex } from '@rambleraptor/homestead-core/server/hash';
import { indexFile } from '@rambleraptor/homestead-core/server/vectors/index-file';
import { transformReadRecord } from './adapter/fields';
import { applyOnDeleteCleanup } from './adapter/on-delete';
import {
  mapBackendPathToPublic,
  type AdapterRegistry,
  type RegisteredResource,
} from './adapter/registry';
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

export interface WorkerInvocation {
  invocation_id: string;
  lease_token: string;
  kind: 'after_create' | 'after_update' | 'after_delete';
  hook?: string;
  collection?: string;
  path?: string;
  record_id?: string;
  record?: Record<string, unknown>;
  before?: Record<string, unknown>;
  changed_fields?: string[];
  attempt?: number;
  actor?: { id?: string; path?: string; principal?: string };
}

type HookRoute =
  | {
      kind: 'push-sync';
      hookId: string;
      event: SyncEvent;
      expectedCollection: string;
      sync: RegisteredResourceSync;
      push: NonNullable<ReturnType<typeof syncPushOf>>;
    }
  | {
      kind: 'pull-connection';
      hookId: string;
      event: SyncEvent;
      expectedCollection: string;
      sync: RegisteredResourceSync;
      connectionSingular: string;
    }
  | {
      kind: 'file-index';
      hookId: string;
      event: 'create' | 'update';
      expectedCollection: string;
      reg: RegisteredResource;
    }
  | {
      kind: 'on-delete';
      hookId: string;
      event: 'delete';
      expectedCollection: string;
      reg: RegisteredResource;
    }
  | {
      kind: 'grants-reconcile';
      hookId: string;
      event: SyncEvent;
      expectedCollection: string;
    };

function sanitizeHookId(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/, '');
}

function hookEventName(ev: SyncEvent): 'after_create' | 'after_update' | 'after_delete' {
  return ev === 'create' ? 'after_create' : ev === 'update' ? 'after_update' : 'after_delete';
}

function resolveInvocationPath(inv: WorkerInvocation): string {
  if (typeof inv.path === 'string' && inv.path) return inv.path;
  if (typeof inv.record?.path === 'string' && inv.record.path) return inv.record.path;
  if (typeof inv.before?.path === 'string' && inv.before.path) return inv.before.path;
  if (inv.collection && inv.record_id) return `${inv.collection}/${inv.record_id}`;
  return '';
}

/**
 * Registers the `homestead-layer` Pull Worker and all durable `after_*` hooks
 * in `myhomestead` (push syncs, pull-sync connection triggers, AI file
 * indexing, and `onDelete` cleanup), then long-polls for invocations until
 * `stop()` is called.
 */
export function createSyncWorker(
  backend: MyHomesteadBackend,
  registry: AdapterRegistry,
  syncs: RegisteredResourceSync[],
  operations: OperationStore,
  lookupWriteMeta?: (publicPath: string) => RecentWriteMeta | undefined,
  onPullConnectionChange?: (input: SyncDispatchInput) => void,
  onAccessGrantChange?: () => Promise<void>,
): SyncDispatcher {
  const routes: HookRoute[] = [];
  const byHookId = new Map<string, HookRoute>();

  const registerRoute = (route: HookRoute): void => {
    routes.push(route);
    byHookId.set(`hooks/${route.hookId}`, route);
    byHookId.set(route.hookId, route);
  };

  function collectionForSingular(singular: string): string | undefined {
    return singular === 'user'
      ? 'users'
      : registry.getBySingular(singular)?.backendCollectionKey;
  }

  // 1. Push sync routes
  for (const sync of syncs) {
    const push = syncPushOf(sync);
    if (!push) continue;
    const collection = collectionForSingular(sync.resource);
    if (!collection) continue;
    const events: SyncEvent[] = push.on ?? ['create', 'update', 'delete'];
    for (const ev of events) {
      registerRoute({
        kind: 'push-sync',
        hookId: sanitizeHookId(`sync-${sync.id}-${ev}`),
        event: ev,
        expectedCollection: collection,
        sync,
        push,
      });
    }
  }

  // 2. Pull-sync connection resource triggers (durable across SPA, CLI, and MCP writes)
  if (onPullConnectionChange) {
    for (const sync of syncs) {
      const connSingular = sync.pull?.connections;
      if (!connSingular) continue;
      const collection = collectionForSingular(connSingular);
      if (!collection) continue;
      for (const ev of ['create', 'update', 'delete'] as const) {
        registerRoute({
          kind: 'pull-connection',
          hookId: sanitizeHookId(`pull-conn-${sync.id}-${ev}`),
          event: ev,
          expectedCollection: collection,
          sync,
          connectionSingular: connSingular,
        });
      }
    }
  }

  // 3. Durable AI file-field text extraction + content_hash hooks
  for (const reg of registry.all()) {
    if (reg.def.parents?.length) continue;
    if (aiFileFields(reg.def).length === 0) continue;
    for (const ev of ['create', 'update'] as const) {
      registerRoute({
        kind: 'file-index',
        hookId: sanitizeHookId(`file-index-${reg.def.singular}-${ev}`),
        event: ev,
        expectedCollection: reg.backendCollectionKey,
        reg,
      });
    }
  }

  // 4. Durable cross-collection `onDelete` (`set-null` / `cascade`) cleanup hooks
  for (const reg of registry.all()) {
    const hasAsyncCleanup = registry
      .inboundReferencesTo(reg.def.singular)
      .some((r) => r.onDelete === 'set-null' || r.onDelete === 'cascade');
    if (!hasAsyncCleanup) continue;
    registerRoute({
      kind: 'on-delete',
      hookId: sanitizeHookId(`on-delete-${reg.def.singular}`),
      event: 'delete',
      expectedCollection: reg.backendCollectionKey,
      reg,
    });
  }

  // 5. Durable `access-grants` → native `/v1/grants` reconciliation hooks
  if (onAccessGrantChange) {
    const grantCollection = collectionForSingular('access-grant');
    if (grantCollection) {
      for (const ev of ['create', 'update', 'delete'] as const) {
        registerRoute({
          kind: 'grants-reconcile',
          hookId: sanitizeHookId(`grants-reconcile-${ev}`),
          event: ev,
          expectedCollection: grantCollection,
        });
      }
    }
  }

  let stopped = false;
  let abortController: AbortController | null = null;
  let workerToken: string | null = null;

  async function postHook(
    route: HookRoute,
    collection: string,
  ): Promise<Response> {
    const displayName =
      route.kind === 'push-sync'
        ? (route.sync.title ?? route.sync.id)
        : route.kind === 'pull-connection'
          ? `Pull trigger: ${route.sync.title ?? route.sync.id}`
          : route.kind === 'file-index'
            ? `File index: ${route.reg.def.singular}`
            : route.kind === 'grants-reconcile'
              ? `Reconcile grants (${route.event})`
              : `onDelete cleanup: ${route.reg.def.singular}`;
    return backend.rawFetch('/v1/hooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: route.hookId,
        display_name: displayName,
        collection,
        event: hookEventName(route.event),
        transport: 'pull',
        worker_id: SYNC_WORKER_ID,
        token_mode: 'none',
        max_attempts: 7,
        timeout_ms: 30_000,
      }),
    });
  }

  async function ensureWorkerAndHooks(): Promise<string | null> {
    if (routes.length === 0) return null;

    // 1. Ensure Pull Worker exists and obtain a live `hbw_` token.
    const existingRes = await backend.rawFetch(`/v1/workers/${SYNC_WORKER_ID}`);
    if (existingRes.status === 404) {
      const created = await backend.json<{ token: string }>('/v1/workers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: SYNC_WORKER_ID,
          display_name: 'Homestead App Layer',
          description: 'Runs app-declared push syncs, pull triggers, file indexing, and onDelete cleanup.',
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

    // 2. Register durable `after_*` hooks for every route.
    //    Uses exact parent-qualified nested collection keys (e.g. `users/notes`,
    //    `users/bookmark-inboxes`) natively on `myhomestead`, falling back to `*`
    //    only on older `myhomestead` builds that reject `/` in hook collections.
    const existingHooks = await backend
      .json<{ results?: Array<{ id: string }> }>('/v1/hooks')
      .catch(() => ({ results: [] }));
    const existingHookIds = new Set((existingHooks.results ?? []).map((h) => h.id));

    for (const route of routes) {
      if (existingHookIds.has(route.hookId)) continue;
      let res = await postHook(route, route.expectedCollection);
      if (res.status === 400 && route.expectedCollection.includes('/')) {
        res = await postHook(route, '*');
      }
      if (!res.ok && res.status !== 409) {
        syncLog.warn('failed to register pull-worker hook', {
          hookId: route.hookId,
          collection: route.expectedCollection,
          status: res.status,
          detail: await res.text().catch(() => ''),
        });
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

  async function failInvocation(inv: WorkerInvocation, token: string, detail: string): Promise<void> {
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
  }

  async function handleFileIndex(
    route: Extract<HookRoute, { kind: 'file-index' }>,
    inv: WorkerInvocation,
    token: string,
  ): Promise<void> {
    const { reg } = route;
    const def = reg.def;
    const rawRecord = inv.record;
    if (!rawRecord) {
      await completeOk(inv, token, { skipped: 'no-record' });
      return;
    }

    const recordId = inv.record_id ?? String(rawRecord.id ?? '');
    if (!recordId) {
      await completeOk(inv, token, { skipped: 'no-record-id' });
      return;
    }

    const changedSet = Array.isArray(inv.changed_fields) ? new Set(inv.changed_fields) : null;
    const aiFields = aiFileFields(def);
    const toIndex = aiFields.filter(([fieldName]) => {
      const curVal = rawRecord[fieldName];
      if (!curVal) return false;
      if (route.event === 'create') {
        // Skip if companion text was already supplied on create.
        const textField = companionTextField(fieldName);
        if (typeof rawRecord[textField] === 'string' && rawRecord[textField]) {
          return false;
        }
        return true;
      }
      // On update, only re-index when the file field itself changed.
      if (changedSet) return changedSet.has(fieldName);
      return JSON.stringify(curVal) !== JSON.stringify(inv.before?.[fieldName]);
    });

    if (toIndex.length === 0) {
      await completeOk(inv, token, { skipped: 'no-file-change' });
      return;
    }

    const admin = mintAdminToken(backend);
    try {
      const results: Array<{ field: string; chars: number }> = [];
      for (const [fieldName, field] of toIndex) {
        const indexResult = await indexFile({
          resource: def.singular,
          plural: def.plural,
          record: recordId,
          field: fieldName,
          embed: resolveEmbedOptions(field),
          token: admin.token,
        });
        results.push(indexResult);
      }

      // Stamp SHA-256 `content_hash` for duplicate detection when declared and missing.
      if (def.fields.content_hash && toIndex.length === 1) {
        const existingHash =
          typeof rawRecord.content_hash === 'string' ? rawRecord.content_hash : '';
        if (!existingHash) {
          try {
            const ref = serverClient(admin.token).collection(def.plural).record(recordId);
            const blob = await ref.download(toIndex[0]![0]);
            const hash = sha256Hex(new Uint8Array(await blob.arrayBuffer()));
            await ref.update({ content_hash: hash });
          } catch (err) {
            syncLog.warn('content-hash stamp failed', {
              resource: `${def.singular}/${recordId}`,
              err,
            });
          }
        }
      }

      await completeOk(inv, token, { indexed: results });
    } finally {
      admin.revoke();
    }
  }

  async function handleInvocation(inv: WorkerInvocation, token: string): Promise<void> {
    const route = inv.hook ? byHookId.get(inv.hook) : undefined;
    if (!route) {
      await completeOk(inv, token, { skipped: true });
      return;
    }

    if (
      route.expectedCollection !== '*' &&
      inv.collection &&
      inv.collection !== route.expectedCollection
    ) {
      await completeOk(inv, token, { skipped: 'collection-mismatch' });
      return;
    }

    const rawPath = resolveInvocationPath(inv);
    const publicPath = rawPath ? mapBackendPathToPublic(rawPath) : '';
    const writeMeta = publicPath ? lookupWriteMeta?.(publicPath) : undefined;
    const origin = writeMeta?.origin ?? undefined;

    if (route.kind === 'pull-connection') {
      const reg = registry.getBySingular(route.connectionSingular);
      const record =
        route.event === 'delete'
          ? null
          : inv.record
            ? reg
              ? transformReadRecord(reg, inv.record)
              : inv.record
            : null;
      const recordId = inv.record_id ?? String(record?.id ?? publicPath.split('/').pop() ?? '');
      onPullConnectionChange?.({
        event: route.event,
        resource: route.connectionSingular,
        recordId,
        record,
        origin,
      });
      await completeOk(inv, token, { dispatched: true });
      return;
    }

    if (route.kind === 'file-index') {
      try {
        await handleFileIndex(route, inv, token);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        syncLog.error('file-index hook failed', { hook: route.hookId, err });
        await failInvocation(inv, token, detail);
      }
      return;
    }

    if (route.kind === 'grants-reconcile') {
      try {
        await onAccessGrantChange?.();
        await completeOk(inv, token, { reconciled: true });
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        syncLog.error('grants-reconcile hook failed', { hook: route.hookId, err });
        await failInvocation(inv, token, detail);
      }
      return;
    }

    if (route.kind === 'on-delete') {
      try {
        const recordId = inv.record_id ?? publicPath.split('/').pop() ?? '';
        const result = recordId
          ? await applyOnDeleteCleanup(backend, registry, route.reg, recordId, publicPath)
          : { nulled: 0, cascaded: 0 };
        await completeOk(inv, token, result);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        syncLog.error('onDelete cleanup hook failed', { hook: route.hookId, err });
        await failInvocation(inv, token, detail);
      }
      return;
    }

    // Push sync route
    const { sync, push } = route;
    const event: SyncEvent =
      inv.kind === 'after_create'
        ? 'create'
        : inv.kind === 'after_update'
          ? 'update'
          : 'delete';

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
          ? rawActor
          : `users/${rawActor}`
        : null;

    if (
      push.when &&
      !push.when({
        event,
        record: transformedRecord,
        previous: transformedBefore,
        actor,
        origin: origin ?? null,
      })
    ) {
      await completeOk(inv, token, { skipped: 'when-false' });
      return;
    }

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
            origin: origin ?? null,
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
      await failInvocation(inv, token, detail);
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
      if (routes.length === 0) return;
      try {
        const tok = existingToken || (await ensureWorkerAndHooks());
        if (tok && !stopped) {
          void pollLoop(tok);
          syncLog.info('myhomestead pull worker started', {
            hooks: routes.length,
          });
        }
      } catch (err) {
        syncLog.error('failed to start pull worker', { err });
      }
    },
    stop() {
      stopped = true;
      abortController?.abort();
    },
  };
}
