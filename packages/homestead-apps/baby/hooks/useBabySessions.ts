import { useResourceItem, useResourceList } from '@rambleraptor/homestead-core/api/resourceHooks';
import {
  BABY_TIMERS,
  FEEDING_SESSIONS,
  PUMPING_SESSIONS,
  TUMMY_TIME_SESSIONS,
  VITAMIN_D_DOSES,
} from '../resources';
import type {
  BabyTimer,
  FeedingSession,
  PumpingSession,
  TummyTimeSession,
  VitaminDDose,
} from '../types';

/** Active household stopwatches (feeding and tummy time), newest first. */
export function useBabyTimers() {
  return useResourceList<BabyTimer>('baby', 'baby-timer', BABY_TIMERS, {
    orderBy: '-create_time',
    sort: (a, b) => new Date(b.create_time).getTime() - new Date(a.create_time).getTime(),
  });
}

/** All household pumping sessions, newest first by parsed timestamp. */
export function usePumpingSessions() {
  return useResourceList<PumpingSession>('baby', 'pumping-session', PUMPING_SESSIONS, {
    orderBy: '-pumped_at',
    sort: (a, b) => new Date(b.pumped_at).getTime() - new Date(a.pumped_at).getTime(),
  });
}

/** One pumping session by id. */
export function usePumpingSession(id: string | null) {
  return useResourceItem<PumpingSession>('baby', 'pumping-session', PUMPING_SESSIONS, id);
}

/** All household feeding sessions, newest first by parsed timestamp. */
export function useFeedingSessions() {
  return useResourceList<FeedingSession>('baby', 'feeding-session', FEEDING_SESSIONS, {
    orderBy: '-fed_at',
    sort: (a, b) => new Date(b.fed_at).getTime() - new Date(a.fed_at).getTime(),
  });
}

/** One feeding session by id. */
export function useFeedingSession(id: string | null) {
  return useResourceItem<FeedingSession>('baby', 'feeding-session', FEEDING_SESSIONS, id);
}

/** All household tummy time sessions, newest first by parsed start timestamp. */
export function useTummyTimeSessions() {
  return useResourceList<TummyTimeSession>('baby', 'tummy-time-session', TUMMY_TIME_SESSIONS, {
    orderBy: '-started_at',
    sort: (a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime(),
  });
}

/** One tummy time session by id. */
export function useTummyTimeSession(id: string | null) {
  return useResourceItem<TummyTimeSession>('baby', 'tummy-time-session', TUMMY_TIME_SESSIONS, id);
}

/** All household daily vitamin D doses, newest date first. */
export function useVitaminDDoses() {
  return useResourceList<VitaminDDose>('baby', 'vitamin-d-dose', VITAMIN_D_DOSES, {
    orderBy: '-date',
    sort: (a, b) => b.date.localeCompare(a.date),
  });
}

/** One vitamin D dose by id. */
export function useVitaminDDose(id: string | null) {
  return useResourceItem<VitaminDDose>('baby', 'vitamin-d-dose', VITAMIN_D_DOSES, id);
}
