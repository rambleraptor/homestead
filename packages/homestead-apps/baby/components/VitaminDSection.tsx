/**
 * Secondary, collapsed-by-default Vitamin D drops bar for `/baby`.
 *
 * Mirrors TummyTimeSection's quiet compact footprint so Feed/Pump stay primary:
 * - Collapsed: one slim bar showing today's status + 1-tap `Mark given` button
 *   (or a non-re-triggerable `Given` indicator once administered for the day).
 * - Expanded: single-row date backfill (enforcing at most one dose per calendar
 *   day) + tappable daily chips to edit time/notes or remove a dose.
 */

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Check, ChevronDown, ChevronUp, Plus, StickyNote, Sun } from 'lucide-react';
import { Button } from '@rambleraptor/homestead-core/shared/components/Button';
import { QueryError } from '@rambleraptor/homestead-core/shared/components/QueryError';
import { useToast } from '@rambleraptor/homestead-core/shared/components/ToastProvider';
import {
  useCreateVitaminDDose,
  useDeleteVitaminDDose,
} from '../hooks/useBabyMutations';
import { useVitaminDDoses } from '../hooks/useBabySessions';
import type { VitaminDDose } from '../types';
import {
  dedupeVitaminDDoses,
  formatCompactTime,
  formatShortDate,
  localDateKey,
  previousDateKey,
  vitaminDRecordId,
} from '../utils/schedule';
import { EditVitaminDModal } from './EditVitaminDModal';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface VitaminDSectionProps {
  now: Date;
}

