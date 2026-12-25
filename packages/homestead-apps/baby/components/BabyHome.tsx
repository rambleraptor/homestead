/**
 * Baby Home (`/baby`)
 *
 * One calm top card: 2-tab stat switcher (with elapsed time tucked into each
 * tab) + a slim progress bar on Pump + the single-row transforming QuickLogBar.
 * Below it sits the unified day-by-day chip log.
 */

import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Clock, Copy, Droplets, Info, Milk, Printer, StickyNote } from 'lucide-react';
import { Badge } from '@rambleraptor/homestead-core/shared/components/Badge';
import { EmptyState } from '@rambleraptor/homestead-core/shared/components/EmptyState';
import { PageHeader } from '@rambleraptor/homestead-core/shared/components/PageHeader';
import { QueryError } from '@rambleraptor/homestead-core/shared/components/QueryError';
import { SkeletonPage } from '@rambleraptor/homestead-core/shared/components/Skeleton';
import { useToast } from '@rambleraptor/homestead-core/shared/components/ToastProvider';
import { cn } from '@rambleraptor/homestead-core/shared/lib/utils';
import {
  useFeedingSessions,
  usePumpingSessions,
  useTummyTimeSessions,
  useVitaminDDoses,
} from '../hooks/useBabySessions';
import type { BabyLogEntry, BabyLogKind } from '../types';
import {
  feedingToEntry,
  formatCompactTime,
  formatDayBreakout,
  formatDayTotal,
  formatElapsedSince,
  formatEntryVolume,
  formatLogSummary,
  formatShortDate,
  formatTummyTimeSummary,
  formatVitaminDSummary,
  formatVolume,
  GOAL_SESSIONS_MAX,
  GOAL_SESSIONS_MIN,
  GOAL_VOLUME_BORDERLINE_MAX,
  GOAL_VOLUME_IDEAL_MIN,
  GOAL_VOLUME_LOW_MAX,
  groupEntriesByDay,
  groupTummyTimeByDay,
  latestEntry,
  localDateKey,
  pumpingToEntry,
  unitLabel,
  volumeBandMeta,
} from '../utils/schedule';
import { EditSessionModal } from './EditSessionModal';
import { QuickLogBar } from './QuickLogBar';
import { TummyTimeSection } from './TummyTimeSection';
import { VitaminDSection } from './VitaminDSection';

