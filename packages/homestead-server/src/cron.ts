/**
 * Cron scheduler — runs periodic hooks apps declare via `AppConfig.crons`.
 *
 * Uses `myhomestead`'s service admin token (no local SQLite DB dependency) and
 * logs every run inside an AEP-151 operation via `OperationStore`.
 */

import type { RegisteredCronHook } from '@rambleraptor/homestead-core/apps/registry';
import {
  makeOperationLogger,
  type Operation,
  type OperationLogger,
  type OperationStore,
} from '@rambleraptor/homestead-core/resources/operations';
import { runOperationJob } from '@rambleraptor/homestead-core/resources/operation-runner';
import type { MyHomesteadBackend } from './backend/process';
import { mintAdminToken } from './bootstrap';
import { createLogger } from './log';
import { nowRFC3339 } from './security/time';

const cronLog = createLogger('cron');

export interface CronScheduler {
  stop: () => void;
}

export function nextDailyFire(from: Date, hour: number): Date {
  const target = new Date(
    from.getFullYear(),
    from.getMonth(),
    from.getDate(),
    hour,
    0,
    0,
    0,
  );
  if (target.getTime() <= from.getTime()) {
    target.setDate(target.getDate() + 1);
  }
  return target;
}

export function cronOperationMethod(id: string): string {
  return `cron:${id}`;
}

export function cronWriteOrigin(id: string): string {
  return `cron:${id}`;
}

export async function runCronHook(
  backend: MyHomesteadBackend,
  hook: RegisteredCronHook,
  operations: OperationStore,
): Promise<void> {
  const admin = mintAdminToken(backend);
  const firedAt = nowRFC3339();
  let operation: Operation | undefined;
  try {
    operation = await operations.create({
      token: admin.token,
      method: cronOperationMethod(hook.id),
      title: hook.title ?? hook.id,
      createdBy: admin.userId,
      status: 'pending',
    });
  } catch (error) {
    cronLog.error('could not open an operation; running without one', {
      hook: hook.id,
      err: error,
    });
  }

  const logger: OperationLogger | undefined = operation
    ? makeOperationLogger(operations, { token: admin.token, id: operation.id })
    : undefined;
  const log = logger ? (m: string) => logger.log(m) : async () => {};

  try {
    await runOperationJob({
      store: operations,
      token: admin.token,
      operationId: operation?.id,
      log,
      work: async () => {
        const mod = await hook.load();
        return mod.default({
          id: hook.id,
          appId: hook.appId,
          token: admin.token,
          writeOrigin: cronWriteOrigin(hook.id),
          firedAt,
          log,
        });
      },
      timeoutLabel: `cron "${hook.id}"`,
      onError: (error) => cronLog.error('failed', { hook: hook.id, err: error }),
    });
  } finally {
    admin.revoke();
  }
}

export function startCronScheduler(
  backend: MyHomesteadBackend,
  hooks: RegisteredCronHook[],
  operations: OperationStore,
): CronScheduler {
  const intervalTimers: ReturnType<typeof setInterval>[] = [];
  const dailyTimers = new Set<ReturnType<typeof setTimeout>>();
  const running = new Set<string>();
  let stopped = false;

  const tick = async (hook: RegisteredCronHook): Promise<void> => {
    if (running.has(hook.id)) {
      cronLog.warn('still running; skipping this tick', { hook: hook.id });
      return;
    }
    running.add(hook.id);
    try {
      await runCronHook(backend, hook, operations);
    } finally {
      running.delete(hook.id);
    }
  };

  const scheduleDaily = (hook: RegisteredCronHook): void => {
    if (stopped) return;
    const now = new Date();
    const delay = Math.max(0, nextDailyFire(now, hook.dailyAtHour!).getTime() - now.getTime());
    const timer = setTimeout(() => {
      dailyTimers.delete(timer);
      void tick(hook).finally(() => scheduleDaily(hook));
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
    dailyTimers.add(timer);
  };

  for (const hook of hooks) {
    if (hook.runOnStart) void tick(hook);
    if (hook.dailyAtHour !== undefined) {
      scheduleDaily(hook);
    } else {
      const timer = setInterval(() => void tick(hook), hook.intervalSeconds! * 1000);
      if (typeof timer.unref === 'function') timer.unref();
      intervalTimers.push(timer);
    }
  }

  if (hooks.length > 0) {
    cronLog.info(`scheduled ${hooks.length} hook(s)`, {
      hooks: hooks.map((h) => h.id).join(', '),
    });
  }

  return {
    stop: () => {
      stopped = true;
      for (const timer of intervalTimers) clearInterval(timer);
      intervalTimers.length = 0;
      for (const timer of dailyTimers) clearTimeout(timer);
      dailyTimers.clear();
    },
  };
}
