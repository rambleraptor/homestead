/**
 * Responsive quick-entry bar shared by BabyHome and BabyWidget.
 *
 * Guarantees the volume input always keeps readable digit width on narrow
 * mobile screens and inside dashboard widgets:
 * - Inline `mL`/`oz` pill inside the volume box switches units in one tap
 *   without adding toolbar controls or auto-converting existing/typed values.
 * - Feeding (running): replaces inputs with a focused stopwatch bar.
 * - Feeding (stopped): compact summary chip above a full-width `[ Volume ] [ Log ]` row.
 */

import { useRef, useState, type FormEvent } from 'react';
import { Clock, Play, Plus, RotateCcw, Square, X } from 'lucide-react';
import { Button } from '@rambleraptor/homestead-core/shared/components/Button';
import { useToast } from '@rambleraptor/homestead-core/shared/components/ToastProvider';
import { cn } from '@rambleraptor/homestead-core/shared/lib/utils';
import {
  durationMinutesFromBounds,
  formatStopwatch,
  useActiveFeedTimer,
} from '../hooks/useActiveFeedTimer';
import {
  useCreateFeedingSession,
  useCreatePumpingSession,
} from '../hooks/useBabyMutations';
import { usePreferredUnit } from '../hooks/usePreferredUnit';
import type { BabyLogKind } from '../types';
import {
  formatCompactTime,
  formatVolume,
  fromLocalDateTimeInput,
  ozToMl,
  toLocalDateTimeInput,
  unitLabel,
} from '../utils/schedule';

export interface QuickLogBarProps {
  /** Which resource to log to (`feeding` or `pumping`). */
  mode: BabyLogKind;
  /** `compact` fits inside the dashboard widget; `full` sits in the Baby hero card. */
  variant?: 'full' | 'compact';
  /** Prefix for `data-testid` attributes so widget and page stay distinct. */
  testIdPrefix?: string;
}

const NUDGE_OPTIONS = [
  { label: '-5m', minutes: 5 },
  { label: '-10m', minutes: 10 },
  { label: '-15m', minutes: 15 },
  { label: '-30m', minutes: 30 },
] as const;

const DECIMAL_INPUT_RE = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