export function BabyHome() {
  const feedingQuery = useFeedingSessions();
  const pumpingQuery = usePumpingSessions();
  const tummyQuery = useTummyTimeSessions();
  const vitaminDQuery = useVitaminDDoses();
  const toast = useToast();

  const [mode, setMode] = useState<BabyLogKind>('feeding');
  const [editing, setEditing] = useState<BabyLogEntry | null>(null);
  const [showGuidelines, setShowGuidelines] = useState(false);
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

  const feedDays = useMemo(() => groupEntriesByDay(feedEntries), [feedEntries]);
  const pumpDays = useMemo(() => groupEntriesByDay(pumpEntries), [pumpEntries]);
  const tummyDays = useMemo(
    () => groupTummyTimeByDay(tummyQuery.data ?? []),
    [tummyQuery.data],
  );

  const todayFeed = useMemo(
    () => feedDays.find((d) => d.dateKey === todayKey) ?? null,
    [feedDays, todayKey],
  );
  const todayPump = useMemo(
    () => pumpDays.find((d) => d.dateKey === todayKey) ?? null,
    [pumpDays, todayKey],
  );

  const lastFeed = useMemo(() => latestEntry(feedEntries), [feedEntries]);
  const lastPump = useMemo(() => latestEntry(pumpEntries), [pumpEntries]);

  const pendingFeeds = useMemo(
    () => feedEntries.filter((e) => e.volumeStatus === 'pending'),
    [feedEntries],
  );
  const pendingPumps = useMemo(
    () => pumpEntries.filter((e) => e.volumeStatus === 'pending'),
    [pumpEntries],
  );

  const activeQuery = mode === 'feeding' ? feedingQuery : pumpingQuery;
  const activeDays = mode === 'feeding' ? feedDays : pumpDays;
  const activeLast = mode === 'feeding' ? lastFeed : lastPump;
  const activePending = mode === 'feeding' ? pendingFeeds : pendingPumps;

  const handleCopySummary = async () => {
    const sections: string[] = [];
    if (feedDays.length > 0) {
      sections.push(formatLogSummary('Feeding Log', 'feed', 'feeds', feedDays));
    }
    if (pumpDays.length > 0) {
      sections.push(formatLogSummary('Pumping Log', 'pump', 'pumps', pumpDays));
    }
    if (tummyDays.length > 0) {
      sections.push(formatTummyTimeSummary(tummyDays));
    }
    if ((vitaminDQuery.data ?? []).length > 0) {
      sections.push(formatVitaminDSummary(vitaminDQuery.data ?? []));
    }
    const text = sections.join('\n\n') || 'Baby Log — no entries recorded.';
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied summary');
    } catch (err) {
      toast.error(err);
    }
  };

  if (feedingQuery.isLoading && pumpingQuery.isLoading) {
    return <SkeletonPage body="cards" label="Loading baby log" data-testid="baby-loading" />;
  }

  if (activeQuery.isError) {
    return (
      <QueryError
        error={activeQuery.error}
        onRetry={() => void activeQuery.refetch()}
        title={`Failed to load ${mode === 'feeding' ? 'feeding' : 'pumping'} log`}
        data-testid="baby-error"
      />
    );
  }

  const todayFeedCount = todayFeed?.entries.length ?? 0;
  const todayPumpTotal = todayPump?.totalMl ?? 0;
  const todayPumpCount = todayPump?.entries.length ?? 0;
  const todayPumpIsIdeal = todayPump?.band === 'ideal';
  const pumpProgressPct = Math.min(100, Math.round((todayPumpTotal / GOAL_VOLUME_IDEAL_MIN) * 100));

  const feedElapsed = lastFeed ? formatElapsedSince(lastFeed.at, now) : null;
  const pumpElapsed = lastPump ? formatElapsedSince(lastPump.at, now) : null;
  const activeElapsed = mode === 'feeding' ? feedElapsed : pumpElapsed;
  const todayFeedBreakout = mode === 'feeding' ? formatDayBreakout(todayFeed) : null;
  const hasAnyEntries =
    feedDays.length > 0 ||
    pumpDays.length > 0 ||
    tummyDays.length > 0 ||
    (vitaminDQuery.data ?? []).length > 0;

  return (
    <div className="space-y-5" data-testid="baby-page">
      <PageHeader
        title="Baby"
        actions={
          <div className="flex items-center gap-1 print:hidden">
            {hasAnyEntries && (
              <>
                <button
                  type="button"
                  onClick={() => void handleCopySummary()}
                  aria-label="Copy summary"
                  title="Copy summary for care team"
                  data-testid="baby-copy-summary"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-brand-slate hover:bg-gray-100 hover:text-brand-navy transition-colors"
                >
                  <Copy className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  aria-label="Print log"
                  title="Print log"
                  data-testid="baby-print"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-brand-slate hover:bg-gray-100 hover:text-brand-navy transition-colors"
                >
                  <Printer className="w-4 h-4" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setShowGuidelines((prev) => !prev)}
              aria-label="Pumping guidelines"
              aria-expanded={showGuidelines}
              title="Pumping guidelines"
              data-testid="baby-guidelines-toggle"
              className={cn(
                'inline-flex h-9 w-9 items-center justify-center rounded-xl transition-colors',
                showGuidelines
                  ? 'bg-accent-terracotta/10 text-accent-terracotta'
                  : 'text-brand-slate hover:bg-gray-100 hover:text-brand-navy',
              )}
            >
              <Info className="w-4 h-4" />
            </button>
          </div>
        }
      />

      {showGuidelines && (
        <div
          data-testid="baby-guidelines-panel"
          className="rounded-2xl border border-gray-100 bg-gray-50/80 px-4 py-3 text-xs text-brand-slate space-y-1 print:hidden"
        >
          <p className="font-semibold text-brand-navy">
            Pumping Guidelines (10–14 days postpartum)
          </p>
          <p>
            Target {GOAL_SESSIONS_MIN}–{GOAL_SESSIONS_MAX} sessions / 24h · Ideal:{' '}
            {GOAL_VOLUME_IDEAL_MIN}+ mL · Borderline: {GOAL_VOLUME_LOW_MAX}–
            {GOAL_VOLUME_BORDERLINE_MAX} mL · Low: &lt;{GOAL_VOLUME_LOW_MAX} mL.
          </p>
        </div>
      )}

      {/* Two-piece hero card: 2-tab stat switcher + single-row transforming bar */}
      <section
        data-testid="baby-hero"
        className="bg-surface-white rounded-2xl border border-gray-100 shadow-sm p-4 space-y-3"
      >
        <div
          role="tablist"
          aria-label="Log type"
          className="grid grid-cols-2 gap-1.5 rounded-xl bg-gray-100/80 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'feeding'}
            onClick={() => setMode('feeding')}
            data-testid="baby-tab-feeding"
            className={cn(
              'flex flex-col items-start rounded-lg px-3 py-2 text-left transition-all',
              mode === 'feeding'
                ? 'bg-white shadow-sm ring-1 ring-gray-200/70'
                : 'text-brand-slate hover:text-brand-navy',
            )}
          >
            <div className="flex w-full items-center justify-between gap-1">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-brand-slate">
                <Milk className="w-3.5 h-3.5 text-accent-terracotta" />
                Feed
                {pendingFeeds.length > 0 && (
                  <span
                    className="h-2 w-2 rounded-full bg-amber-500"
                    title={`${pendingFeeds.length} missing volume`}
                    aria-label={`${pendingFeeds.length} missing volume`}
                  />
                )}
              </span>
              {feedElapsed?.label && (
                <span
                  className={cn(
                    'text-[11px] truncate',
                    feedElapsed.minutes >= 180
                      ? 'font-medium text-amber-700'
                      : 'text-brand-slate',
                  )}
                  data-testid="baby-last-feeding"
                >
                  {feedElapsed.label}
                </span>
              )}
            </div>
            <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5">
              <span
                className="font-display text-xl sm:text-2xl font-bold text-brand-navy"
                data-testid="baby-today-feeding-total"
              >
                {formatDayTotal(todayFeed)}
              </span>
              <span
                className="text-xs text-brand-slate"
                data-testid="baby-today-feeding-count"
              >
                {todayFeedCount} {todayFeedCount === 1 ? 'feed' : 'feeds'}
              </span>
            </div>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={mode === 'pumping'}
            onClick={() => setMode('pumping')}
            data-testid="baby-tab-pumping"
            className={cn(
              'flex flex-col items-start rounded-lg px-3 py-2 text-left transition-all',
              mode === 'pumping'
                ? 'bg-white shadow-sm ring-1 ring-gray-200/70'
                : 'text-brand-slate hover:text-brand-navy',
            )}
          >
            <div className="flex w-full items-center justify-between gap-1">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-brand-slate">
                <Droplets className="w-3.5 h-3.5 text-sky-600" />
                Pump
                {pendingPumps.length > 0 && (
                  <span
                    className="h-2 w-2 rounded-full bg-amber-500"
                    title={`${pendingPumps.length} missing volume`}
                    aria-label={`${pendingPumps.length} missing volume`}
                  />
                )}
              </span>
              {pumpElapsed?.label && (
                <span
                  className={cn(
                    'text-[11px] truncate',
                    pumpElapsed.minutes >= 180
                      ? 'font-medium text-amber-700'
                      : 'text-brand-slate',
                  )}
                  data-testid="baby-last-pumping"
                >
                  {pumpElapsed.label}
                </span>
              )}
            </div>
            <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5">
              <span
                className="font-display text-xl sm:text-2xl font-bold text-brand-navy"
                data-testid="baby-today-pumping-total"
              >
                {formatDayTotal(todayPump)}
              </span>
              <span
                className="text-xs text-brand-slate"
                data-testid="baby-today-pumping-count"
              >
                {todayPumpCount} {todayPumpCount === 1 ? 'pump' : 'pumps'}
              </span>
            </div>
          </button>
        </div>

        {(activeElapsed?.label || mode === 'pumping' || todayFeedBreakout) && (
          <div className="space-y-1.5">
            {(activeElapsed?.label && activeLast) || todayFeedBreakout ? (
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
                {activeElapsed?.label && activeLast && (
                  <div
                    className={cn(
                      'inline-flex items-center gap-1.5',
                      activeElapsed.minutes >= 180
                        ? 'font-medium text-amber-700'
                        : 'text-brand-slate',
                    )}
                    data-testid="baby-last-elapsed"
                  >
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Last {mode === 'feeding' ? 'feed' : 'pump'}: {activeElapsed.label} (
                      {formatCompactTime(activeLast.at)})
                    </span>
                  </div>
                )}
                {todayFeedBreakout && (
                  <span
                    className="text-brand-slate"
                    data-testid="baby-today-feeding-breakout"
                  >
                    {todayFeedBreakout}
                  </span>
                )}
              </div>
            ) : null}

            {mode === 'pumping' && (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-100">
                <div
                  className={cn(
                    'h-full rounded-full transition-all duration-300',
                    todayPumpIsIdeal ? 'bg-green-600' : 'bg-brand-navy',
                  )}
                  style={{ width: `${pumpProgressPct}%` }}
                />
              </div>
            )}
          </div>
        )}

        <div className="print:hidden">
          <QuickLogBar mode={mode} variant="full" testIdPrefix="baby-quick" />
        </div>
      </section>

      {/* Secondary daily trackers — collapsed by default so Feed/Pump stay primary */}
      <div className="space-y-2.5">
        <TummyTimeSection now={now} />
        <VitaminDSection now={now} />
      </div>

      {/* Actionable reminder when any entry was logged with 00 awaiting volume */}
      {activePending.length > 0 && (
        <button
          type="button"
          onClick={() => setEditing(activePending[0])}
          data-testid="baby-pending-banner"
          className="flex w-full items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-left text-xs font-medium text-amber-900 hover:bg-amber-100/80 transition-colors print:hidden"
        >
          <span className="inline-flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-amber-600" aria-hidden="true" />
            <span>
              {activePending.length}{' '}
              {mode === 'feeding'
                ? activePending.length === 1
                  ? 'feed needs volume'
                  : 'feeds need volume'
                : activePending.length === 1
                  ? 'pump needs volume'
                  : 'pumps need volume'}
              {' · '}
              {formatCompactTime(activePending[0].at)}
            </span>
          </span>
          <span className="shrink-0 font-semibold text-amber-700">Fill in</span>
        </button>
      )}

      {/* Unified day-by-day history for the selected mode */}
      {activeDays.length === 0 ? (
        <EmptyState
          icon={mode === 'feeding' ? Milk : Droplets}
          title={mode === 'feeding' ? 'No feeds logged yet' : 'No pumping sessions yet'}
          description="Enter a volume above and tap Log to record your first entry."
          assistantPrompt={
            mode === 'feeding'
              ? 'Log a 60 ml feed at 3:30pm'
              : 'Log 78 ml pumped at 7:10pm'
          }
          data-testid="baby-empty"
        />
      ) : (
        <div
          data-testid="baby-day-list"
          className="bg-surface-white rounded-2xl border border-gray-100 shadow-sm divide-y divide-gray-100"
        >
          {activeDays.map((day) => {
            const isToday = day.dateKey === todayKey;
            const meta = volumeBandMeta(day.band);
            const showBand = mode === 'pumping' && (!isToday || day.band === 'ideal');
            const dayBreakout = mode === 'feeding' ? formatDayBreakout(day) : null;
            const unitSingular = mode === 'feeding' ? 'feed' : 'pump';
            const unitPlural = mode === 'feeding' ? 'feeds' : 'pumps';

            return (
              <section
                key={day.dateKey}
                data-testid={`baby-day-row-${day.dateKey}`}
                className="p-4 space-y-2.5"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h2 className="font-display font-semibold text-base text-brand-navy">
                        {formatShortDate(day.dateKey)}
                      </h2>
                      {isToday && (
                        <span className="text-xs font-medium text-accent-terracotta">Today</span>
                      )}
                      <span className="text-xs text-brand-slate">
                        {day.entries.length} {day.entries.length === 1 ? unitSingular : unitPlural}
                      </span>
                    </div>

                    <div
                      className="flex items-center gap-2"
                      data-testid={`baby-day-total-${day.dateKey}`}
                    >
                      <span className="font-display font-bold text-brand-navy">
                        {formatDayTotal(day)}
                      </span>
                      {showBand && (
                        <Badge
                          variant={meta.badgeVariant}
                          data-testid={`baby-day-band-${day.dateKey}`}
                        >
                          {meta.label}
                        </Badge>
                      )}
                    </div>
                  </div>
                  {dayBreakout && (
                    <p
                      className="text-xs text-brand-slate"
                      data-testid={`baby-day-breakout-${day.dateKey}`}
                    >
                      {dayBreakout}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {day.entries.map((entry) => {
                    const isPending = entry.volumeStatus === 'pending';
                    const isUnknown = entry.volumeStatus === 'unknown';
                    const hasBreastVol = !isPending && !isUnknown && entry.breastDisplayVolume > 0;
                    const hasBreastTime =
                      entry.breast_minutes != null && entry.breast_minutes > 0;
                    const isBreastTimeOnly =
                      !isPending && !isUnknown && entry.displayVolume === 0 && hasBreastTime;
                    const showUnitOnChip =
                      !isPending &&
                      !isUnknown &&
                      !isBreastTimeOnly &&
                      (entry.unit === 'oz' || (day.hasMl && day.hasOz));
                    const breastTooltipParts: string[] = [];
                    if (hasBreastVol) {
                      breastTooltipParts.push(
                        entry.bottleDisplayVolume > 0
                          ? `${formatVolume(entry.bottleDisplayVolume)} ${unitLabel(
                              entry.unit,
                            )} bottle + ${formatVolume(entry.breastDisplayVolume)} ${unitLabel(
                              entry.unit,
                            )} breast`
                          : 'breast',
                      );
                    }
                    if (hasBreastTime) {
                      breastTooltipParts.push(`${entry.breast_minutes}m on breast`);
                    }
                    const breastTooltip =
                      breastTooltipParts.length > 0 ? ` (${breastTooltipParts.join(', ')})` : '';
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        onClick={() => setEditing(entry)}
                        data-testid={`baby-cell-${entry.id}`}
                        data-volume-status={entry.volumeStatus}
                        title={
                          isPending
                            ? `${formatCompactTime(entry.at)} · Needs volume — tap to fill in or mark forgotten`
                            : isUnknown
                              ? `${formatCompactTime(entry.at)} · Volume forgotten — tap to edit`
                              : entry.notes
                                ? `${formatCompactTime(entry.at)} · ${formatEntryVolume(
                                    entry,
                                  )}${breastTooltip} — ${entry.notes}`
                                : `Edit ${formatCompactTime(entry.at)} · ${formatEntryVolume(
                                    entry,
                                  )}${breastTooltip}`
                        }
                        className={cn(
                          'inline-flex items-baseline gap-1.5 rounded-xl border px-2.5 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-terracotta/30 transition-colors',
                          isPending
                            ? 'border-dashed border-amber-400 bg-amber-50/90 hover:bg-amber-100/80'
                            : isUnknown
                              ? 'border-gray-100 bg-gray-50/50 hover:border-gray-200'
                              : 'border-gray-100 bg-gray-50/80 hover:border-accent-terracotta/40 hover:bg-accent-terracotta/5',
                        )}
                      >
                        <span
                          className={cn(
                            'text-xs',
                            isPending ? 'text-amber-800' : 'text-brand-slate',
                          )}
                        >
                          {formatCompactTime(entry.at)}
                        </span>
                        {isPending ? (
                          <span className="font-display font-bold text-amber-800">?</span>
                        ) : isUnknown ? (
                          <span className="font-display font-medium text-brand-slate">—</span>
                        ) : isBreastTimeOnly ? (
                          <>
                            <span className="font-display font-semibold text-brand-navy">
                              {entry.breast_minutes}m
                            </span>
                            <span className="text-[11px] text-brand-slate">breast</span>
                          </>
                        ) : (
                          <span className="font-display font-semibold text-brand-navy">
                            {formatVolume(entry.displayVolume)}
                            {showUnitOnChip && (
                              <span className="ml-0.5 text-xs font-body font-medium text-brand-slate">
                                {unitLabel(entry.unit)}
                              </span>
                            )}
                          </span>
                        )}
                        {hasBreastVol && (
                          <span className="text-[11px] text-brand-slate">
                            {entry.bottleDisplayVolume > 0
                              ? `${formatVolume(entry.bottleDisplayVolume)}+${formatVolume(
                                  entry.breastDisplayVolume,
                                )}`
                              : 'breast'}
                          </span>
                        )}
                        {hasBreastTime && !isBreastTimeOnly && (
                          <span className="text-[11px] text-brand-slate">
                            {entry.breast_minutes}m breast
                          </span>
                        )}
                        {entry.duration_minutes != null &&
                          entry.duration_minutes > 0 &&
                          !hasBreastTime && (
                            <span className="text-[11px] text-brand-slate">
                              {entry.duration_minutes}m
                            </span>
                          )}
                        {entry.notes && (
                          <StickyNote
                            className="w-3 h-3 self-center text-accent-terracotta/70"
                            aria-label={entry.notes}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <EditSessionModal entry={editing} onClose={() => setEditing(null)} />
    </div>
  );
}
