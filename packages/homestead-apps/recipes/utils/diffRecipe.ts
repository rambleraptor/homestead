/**
 * What changed between two versions of a recipe, for the history and compare
 * views: ingredients matched by name (so "1 cup sugar" → "3/4 cup sugar" is
 * one change, not a removal and an addition), steps lined up in order with the
 * changed words marked, and the times and servings side by side.
 */

import { decimalToFraction } from '@rambleraptor/homestead-core/shared/utils/fractionUtils';
import type { RecipeBody, RecipeIngredient } from '../types';

/** One ingredient as a person would write it. */
export function ingredientLine(ing: RecipeIngredient): string {
  const raw = ing.raw?.trim();
  if (raw) return raw;
  const qty = ing.qty > 0 ? decimalToFraction(ing.qty) : '';
  const parts = [qty, ing.unit?.trim(), ing.item?.trim()].filter(Boolean).join(' ');
  return ing.notes?.trim() ? `${parts} (${ing.notes.trim()})` : parts;
}

/** A word-level piece of a changed line. */
export interface WordPart {
  text: string;
  kind: 'same' | 'added' | 'removed';
}

export type LineChange =
  | { kind: 'same'; text: string; group?: string }
  | { kind: 'added'; text: string; group?: string }
  | { kind: 'removed'; text: string; group?: string }
  | { kind: 'changed'; from: string; to: string; words: WordPart[]; group?: string };

export interface FieldChange {
  field: 'prep_time' | 'cook_time' | 'servings' | 'method';
  label: string;
  from?: string;
  to?: string;
}

export interface RecipeDiff {
  ingredients: LineChange[];
  steps: LineChange[];
  fields: FieldChange[];
  /** How many lines and fields differ — 0 when the two are the same. */
  count: number;
}

const FIELD_LABELS: Record<FieldChange['field'], string> = {
  prep_time: 'Prep time',
  cook_time: 'Cook time',
  servings: 'Servings',
  method: 'Notes',
};

/** Longest-common-subsequence alignment of two lists by `same`. */
function align<T>(a: T[], b: T[], same: (x: T, y: T) => boolean): Array<[T | null, T | null]> {
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = same(a[i], b[j]) ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: Array<[T | null, T | null]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (same(a[i], b[j])) {
      out.push([a[i++], b[j++]]);
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      out.push([a[i++], null]);
    } else {
      out.push([null, b[j++]]);
    }
  }
  while (i < n) out.push([a[i++], null]);
  while (j < m) out.push([null, b[j++]]);
  return out;
}

/** Changed words within a line. */
export function diffWords(from: string, to: string): WordPart[] {
  const tokens = (s: string) => s.split(/(\s+)/).filter((t) => t.length > 0);
  const parts: WordPart[] = [];
  for (const [a, b] of align(tokens(from), tokens(to), (x, y) => x === y)) {
    const part: WordPart =
      a !== null && b !== null ? { text: a, kind: 'same' } : a !== null ? { text: a, kind: 'removed' } : { text: b!, kind: 'added' };
    const last = parts[parts.length - 1];
    if (last && last.kind === part.kind) last.text += part.text;
    else parts.push(part);
  }
  return parts;
}

/**
 * Fold a removal next to an addition into one change when the two are close
 * enough to be the same line edited: `similar` decides.
 */
function pairUp<T>(
  aligned: Array<[T | null, T | null]>,
  similar: (from: T, to: T) => boolean,
  text: (x: T) => string,
  group: (x: T) => string | undefined,
): LineChange[] {
  const out: LineChange[] = [];
  let k = 0;
  while (k < aligned.length) {
    const [a, b] = aligned[k];
    if (a !== null && b !== null) {
      out.push({ kind: 'same', text: text(b), group: group(b) });
      k++;
      continue;
    }
    // A run of removals and additions between two unchanged lines.
    const removed: T[] = [];
    const added: T[] = [];
    while (k < aligned.length && (aligned[k][0] === null || aligned[k][1] === null)) {
      if (aligned[k][0] !== null) removed.push(aligned[k][0]!);
      else added.push(aligned[k][1]!);
      k++;
    }
    const used = new Set<number>();
    const pending: LineChange[] = [];
    for (const to of added) {
      const match = removed.findIndex((from, idx) => !used.has(idx) && similar(from, to));
      if (match >= 0) {
        used.add(match);
        const from = removed[match];
        pending.push({
          kind: 'changed',
          from: text(from),
          to: text(to),
          words: diffWords(text(from), text(to)),
          group: group(to),
        });
      } else {
        pending.push({ kind: 'added', text: text(to), group: group(to) });
      }
    }
    removed.forEach((from, idx) => {
      if (!used.has(idx)) out.push({ kind: 'removed', text: text(from), group: group(from) });
    });
    out.push(...pending);
  }
  return out;
}

const normName = (s: string | undefined) => (s ?? '').trim().toLowerCase();

/**
 * Two step texts are "the same step, edited" when half their words survive —
 * or when one is the other extended ("Melt the butter." → "Melt the butter,
 * then brown it."): most of the shorter one's words, at least two, carry over.
 */
function similarText(a: string, b: string): boolean {
  const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]+/g) ?? []);
  const wa = words(a);
  const wb = words(b);
  if (wa.size === 0 || wb.size === 0) return false;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  if (shared / Math.max(wa.size, wb.size) >= 0.5) return true;
  return shared >= 2 && shared / Math.min(wa.size, wb.size) >= 0.75;
}

/** What changed from `from` to `to`. */
export function diffRecipe(from: RecipeBody, to: RecipeBody): RecipeDiff {
  const ingredients = pairUp(
    align(from.parsed_ingredients ?? [], to.parsed_ingredients ?? [], (a, b) => ingredientLine(a) === ingredientLine(b) && (a.group ?? '') === (b.group ?? '')),
    (a, b) => (normName(a.item) !== '' && normName(a.item) === normName(b.item)) || similarText(ingredientLine(a), ingredientLine(b)),
    ingredientLine,
    (ing) => ing.group || undefined,
  );

  const steps = pairUp(
    align(from.steps ?? [], to.steps ?? [], (a, b) => a.trim() === b.trim()),
    similarText,
    (s) => s,
    () => undefined,
  );

  const fields: FieldChange[] = [];
  for (const field of ['prep_time', 'cook_time', 'servings', 'method'] as const) {
    const a = from[field]?.trim() || undefined;
    const b = to[field]?.trim() || undefined;
    if (a !== b) fields.push({ field, label: FIELD_LABELS[field], from: a, to: b });
  }

  const count =
    ingredients.filter((c) => c.kind !== 'same').length +
    steps.filter((c) => c.kind !== 'same').length +
    fields.length;
  return { ingredients, steps, fields, count };
}

/** "2 ingredients, 1 step changed" — a revision's summary when it has no note. */
export function summarizeDiff(diff: RecipeDiff): string {
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  const ing = diff.ingredients.filter((c) => c.kind !== 'same').length;
  const steps = diff.steps.filter((c) => c.kind !== 'same').length;
  const parts = [
    ing > 0 ? n(ing, 'ingredient', 'ingredients') : null,
    steps > 0 ? n(steps, 'step', 'steps') : null,
    ...diff.fields.map((f) => f.label.toLowerCase()),
  ].filter((p): p is string => p !== null);
  if (parts.length === 0) return 'No changes';
  return `Changed ${parts.join(', ')}`;
}
