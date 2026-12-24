/**
 * AsyncLocalStorage request context for trusted in-process server writes
 * (`system: true` fields and `ownedBy(userId)` for pull syncs).
 *
 * Replaces `engine/request-context.ts` — there is no HTTP header that can set
 * these flags; only in-process server code running inside `runAsSystemWrite`
 * or `runAsOwner` elevates a write.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

interface WriteContext {
  systemWrite?: boolean;
  ownerId?: string;
}

const storage = new AsyncLocalStorage<WriteContext>();

export function isSystemWrite(): boolean {
  return storage.getStore()?.systemWrite === true;
}

export function runAsSystemWrite<T>(fn: () => T): T {
  const prev = storage.getStore();
  return storage.run({ ...prev, systemWrite: true }, fn);
}

export function overrideOwnerId(): string | undefined {
  return storage.getStore()?.ownerId;
}

export function runAsOwner<T>(userId: string, fn: () => T): T {
  const prev = storage.getStore();
  return storage.run({ ...prev, ownerId: userId }, fn);
}
