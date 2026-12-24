/**
 * Shared household stopwatch hook backed by the `baby-timer` AEP resource.
 *
 * Writes go through Homestead's optimistic mutation + offline outbox pipeline,
 * so starting, stopping, nudging, or clearing a timer updates the UI instantly
 * on the active device and pushes in real time to every other household device
 * via the change feed (`resourceEvents.ts`).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@rambleraptor/homestead-core/api/queryClient';
import type { BabyTimer, BabyTimerKind } from '../types';
import {
  useCreateBabyTimer,
  useDeleteBabyTimer,
  useUpdateBabyTimer,
} from './useBabyMutations';
import { useBabyTimers } from './useBabySessions';

export interface ActiveBabyTimer {
  /** Backing `baby-timer` record id. */
  id: string;
  /** Epoch milliseconds when the timer started. */
  startedAt: number;
  /** Epoch milliseconds when stopped, or `null` while still running. */
  stoppedAt: number | null;
}

const TIMERS_LIST_KEY = queryKeys.app('baby').resource('baby-timer').list();

function parseTimerRecord(record: BabyTimer): ActiveBabyTimer | null {
  const startedAt = Date.parse(record.started_at);
  if (!Number.isFinite(startedAt)) return null;
  const rawStopped = record.stopped_at ? Date.parse(record.stopped_at) : NaN;
  const stoppedAt = Number.isFinite(rawStopped) ? rawStopped : null;
  return { id: record.id, startedAt, stoppedAt };
}

export function useSharedBabyTimer(kind: BabyTimerKind) {
  const queryClient = useQueryClient();
  const { data: timers } = useBabyTimers();
  const createTimer = useCreateBabyTimer();
  const updateTimer = useUpdateBabyTimer();
  const deleteTimer = useDeleteBabyTimer();

  const [nowMs, setNowMs] = useState(() => Date.now());

  const timer = useMemo<ActiveBabyTimer | null>(() => {
    const match = (timers ?? []).find((t) => t.kind === kind);
    return match ? parseTimerRecord(match) : null;
  }, [timers, kind]);

  const isRunning = timer !== null && timer.stoppedAt === null;

  useEffect(() => {
    if (!isRunning) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isRunning]);

  const getMatching = useCallback((): BabyTimer[] => {
    const cached = queryClient.getQueryData<BabyTimer[]>(TIMERS_LIST_KEY) ?? [];
    return cached.filter((t) => t.kind === kind);
  }, [queryClient, kind]);

  const start = useCallback(
    (startedAt: number = Date.now()) => {
      const startedIso = new Date(startedAt).toISOString();
      setNowMs(Date.now());
      const existing = getMatching();
      if (existing.length > 0) {
        updateTimer.mutate({
          id: existing[0].id,
          data: { started_at: startedIso, stopped_at: null },
        });
        for (const extra of existing.slice(1)) {
          deleteTimer.mutate(extra.id);
        }
      } else {
        createTimer.mutate({ kind, started_at: startedIso });
      }
    },
    [createTimer, deleteTimer, getMatching, kind, updateTimer],
  );

  const stop = useCallback(() => {
    const [current] = getMatching();
    if (!current || current.stopped_at) return;
    const stoppedMs = Date.now();
    setNowMs(stoppedMs);
    updateTimer.mutate({
      id: current.id,
      data: { stopped_at: new Date(stoppedMs).toISOString() },
    });
  }, [getMatching, updateTimer]);

  const resume = useCallback(() => {
    const [current] = getMatching();
    if (!current) return;
    setNowMs(Date.now());
    updateTimer.mutate({
      id: current.id,
      data: { stopped_at: null },
    });
  }, [getMatching, updateTimer]);

  const setStartTime = useCallback(
    (startedAt: number) => {
      const [current] = getMatching();
      if (!current) return;
      updateTimer.mutate({
        id: current.id,
        data: { started_at: new Date(startedAt).toISOString() },
      });
    },
    [getMatching, updateTimer],
  );

  const clear = useCallback(() => {
    for (const row of getMatching()) {
      deleteTimer.mutate(row.id);
    }
  }, [deleteTimer, getMatching]);

  const elapsedMs = timer ? Math.max(0, (timer.stoppedAt ?? nowMs) - timer.startedAt) : 0;

  return {
    timer,
    isRunning,
    isStopped: timer !== null && timer.stoppedAt !== null,
    elapsedMs,
    start,
    stop,
    resume,
    setStartTime,
    clear,
  };
}