export function QuickLogBar({
  mode,
  variant = 'full',
  testIdPrefix = 'baby-quick',
}: QuickLogBarProps) {
  const createFeeding = useCreateFeedingSession();
  const createPumping = useCreatePumpingSession();
  const feedTimer = useActiveFeedTimer();
  const [unit, setUnit] = usePreferredUnit(mode);
  const toast = useToast();
  const volumeInputRef = useRef<HTMLInputElement>(null);

  const [volume, setVolume] = useState('');
  // `null` means "use current time at submit"; a string holds a local `YYYY-MM-DDTHH:mm`.
  const [customTime, setCustomTime] = useState<string | null>(null);
  const [showTimePicker, setShowTimePicker] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const isFeeding = mode === 'feeding';
  const hasActiveFeedTimer = isFeeding && feedTimer.timer !== null;
  const isTimerRunning = isFeeding && feedTimer.isRunning;
  const isTimerStopped = isFeeding && feedTimer.isStopped;

  const customTimeIso = customTime ? fromLocalDateTimeInput(customTime) : null;
  const effectiveStartIso = hasActiveFeedTimer
    ? new Date(feedTimer.timer!.startedAt).toISOString()
    : customTimeIso;

  const isCompact = variant === 'compact';
  const rowHeight = isCompact ? 'h-10' : 'h-11';
  const squareSize = isCompact ? 'h-10 w-10' : 'h-11 w-11';

  const stoppedDurationMins = isTimerStopped
    ? durationMinutesFromBounds(feedTimer.timer!.startedAt, feedTimer.timer!.stoppedAt!)
    : undefined;

  const timeButtonLabel = effectiveStartIso ? formatCompactTime(effectiveStartIso) : 'Now';
  const isPending = createFeeding.isPending || createPumping.isPending;

  const toggleUnit = () => {
    setUnit(unit === 'ml' ? 'oz' : 'ml');
  };

  const applyNudge = (minutesAgo: number) => {
    const baseMs = effectiveStartIso ? new Date(effectiveStartIso).getTime() : Date.now();
    const nudgedMs = baseMs - minutesAgo * 60_000;
    if (hasActiveFeedTimer) {
      feedTimer.setStartTime(nudgedMs);
    } else {
      setCustomTime(toLocalDateTimeInput(new Date(nudgedMs)));
    }
  };

  const resetTimeToNow = () => {
    if (hasActiveFeedTimer) {
      feedTimer.setStartTime(Date.now());
    } else {
      setCustomTime(null);
    }
  };

  const handleTimeInputChange = (value: string) => {
    if (hasActiveFeedTimer) {
      const iso = fromLocalDateTimeInput(value);
      if (iso) feedTimer.setStartTime(new Date(iso).getTime());
    } else {
      setCustomTime(value || null);
    }
  };

  const handleStartTimer = () => {
    const initialStart = customTimeIso ? new Date(customTimeIso).getTime() : Date.now();
    setCustomTime(null);
    setShowTimePicker(false);
    setValidationError(null);
    feedTimer.start(initialStart);
  };

  const handleStopTimer = () => {
    feedTimer.stop();
    setShowTimePicker(false);
    window.requestAnimationFrame(() => volumeInputRef.current?.focus());
  };

  const handleClearTimer = () => {
    feedTimer.clear();
    setShowTimePicker(false);
    setValidationError(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = volume.trim();
    if (!trimmed) {
      setValidationError(`Enter volume in ${unitLabel(unit)}`);
      volumeInputRef.current?.focus();
      return;
    }

    const isPendingPlaceholder = trimmed === '00';
    const parsedVolume = Number(trimmed);
    if (!DECIMAL_INPUT_RE.test(trimmed) || !Number.isFinite(parsedVolume) || parsedVolume < 0) {
      setValidationError('Enter a valid non-negative number');
      volumeInputRef.current?.focus();
      return;
    }

    const timestamp = hasActiveFeedTimer
      ? new Date(feedTimer.timer!.startedAt).toISOString()
      : customTime
        ? fromLocalDateTimeInput(customTime)
        : new Date().toISOString();

    if (!timestamp) {
      setValidationError('Enter a valid date and time');
      return;
    }

    const durationMinutes = hasActiveFeedTimer
      ? durationMinutesFromBounds(
          feedTimer.timer!.startedAt,
          feedTimer.timer!.stoppedAt ?? Date.now(),
        )
      : undefined;

    const volumePayload = isPendingPlaceholder
      ? { unit: 'ml' as const, volume_ml: 0, volume_status: 'pending' as const }
      : unit === 'oz'
        ? {
            unit: 'oz' as const,
            volume_oz: parsedVolume,
            volume_ml: ozToMl(parsedVolume),
            volume_status: 'recorded' as const,
          }
        : {
            unit: 'ml' as const,
            volume_ml: parsedVolume,
            volume_status: 'recorded' as const,
          };

    setValidationError(null);
    const submittedVolume = volume;
    const submittedCustomTime = customTime;
    // Clear immediately alongside the optimistic update so switching tabs and
    // typing a new volume before the network request settles cannot be wiped.
    setVolume('');
    setCustomTime(null);
    setShowTimePicker(false);

    try {
      if (isFeeding) {
        await createFeeding.mutateAsync({
          fed_at: timestamp,
          ...volumePayload,
          ...(durationMinutes !== undefined ? { duration_minutes: durationMinutes } : {}),
        });
        if (hasActiveFeedTimer) {
          feedTimer.clear();
        }
      } else {
        await createPumping.mutateAsync({
          pumped_at: timestamp,
          ...volumePayload,
        });
      }
      const noun = isFeeding ? 'feed' : 'pump';
      toast.success(
        isPendingPlaceholder
          ? `Saved ${noun} start (${formatCompactTime(timestamp)}) — tap later to add volume`
          : `Logged ${formatVolume(parsedVolume)} ${unitLabel(unit)} ${noun} at ${formatCompactTime(
              timestamp,
            )}`,
      );
      if (variant === 'full') {
        volumeInputRef.current?.focus();
      }
    } catch {
      setVolume((cur) => (cur === '' ? submittedVolume : cur));
      setCustomTime((cur) => (cur === null ? submittedCustomTime : cur));
      // Failure toast is handled globally by MutationCache (queryClient.ts).
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      data-testid={`${testIdPrefix}-form`}
      className="space-y-2"
      noValidate
    >
      {isTimerRunning ? (
        /* Running state: calm stopwatch bar replacing the entry inputs */
        <div
          data-testid={`${testIdPrefix}-timer-banner`}
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent-terracotta/30 bg-accent-terracotta/[0.07] px-3 py-2"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full bg-accent-terracotta animate-pulse"
              aria-hidden="true"
            />
            <span
              className="font-mono text-base font-semibold text-brand-navy tabular-nums"
              data-testid={`${testIdPrefix}-timer-elapsed`}
            >
              {formatStopwatch(feedTimer.elapsedMs)}
            </span>
            <button
              type="button"
              onClick={() => setShowTimePicker((prev) => !prev)}
              data-testid={`${testIdPrefix}-time-toggle`}
              aria-expanded={showTimePicker}
              aria-label="Adjust feed start time"
              className="truncate text-xs text-brand-slate underline decoration-dotted underline-offset-2 hover:text-brand-navy transition-colors"
            >
              started {formatCompactTime(effectiveStartIso!)}
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 ml-auto">
            <button
              type="button"
              onClick={handleStopTimer}
              data-testid={`${testIdPrefix}-timer-stop`}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand-navy px-3 text-xs font-medium text-white hover:bg-brand-navy/90 transition-colors"
            >
              <Square className="w-3 h-3 fill-current" />
              Done
            </button>
            <button
              type="button"
              onClick={handleClearTimer}
              aria-label="Discard feed timer"
              title="Discard feed timer"
              data-testid={`${testIdPrefix}-timer-clear`}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-brand-slate hover:bg-white/80 hover:text-brand-navy transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Stopped stopwatch summary sits above so the volume box gets full width */}
          {isTimerStopped && (
            <div
              data-testid={`${testIdPrefix}-timer-summary`}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-1.5 text-xs"
            >
              <button
                type="button"
                onClick={() => setShowTimePicker((prev) => !prev)}
                data-testid={`${testIdPrefix}-time-toggle`}
                aria-expanded={showTimePicker}
                aria-label="Adjust feed start time"
                className="inline-flex items-center gap-1.5 font-medium text-brand-navy hover:text-accent-terracotta transition-colors"
              >
                <Clock className="w-3.5 h-3.5 text-brand-slate shrink-0" />
                <span>
                  Started {formatCompactTime(effectiveStartIso!)}
                  {stoppedDurationMins !== undefined ? ` · ${stoppedDurationMins}m` : ''}
                </span>
              </button>

              <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                <button
                  type="button"
                  onClick={() => {
                    feedTimer.resume();
                    setShowTimePicker(false);
                  }}
                  data-testid={`${testIdPrefix}-timer-resume`}
                  className="inline-flex items-center gap-1 rounded-lg border border-gray-200 bg-white px-2 py-0.5 text-xs font-medium text-brand-navy hover:bg-gray-50 transition-colors"
                >
                  <RotateCcw className="w-3 h-3" />
                  Resume
                </button>
                <button
                  type="button"
                  onClick={handleClearTimer}
                  aria-label="Discard feed timer"
                  title="Discard feed timer"
                  data-testid={`${testIdPrefix}-timer-clear`}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-lg text-brand-slate hover:bg-white hover:text-brand-navy transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Entry row: guaranteed readable digit width with inline unit switch */}
          <div className="flex flex-wrap items-stretch gap-1.5 sm:flex-nowrap sm:gap-2">
            {isFeeding && !isTimerStopped && (
              <button
                type="button"
                onClick={handleStartTimer}
                aria-label="Start feed timer"
                title="Start feed timer"
                data-testid={`${testIdPrefix}-timer-start`}
                className={cn(
                  'inline-flex shrink-0 items-center justify-center rounded-xl border border-accent-terracotta/25 bg-accent-terracotta/10 text-accent-terracotta hover:bg-accent-terracotta/15 transition-colors',
                  squareSize,
                )}
              >
                <Play className="w-4 h-4 fill-current" />
              </button>
            )}

            <div className="relative flex-1 min-w-[120px]">
              <input
                ref={volumeInputRef}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={volume}
                onChange={(e) => {
                  setVolume(e.target.value);
                  if (validationError) setValidationError(null);
                }}
                placeholder={
                  isCompact ? unitLabel(unit) : isTimerStopped ? 'Volume fed' : 'Volume'
                }
                aria-label={
                  isFeeding
                    ? `Feeding volume in ${unit === 'oz' ? 'ounces' : 'milliliters'}`
                    : `Pumping volume in ${unit === 'oz' ? 'ounces' : 'milliliters'}`
                }
                data-testid={`${testIdPrefix}-volume`}
                className={cn(
                  'w-full rounded-xl border border-gray-200 bg-white pl-3 pr-11 font-display font-semibold text-brand-navy placeholder:font-body placeholder:font-normal placeholder:text-gray-400 focus:border-accent-terracotta focus:outline-none focus:ring-2 focus:ring-accent-terracotta/20',
                  isCompact ? 'h-10 text-base' : 'h-11 text-lg',
                  validationError && 'border-red-500 focus:border-red-500 focus:ring-red-500/20',
                )}
              />
              <button
                type="button"
                onClick={toggleUnit}
                aria-label={`Volume unit ${unitLabel(unit)}. Tap to switch to ${
                  unit === 'ml' ? 'oz' : 'mL'
                }.`}
                title={`Switch to ${unit === 'ml' ? 'oz' : 'mL'}`}
                data-testid={`${testIdPrefix}-unit-toggle`}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-lg bg-gray-100 px-2 py-1 text-xs font-semibold text-brand-navy hover:bg-gray-200 transition-colors"
              >
                {unitLabel(unit)}
              </button>
            </div>

            {!isTimerStopped && (
              <button
                type="button"
                onClick={() => setShowTimePicker((prev) => !prev)}
                data-testid={`${testIdPrefix}-time-toggle`}
                aria-expanded={showTimePicker}
                aria-label={isFeeding ? 'Adjust feed start time' : 'Adjust session time'}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1 rounded-xl border px-2.5 text-sm font-medium transition-colors',
                  effectiveStartIso || showTimePicker
                    ? 'border-accent-terracotta/40 bg-accent-terracotta/10 text-accent-terracotta'
                    : 'border-gray-200 bg-gray-50 text-brand-slate hover:bg-gray-100 hover:text-brand-navy',
                  rowHeight,
                )}
              >
                <Clock className="w-3.5 h-3.5 shrink-0" />
                <span>{timeButtonLabel}</span>
              </button>
            )}

            <Button
              type="submit"
              disabled={isPending}
              data-testid={`${testIdPrefix}-submit`}
              className={cn('shrink-0 rounded-xl', isCompact ? 'h-10 px-3.5' : 'h-11 px-4')}
            >
              <Plus className="w-4 h-4" />
              <span>{isPending ? 'Saving…' : 'Log'}</span>
            </Button>
          </div>
        </>
      )}

      {validationError && (
        <p
          role="alert"
          data-testid={`${testIdPrefix}-error`}
          className="text-xs font-medium text-red-600"
        >
          {validationError}
        </p>
      )}

      {showTimePicker && (
        <div
          data-testid={`${testIdPrefix}-time-panel`}
          className="flex flex-wrap items-center gap-2 rounded-xl border border-gray-100 bg-gray-50/80 p-2.5"
        >
          {isFeeding && (
            <span className="text-[11px] font-medium uppercase tracking-wide text-brand-slate">
              Start
            </span>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            {NUDGE_OPTIONS.map((opt) => (
              <button
                key={opt.minutes}
                type="button"
                onClick={() => applyNudge(opt.minutes)}
                data-testid={`${testIdPrefix}-nudge-${opt.minutes}`}
                className="rounded-lg border border-gray-200 bg-white px-2.5 py-1 text-xs font-medium text-brand-navy hover:border-accent-terracotta/40 hover:text-accent-terracotta transition-colors"
              >
                {opt.label}
              </button>
            ))}
            <button
              type="button"
              onClick={resetTimeToNow}
              data-testid={`${testIdPrefix}-nudge-now`}
              className={cn(
                'rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors',
                !effectiveStartIso
                  ? 'border-accent-terracotta bg-accent-terracotta text-white'
                  : 'border-gray-200 bg-white text-brand-slate hover:text-brand-navy',
              )}
            >
              Now
            </button>
          </div>

          <input
            type="datetime-local"
            aria-label={isFeeding ? 'Feed start date and time' : 'Session date and time'}
            data-testid={`${testIdPrefix}-time-input`}
            value={
              hasActiveFeedTimer
                ? toLocalDateTimeInput(new Date(feedTimer.timer!.startedAt))
                : (customTime ?? toLocalDateTimeInput(new Date()))
            }
            onChange={(e) => handleTimeInputChange(e.target.value)}
            className="ml-auto rounded-lg border border-gray-200 bg-white px-2.5 py-1 text-xs text-brand-navy focus:border-accent-terracotta focus:outline-none"
          />
        </div>
      )}
    </form>
  );
}
