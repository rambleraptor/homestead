import { describe, expect, it } from 'vitest';
import { diffRecipe, diffWords, ingredientLine, summarizeDiff } from '../diffRecipe';
import type { RecipeBody, RecipeIngredient } from '../../types';

const ing = (raw: string, item: string, extra: Partial<RecipeIngredient> = {}): RecipeIngredient => ({
  item,
  qty: 1,
  unit: '',
  raw,
  ...extra,
});

const cookies: RecipeBody = {
  parsed_ingredients: [ing('2 1/4 cups flour', 'flour'), ing('1 cup sugar', 'sugar'), ing('1 cup butter', 'butter')],
  steps: ['Melt the butter.', 'Mix in the sugar and flour.', 'Chill the dough for 30 minutes.', 'Bake.'],
  cook_time: '12 mins',
};

describe('ingredientLine', () => {
  it('uses the line as written, else builds one from the parts', () => {
    expect(ingredientLine(ing('1 cup sugar', 'sugar'))).toBe('1 cup sugar');
    expect(ingredientLine({ item: 'lemon', qty: 0.5, unit: '', raw: '', notes: 'zested' })).toBe('1/2 lemon (zested)');
  });
});

describe('diffRecipe', () => {
  it('finds nothing between a recipe and itself', () => {
    const diff = diffRecipe(cookies, cookies);
    expect(diff.count).toBe(0);
    expect(diff.ingredients.every((c) => c.kind === 'same')).toBe(true);
    expect(summarizeDiff(diff)).toBe('No changes');
  });

  it('shows a changed amount as one edited ingredient, matched by name', () => {
    const to = {
      ...cookies,
      parsed_ingredients: [cookies.parsed_ingredients[0], ing('3/4 cup sugar', 'sugar'), cookies.parsed_ingredients[2]],
    };
    const diff = diffRecipe(cookies, to);
    expect(diff.ingredients.map((c) => c.kind)).toEqual(['same', 'changed', 'same']);
    expect(diff.ingredients[1]).toMatchObject({ from: '1 cup sugar', to: '3/4 cup sugar' });
    expect(diff.count).toBe(1);
  });

  it('marks added and removed ingredients', () => {
    const to = {
      ...cookies,
      parsed_ingredients: [cookies.parsed_ingredients[0], cookies.parsed_ingredients[2], ing('1 pinch flaky salt', 'flaky salt')],
    };
    const kinds = diffRecipe(cookies, to).ingredients.map((c) => [c.kind, 'text' in c ? c.text : c.to]);
    expect(kinds).toEqual([
      ['same', '2 1/4 cups flour'],
      ['removed', '1 cup sugar'],
      ['same', '1 cup butter'],
      ['added', '1 pinch flaky salt'],
    ]);
  });

  it('lines up steps, marking a new one and the changed words of an edited one', () => {
    const to = {
      ...cookies,
      steps: [
        'Melt the butter.',
        'Cook the butter until nutty and brown.',
        'Mix in the sugar and flour.',
        'Chill the dough overnight.',
        'Bake.',
      ],
    };
    const diff = diffRecipe(cookies, to);
    expect(diff.steps.map((c) => c.kind)).toEqual(['same', 'added', 'same', 'changed', 'same']);
    const changed = diff.steps[3];
    expect(changed.kind === 'changed' && changed.words.filter((w) => w.kind !== 'same')).toEqual([
      { text: 'for 30 minutes.', kind: 'removed' },
      { text: 'overnight.', kind: 'added' },
    ]);
    expect(summarizeDiff(diff)).toBe('Changed 2 steps');
  });

  it('reports times, servings and notes that changed', () => {
    const diff = diffRecipe(cookies, { ...cookies, cook_time: '10 mins', servings: '24' });
    expect(diff.fields).toEqual([
      { field: 'cook_time', label: 'Cook time', from: '12 mins', to: '10 mins' },
      { field: 'servings', label: 'Servings', from: undefined, to: '24' },
    ]);
    expect(summarizeDiff(diff)).toBe('Changed cook time, servings');
  });

  it('keeps an ingredient group with each change', () => {
    const from = { parsed_ingredients: [ing('1 tbsp soy sauce', 'soy sauce', { group: 'Sauce' })] };
    const to = { parsed_ingredients: [ing('2 tbsp soy sauce', 'soy sauce', { group: 'Sauce' })] };
    expect(diffRecipe(from, to).ingredients).toEqual([
      expect.objectContaining({ kind: 'changed', group: 'Sauce' }),
    ]);
  });
});

describe('diffRecipe: an extended step', () => {
  it('reads as the same step edited, not a removal and an addition', () => {
    const diff = diffRecipe(
      { parsed_ingredients: [], steps: ['Melt the butter.', 'Bake.'] },
      { parsed_ingredients: [], steps: ['Melt the butter, then cook until nutty and brown; cool 10 minutes.', 'Bake.'] },
    );
    expect(diff.steps.map((c) => c.kind)).toEqual(['changed', 'same']);
  });

  it('does not pair unrelated short steps', () => {
    const diff = diffRecipe(
      { parsed_ingredients: [], steps: ['Bake.'] },
      { parsed_ingredients: [], steps: ['Serve warm.'] },
    );
    expect(diff.steps.map((c) => c.kind)).toEqual(['removed', 'added']);
  });
});

describe('diffWords', () => {
  it('merges runs of the same kind', () => {
    expect(diffWords('bake at 350F', 'bake at 375F')).toEqual([
      { text: 'bake at ', kind: 'same' },
      { text: '350F', kind: 'removed' },
      { text: '375F', kind: 'added' },
    ]);
  });
});
