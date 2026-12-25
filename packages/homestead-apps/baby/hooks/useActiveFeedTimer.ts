/**
 * Shared household feed stopwatch hook backed by the `baby-timer` resource.
 *
 * Survives locking the phone, refreshing the page, switching between the
 * dashboard widget and `/baby`, and syncs live across household members' devices.
 */

import { useSharedBabyTimer, type ActiveBabyTimer } from './useSharedBabyTimer';

export type ActiveFeedTimer = ActiveBabyTimer;

/** Format an elapsed millisecond duration as `MM:SS` (or `H:MM:SS` once >= 1 hour). */
export function formatStopwatch(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad2 = (n: number) => String(n).padStart(2, '0');
  return hours > 0
    ? `${hours}:${pad2(minutes)}:${pad2(seconds)}`
    : `${minutes}:${pad2(seconds)}`;
}

/** Compute whole duration minutes (>= 1), or `undefined` if under 30 seconds. */
export function durationMinutesFromBounds(startedAt: number, endedAt: number): number | undefined {
  const diffMs = Math.max(0, endedAt - startedAt);
  const mins = Math.round(diffMs / 60_000);
  return mins >= 1 ? mins : undefined;
}

export function useActiveFeedTimer() {
  return useSharedBabyTimer('feeding');
}
