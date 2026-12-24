/**
 * Shared household tummy time stopwatch hook backed by the `baby-timer` resource.
 *
 * Syncs live across all household devices and survives phone locks or reloads.
 */

import { useSharedBabyTimer, type ActiveBabyTimer } from './useSharedBabyTimer';

export type ActiveTummyTimer = ActiveBabyTimer;

export function useActiveTummyTimer() {
  const { timer, isRunning, elapsedMs, start, setStartTime, clear } =
    useSharedBabyTimer('tummy-time');

  return {
    timer,
    isRunning,
    elapsedMs,
    start,
    setStartTime,
    clear,
  };
}
