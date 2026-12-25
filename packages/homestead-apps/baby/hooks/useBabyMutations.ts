/**
 * Feeding and pumping session mutations. Both are flat household resources
 * with no file fields, so the generic offline-capable mutation defaults handle
 * optimistic updates, cache invalidation, and `created_by`.
 */

import {
  useResourceCreate,
  useResourceDelete,
  useResourceUpdate,
} from '@rambleraptor/homestead-core/api/resourceHooks';
import type {
  BabyTimer,
  BabyTimerFormData,
  BabyTimerUpdateData,
  FeedingSession,
  FeedingSessionFormData,
  FeedingSessionUpdateData,
  PumpingSession,
  PumpingSessionFormData,
  PumpingSessionUpdateData,
  TummyTimeSession,
  TummyTimeSessionFormData,
  TummyTimeSessionUpdateData,
  VitaminDDose,
  VitaminDDoseFormData,
  VitaminDDoseUpdateData,
} from '../types';

export function useCreatePumpingSession() {
  return useResourceCreate<PumpingSession, PumpingSessionFormData>('baby', 'pumping-session');
}

export function useUpdatePumpingSession() {
  return useResourceUpdate<PumpingSession, PumpingSessionUpdateData>('baby', 'pumping-session');
}

export function useDeletePumpingSession() {
  return useResourceDelete('baby', 'pumping-session');
}

export function useCreateFeedingSession() {
  return useResourceCreate<FeedingSession, FeedingSessionFormData>('baby', 'feeding-session');
}

export function useUpdateFeedingSession() {
  return useResourceUpdate<FeedingSession, FeedingSessionUpdateData>('baby', 'feeding-session');
}

export function useDeleteFeedingSession() {
  return useResourceDelete('baby', 'feeding-session');
}

export function useCreateTummyTimeSession() {
  return useResourceCreate<TummyTimeSession, TummyTimeSessionFormData>(
    'baby',
    'tummy-time-session',
  );
}

export function useUpdateTummyTimeSession() {
  return useResourceUpdate<TummyTimeSession, TummyTimeSessionUpdateData>(
    'baby',
    'tummy-time-session',
  );
}

export function useDeleteTummyTimeSession() {
  return useResourceDelete('baby', 'tummy-time-session');
}

export function useCreateBabyTimer() {
  return useResourceCreate<BabyTimer, BabyTimerFormData>('baby', 'baby-timer');
}

export function useUpdateBabyTimer() {
  return useResourceUpdate<BabyTimer, BabyTimerUpdateData>('baby', 'baby-timer');
}

export function useDeleteBabyTimer() {
  return useResourceDelete('baby', 'baby-timer');
}

export function useCreateVitaminDDose() {
  return useResourceCreate<VitaminDDose, VitaminDDoseFormData>('baby', 'vitamin-d-dose');
}

export function useUpdateVitaminDDose() {
  return useResourceUpdate<VitaminDDose, VitaminDDoseUpdateData>('baby', 'vitamin-d-dose');
}

export function useDeleteVitaminDDose() {
  return useResourceDelete('baby', 'vitamin-d-dose');
}