export function VitaminDSection({ now }: VitaminDSectionProps) {
  const query = useVitaminDDoses();
  const createDose = useCreateVitaminDDose();
  const deleteDose = useDeleteVitaminDDose();
  const toast = useToast();

  const todayKey = localDateKey(now);
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState<VitaminDDose | null>(null);
  const [selectedDate, setSelectedDate] = useState<string>(todayKey);
  const [validationError, setValidationError] = useState<string | null>(null);

  const rawDoses = useMemo(() => query.data ?? [], [query.data]);
  const doses = useMemo(() => dedupeVitaminDDoses(rawDoses), [rawDoses]);
  const dosesByDate = useMemo(() => {
    const map = new Map<string, VitaminDDose>();
    for (const dose of doses) map.set(dose.date, dose);
    return map;
  }, [doses]);

  const todayDose = dosesByDate.get(todayKey) ?? null;
  const alreadyGivenToday = todayDose !== null;

  // Keep the backfill picker useful: once today is marked, default to yesterday
  // if the picker was still sitting on today.
  useEffect(() => {
    if (alreadyGivenToday && selectedDate === todayKey) {
      setSelectedDate(previousDateKey(todayKey));
    }
  }, [alreadyGivenToday, selectedDate, todayKey]);

  const handleMarkToday = async () => {
    if (alreadyGivenToday || createDose.isPending) return;
    const recordId = vitaminDRecordId(todayKey);
    const administeredAt = new Date().toISOString();
    try {
      await createDose.mutateAsync({
        recordId,
        date: todayKey,
        administered_at: administeredAt,
      });
      toast.undo(`Marked Vitamin D given (${formatCompactTime(administeredAt)})`, () => {
        deleteDose.mutate(recordId);
      });
    } catch {
      // Failure toast is handled globally by MutationCache (queryClient.ts).
    }
  };

  const selectedDateTrimmed = selectedDate.trim();
  const alreadyLoggedSelected =
    ISO_DATE_RE.test(selectedDateTrimmed) && dosesByDate.has(selectedDateTrimmed);

  const handleLogDate = async (e: FormEvent) => {
    e.preventDefault();
    if (!ISO_DATE_RE.test(selectedDateTrimmed)) {
      setValidationError('Choose a valid date');
      return;
    }
    if (selectedDateTrimmed > todayKey) {
      setValidationError('Cannot log a future date');
      return;
    }
    if (dosesByDate.has(selectedDateTrimmed)) {
      setValidationError(
        `Already logged for ${formatShortDate(selectedDateTrimmed)} (once daily)`,
      );
      return;
    }

    setValidationError(null);
    const recordId = vitaminDRecordId(selectedDateTrimmed);
    const isToday = selectedDateTrimmed === todayKey;
    try {
      await createDose.mutateAsync({
        recordId,
        date: selectedDateTrimmed,
        ...(isToday ? { administered_at: new Date().toISOString() } : {}),
      });
      toast.undo(`Logged Vitamin D for ${formatShortDate(selectedDateTrimmed)}`, () => {
        deleteDose.mutate(recordId);
      });
    } catch {
      // Failure toast is handled globally by MutationCache (queryClient.ts).
    }
  };

  const todaySummary = todayDose
    ? todayDose.administered_at
      ? `Given · ${formatCompactTime(todayDose.administered_at)}`
      : 'Given today'
    : 'Not given today';

  return (
    <section
      data-testid="vitamin-d-section"
      className="bg-surface-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden"
    >
      {/* Compact secondary header bar */}
      <div className="flex items-center justify-between gap-2 px-4 py-2.5">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          data-testid="vitamin-d-toggle"
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <Sun className="w-4 h-4 shrink-0 text-amber-500" aria-hidden="true" />
          <span className="font-display text-sm font-semibold text-brand-navy">Vitamin D</span>
          <span
            className="truncate text-xs text-brand-slate"
            data-testid="vitamin-d-today-summary"
          >
            {todaySummary}
          </span>
        </button>

        <div className="flex items-center gap-1.5 shrink-0 print:hidden">
          {alreadyGivenToday ? (
            <span
              data-testid="vitamin-d-today-done"
              aria-label="Vitamin D given today"
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-green-200 bg-green-50 px-2.5 text-xs font-semibold text-green-700"
            >
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
              Given
            </span>
          ) : (
            <button
              type="button"
              disabled={createDose.isPending}
              onClick={() => void handleMarkToday()}
              data-testid="vitamin-d-mark-today"
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 transition-colors disabled:opacity-50"
            >
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
              {createDose.isPending ? 'Saving…' : 'Mark given'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-label={expanded ? 'Collapse vitamin D' : 'Expand vitamin D'}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-brand-slate hover:bg-gray-100 hover:text-brand-navy transition-colors"
          >
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Expanded past-day backfill + history */}
      {expanded && (
        <div className="border-t border-gray-100 p-4 space-y-3">
          <form
            onSubmit={(e) => void handleLogDate(e)}
            data-testid="vitamin-d-form"
            className="space-y-1.5 print:hidden"
            noValidate
          >
            <div className="flex items-center gap-2">
              <input
                type="date"
                max={todayKey}
                value={selectedDate}
                onChange={(e) => {
                  setSelectedDate(e.target.value);
                  if (validationError) setValidationError(null);
                }}
                aria-label="Vitamin D date"
                data-testid="vitamin-d-date-input"
                className="h-9 flex-1 min-w-0 rounded-xl border border-gray-200 bg-white px-3 text-sm text-brand-navy focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
              />
              <Button
                type="submit"
                disabled={createDose.isPending || alreadyLoggedSelected}
                data-testid="vitamin-d-submit"
                className="h-9 shrink-0 rounded-xl px-3.5"
              >
                <Plus className="w-4 h-4" />
                <span>{createDose.isPending ? 'Saving…' : 'Log'}</span>
              </Button>
            </div>

            {alreadyLoggedSelected && !validationError && (
              <p
                data-testid="vitamin-d-already-logged"
                className="text-xs text-brand-slate"
              >
                Already logged for {formatShortDate(selectedDateTrimmed)} (once daily). Tap its
                chip below to edit or remove.
              </p>
            )}

            {validationError && (
              <p
                role="alert"
                data-testid="vitamin-d-error"
                className="text-xs font-medium text-red-600"
              >
                {validationError}
              </p>
            )}
          </form>

          {query.isError ? (
            <QueryError
              compact
              error={query.error}
              onRetry={() => void query.refetch()}
              title="Couldn’t load vitamin D log"
              data-testid="vitamin-d-error-load"
            />
          ) : doses.length === 0 ? (
            <p className="text-xs text-brand-slate" data-testid="vitamin-d-empty">
              No vitamin D drops logged yet. Tap Mark given above once today’s dose is given.
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5" data-testid="vitamin-d-list">
              {doses.map((dose) => {
                const isToday = dose.date === todayKey;
                const timeLabel = dose.administered_at
                  ? formatCompactTime(dose.administered_at)
                  : null;
                return (
                  <button
                    key={dose.id}
                    type="button"
                    onClick={() => setEditing(dose)}
                    data-testid={`vitamin-d-cell-${dose.date}`}
                    data-dose-id={dose.id}
                    title={
                      dose.notes
                        ? `${formatShortDate(dose.date)}${timeLabel ? ` · ${timeLabel}` : ''} — ${
                            dose.notes
                          }`
                        : `Edit Vitamin D · ${formatShortDate(dose.date)}${
                            timeLabel ? ` (${timeLabel})` : ''
                          }`
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl border border-gray-100 bg-gray-50/80 px-2.5 py-1 text-sm hover:border-amber-300 hover:bg-amber-50/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/30 transition-colors"
                  >
                    <Check className="w-3 h-3 shrink-0 text-green-600" aria-hidden="true" />
                    <span className="font-display font-semibold text-brand-navy">
                      {formatShortDate(dose.date)}
                    </span>
                    {isToday && (
                      <span className="text-[11px] font-medium text-amber-700">Today</span>
                    )}
                    {timeLabel && <span className="text-xs text-brand-slate">{timeLabel}</span>}
                    {dose.notes && (
                      <StickyNote
                        className="w-3 h-3 text-amber-600/80"
                        aria-label={dose.notes}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <EditVitaminDModal
        dose={editing}
        allDoses={rawDoses}
        onClose={() => setEditing(null)}
      />
    </section>
  );
}
