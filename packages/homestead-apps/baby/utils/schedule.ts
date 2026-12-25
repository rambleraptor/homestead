/**
 * Pure schedule, grouping, and formatting helpers for feeding & pumping logs.
 *
 * Pumping volume guidelines mirror the Providence Swedish Lactation Services sheet:
 * - Target frequency: 8–12 sessions per 24-hour period
 * - Volume targets (by 10–14 days postpartum):
 *     Low:        < 350 mL
 *     Borderline: 350–500 mL
 *     Building:   501–749 mL (between borderline and ideal)
 *     Ideal:      750+ mL
 */

import type {
  BabyDay,
  BabyLogEntry,
  FeedingSession,
  PumpingSession,
  TummyTimeDay,
  TummyTimeSession,
  VitaminDDose,
  VolumeBand,
  VolumeStatus,
  VolumeUnit,
} from '../types';

export const GOAL_SESSIONS_MIN = 8;
export const GOAL_SESSIONS_MAX = 12;
export const GOAL_VOLUME_LOW_MAX = 350;
export const GOAL_VOLUME_BORDERLINE_MAX = 500;
export const GOAL_VOLUME_IDEAL_MIN = 750;
export const ML_PER_OZ = 29.5735;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Convert fluid ounces to milliliters (rounded to 0.1 mL) for canonical storage. */
export function ozToMl(oz: number): number {
  return round1(oz * ML_PER_OZ);
}

/** Display label for a unit (`mL` or `oz`). */
export function unitLabel(unit: VolumeUnit): string {
  return unit === 'oz' ? 'oz' : 'mL';
}

function resolveUnitAndDisplay(record: {
  volume_ml: number;
  unit?: VolumeUnit;
  volume_oz?: number;
  volume_status?: VolumeStatus;
}): { unit: VolumeUnit; displayVolume: number; volumeStatus: VolumeStatus } {
  const isOz =
    record.unit === 'oz' && record.volume_oz != null && Number.isFinite(record.volume_oz);
  const unit: VolumeUnit = isOz ? 'oz' : 'ml';
  const displayVolume = isOz ? record.volume_oz! : record.volume_ml;

  const volumeStatus: VolumeStatus =
    record.volume_status === 'unknown'
      ? 'unknown'
      : record.volume_status === 'pending'
        ? 'pending'
        : 'recorded';

  return { unit, displayVolume, volumeStatus };
}

export function pumpingToEntry(session: PumpingSession): BabyLogEntry {
  const { unit, displayVolume, volumeStatus } = resolveUnitAndDisplay(session);
  const volumeMl = volumeStatus === 'recorded' ? session.volume_ml : 0;
  return {
    id: session.id,
    kind: 'pumping',
    at: session.pumped_at,
    volume_ml: volumeMl,
    unit,
    displayVolume,
    volumeStatus,
    breastVolumeMl: 0,
    bottleVolumeMl: volumeMl,
    breastDisplayVolume: 0,
    bottleDisplayVolume: volumeStatus === 'recorded' ? displayVolume : 0,
    notes: session.notes,
  };
}

export function feedingToEntry(session: FeedingSession): BabyLogEntry {
  const { unit, displayVolume, volumeStatus } = resolveUnitAndDisplay(session);
  const volumeMl = volumeStatus === 'recorded' ? session.volume_ml : 0;

  let breastDisplayVolume = 0;
  let breastVolumeMl = 0;
  if (volumeStatus === 'recorded') {
    if (unit === 'oz') {
      const rawBreastOz =
        session.breast_volume_oz != null && Number.isFinite(session.breast_volume_oz)
          ? session.breast_volume_oz
          : session.breast_volume_ml != null && Number.isFinite(session.breast_volume_ml)
            ? round2(session.breast_volume_ml / ML_PER_OZ)
            : 0;
      breastDisplayVolume = Math.min(displayVolume, Math.max(0, round2(rawBreastOz)));
      const rawBreastMl =
        session.breast_volume_ml != null && Number.isFinite(session.breast_volume_ml)
          ? session.breast_volume_ml
          : ozToMl(breastDisplayVolume);
      breastVolumeMl = Math.min(volumeMl, Math.max(0, round1(rawBreastMl)));
    } else {
      const rawBreastMl =
        session.breast_volume_ml != null && Number.isFinite(session.breast_volume_ml)
          ? session.breast_volume_ml
          : 0;
      breastVolumeMl = Math.min(volumeMl, Math.max(0, round1(rawBreastMl)));
      breastDisplayVolume = breastVolumeMl;
    }
  }

  const bottleVolumeMl = Math.max(0, round1(volumeMl - breastVolumeMl));
  const bottleDisplayVolume =
    volumeStatus === 'recorded' ? Math.max(0, round2(displayVolume - breastDisplayVolume)) : 0;

  return {
    id: session.id,
    kind: 'feeding',
    at: session.fed_at,
    volume_ml: volumeMl,
    unit,
    displayVolume,
    volumeStatus,
    duration_minutes: session.duration_minutes,
    breast_minutes: session.breast_minutes,
    breastVolumeMl,
    bottleVolumeMl,
    breastDisplayVolume,
    bottleDisplayVolume,
    notes: session.notes,
  };
}

