/**
 * Boot-time data-migration runner backed by `myhomestead`'s
 * `homestead-migrations` collection (zero local SQLite ledger needed).
 */

import type { RegisteredMigration } from '@rambleraptor/homestead-core/apps/registry';
import type { MigrationContext } from '@rambleraptor/homestead-core/apps/migrations';
import { MIGRATIONS_COLLECTION } from './adapter/registry';
import type { MyHomesteadBackend } from './backend/process';
import { ensureAepId, nowRFC3339 } from './security/time';

type LedgerStatus = 'running' | 'succeeded' | 'failed';

interface LedgerRecord {
  id: string;
  status?: LedgerStatus;
}

export interface RunMigrationsOptions {
  token: string;
  migrations: RegisteredMigration[];
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

export interface RunMigrationsResult {
  ran: string[];
  skipped: string[];
  failed: string[];
}

async function loadLedger(backend: MyHomesteadBackend): Promise<Map<string, LedgerRecord>> {
  const map = new Map<string, LedgerRecord>();
  try {
    const res = await backend.json<{ results?: LedgerRecord[] }>(
      `/v1/${MIGRATIONS_COLLECTION}?max_page_size=200`,
    );
    for (const row of res.results ?? []) {
      map.set(row.id, row);
    }
  } catch {
    // Collection not yet populated.
  }
  return map;
}

async function upsertLedger(
  backend: MyHomesteadBackend,
  id: string,
  fields: Record<string, unknown>,
): Promise<void> {
  const safeId = ensureAepId(id);
  const res = await backend.rawFetch(
    `/v1/${MIGRATIONS_COLLECTION}/${encodeURIComponent(safeId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/merge-patch+json' },
      body: JSON.stringify(fields),
    },
  );
  if (res.status === 404) {
    await backend.json(`/v1/${MIGRATIONS_COLLECTION}?id=${encodeURIComponent(safeId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fields),
    });
  }
}

export async function runMigrations(
  backend: MyHomesteadBackend,
  { token, migrations, logger = console }: RunMigrationsOptions,
): Promise<RunMigrationsResult> {
  const ledger = await loadLedger(backend);
  const result: RunMigrationsResult = { ran: [], skipped: [], failed: [] };

  for (const migration of migrations) {
    const safeId = ensureAepId(migration.id);
    if (ledger.get(safeId)?.status === 'succeeded') {
      result.skipped.push(migration.id);
      continue;
    }

    const title = migration.title ?? migration.id;
    const logs: string[] = [];
    const ctx: MigrationContext = {
      id: migration.id,
      appId: migration.appId,
      token,
      log: async (message: string) => {
        logs.push(message);
        logger.info(`[migration:${migration.id}] ${message}`);
      },
    };

    await upsertLedger(backend, safeId, {
      app_id: migration.appId,
      title,
      destructive: Boolean(migration.destructive || (migration.drops?.length ?? 0) > 0),
      status: 'running',
      applied_at: nowRFC3339(),
      result: '',
      error: '',
      logs: '[]',
    });

    logger.info(`[migrations] running "${migration.id}" (${title})`);
    try {
      const mod = await migration.load();
      const value = await mod.default(ctx);
      const summary = (value ?? {}) as Record<string, unknown>;
      await upsertLedger(backend, safeId, {
        status: 'succeeded',
        applied_at: nowRFC3339(),
        result: JSON.stringify(summary),
        error: '',
        logs: JSON.stringify(logs),
      });
      result.ran.push(migration.id);
      logger.info(`[migrations] "${migration.id}" succeeded: ${JSON.stringify(summary)}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await upsertLedger(backend, safeId, {
        status: 'failed',
        applied_at: nowRFC3339(),
        error: message,
        logs: JSON.stringify(logs),
      });
      result.failed.push(migration.id);
      logger.error(`[migrations] "${migration.id}" failed: ${message}`);
    }
  }

  if (result.ran.length || result.failed.length) {
    logger.info(
      `[migrations] pass complete: ${result.ran.length} applied, ${result.failed.length} failed, ${result.skipped.length} already applied`,
    );
  }
  return result;
}
