import { describe, expect, it } from 'vitest';
import { bodyOf, isHistoryChange, noteOf, sameBody, snapshotPatch } from '../history';

const recipe = {
  title: 'Cookies',
  parsed_ingredients: [{ item: 'sugar', qty: 1, unit: 'cup', raw: '1 cup sugar' }],
  steps: ['Bake.'],
  servings: '24',
};

describe('recipe history helpers', () => {
  it('snapshots only what the recipe says to cook', () => {
    expect(bodyOf(recipe)).toEqual({
      parsed_ingredients: recipe.parsed_ingredients,
      steps: ['Bake.'],
      servings: '24',
    });
  });

  it('treats unset, empty and null alike, and ignores key order', () => {
    expect(sameBody(recipe, { ...recipe, method: '', prep_time: null, title: 'Other' })).toBe(true);
    expect(
      sameBody(recipe, {
        ...recipe,
        parsed_ingredients: [{ raw: '1 cup sugar', unit: 'cup', qty: 1, item: 'sugar', notes: '' }],
      }),
    ).toBe(true);
    expect(sameBody(recipe, { ...recipe, servings: '12' })).toBe(false);
  });

  it('clears unset fields in a snapshot patch', () => {
    expect(snapshotPatch(recipe)).toEqual({
      parsed_ingredients: recipe.parsed_ingredients,
      steps: ['Bake.'],
      method: null,
      prep_time: null,
      cook_time: null,
      servings: '24',
    });
  });

  it('reads a non-blank note', () => {
    expect(noteOf({ change_note: '  Less sugar ' })).toBe('Less sugar');
    expect(noteOf({ change_note: '  ' })).toBeUndefined();
    expect(noteOf(null)).toBeUndefined();
  });

  it('decides which writes belong in the history', () => {
    const change = (record: object | null, previous: object | null, event = 'update') => ({
      event,
      record: record as Record<string, unknown> | null,
      previous: previous as Record<string, unknown> | null,
    });
    expect(isHistoryChange(change(recipe, null, 'create'))).toBe(true);
    expect(isHistoryChange(change({ ...recipe, title: 'New' }, recipe))).toBe(false);
    expect(isHistoryChange(change({ ...recipe, steps: ['Bake hot.'] }, recipe))).toBe(true);
    expect(isHistoryChange(change({ ...recipe, change_note: 'Why' }, recipe))).toBe(true);
    // A note that was already there (not yet cleared) is not news.
    expect(isHistoryChange(change({ ...recipe, change_note: 'Why' }, { ...recipe, change_note: 'Why' }))).toBe(false);
    expect(isHistoryChange(change(null, recipe, 'delete'))).toBe(false);
  });
});
