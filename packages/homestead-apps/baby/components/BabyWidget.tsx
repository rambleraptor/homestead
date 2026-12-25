/**
 * Dashboard widget for one-tap feeding & pumping logging and at-a-glance
 * daily totals. Registered via `babyApp.web.widgets`.
 */

import { useEffect, useMemo, useState } from 'react';
import { Baby, Droplets, Milk } from 'lucide-react';
import { QueryError } from '@rambleraptor/homestead-core/shared/components/QueryError';
import { SkeletonList } from '@rambleraptor/homestead-core/shared/components/Skeleton';
import { WidgetCard } from '@rambleraptor/homestead-core/shared/components/WidgetCard';
import { cn } from '@rambleraptor/homestead-core/shared/lib/utils';
import { useFeedingSessions, usePumpingSessions } from '../hooks/useBabySessions';
import type { BabyLogKind } from '../types';
import {
  feedingToEntry,
  formatCompactTime,
  formatDayTotal,
  formatElapsedSince,
  formatVolume,
  groupEntriesByDay,
  latestEntry,
  localDateKey,
  pumpingToEntry,
} from '../utils/schedule';
import { QuickLogBar } from './QuickLogBar';

export function BabyWidget() {
  const feedingQuery = useFeedingSessions();
  const pumpingQuery = usePumpingSessions();
  const [mode, setMode] = useState<BabyLogKind>('feeding');
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const todayKey = localDateKey(now);

  const feedEntries = useMemo(
    () => (feedingQuery.data ?? []).map(feedingToEntry),
    [feedingQuery.data],
  );
  const pumpEntries = useMemo(
    () => (pumpingQuery.data ?? []).map(pumpingToEntry),
    [pumpingQuery.data],
  );

  const todayFeed = useMemo(
    () => groupEntriesByDay(feedEntries).find((d) => d.dateKey === todayKey) ?? null,
    [feedEntries, todayKey],
  );
  const todayPump = useMemo(
    () => groupEntriesByDay(pumpEntries).find((d) => d.dateKey === todayKey) ?? null,
    [pumpEntries, todayKey],
  );

  const activeToday = mode === 'feeding' ? todayFeed : todayPump;
  const activeLatest = useMemo(
    () => latestEntry(mode === 'feeding' ? feedEntries : pumpEntries),
    [mode, feedEntries, pumpEntries],
  );

  const isLoading = feedingQuery.isLoading && pumpingQuery.isLoading;
  const activeQuery = mode === 'feeding' ? feedingQuery : pumpingQuery;

  const todayCount = activeToday?.entries.length ?? 0;
  const recentToday = activeToday ? activeToday.entries.slice(-4) : [];
  const elapsed = activeLatest ? formatElapsedSince(activeLatest.at, now) : null;

  return (
    <WidgetCard icon={Baby} title="Baby" href="/baby" data-testid="baby-widget">
      {isLoading ? (
        <SkeletonList rows={2} label="Loading baby log" data-testid="baby-widget-loading" />
      ) : activeQuery.isError && !activeQuery.data ? (
        <QueryError
          compact
          error={activeQuery.error}
          onRetry={() => void activeQuery.refetch()}
          title="Couldn’t load baby log"
          data-testid="baby-widget-error"
        />
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-gray-100/80 p-0.5 text-xs font-medium">
            <button
              type="button"
              onClick={() => setMode('feeding')}
              data-testid="baby-widget-tab-feeding"
              className={cn(
                'inline-flex items-center justify-center gap-1.5 rounded-md py-1 transition-all',
                mode === 'feeding'
                  ? 'bg-white text-brand-navy shadow-sm'
                  : 'text-brand-slate hover:text-brand-navy',
              )}
            >
              <Milk className="w-3.5 h-3.5 text-accent-terracotta" />
              Feed · {formatDayTotal(todayFeed)}
            </button>
            <button
              type="button"
              onClick={() => setMode('pumping')}
              data-testid="baby-widget-tab-pumping"
              className={cn(
                'inline-flex items-center justify-center gap-1.5 rounded-md py-1 transition-all',
                mode === 'pumping'
                  ? 'bg-white text-brand-navy shadow-sm'
                  : 'text-brand-slate hover:text-brand-navy',
              )}
            >
              <Droplets className="w-3.5 h-3.5 text-sky-600" />
              Pump · {formatDayTotal(todayPump)}
            </button>
          </div>

          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-2">
              <span
                className="font-display text-2xl font-bold text-brand-navy"
                data-testid="baby-widget-today-total"
              >
                {formatDayTotal(activeToday)}
              </span>
              <span className="text-xs text-brand-slate">
                {todayCount}{' '}
                {mode === 'feeding'
                  ? todayCount === 1
                    ? 'feed'
                    : 'feeds'
                  : todayCount === 1
                    ? 'pump'
                    : 'pumps'}
              </span>
            </div>
            {elapsed?.label && activeLatest && (
              <span className="text-xs text-brand-slate" data-testid="baby-widget-last">
                {elapsed.label} ({formatCompactTime(activeLatest.at)})
              </span>
            )}
          </div>

          <QuickLogBar mode={mode} variant="compact" testIdPrefix="baby-widget-quick" />

          {recentToday.length > 0 && (
            <div className="flex flex-wrap gap-1.5" data-testid="baby-widget-recent">
              {recentToday.map((e) => {
                const isPending = e.volumeStatus === 'pending';
                const isUnknown = e.volumeStatus === 'unknown';
                return (
                  <span
                    key={e.id}
                    className={cn(
                      'inline-flex items-baseline gap-1 rounded-full border px-2.5 py-0.5 text-xs',
                      isPending
                        ? 'border-dashed border-amber-400 bg-amber-50 text-amber-900'
                        : 'border-gray-100 bg-gray-50 text-brand-navy',
                    )}
                  >
                    <span className={isPending ? 'text-amber-800' : 'text-brand-slate'}>
                      {formatCompactTime(e.at)}
                    </span>
                    <span className="font-semibold">
                      {isPending
                        ? '?'
                        : isUnknown
                          ? '—'
                          : e.displayVolume === 0 && e.breast_minutes != null && e.breast_minutes > 0
                            ? `${e.breast_minutes}m breast`
                            : `${formatVolume(e.displayVolume)}${e.unit === 'oz' ? ' oz' : ''}`}
                    </span>
                  </span>
                );
              })}
            </div>
          )}
        </div>
      )}
    </WidgetCard>
  );
}
