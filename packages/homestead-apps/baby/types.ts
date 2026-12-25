/**
 * Baby app types (feeding & pumping sessions)
 */

export type BabyLogKind = 'feeding' | 'pumping';
export type BabyTimerKind = 'feeding' | 'tummy-time';
export type VolumeUnit = 'ml' | 'oz';
export type VolumeStatus = 'recorded' | 'pending' | 'unknown';

export interface BabyTimer {
  id: string;
  path: string;
  create_time: string;
  update_time: string;
  kind: BabyTimerKind;
  started_at: string;
  stopped_at?: string | null;
  created_by?: string;
}

export interface BabyTimerFormData {
  kind: BabyTimerKind;
  started_at: string;
  stopped_at?: string | null;
}

export interface BabyTimerUpdateData {
  started_at?: string;
  stopped_at?: string | null;
}

export interface PumpingSession {
  id: string;
  path: string;
  create_time: string;
  update_time: string;
  pumped_at: string;
  volume_ml: number;
  unit?: VolumeUnit;
  volume_oz?: number;
  volume_status?: VolumeStatus;
  notes?: string;
  created_by?: string;
}

export interface PumpingSessionFormData {
  pumped_at: string;
  volume_ml: number;
  unit?: VolumeUnit;
  volume_oz?: number;
  volume_status?: VolumeStatus;
  notes?: string;
}

export interface PumpingSessionUpdateData {
  pumped_at?: string;
  volume_ml?: number;
  unit?: VolumeUnit;
  volume_oz?: number | null;
  volume_status?: VolumeStatus;
  notes?: string | null;
}

export interface FeedingSession {
  id: string;
  path: string;
  create_time: string;
  update_time: string;
  fed_at: string;
  volume_ml: number;
  unit?: VolumeUnit;
  volume_oz?: number;
  volume_status?: VolumeStatus;
  duration_minutes?: number;
  breast_minutes?: number;
  breast_volume_ml?: number;
  breast_volume_oz?: number;
  notes?: string;
  created_by?: string;
}

export interface FeedingSessionFormData {
  fed_at: string;
  volume_ml: number;
  unit?: VolumeUnit;
  volume_oz?: number;
  volume_status?: VolumeStatus;
  duration_minutes?: number;
  breast_minutes?: number;
  breast_volume_ml?: number;
  breast_volume_oz?: number;
  notes?: string;
}

export interface FeedingSessionUpdateData {
  fed_at?: string;
  volume_ml?: number;
  unit?: VolumeUnit;
  volume_oz?: number | null;
  volume_status?: VolumeStatus;
  duration_minutes?: number | null;
  breast_minutes?: number | null;
  breast_volume_ml?: number | null;
  breast_volume_oz?: number | null;
  notes?: string | null;
}

/** Uniform view of either a feeding or pumping entry for shared list/grouping UI. */
export interface BabyLogEntry {
  id: string;
  kind: BabyLogKind;
  at: string;
  /** Canonical mL (used for pumping goal progress and daily totals). */
  volume_ml: number;
  /** Unit originally recorded for this entry (defaults to `ml` for legacy rows). */
  unit: VolumeUnit;
  /** Exact total volume in `unit` — displayed directly without converting existing records. */
  displayVolume: number;
  /** Whether volume is known, pending entry (entered as 00), or forgotten. */
  volumeStatus: VolumeStatus;
  duration_minutes?: number;
  /** Optional minutes spent on the breast (feeding only). */
  breast_minutes?: number;
  /** Portion of `volume_ml` from the breast (0 when bottle-only). */
  breastVolumeMl: number;
  /** Portion of `volume_ml` from the bottle (`volume_ml - breastVolumeMl`). */
  bottleVolumeMl: number;
  /** Breast volume in `unit` (0 when bottle-only). */
  breastDisplayVolume: number;
  /** Bottle volume in `unit` (`displayVolume - breastDisplayVolume`). */
  bottleDisplayVolume: number;
  notes?: string;
}

export interface TummyTimeSession {
  id: string;
  path: string;
  create_time: string;
  update_time: string;
  started_at: string;
  duration_seconds: number;
  notes?: string;
  created_by?: string;
}

export interface TummyTimeSessionFormData {
  started_at: string;
  duration_seconds: number;
  notes?: string;
}

export interface TummyTimeSessionUpdateData {
  started_at?: string;
  duration_seconds?: number;
  notes?: string | null;
}

export interface TummyTimeDay {
  /** Local calendar date key: YYYY-MM-DD */
  dateKey: string;
  /** Sessions on this day, ordered chronologically (earliest first). */
  sessions: TummyTimeSession[];
  /** Sum of duration_seconds across all sessions on this day. */
  totalSeconds: number;
}

export interface VitaminDDose {
  id: string;
  path: string;
  create_time: string;
  update_time: string;
  /** Local calendar date (YYYY-MM-DD). At most one dose per day. */
  date: string;
  /** Optional UTC RFC 3339 instant when the drops were given. */
  administered_at?: string | null;
  notes?: string;
  created_by?: string;
}

export interface VitaminDDoseFormData {
  /** Deterministic per-day id (`d-YYYY-MM-DD`) so concurrent taps never double-log. */
  recordId?: string;
  date: string;
  administered_at?: string;
  notes?: string;
}

export interface VitaminDDoseUpdateData {
  administered_at?: string | null;
  notes?: string | null;
}

export type VolumeBand = 'low' | 'borderline' | 'building' | 'ideal';

export interface BabyDay<T extends BabyLogEntry = BabyLogEntry> {
  /** Local calendar date key: YYYY-MM-DD */
  dateKey: string;
  /** Entries on this day, ordered chronologically (earliest first). */
  entries: T[];
  /** Sum of `volume_ml` across all entries (for pumping goal progress/band). */
  totalMl: number;
  /** Sum of entries recorded in mL (unconverted). */
  mlTotal: number;
  /** Sum of entries recorded in oz (unconverted). */
  ozTotal: number;
  /** Whether any entry on this day was recorded in mL. */
  hasMl: boolean;
  /** Whether any entry on this day was recorded in oz. */
  hasOz: boolean;
  /** Whether any entry on this day still needs its volume filled in. */
  hasPending: boolean;
  /** Whether any entry on this day has a forgotten/unknown volume. */
  hasUnknown: boolean;
  /** Bottle portion of `totalMl` across recorded entries on this day. */
  bottleTotalMl: number;
  /** Breast portion of `totalMl` across recorded entries on this day. */
  breastTotalMl: number;
  /** Whether any entry on this day recorded volume from the breast. */
  hasBreastVolume: boolean;
  /** Sum of `breast_minutes` across entries on this day. */
  breastMinutesTotal: number;
  /** Guideline band for the day's total volume (used for pumping). */
  band: VolumeBand;
}
