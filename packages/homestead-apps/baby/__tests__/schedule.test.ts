import { describe, expect, it } from 'vitest';
import {
  durationMinutesFromBounds,
  formatStopwatch,
} from '../hooks/useActiveFeedTimer';
import type {
  BabyLogEntry,
  BabyLogKind,
  FeedingSession,
  TummyTimeSession,
  VitaminDDose,
  VolumeStatus,
  VolumeUnit,
} from '../types';
import {
  dedupeVitaminDDoses,
  feedingToEntry,
  formatCompactTime,
  formatDayBreakout,
  formatDayTotal,
  formatDurationSeconds,
  formatElapsedSince,
  formatLogSummary,
  formatMilkBagLabel,
  formatMl,
  formatShortDate,
  formatTummyTimeSummary,
  formatVitaminDSummary,
  fromDateAndLocalTime,
  fromLocalDateTimeInput,
  groupEntriesByDay,
  groupTummyTimeByDay,
  latestEntry,
  localDateKey,
  ozToMl,
  previousDateKey,
  toLocalDateTimeInput,
  toLocalTimeInput,
  vitaminDRecordId,
  volumeBand,
} from '../utils/schedule';

function makeEntry(
  id: string,
  localDateTime: string,
  volume: number,
  kind: BabyLogKind = 'pumping',
  unit: VolumeUnit = 'ml',
  volumeStatus: VolumeStatus = 'recorded',
  opts?: { breastVolume?: number; breastMinutes?: number },
): BabyLogEntry {
  const totalMl = volumeStatus === 'recorded' ? (unit === 'oz' ? ozToMl(volume) : volume) : 0;
  const breastDisplayVolume =
    volumeStatus === 'recorded' && opts?.breastVolume
      ? Math.min(volume, Math.max(0, opts.breastVolume))
      : 0;
  const breastVolumeMl =
    volumeStatus === 'recorded' && breastDisplayVolume > 0
      ? Math.min(totalMl, unit === 'oz' ? ozToMl(breastDisplayVolume) : breastDisplayVolume)
      : 0;
  return {
    id,
    kind,
    at: new Date(localDateTime).toISOString(),
    volume_ml: totalMl,
    unit,
    displayVolume: volume,
    volumeStatus,
    breast_minutes: opts?.breastMinutes,
    breastVolumeMl,
    bottleVolumeMl: Math.max(0, Math.round((totalMl - breastVolumeMl) * 10) / 10),
    breastDisplayVolume,
    bottleDisplayVolume:
      volumeStatus === 'recorded'
        ? Math.max(0, Math.round((volume - breastDisplayVolume) * 100) / 100)
        : 0,
  };
}

