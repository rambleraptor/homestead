/**
 * Secondary, collapsed-by-default Tummy Time section for `/baby`.
 *
 * Designed to stay completely out of the way of the primary Feed/Pump flow:
 * - Collapsed: one quiet slim bar showing today's total + 1-tap `Start` stopwatch.
 * - Running: live `MM:SS` stopwatch; tapping `Done` logs immediately in 1 tap.
 * - Expanded: manual `min / sec` entry + day-by-day tappable session chips.
 */

import { useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Clock,
  Play,
  Plus,
  Square,
  StickyNote,
  Timer,
  X,
} from 'lucide-react';
import { Button } from '@rambleraptor/homestead-core/shared/components/Button';
import { QueryError } from '@rambleraptor/homestead-core/shared/components/QueryError';
import { useToast } from '@rambleraptor/homestead-core/shared/components/ToastProvider';
import { cn } from '@rambleraptor/homestead-core/shared/lib/utils';
import { formatStopwatch } from '../hooks/useActiveFeedTimer';
import { useActiveTummyTimer } from '../hooks/useActiveTummyTimer';
import { useCreateTummyTimeSession } from '../hooks/useBabyMutations';
import { useTummyTimeSessions } from '../hooks/useBabySessions';
import type { TummyTimeSession } from '../types';
import {
  formatCompactTime,
  formatDurationSeconds,
  formatShortDate,
  fromLocalDateTimeInput,
  groupTummyTimeByDay,
  localDateKey,
  toLocalDateTimeInput,
} from '../utils/schedule';
import { EditTummyTimeModal } from './EditTummyTimeModal';

const NUDGE_OPTIONS = [
  { label: '-5m', minutes: 5 },
  { label: '-10m', minutes: 10 },
  { label: '-15m', minutes: 15 },
  { label: '-30m', minutes: 30 },
] as const;

const NUMBER_INPUT_NO_SPINNERS =
  '[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none';

export interface TummyTimeSectionProps {
  now: Date;
}

