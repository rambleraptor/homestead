/**
 * Per-device preferred entry unit (`ml` or `oz`), stored separately for
 * feeding and pumping in `localStorage` so parents can track e.g. bottles in
 * `oz` and pumping in `mL` (or flip either anytime with one tap).
 */

import { useCallback, useEffect, useState } from 'react';
import type { BabyLogKind, VolumeUnit } from '../types';

const STORAGE_PREFIX = 'homestead:baby:unit:';
const UNIT_EVENT = 'homestead:baby:unit-change';

function storageKey(kind: BabyLogKind): string {
  return `${STORAGE_PREFIX}${kind}`;
}

function readUnit(kind: BabyLogKind): VolumeUnit {
  try {
    const raw = window.localStorage.getItem(storageKey(kind));
    return raw === 'oz' ? 'oz' : 'ml';
  } catch {
    return 'ml';
  }
}

function writeUnit(kind: BabyLogKind, unit: VolumeUnit): void {
  try {
    window.localStorage.setItem(storageKey(kind), unit);
  } catch {
    // Ignore storage failures in restricted environments.
  }
  window.dispatchEvent(new Event(UNIT_EVENT));
}

export function usePreferredUnit(kind: BabyLogKind): [VolumeUnit, (next: VolumeUnit) => void] {
  const [unit, setUnitState] = useState<VolumeUnit>(() => readUnit(kind));

  useEffect(() => {
    setUnitState(readUnit(kind));
    const sync = () => setUnitState(readUnit(kind));
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === storageKey(kind)) sync();
    };
    window.addEventListener(UNIT_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(UNIT_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, [kind]);

  const setUnit = useCallback(
    (next: VolumeUnit) => {
      setUnitState(next);
      writeUnit(kind, next);
    },
    [kind],
  );

  return [unit, setUnit];
}
