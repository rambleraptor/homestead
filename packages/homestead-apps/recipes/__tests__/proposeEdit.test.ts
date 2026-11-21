import { describe, expect, it } from 'vitest';
import { proposalToBody, type RecipeEditProposal } from '../methods/propose-edit';
import type { Recipe } from '../types';

const recipe = {
  id: 'r1',
  path: 'recipes/r1',
  title: 'Cookies',
  parsed_ingredients: [
    { item: 'flour', qty: 2.25, unit: 'cups', raw: '2 1/4 cups flour', notes: 'sifted' },
    { item: 'soy sauce', qty: 1, unit: 'tbsp', raw: '1 tbsp soy sauce', group: 'Glaze' },
  ],
  steps: ['Mix.'],
  servings: '24',
  create_time: '',
  update_time: '',
} as Recipe;

const proposal = (over: Partial<RecipeEditProposal>): RecipeEditProposal => ({
  ingredients: [],
  steps: [],
  prep_time: null,
  cook_time: null,
  servings: null,
  method: null,
  note: '',
  problem: null,
  ...over,
});

describe('proposalToBody', () => {
  it('keeps unchanged ingredients exactly as they were parsed, and parses new lines', () => {
    const body = proposalToBody(
      recipe,
      proposal({
        ingredients: [
          { line: '2 1/4 cups flour', group: null },
          { line: '2 tbsp soy sauce', group: 'Glaze' },
          { line: ' ', group: null },
        ],
        steps: ['Mix.', ' ', 'Chill overnight.'],
        servings: '24',
        cook_time: ' ',
      }),
    );
    expect(body.parsed_ingredients[0]).toBe(recipe.parsed_ingredients[0]);
    expect(body.parsed_ingredients[1]).toMatchObject({ qty: 2, unit: 'tbsp', item: 'soy sauce', group: 'Glaze' });
    expect(body.parsed_ingredients).toHaveLength(2);
    expect(body.steps).toEqual(['Mix.', 'Chill overnight.']);
    expect(body.servings).toBe('24');
    expect(body).not.toHaveProperty('cook_time');
  });

  it('does not keep an ingredient that moved to another group as it was', () => {
    const body = proposalToBody(recipe, proposal({ ingredients: [{ line: '1 tbsp soy sauce', group: null }] }));
    expect(body.parsed_ingredients[0]).not.toBe(recipe.parsed_ingredients[1]);
    expect(body.parsed_ingredients[0].group).toBeUndefined();
  });
});