export function TummyTimeSection({ now }: TummyTimeSectionProps) {
  const query = useTummyTimeSessions();
  const createSession = useCreateTummyTimeSession();
  const timer = useActiveTummyTimer();
  const toast = useToast();
  const minutesInputRef = useRef<HTMLInputElement>(null);

  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState<TummyTimeSession | null>(null);
  const [minutes, setMinutes] = useState('');
  const [seconds, setSeconds] = useState('');
  const [customTime, setCustomTime] = useState<string | null>(null);
  const [showTimePicker, setShowTimePicker] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const todayKey = localDateKey(now);
  const days = useMemo(() => groupTummyTimeByDay(query.data ?? []), [query.data]);
  const today = useMemo(() => days.find((d) => d.dateKey === todayKey) ?? null, [days, todayKey]);

  const customTimeIso = customTime ? fromLocalDateTimeInput(customTime) : null;
  const effectiveStartIso = timer.isRunning
    ? new Date(timer.timer!.startedAt).toISOString()
    : customTimeIso;
  const timeButtonLabel = effectiveStartIso ? formatCompactTime(effectiveStartIso) : 'Now';

  const applyNudge = (minutesAgo: number) => {
    const baseMs = effectiveStartIso ? new Date(effectiveStartIso).getTime() : Date.now();
    const nudgedMs = baseMs - minutesAgo * 60_000;
    if (timer.isRunning) {
      timer.setStartTime(nudgedMs);
    } else {
      setCustomTime(toLocalDateTimeInput(new Date(nudgedMs)));
    }
  };

  const resetTimeToNow = () => {
    if (timer.isRunning) {
      timer.setStartTime(Date.now());
    } else {
      setCustomTime(null);
    }
  };

  const handleTimeInputChange = (value: string) => {
    if (timer.isRunning) {
      const iso = fromLocalDateTimeInput(value);
      if (iso) timer.setStartTime(new Date(iso).getTime());
    } else {
      setCustomTime(value || null);
    }
  };

  const handleStartTimer = () => {
    const initialStart = customTimeIso ? new Date(customTimeIso).getTime() : Date.now();
    setCustomTime(null);
    setShowTimePicker(false);
    setValidationError(null);
    timer.start(initialStart);
  };

  const handleDoneTimer = async () => {
    if (!timer.timer) return;
    const startedAt = new Date(timer.timer.startedAt).toISOString();
    const durationSeconds = Math.max(1, Math.round((Date.now() - timer.timer.startedAt) / 1000));
    try {
      await createSession.mutateAsync({
        started_at: startedAt,
        duration_seconds: durationSeconds,
      });
      timer.clear();
      setShowTimePicker(false);
      toast.success(`Logged ${formatDurationSeconds(durationSeconds)} tummy time`);
    } catch {
      // Failure toast is handled globally by MutationCache (queryClient.ts).
    }
  };

  const handleManualSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const minStr = minutes.trim();
    const secStr = seconds.trim();
    if (!minStr && !secStr) {
      setValidationError('Enter minutes or seconds');
      minutesInputRef.current?.focus();
      return;
    }

    const mins = minStr === '' ? 0 : Number(minStr);
    const secs = secStr === '' ? 0 : Number(secStr);
    if (!Number.isFinite(mins) || !Number.isFinite(secs) || mins < 0 || secs < 0) {
      setValidationError('Enter valid non-negative numbers');
      minutesInputRef.current?.focus();
      return;
    }

    const totalSeconds = Math.round(mins * 60 + secs);
    if (totalSeconds < 1) {
      setValidationError('Duration must be at least 1 second');
      minutesInputRef.current?.focus();
      return;
    }

    const startedAt = customTime ? fromLocalDateTimeInput(customTime) : new Date().toISOString();
    if (!startedAt) {
      setValidationError('Enter a valid start date and time');
      return;
    }

    setValidationError(null);
    try {
      await createSession.mutateAsync({
        started_at: startedAt,
        duration_seconds: totalSeconds,
      });
      setMinutes('');
      setSeconds('');
      setCustomTime(null);
      setShowTimePicker(false);
      toast.success(
        `Logged ${formatDurationSeconds(totalSeconds)} tummy time at ${formatCompactTime(
          startedAt,
        )}`,
      );
    } catch {
      // Failure toast is handled globally by MutationCache (queryClient.ts).
    }
  };

  const todayCount = today?.sessions.length ?? 0;
  const todaySummary =
    todayCount > 0
      ? `${formatDurationSeconds(today!.totalSeconds)} today · ${todayCount}×`
      : '0m today';

  return (
    <section
      data-testid="tummy-time-section"
      className="bg-surface-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden"
    >
      {/* Compact secondary header bar */}
      <div className="flex items-center justify-between gap-2 px-4 py-2.5">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          data-testid="tummy-time-toggle"
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <Timer className="w-4 h-4 shrink-0 text-emerald-600" aria-hidden="true" />
          <span className="font-display text-sm font-semibold text-brand-navy">Tummy time</span>
          <span
            className="truncate text-xs text-brand-slate"
            data-testid="tummy-time-today-summary"
          >
            {todaySummary}
          </span>
        </button>

        <div className="flex items-center gap-1.5 shrink-0 print:hidden">
          {!timer.isRunning && (
            <button
              type="button"
              onClick={handleStartTimer}
              data-testid="tummy-time-timer-start"
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 transition-colors"
            >
              <Play className="w-3 h-3 fill-current" />
              Start
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-label={expanded ? 'Collapse tummy time' : 'Expand tummy time'}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-brand-slate hover:bg-gray-100 hover:text-brand-navy transition-colors"
          >
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Live stopwatch row (shown automatically whenever running, even if collapsed) */}
      {timer.isRunning && (
        <div className="border-t border-gray-100 px-4 py-3 space-y-2 print:hidden">
          <div
            data-testid="tummy-time-timer-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-600 animate-pulse"
                aria-hidden="true"
              />
              <span
                className="font-mono text-base font-semibold text-brand-navy tabular-nums"
                data-testid="tummy-time-timer-elapsed"
              >
                {formatStopwatch(timer.elapsedMs)}
              </span>
              <button
                type="button"
                onClick={() => setShowTimePicker((prev) => !prev)}
                data-testid="tummy-time-time-toggle"
                aria-expanded={showTimePicker}
                aria-label="Adjust tummy time start"
                className="truncate text-xs text-brand-slate underline decoration-dotted underline-offset-2 hover:text-brand-navy transition-colors"
              >
                started {formatCompactTime(effectiveStartIso!)}
              </button>
            </div>

            <div className="flex items-center gap-1.5 shrink-0 ml-auto">
              <button
                type="button"
                disabled={createSession.isPending}
                onClick={() => void handleDoneTimer()}
                data-testid="tummy-time-timer-stop"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand-navy px-3 text-xs font-medium text-white hover:bg-brand-navy/90 transition-colors disabled:opacity-50"
              >
                <Square className="w-3 h-3 fill-current" />
                {createSession.isPending ? 'Saving…' : 'Done'}
              </button>
              <button
                type="button"
                onClick={() => {
                  timer.clear();
                  setShowTimePicker(false);
                }}
                aria-label="Discard tummy time timer"
                title="Discard tummy time timer"
                data-testid="tummy-time-timer-clear"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-brand-slate hover:bg-white/80 hover:text-brand-navy transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {showTimePicker && (
            <div
              data-testid="tummy-time-time-panel"
              className="flex flex-wrap items-center gap-2 rounded-xl border border-gray-100 bg-gray-50/80 p-2.5"
            >
              <span className="text-[11px] font-medium uppercase tracking-wide text-brand-slate">
                Start
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {NUDGE_OPTIONS.map((opt) => (
                  <button
                    key={opt.minutes}
                    type="button"
                    onClick={() => applyNudge(opt.minutes)}
                    data-testid={`tummy-time-nudge-${opt.minutes}`}
                    className="rounded-lg border border-gray-200 bg-white px-2.5 py-1 text-xs font-medium text-brand-navy hover:border-emerald-400 hover:text-emerald-700 transition-colors"
                  >
                    {opt.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={resetTimeToNow}
                  data-testid="tummy-time-nudge-now"
                  className="rounded-lg border border-gray-200 bg-white px-2.5 py-1 text-xs font-medium text-brand-slate hover:text-brand-navy transition-colors"
                >
                  Now
                </button>
              </div>
              <input
                type="datetime-local"
                aria-label="Tummy time start date and time"
                data-testid="tummy-time-time-input"
                value={toLocalDateTimeInput(new Date(timer.timer!.startedAt))}
                onChange={(e) => handleTimeInputChange(e.target.value)}
                className="ml-auto rounded-lg border border-gray-200 bg-white px-2.5 py-1 text-xs text-brand-navy focus:border-emerald-500 focus:outline-none"
              />
            </div>
          )}
        </div>
      )}

      {/* Expanded manual entry + history */}
      {expanded && (
        <div className="border-t border-gray-100 p-4 space-y-4">
          {!timer.isRunning && (
            <form
              onSubmit={(e) => void handleManualSubmit(e)}
              data-testid="tummy-time-form"
              className="space-y-2 print:hidden"
              noValidate
            >
              <div className="flex flex-wrap items-stretch gap-1.5 sm:flex-nowrap sm:gap-2">
                <div className="relative flex-1 min-w-[74px]">
                  <input
                    ref={minutesInputRef}
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="1"
                    value={minutes}
                    onChange={(e) => {
                      setMinutes(e.target.value);
                      if (validationError) setValidationError(null);
                    }}
                    placeholder="Min"
                    aria-label="Duration minutes"
                    data-testid="tummy-time-minutes"
                    className={cn(
                      'h-10 w-full rounded-xl border border-gray-200 bg-white pl-3 pr-8 font-display text-base font-semibold text-brand-navy placeholder:font-body placeholder:font-normal placeholder:text-gray-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20',
                      NUMBER_INPUT_NO_SPINNERS,
                    )}
                  />
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-medium text-brand-slate"
                  >
                    m
                  </span>
                </div>

                <div className="relative flex-1 min-w-[74px]">
                  <input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="1"
                    value={seconds}
                    onChange={(e) => {
                      setSeconds(e.target.value);
                      if (validationError) setValidationError(null);
                    }}
                    placeholder="Sec"
                    aria-label="Duration seconds"
                    data-testid="tummy-time-seconds"
                    className={cn(
                      'h-10 w-full rounded-xl border border-gray-200 bg-white pl-3 pr-8 font-display text-base font-semibold text-brand-navy placeholder:font-body placeholder:font-normal placeholder:text-gray-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20',
                      NUMBER_INPUT_NO_SPINNERS,
                    )}
                  />
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-medium text-brand-slate"
                  >
                    s
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => setShowTimePicker((prev) => !prev)}
                  data-testid="tummy-time-time-toggle"
                  aria-expanded={showTimePicker}
                  aria-label="Adjust tummy time start"
                  className={cn(
                    'inline-flex h-10 shrink-0 items-center gap-1 rounded-xl border px-2.5 text-sm font-medium transition-colors',
                    customTime || showTimePicker
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                      : 'border-gray-200 bg-gray-50 text-brand-slate hover:bg-gray-100 hover:text-brand-navy',
                  )}
                >
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>{timeButtonLabel}</span>
                </button>

                <Button
                  type="submit"
                  disabled={createSession.isPending}
                  data-testid="tummy-time-submit"
                  className="h-10 shrink-0 rounded-xl px-3.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>{createSession.isPending ? 'Saving…' : 'Log'}</span>
                </Button>
              </div>

              {validationError && (
                <p
                  role="alert"
                  data-testid="tummy-time-error"
                  className="text-xs font-medium text-red-600"
                >
                  {validationError}
                </p>
              )}

              {showTimePicker && (
                <div
                  data-testid="tummy-time-time-panel"
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-gray-100 bg-gray-50/80 p-2.5"
                >
                  <span className="text-[11px] font-medium uppercase tracking-wide text-brand-slate">
                    Start
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {NUDGE_OPTIONS.map((opt) => (
                      <button
                        key={opt.minutes}
                        type="button"
                        onClick={() => applyNudge(opt.minutes)}
                        data-testid={`tummy-time-nudge-${opt.minutes}`}
                        className="rounded-lg border border-gray-200 bg-white px-2.5 py-1 text-xs font-medium text-brand-navy hover:border-emerald-400 hover:text-emerald-700 transition-colors"
                      >
                        {opt.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={resetTimeToNow}
                      data-testid="tummy-time-nudge-now"
                      className={cn(
                        'rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors',
                        customTime === null
                          ? 'border-emerald-600 bg-emerald-600 text-white'
                          : 'border-gray-200 bg-white text-brand-slate hover:text-brand-navy',
                      )}
                    >
                      Now
                    </button>
                  </div>
                  <input
                    type="datetime-local"
                    aria-label="Tummy time start date and time"
                    data-testid="tummy-time-time-input"
                    value={customTime ?? toLocalDateTimeInput(new Date())}
                    onChange={(e) => handleTimeInputChange(e.target.value)}
                    className="ml-auto rounded-lg border border-gray-200 bg-white px-2.5 py-1 text-xs text-brand-navy focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              )}
            </form>
          )}

          {query.isError ? (
            <QueryError
              compact
              error={query.error}
              onRetry={() => void query.refetch()}
              title="Couldn’t load tummy time"
              data-testid="tummy-time-error-load"
            />
          ) : days.length === 0 ? (
            <p className="text-xs text-brand-slate" data-testid="tummy-time-empty">
              No tummy time logged yet. Tap Start above or enter minutes and seconds.
            </p>
          ) : (
            <div
              data-testid="tummy-time-day-list"
              className="divide-y divide-gray-100 -mx-4 px-4"
            >
              {days.map((day) => {
                const isToday = day.dateKey === todayKey;
                return (
                  <div
                    key={day.dateKey}
                    data-testid={`tummy-time-day-row-${day.dateKey}`}
                    className="py-2.5 first:pt-0 last:pb-0 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-display font-semibold text-sm text-brand-navy">
                          {formatShortDate(day.dateKey)}
                        </span>
                        {isToday && (
                          <span className="font-medium text-emerald-700">Today</span>
                        )}
                        <span className="text-brand-slate">
                          {day.sessions.length}{' '}
                          {day.sessions.length === 1 ? 'session' : 'sessions'}
                        </span>
                      </div>
                      <span
                        className="font-display font-bold text-sm text-brand-navy"
                        data-testid={`tummy-time-day-total-${day.dateKey}`}
                      >
                        {formatDurationSeconds(day.totalSeconds)}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {day.sessions.map((session) => (
                        <button
                          key={session.id}
                          type="button"
                          onClick={() => setEditing(session)}
                          data-testid={`tummy-time-cell-${session.id}`}
                          title={
                            session.notes
                              ? `${formatCompactTime(session.started_at)} · ${formatDurationSeconds(
                                  session.duration_seconds,
                                )} — ${session.notes}`
                              : `Edit ${formatCompactTime(
                                  session.started_at,
                                )} · ${formatDurationSeconds(session.duration_seconds)}`
                          }
                          className="inline-flex items-baseline gap-1.5 rounded-xl border border-gray-100 bg-gray-50/80 px-2.5 py-1 text-sm hover:border-emerald-300 hover:bg-emerald-50/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/30 transition-colors"
                        >
                          <span className="text-xs text-brand-slate">
                            {formatCompactTime(session.started_at)}
                          </span>
                          <span className="font-display font-semibold text-brand-navy">
                            {formatDurationSeconds(session.duration_seconds)}
                          </span>
                          {session.notes && (
                            <StickyNote
                              className="w-3 h-3 self-center text-emerald-600/80"
                              aria-label={session.notes}
                            />
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <EditTummyTimeModal session={editing} onClose={() => setEditing(null)} />
    </section>
  );
}
