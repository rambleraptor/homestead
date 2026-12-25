/**
 * Cross-collection `reference.onDelete` enforcement (`restrict`, `set-null`,
 * `cascade`) over `myhomestead/homestead`.
 *
 * - `enforceOnDeleteRestrict` runs synchronously before a `DELETE` so a
 *   referenced record fails fast with `409`.
 * - `applyOnDeleteCleanup` runs idempotently both inline on gateway `DELETE`
 *   (for immediate read-after-write consistency) and inside the
 *   `homestead-layer` Pull Worker's durable `after_delete` hook (for direct
 *   `myhomestead` MCP/CLI deletes and crash recovery).
 */

import type { MyHomesteadBackend } from '../backend/process';
import { AdapterValidationError } from './fields';
import type { AdapterRegistry, RegisteredResource } from './registry';

/** Convert a nested collection key (e.g. `users/notes`) to a wildcard list path (`users/-/notes`). */
export function toWildcardCollectionPath(collectionKey: string): string {
  const parts = collectionKey.split('/');
  if (parts.length <= 1) return collectionKey;
  const segs: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    segs.push(parts[i]!);
    if (i < parts.length - 1) segs.push('-');
  }
  return segs.join('/');
}

async function listMatchingReferrers(
  backend: MyHomesteadBackend,
  fromCollectionKey: string,
  field: string,
  isArray: boolean,
  targetId: string,
  targetPath: string,
): Promise<Array<Record<string, unknown>>> {
  const wildcard = toWildcardCollectionPath(fromCollectionKey);
  const matching: Array<Record<string, unknown>> = [];
  let pageToken = '';
  for (let page = 0; page < 20; page++) {
    const qs = pageToken
      ? `max_page_size=200&page_token=${encodeURIComponent(pageToken)}`
      : 'max_page_size=200';
    const res = await backend.rawFetch(`/v1/${wildcard}?${qs}`);
    if (!res.ok) break;
    const data = (await res.json()) as {
      results?: Array<Record<string, unknown>>;
      next_page_token?: string;
    };
    for (const row of data.results ?? []) {
      if (row.delete_time) continue;
      const val = row[field];
      const hit =
        isArray && Array.isArray(val)
          ? val.some((x) => x === targetId || x === targetPath)
          : val === targetId || val === targetPath;
      if (hit) matching.push(row);
    }
    if (!data.next_page_token) break;
    pageToken = data.next_page_token;
  }
  return matching;
}

/** Reject a delete with 409 if any inbound `onDelete: 'restrict'` reference points at the record. */
export async function enforceOnDeleteRestrict(
  backend: MyHomesteadBackend,
  registry: AdapterRegistry,
  targetReg: RegisteredResource,
  targetId: string,
  targetPath: string,
): Promise<void> {
  const inbound = registry.inboundReferencesTo(targetReg.def.singular);
  for (const ref of inbound) {
    if (ref.onDelete !== 'restrict') continue;
    const fromReg = registry.getBySingular(ref.fromSingular);
    if (!fromReg) continue;
    const matching = await listMatchingReferrers(
      backend,
      fromReg.backendCollectionKey,
      ref.field,
      ref.isArray,
      targetId,
      targetPath,
    );
    if (matching.length > 0) {
      throw new AdapterValidationError(
        409,
        `cannot delete ${targetReg.def.singular} "${targetId}": referenced by ${fromReg.def.plural}.${ref.field}`,
      );
    }
  }
}

/**
 * Apply all inbound `onDelete: 'set-null'` and `'cascade'` rules for a deleted
 * record. Idempotent: safe to run both inline and/or from durable `after_delete`
 * Pull Worker retries.
 */
export async function applyOnDeleteCleanup(
  backend: MyHomesteadBackend,
  registry: AdapterRegistry,
  targetReg: RegisteredResource,
  targetId: string,
  targetPath: string,
): Promise<{ nulled: number; cascaded: number }> {
  let nulled = 0;
  let cascaded = 0;
  const inbound = registry.inboundReferencesTo(targetReg.def.singular);
  for (const ref of inbound) {
    if (ref.onDelete !== 'set-null' && ref.onDelete !== 'cascade') continue;
    const fromReg = registry.getBySingular(ref.fromSingular);
    if (!fromReg) continue;
    const matching = await listMatchingReferrers(
      backend,
      fromReg.backendCollectionKey,
      ref.field,
      ref.isArray,
      targetId,
      targetPath,
    );
    if (matching.length === 0) continue;

    if (ref.onDelete === 'set-null') {
      for (const row of matching) {
        const patch = ref.isArray
          ? {
              [ref.field]: (row[ref.field] as unknown[]).filter(
                (x) => x !== targetId && x !== targetPath,
              ),
            }
          : { [ref.field]: null };
        const res = await backend.rawFetch(`/v1/${String(row.path)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/merge-patch+json' },
          body: JSON.stringify(patch),
        });
        if (res.ok) nulled += 1;
      }
    } else if (ref.onDelete === 'cascade') {
      for (const row of matching) {
        const res = await backend.rawFetch(`/v1/${String(row.path)}?force=true`, {
          method: 'DELETE',
        });
        if (res.ok) cascaded += 1;
      }
    }
  }
  return { nulled, cascaded };
}