describe('baby schedule helpers', () => {
  it('classifies daily pumping volumes against the lactation guidelines', () => {
    expect(volumeBand(0)).toBe('low');
    expect(volumeBand(349)).toBe('low');
    expect(volumeBand(350)).toBe('borderline');
    expect(volumeBand(500)).toBe('borderline');
    expect(volumeBand(501)).toBe('building');
    expect(volumeBand(606)).toBe('building');
    expect(volumeBand(749)).toBe('building');
    expect(volumeBand(750)).toBe('ideal');
    expect(volumeBand(920)).toBe('ideal');
  });

  it('groups entries by local calendar day, days newest-first and entries chronological', () => {
    const entries = [
      makeEntry('s3', '2026-12-08T19:10:00', 78),
      makeEntry('s1', '2026-12-08T00:00:00', 63),
      makeEntry('s2', '2026-12-08T08:40:00', 83),
      makeEntry('p1', '2026-12-07T22:00:00', 95),
    ];

    const days = groupEntriesByDay(entries);
    expect(days).toHaveLength(2);

    expect(days[0].dateKey).toBe('2026-12-08');
    expect(days[0].entries.map((s) => s.id)).toEqual(['s1', 's2', 's3']);
    expect(days[0].totalMl).toBe(224);
    expect(days[0].band).toBe('low');

    expect(days[1].dateKey).toBe('2026-12-07');
    expect(days[1].totalMl).toBe(95);
  });

  it('matches the paper log sample day total (606 mL across 8 pumps)', () => {
    const entries = [
      makeEntry('1', '2026-12-08T00:00:00', 63),
      makeEntry('2', '2026-12-08T03:00:00', 71),
      makeEntry('3', '2026-12-08T06:00:00', 80),
      makeEntry('4', '2026-12-08T08:40:00', 83),
      makeEntry('5', '2026-12-08T11:45:00', 90),
      makeEntry('6', '2026-12-08T13:15:00', 26),
      makeEntry('7', '2026-12-08T16:40:00', 115),
      makeEntry('8', '2026-12-08T19:10:00', 78),
    ];

    const days = groupEntriesByDay(entries);
    expect(days).toHaveLength(1);
    expect(days[0].totalMl).toBe(606);
    expect(days[0].entries).toHaveLength(8);
    expect(days[0].band).toBe('building');
  });

  it('formats compact times like the paper log', () => {
    expect(formatCompactTime(new Date('2026-12-08T00:00:00').toISOString())).toBe('12A');
    expect(formatCompactTime(new Date('2026-12-08T03:00:00').toISOString())).toBe('3A');
    expect(formatCompactTime(new Date('2026-12-08T08:40:00').toISOString())).toBe('8:40A');
    expect(formatCompactTime(new Date('2026-12-08T12:00:00').toISOString())).toBe('12P');
    expect(formatCompactTime(new Date('2026-12-08T13:15:00').toISOString())).toBe('1:15P');
    expect(formatCompactTime(new Date('2026-12-08T19:10:00').toISOString())).toBe('7:10P');
  });

  it('round-trips local datetime-local values cleanly', () => {
    const original = new Date(2026, 11, 8, 19, 10, 0, 0);
    const input = toLocalDateTimeInput(original);
    expect(input).toBe('2026-12-08T19:10');
    const iso = fromLocalDateTimeInput(input);
    expect(iso).not.toBeNull();
    expect(localDateKey(iso!)).toBe('2026-12-08');
  });

  it('formats elapsed time since last session', () => {
    const base = new Date('2026-12-08T19:10:00Z');
    expect(formatElapsedSince(base.toISOString(), new Date('2026-12-08T19:10:30Z'))).toEqual({
      label: 'Just now',
      minutes: 0,
    });
    expect(formatElapsedSince(base.toISOString(), new Date('2026-12-08T19:52:00Z'))).toEqual({
      label: '42m ago',
      minutes: 42,
    });
    expect(formatElapsedSince(base.toISOString(), new Date('2026-12-08T20:25:00Z'))).toEqual({
      label: '1h 15m ago',
      minutes: 75,
    });
    expect(formatElapsedSince(base.toISOString(), new Date('2026-12-08T22:10:00Z'))).toEqual({
      label: '3h ago',
      minutes: 180,
    });
  });

  it('finds the latest entry and formats feeding & pumping summaries', () => {
    const feeds = [
      makeEntry('1', '2026-12-08T06:00:00', 60, 'feeding'),
      makeEntry('2', '2026-12-08T09:15:00', 75.5, 'feeding'),
    ];

    expect(latestEntry(feeds)?.id).toBe('2');
    expect(formatShortDate('2026-12-08')).toBe('12/8');
    expect(formatMl(60)).toBe('60');
    expect(formatMl(75.5)).toBe('75.5');

    const summary = formatLogSummary('Feeding Log', 'feed', 'feeds', groupEntriesByDay(feeds));
    expect(summary).toContain('12/8: 135.5 mL (2 feeds)');
    expect(summary).toContain('6A 60mL, 9:15A 75.5mL');
  });

  it('formats stopwatch displays and rounds feed durations cleanly', () => {
    expect(formatStopwatch(0)).toBe('0:00');
    expect(formatStopwatch(5_000)).toBe('0:05');
    expect(formatStopwatch(14 * 60_000 + 22_000)).toBe('14:22');
    expect(formatStopwatch(3_661_000)).toBe('1:01:01');

    const start = Date.UTC(2026, 11, 9, 20, 0, 0);
    expect(durationMinutesFromBounds(start, start + 20_000)).toBeUndefined();
    expect(durationMinutesFromBounds(start, start + 45_000)).toBe(1);
    expect(durationMinutesFromBounds(start, start + 18 * 60_000)).toBe(18);
  });

  it('keeps individual entries in their recorded unit while approximating daily totals in mL', () => {
    const ozOnly = groupEntriesByDay([
      makeEntry('1', '2026-12-10T08:00:00', 2.5, 'feeding', 'oz'),
      makeEntry('2', '2026-12-10T11:00:00', 3, 'feeding', 'oz'),
    ]);
    expect(formatDayTotal(ozOnly[0])).toBe('≈163 mL');

    const mixed = groupEntriesByDay([
      makeEntry('1', '2026-12-10T08:00:00', 60, 'feeding', 'ml'),
      makeEntry('2', '2026-12-10T11:00:00', 2.5, 'feeding', 'oz'),
    ]);
    expect(formatDayTotal(mixed[0])).toBe('≈134 mL');
    expect(formatDayTotal(null)).toBe('0 mL');

    const summary = formatLogSummary('Feeding Log', 'feed', 'feeds', mixed);
    expect(summary).toContain('12/10: ≈134 mL (2 feeds) — 8A 60mL, 11A 2.5oz');
  });

  it('formats tummy time durations and groups sessions by local day', () => {
    expect(formatDurationSeconds(45)).toBe('45s');
    expect(formatDurationSeconds(120)).toBe('2m');
    expect(formatDurationSeconds(155)).toBe('2m 35s');
    expect(formatDurationSeconds(3665)).toBe('1h 1m 5s');

    const makeTummy = (id: string, localDateTime: string, secs: number): TummyTimeSession => {
      const iso = new Date(localDateTime).toISOString();
      return {
        id,
        path: `tummy-time-sessions/${id}`,
        create_time: iso,
        update_time: iso,
        started_at: iso,
        duration_seconds: secs,
      };
    };

    const days = groupTummyTimeByDay([
      makeTummy('t2', '2026-12-12T14:15:00', 155),
      makeTummy('t1', '2026-12-12T11:00:00', 90),
    ]);
    expect(days).toHaveLength(1);
    expect(days[0].sessions.map((s) => s.id)).toEqual(['t1', 't2']);
    expect(days[0].totalSeconds).toBe(245);

    const summary = formatTummyTimeSummary(days);
    expect(summary).toContain('12/12: 4m 5s (2 sessions) — 11A 1m 30s, 2:15P 2m 35s');
  });

  it('distinguishes recorded 0 mL from pending (00) placeholders and forgotten entries', () => {
    const iso = new Date('2026-12-16T18:36:00').toISOString();
    const recordedZero: FeedingSession = {
      id: 'z1',
      path: 'feeding-sessions/z1',
      create_time: iso,
      update_time: iso,
      fed_at: iso,
      volume_ml: 0,
    };
    expect(feedingToEntry(recordedZero).volumeStatus).toBe('recorded');

    const pendingRow: FeedingSession = { ...recordedZero, id: 'p1', volume_status: 'pending' };
    expect(feedingToEntry(pendingRow).volumeStatus).toBe('pending');

    const unknownRow: FeedingSession = { ...recordedZero, id: 'u1', volume_status: 'unknown' };
    expect(feedingToEntry(unknownRow).volumeStatus).toBe('unknown');

    const zeroOnlyDay = groupEntriesByDay([
      makeEntry('z1', '2026-12-16T07:00:00', 0, 'feeding', 'ml', 'recorded'),
    ]);
    expect(zeroOnlyDay[0].hasPending).toBe(false);
    expect(zeroOnlyDay[0].hasUnknown).toBe(false);
    expect(formatDayTotal(zeroOnlyDay[0])).toBe('0 mL');

    const days = groupEntriesByDay([
      makeEntry('1', '2026-12-16T08:00:00', 60, 'feeding', 'ml', 'recorded'),
      makeEntry('2', '2026-12-16T10:00:00', 0, 'feeding', 'ml', 'recorded'),
      makeEntry('3', '2026-12-16T12:00:00', 0, 'feeding', 'ml', 'pending'),
      makeEntry('4', '2026-12-16T16:00:00', 0, 'feeding', 'ml', 'unknown'),
    ]);
    expect(days[0].hasPending).toBe(true);
    expect(days[0].hasUnknown).toBe(true);
    expect(formatDayTotal(days[0])).toBe('60+ mL');

    const summary = formatLogSummary('Feeding Log', 'feed', 'feeds', days);
    expect(summary).toContain(
      '12/16: 60+ mL (4 feeds) — 8A 60mL, 10A 0mL, 12P (needs vol), 4P (forgotten)',
    );
  });

  it('formats two-line milk bag labels for pumping sessions', () => {
    expect(formatMilkBagLabel(new Date('2026-12-16T13:00:00').toISOString(), 150, 'ml')).toBe(
      '12/16 1pm\n150mL',
    );
    expect(formatMilkBagLabel(new Date('2026-12-16T00:00:00').toISOString(), 63, 'ml')).toBe(
      '12/16 12am\n63mL',
    );
    expect(formatMilkBagLabel(new Date('2026-12-16T12:00:00').toISOString(), 90, 'ml')).toBe(
      '12/16 12pm\n90mL',
    );
    expect(formatMilkBagLabel(new Date('2026-12-16T13:15:00').toISOString(), 120, 'ml')).toBe(
      '12/16 1:15pm\n120mL',
    );
    expect(formatMilkBagLabel(new Date('2027-01-05T08:05:00').toISOString(), 3.5, 'oz')).toBe(
      '1/5 8:05am\n3.5oz',
    );
  });

  it('defaults feeding volumes to bottle and computes bottle vs breast daily breakout', () => {
    const iso = new Date('2026-12-18T14:00:00').toISOString();
    const bottleOnly: FeedingSession = {
      id: 'b1',
      path: 'feeding-sessions/b1',
      create_time: iso,
      update_time: iso,
      fed_at: iso,
      volume_ml: 60,
    };
    const bottleEntry = feedingToEntry(bottleOnly);
    expect(bottleEntry.bottleVolumeMl).toBe(60);
    expect(bottleEntry.breastVolumeMl).toBe(0);
    expect(formatDayBreakout(groupEntriesByDay([bottleEntry])[0])).toBeNull();

    const combo: FeedingSession = {
      id: 'c1',
      path: 'feeding-sessions/c1',
      create_time: iso,
      update_time: iso,
      fed_at: new Date('2026-12-18T17:00:00').toISOString(),
      volume_ml: 90,
      breast_volume_ml: 30,
      breast_minutes: 15,
    };
    const comboEntry = feedingToEntry(combo);
    expect(comboEntry.bottleVolumeMl).toBe(60);
    expect(comboEntry.breastVolumeMl).toBe(30);
    expect(comboEntry.breast_minutes).toBe(15);

    const days = groupEntriesByDay([bottleEntry, comboEntry]);
    expect(days[0].totalMl).toBe(150);
    expect(days[0].bottleTotalMl).toBe(120);
    expect(days[0].breastTotalMl).toBe(30);
    expect(days[0].breastMinutesTotal).toBe(15);
    expect(formatDayBreakout(days[0])).toBe('Bottle 120 mL · Breast 30 mL · 15m on breast');

    const summary = formatLogSummary('Feeding Log', 'feed', 'feeds', days);
    expect(summary).toContain(
      '12/18: 150 mL [Bottle 120 mL · Breast 30 mL · 15m on breast] (2 feeds) — 2P 60mL, 5P 90mL (60 bottle + 30 breast, 15m breast)',
    );
  });

  it('deduplicates daily vitamin D doses, builds per-day ids, and formats summaries', () => {
    expect(vitaminDRecordId('2026-12-24')).toBe('d-2026-12-24');
    expect(previousDateKey('2026-12-24')).toBe('2026-12-23');
    expect(previousDateKey('2026-01-01')).toBe('2025-12-31');

    const morningIso = fromDateAndLocalTime('2026-12-24', '09:15');
    expect(morningIso).not.toBeNull();
    expect(toLocalTimeInput(morningIso)).toBe('09:15');
    expect(toLocalTimeInput(null)).toBe('');

    const makeDose = (
      id: string,
      date: string,
      administered_at?: string | null,
      notes?: string,
    ): VitaminDDose => ({
      id,
      path: `vitamin-d-doses/${id}`,
      create_time: '2026-12-24T17:15:00Z',
      update_time: '2026-12-24T17:15:00Z',
      date,
      administered_at,
      notes,
    });

    const unique = dedupeVitaminDDoses([
      makeDose('old-dup', '2026-12-24', null),
      makeDose('d-2026-12-23', '2026-12-23', null),
      makeDose('d-2026-12-24', '2026-12-24', morningIso, 'In bottle'),
    ]);
    expect(unique.map((d) => d.date)).toEqual(['2026-12-24', '2026-12-23']);
    expect(unique[0].id).toBe('d-2026-12-24');

    const summary = formatVitaminDSummary(unique);
    expect(summary).toContain('Vitamin D');
    expect(summary).toContain('12/24: Given (9:15A) — In bottle');
    expect(summary).toContain('12/23: Given');
  });
});
