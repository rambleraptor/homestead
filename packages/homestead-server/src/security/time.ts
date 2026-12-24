/**
 * Small ID, token, and RFC 3339 timestamp utilities shared by the Homestead
 * layer (replacing `engine/ids.ts`).
 *
 * AEP-122 IDs in `myhomestead/homestead` must be 1–63 lowercase ASCII letters,
 * digits, or hyphens, starting with a lowercase ASCII letter and not ending in
 * a hyphen.
 */

import { randomBytes } from 'node:crypto';

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

let lastIdMs = 0;
let lastIdSeq = 0;

/** Generate a lexicographically time-ordered, AEP-122 compliant ID starting with `prefix` (default `'r'`). */
export function generateId(prefix = 'r'): string {
  const now = Date.now();
  if (now === lastIdMs) {
    lastIdSeq += 1;
  } else {
    lastIdMs = now;
    lastIdSeq = 0;
  }
  const timePart = now.toString(36).padStart(9, '0');
  const seqPart = lastIdSeq.toString(36).padStart(3, '0');
  const bytes = randomBytes(4);
  let rand = '';
  for (let i = 0; i < bytes.length; i++) {
    rand += ALPHABET[bytes[i]! % ALPHABET.length];
  }
  return `${prefix}${timePart}${seqPart}${rand}`;
}

/** Generate a 256-bit URL-safe random secret/token. */
export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Current UTC timestamp in RFC 3339 seconds precision (e.g. `2026-12-23T22:00:00Z`). */
export function nowRFC3339(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Normalize an arbitrary client-supplied ID into a valid AEP-122 ID if needed
 * (lowercase, letter-prefixed, max 63 chars). Already-valid IDs pass through
 * unchanged.
 */
export function ensureAepId(id: string): string {
  const trimmed = id.trim().toLowerCase();
  if (/^[a-z][a-z0-9-]{0,62}$/.test(trimmed) && !trimmed.endsWith('-')) {
    return trimmed;
  }
  let clean = trimmed.replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '');
  if (!clean || !/^[a-z]/.test(clean)) clean = `r${clean}`;
  clean = clean.slice(0, 63).replace(/-+$/, '');
  return clean || generateId();
}
