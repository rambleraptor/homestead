/**
 * Baby E2E helpers — seed and inspect `feeding-sessions` and `pumping-sessions`
 * via the aepbase REST API.
 */

import { e2eClient } from '../../../../tests/e2e/utils/aepbase-helpers';

export interface PumpingSessionRecord {
  id: string;
  pumped_at: string;
  volume_ml: number;
  unit?: 'ml' | 'oz';
  volume_oz?: number;
  volume_status?: 'recorded' | 'pending' | 'unknown';
  notes?: string;
}

export type PumpingSessionSeed = Omit<PumpingSessionRecord, 'id'>;

export interface FeedingSessionRecord {
  id: string;
  fed_at: string;
  volume_ml: number;
  unit?: 'ml' | 'oz';
  volume_oz?: number;
  volume_status?: 'recorded' | 'pending' | 'unknown';
  duration_minutes?: number;
  breast_minutes?: number;
  breast_volume_ml?: number;
  breast_volume_oz?: number;
  notes?: string;
}

export type FeedingSessionSeed = Omit<FeedingSessionRecord, 'id'>;

export async function createPumpingSession(
  token: string,
  data: PumpingSessionSeed,
): Promise<PumpingSessionRecord> {
  return e2eClient(token).collection<PumpingSessionRecord>('pumping-sessions').create(data);
}

export async function listPumpingSessions(token: string): Promise<PumpingSessionRecord[]> {
  return e2eClient(token).collection<PumpingSessionRecord>('pumping-sessions').listAll();
}

export async function getPumpingSession(
  token: string,
  id: string,
): Promise<PumpingSessionRecord> {
  return e2eClient(token).collection<PumpingSessionRecord>('pumping-sessions').get(id);
}

export async function createFeedingSession(
  token: string,
  data: FeedingSessionSeed,
): Promise<FeedingSessionRecord> {
  return e2eClient(token).collection<FeedingSessionRecord>('feeding-sessions').create(data);
}

export async function listFeedingSessions(token: string): Promise<FeedingSessionRecord[]> {
  return e2eClient(token).collection<FeedingSessionRecord>('feeding-sessions').listAll();
}

export async function getFeedingSession(
  token: string,
  id: string,
): Promise<FeedingSessionRecord> {
  return e2eClient(token).collection<FeedingSessionRecord>('feeding-sessions').get(id);
}

export interface TummyTimeSessionRecord {
  id: string;
  started_at: string;
  duration_seconds: number;
  notes?: string;
}

export type TummyTimeSessionSeed = Omit<TummyTimeSessionRecord, 'id'>;

export async function createTummyTimeSession(
  token: string,
  data: TummyTimeSessionSeed,
): Promise<TummyTimeSessionRecord> {
  return e2eClient(token).collection<TummyTimeSessionRecord>('tummy-time-sessions').create(data);
}

export async function listTummyTimeSessions(token: string): Promise<TummyTimeSessionRecord[]> {
  return e2eClient(token).collection<TummyTimeSessionRecord>('tummy-time-sessions').listAll();
}

export async function getTummyTimeSession(
  token: string,
  id: string,
): Promise<TummyTimeSessionRecord> {
  return e2eClient(token).collection<TummyTimeSessionRecord>('tummy-time-sessions').get(id);
}

export interface BabyTimerRecord {
  id: string;
  kind: 'feeding' | 'tummy-time';
  started_at: string;
  stopped_at?: string | null;
}

export type BabyTimerSeed = Omit<BabyTimerRecord, 'id'>;

export async function createBabyTimer(
  token: string,
  data: BabyTimerSeed,
): Promise<BabyTimerRecord> {
  return e2eClient(token).collection<BabyTimerRecord>('baby-timers').create(data);
}

export async function listBabyTimers(token: string): Promise<BabyTimerRecord[]> {
  return e2eClient(token).collection<BabyTimerRecord>('baby-timers').listAll();
}

export interface VitaminDDoseRecord {
  id: string;
  date: string;
  administered_at?: string | null;
  notes?: string;
}

export type VitaminDDoseSeed = Omit<VitaminDDoseRecord, 'id'>;

export async function createVitaminDDose(
  token: string,
  data: VitaminDDoseSeed,
  id?: string,
): Promise<VitaminDDoseRecord> {
  return e2eClient(token)
    .collection<VitaminDDoseRecord>('vitamin-d-doses')
    .create(data, id ? { id } : undefined);
}

export async function listVitaminDDoses(token: string): Promise<VitaminDDoseRecord[]> {
  return e2eClient(token).collection<VitaminDDoseRecord>('vitamin-d-doses').listAll();
}

export async function getVitaminDDose(token: string, id: string): Promise<VitaminDDoseRecord> {
  return e2eClient(token).collection<VitaminDDoseRecord>('vitamin-d-doses').get(id);
}
