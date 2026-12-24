/**
 * The Baby widget in one line, for the agentic home's strip.
 * Silent when neither feeding nor pumping has any entries; surfaces today's
 * totals and marks urgent if it's been 3+ hours since the last feed or pump.
 */

import type { WidgetSummary } from '@rambleraptor/homestead-core/apps/types';
import { useActiveFeedTimer } from './useActiveFeedTimer';
import { useFeedingSessions, usePumpingSessions } from './useBabySessions';
import {
  feedingToEntry,
  formatDayTotal,
  formatElapsedSince,
  groupEntriesByDay,
  latestEntry,
  localDateKey,
  pumpingToEntry,
} from '../utils/schedule';

const URGENT_AFTER_MINUTES = 180;

export default function useBabySummary(): WidgetSummary | null | undefined {
  const feeding = useFeedingSessions();
  const pumping = usePumpingSessions();
  const { timer, isRunning, elapsedMs } = useActiveFeedTimer();

  if (feeding.isLoading || pumping.isLoading) return undefined;

  if (timer && isRunning) {
    const mins = Math.floor(elapsedMs / 60_000);
    return {
      headline: mins < 1 ? 'Feed in progress' : `Feed in progress (${mins}m)`,
      urgent: true,
    };
  }

  const feedEntries = (feeding.data ?? []).map(feedingToEntry);
  const pumpEntries = (pumping.data ?? []).map(pumpingToEntry);
  if (feedEntries.length === 0 && pumpEntries.length === 0) return null;

  const todayKey = localDateKey(new Date());
  const todayFeed = groupEntriesByDay(feedEntries).find((d) => d.dateKey === todayKey);
  const todayPump = groupEntriesByDay(pumpEntries).find((d) => d.dateKey === todayKey);

  const parts: string[] = [];
  if (feedEntries.length > 0) {
    parts.push(`Fed ${formatDayTotal(todayFeed ?? null)} (${todayFeed?.entries.length ?? 0})`);
  }
  if (pumpEntries.length > 0) {
    parts.push(`Pumped ${formatDayTotal(todayPump ?? null)} (${todayPump?.entries.length ?? 0})`);
  }

  const lastFeed = latestEntry(feedEntries);
  const lastPump = latestEntry(pumpEntries);
  const feedElapsed = lastFeed ? formatElapsedSince(lastFeed.at) : null;
  const pumpElapsed = lastPump ? formatElapsedSince(lastPump.at) : null;

  const urgent =
    (feedElapsed !== null && feedElapsed.minutes >= URGENT_AFTER_MINUTES) ||
    (pumpElapsed !== null && pumpElapsed.minutes >= URGENT_AFTER_MINUTES);

  return {
    headline: parts.join(' · '),
    urgent,
  };
}