/** Local calendar date key (`YYYY-MM-DD`) so days run midnight-to-midnight locally. */
export function localDateKey(value: string | Date): string {
  const d = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Format a Date as `YYYY-MM-DDTHH:mm` in local time for `<input type="datetime-local">`. */
export function toLocalDateTimeInput(date: Date): string {
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
    `T${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  );
}

/** Parse a local `YYYY-MM-DDTHH:mm` string from `<input type="datetime-local">` into ISO UTC. */
export function fromLocalDateTimeInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

/** Classify a 24-hour pumping volume total against the lactation guidelines. */
export function volumeBand(totalMl: number): VolumeBand {
  if (totalMl >= GOAL_VOLUME_IDEAL_MIN) return 'ideal';
  if (totalMl > GOAL_VOLUME_BORDERLINE_MAX) return 'building';
  if (totalMl >= GOAL_VOLUME_LOW_MAX) return 'borderline';
  return 'low';
}

export interface VolumeBandMeta {
  label: string;
  badgeVariant: 'success' | 'info' | 'warning' | 'danger';
  barColor: string;
}

export function volumeBandMeta(band: VolumeBand): VolumeBandMeta {
  switch (band) {
    case 'ideal':
      return { label: 'Ideal', badgeVariant: 'success', barColor: 'bg-green-600' };
    case 'building':
      return { label: 'On track', badgeVariant: 'info', barColor: 'bg-blue-600' };
    case 'borderline':
      return { label: 'Borderline', badgeVariant: 'warning', barColor: 'bg-amber-500' };
    case 'low':
      return { label: 'Low', badgeVariant: 'danger', barColor: 'bg-accent-terracotta' };
  }
}

/**
 * Format a timestamp concisely like the paper log (`12A`, `8:40A`, `1:15P`, `7:10P`).
 * Omits `:00` minutes on the hour to stay compact inside session chips.
 */
export function formatCompactTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hours24 = d.getHours();
  const minutes = d.getMinutes();
  const suffix = hours24 >= 12 ? 'P' : 'A';
  const hours12 = hours24 % 12 || 12;
  return minutes === 0 ? `${hours12}${suffix}` : `${hours12}:${pad2(minutes)}${suffix}`;
}

/** Standard readable time (`7:10 PM`). */
export function formatReadableTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hours24 = d.getHours();
  const minutes = d.getMinutes();
  const suffix = hours24 >= 12 ? 'PM' : 'AM';
  const hours12 = hours24 % 12 || 12;
  return `${hours12}:${pad2(minutes)} ${suffix}`;
}

/** Short month/day label matching the sheet (`12/8`). */
export function formatShortDate(dateKey: string): string {
  const parts = dateKey.split('-');
  if (parts.length !== 3) return dateKey;
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (Number.isNaN(month) || Number.isNaN(day)) return dateKey;
  return `${month}/${day}`;
}

/** Round volume for clean display (integers stay integers; halves show up to 2 decimals without trailing zeros). */
export function formatVolume(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

/** Alias kept for clarity where mL is specifically formatted. */
export function formatMl(ml: number): string {
  return formatVolume(ml);
}

/** Format a single entry's recorded volume with its unit (`78 mL`, `2.5 oz`, `needs volume`, or `forgotten`). */
export function formatEntryVolume(
  entry: Pick<BabyLogEntry, 'displayVolume' | 'unit' | 'volumeStatus'>,
): string {
  if (entry.volumeStatus === 'pending') return 'needs volume';
  if (entry.volumeStatus === 'unknown') return 'forgotten';
  return `${formatVolume(entry.displayVolume)} ${unitLabel(entry.unit)}`;
}

/**
 * Format a two-line milk bag label for a pumping session:
 * Line 1: `M/D hpm` or `M/D h:mmpm` (e.g. `12/16 1pm`, `12/16 7:10pm`)
 * Line 2: `<volume><unit>` (e.g. `150mL`, `5oz`)
 */
export function formatMilkBagLabel(
  iso: string,
  volume: number,
  unit: VolumeUnit = 'ml',
): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const datePart = `${d.getMonth() + 1}/${d.getDate()}`;
  const hours24 = d.getHours();
  const minutes = d.getMinutes();
  const suffix = hours24 >= 12 ? 'pm' : 'am';
  const hours12 = hours24 % 12 || 12;
  const timePart = minutes === 0 ? `${hours12}${suffix}` : `${hours12}:${pad2(minutes)}${suffix}`;
  return `${datePart} ${timePart}\n${formatVolume(volume)}${unitLabel(unit)}`;
}

/**
 * Format a day's total in mL. Individual entries stay in their recorded unit
 * (`mL` or `oz`), while the daily total shows a rough whole-mL approximation
 * (`≈134 mL`) whenever any `oz` entry is part of the day, and appends `+` when
 * a forgotten/pending volume means the true total is higher.
 *
 * Uses `≈` rather than `~` because the geometric Outfit display font draws
 * `~` nearly flat, which reads like a negative sign (`-134 mL`).
 */
export function formatDayTotal(
  day: Pick<BabyDay, 'entries' | 'totalMl' | 'hasOz' | 'hasPending' | 'hasUnknown'> | null,
): string {
  if (!day || day.entries.length === 0) return '0 mL';
  const plus = day.hasUnknown || day.hasPending ? '+' : '';
  if (day.hasOz) {
    return `≈${Math.round(day.totalMl)}${plus} mL`;
  }
  return `${formatVolume(day.totalMl)}${plus} mL`;
}

/**
 * Format a compact daily bottle/breast breakout line whenever any feed on that
 * day includes breast volume or time on the breast. Returns `null` on bottle-only
 * days so the UI stays uncluttered.
 */
export function formatDayBreakout(
  day: Pick<
    BabyDay,
    'bottleTotalMl' | 'breastTotalMl' | 'hasBreastVolume' | 'hasOz' | 'breastMinutesTotal'
  > | null,
): string | null {
  if (!day || (!day.hasBreastVolume && day.breastMinutesTotal <= 0)) return null;
  const parts: string[] = [];
  if (day.hasBreastVolume) {
    const fmt = (ml: number) =>
      day.hasOz ? `≈${Math.round(ml)} mL` : `${formatVolume(ml)} mL`;
    parts.push(`Bottle ${fmt(day.bottleTotalMl)}`);
    parts.push(`Breast ${fmt(day.breastTotalMl)}`);
  }
  if (day.breastMinutesTotal > 0) {
    parts.push(`${day.breastMinutesTotal}m on breast`);
  }
  return parts.join(' · ');
}

/**
 * Group entries into local calendar days.
 * - Days are sorted newest first.
 * - Within each day, entries are sorted chronologically ascending.
 */
export function groupEntriesByDay<T extends BabyLogEntry>(entries: readonly T[]): BabyDay<T>[] {
  const byDay = new Map<string, T[]>();

  for (const entry of entries) {
    const key = localDateKey(entry.at);
    if (!key) continue;
    const list = byDay.get(key);
    if (list) list.push(entry);
    else byDay.set(key, [entry]);
  }

  const days: BabyDay<T>[] = [];
  for (const [dateKey, list] of byDay.entries()) {
    const sorted = [...list].sort(
      (a, b) => new Date(a.at).getTime() - new Date(b.at).getTime(),
    );
    let totalMl = 0;
    let mlTotal = 0;
    let ozTotal = 0;
    let hasMl = false;
    let hasOz = false;
    let hasPending = false;
    let hasUnknown = false;
    let bottleTotalMl = 0;
    let breastTotalMl = 0;
    let hasBreastVolume = false;
    let breastMinutesTotal = 0;
    for (const item of sorted) {
      if (item.breast_minutes != null && item.breast_minutes > 0) {
        breastMinutesTotal += Math.round(item.breast_minutes);
      }
      if (item.volumeStatus === 'pending') {
        hasPending = true;
        continue;
      }
      if (item.volumeStatus === 'unknown') {
        hasUnknown = true;
        continue;
      }
      totalMl += item.volume_ml;
      bottleTotalMl += item.bottleVolumeMl;
      breastTotalMl += item.breastVolumeMl;
      if (item.breastVolumeMl > 0) {
        hasBreastVolume = true;
      }
      if (item.unit === 'oz') {
        ozTotal += item.displayVolume;
        hasOz = true;
      } else {
        mlTotal += item.displayVolume;
        hasMl = true;
      }
    }
    const roundedTotalMl = round1(totalMl);
    days.push({
      dateKey,
      entries: sorted,
      totalMl: roundedTotalMl,
      mlTotal: Math.round(mlTotal * 100) / 100,
      ozTotal: Math.round(ozTotal * 100) / 100,
      hasMl,
      hasOz,
      hasPending,
      hasUnknown,
      bottleTotalMl: round1(bottleTotalMl),
      breastTotalMl: round1(breastTotalMl),
      hasBreastVolume,
      breastMinutesTotal,
      band: volumeBand(roundedTotalMl),
    });
  }

  days.sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  return days;
}

/** Return the most recent entry by `at`, or `null` if none. */
export function latestEntry<T extends BabyLogEntry>(entries: readonly T[]): T | null {
  let latest: T | null = null;
  let latestMs = -Infinity;
  for (const entry of entries) {
    const ms = new Date(entry.at).getTime();
    if (!Number.isNaN(ms) && ms > latestMs) {
      latestMs = ms;
      latest = entry;
    }
  }
  return latest;
}

/** Human-readable elapsed duration since `iso`. */
export function formatElapsedSince(
  iso: string,
  now: Date = new Date(),
): { label: string; minutes: number } {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return { label: '', minutes: 0 };
  const diffMs = Math.max(0, now.getTime() - then);
  const totalMinutes = Math.floor(diffMs / 60_000);

  if (totalMinutes < 1) return { label: 'Just now', minutes: 0 };
  if (totalMinutes < 60) return { label: `${totalMinutes}m ago`, minutes: totalMinutes };

  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours < 24) {
    return {
      label: mins === 0 ? `${hours}h ago` : `${hours}h ${mins}m ago`,
      minutes: totalMinutes,
    };
  }

  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return {
    label: remHours === 0 ? `${days}d ago` : `${days}d ${remHours}h ago`,
    minutes: totalMinutes,
  };
}

/**
 * Plain-text summary for one log kind (`Feeding` or `Pumping`), formatted to
 * share with a pediatrician or lactation nurse without converting units.
 */
export function formatLogSummary(
  title: string,
  unitSingular: string,
  unitPlural: string,
  days: readonly BabyDay[],
): string {
  if (days.length === 0) return `${title} — no entries recorded.`;

  const lines: string[] = [title, ''];
  for (const day of days) {
    const items = day.entries
      .map((e) => {
        const meta: string[] = [];
        if (e.volumeStatus === 'recorded' && e.breastDisplayVolume > 0) {
          if (e.bottleDisplayVolume > 0) {
            meta.push(
              `${formatVolume(e.bottleDisplayVolume)} bottle + ${formatVolume(
                e.breastDisplayVolume,
              )} breast`,
            );
          } else {
            meta.push('breast');
          }
        }
        if (e.breast_minutes != null && e.breast_minutes > 0) {
          meta.push(`${e.breast_minutes}m breast`);
        }
        if (e.duration_minutes != null && e.duration_minutes > 0) {
          meta.push(`${e.duration_minutes}m`);
        }
        const suffix = meta.length > 0 ? ` (${meta.join(', ')})` : '';
        if (e.volumeStatus === 'pending') {
          return `${formatCompactTime(e.at)} (needs vol)${suffix}`;
        }
        if (e.volumeStatus === 'unknown') {
          return `${formatCompactTime(e.at)} (forgotten)${suffix}`;
        }
        return `${formatCompactTime(e.at)} ${formatVolume(e.displayVolume)}${unitLabel(e.unit)}${suffix}`;
      })
      .join(', ');
    const breakout = formatDayBreakout(day);
    const breakoutPart = breakout ? ` [${breakout}]` : '';
    lines.push(
      `${formatShortDate(day.dateKey)}: ${formatDayTotal(day)}${breakoutPart} (${
        day.entries.length
      } ${day.entries.length === 1 ? unitSingular : unitPlural}) — ${items}`,
    );
  }
  return lines.join('\n');
}

/**
 * Format a duration in whole seconds concisely (`45s`, `2m`, `2m 35s`, `1h 5m`).
 */
export function formatDurationSeconds(totalSeconds: number): string {
  const clamped = Math.max(0, Math.round(totalSeconds));
  if (clamped < 60) return `${clamped}s`;

  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;

  if (hours > 0) {
    if (minutes === 0 && seconds === 0) return `${hours}h`;
    if (seconds === 0) return `${hours}h ${minutes}m`;
    return `${hours}h ${minutes}m ${seconds}s`;
  }
  return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
}

/** Group tummy time sessions by local calendar day (days newest-first, sessions chronological). */
export function groupTummyTimeByDay(sessions: readonly TummyTimeSession[]): TummyTimeDay[] {
  const byDay = new Map<string, TummyTimeSession[]>();

  for (const session of sessions) {
    const key = localDateKey(session.started_at);
    if (!key) continue;
    const list = byDay.get(key);
    if (list) list.push(session);
    else byDay.set(key, [session]);
  }

  const days: TummyTimeDay[] = [];
  for (const [dateKey, list] of byDay.entries()) {
    const sorted = [...list].sort(
      (a, b) => new Date(a.started_at).getTime() - new Date(b.started_at).getTime(),
    );
    const totalSeconds = sorted.reduce((sum, s) => sum + Math.max(0, Math.round(s.duration_seconds)), 0);
    days.push({ dateKey, sessions: sorted, totalSeconds });
  }

  days.sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  return days;
}

/** Plain-text tummy time summary for sharing with a pediatrician. */
export function formatTummyTimeSummary(days: readonly TummyTimeDay[]): string {
  if (days.length === 0) return 'Tummy Time — no sessions recorded.';

  const lines: string[] = ['Tummy Time', ''];
  for (const day of days) {
    const items = day.sessions
      .map((s) => `${formatCompactTime(s.started_at)} ${formatDurationSeconds(s.duration_seconds)}`)
      .join(', ');
    lines.push(
      `${formatShortDate(day.dateKey)}: ${formatDurationSeconds(day.totalSeconds)} (${
        day.sessions.length
      } ${day.sessions.length === 1 ? 'session' : 'sessions'}) — ${items}`,
    );
  }
  return lines.join('\n');
}

/**
 * Deterministic AEP-valid record id for a daily vitamin D dose (`d-YYYY-MM-DD`).
 * Starts with a letter to satisfy AEP-122 id syntax and prevents concurrent
 * devices from creating two records for the same calendar day.
 */
export function vitaminDRecordId(dateKey: string): string {
  return `d-${dateKey}`;
}

/** Return the local calendar date key one day before `dateKey` (`YYYY-MM-DD`). */
export function previousDateKey(dateKey: string): string {
  const parts = dateKey.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateKey;
  const d = new Date(parts[0], parts[1] - 1, parts[2] - 1);
  return localDateKey(d);
}

/** Format an ISO timestamp as local `HH:mm` for `<input type="time">`. */
export function toLocalTimeInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Combine a local `YYYY-MM-DD` date key and `HH:mm` time into a UTC ISO string. */
export function fromDateAndLocalTime(dateKey: string, timeValue: string): string | null {
  if (!dateKey || !timeValue) return null;
  const dateParts = dateKey.split('-').map(Number);
  const timeParts = timeValue.split(':').map(Number);
  if (
    dateParts.length !== 3 ||
    timeParts.length < 2 ||
    dateParts.some((n) => !Number.isFinite(n)) ||
    timeParts.some((n) => !Number.isFinite(n))
  ) {
    return null;
  }
  const d = new Date(dateParts[0], dateParts[1] - 1, dateParts[2], timeParts[0], timeParts[1], 0, 0);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

/**
 * Deduplicate vitamin D doses by calendar `date` (keeping at most one per day,
 * preferring a record with a recorded `administered_at` timestamp) and sort
 * newest date first.
 */
export function dedupeVitaminDDoses(doses: readonly VitaminDDose[]): VitaminDDose[] {
  const byDate = new Map<string, VitaminDDose>();
  for (const dose of doses) {
    if (!dose.date) continue;
    const existing = byDate.get(dose.date);
    if (!existing || (!existing.administered_at && dose.administered_at)) {
      byDate.set(dose.date, dose);
    }
  }
  return Array.from(byDate.values()).sort((a, b) => b.date.localeCompare(a.date));
}

/** Plain-text vitamin D summary for sharing with a pediatrician. */
export function formatVitaminDSummary(doses: readonly VitaminDDose[]): string {
  const unique = dedupeVitaminDDoses(doses);
  if (unique.length === 0) return 'Vitamin D — no doses recorded.';

  const lines: string[] = ['Vitamin D', ''];
  for (const dose of unique) {
    const timePart = dose.administered_at ? ` (${formatCompactTime(dose.administered_at)})` : '';
    const notesPart = dose.notes ? ` — ${dose.notes}` : '';
    lines.push(`${formatShortDate(dose.date)}: Given${timePart}${notesPart}`);
  }
  return lines.join('\n');
}
