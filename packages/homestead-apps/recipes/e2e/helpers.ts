/**
 * Recipes E2E helpers — seed recipes via the aepbase REST API and the
 * sample data the recipes specs use.
 */

import { e2eClient } from '../../../../tests/e2e/utils/aepbase-helpers';

export interface RecipeIngredientInput {
  item: string;
  qty: number;
  unit: string;
  raw?: string;
  group?: string;
}

export interface CreateRecipeInput {
  title: string;
  parsed_ingredients: RecipeIngredientInput[];
  source_pointer?: string;
  method?: string;
  steps?: string[];
  prep_time?: string;
  cook_time?: string;
  servings?: string;
  tags?: string[];
}

export interface RecipeRecord {
  id: string;
  title: string;
  source_pointer?: string;
  parsed_ingredients: RecipeIngredientInput[];
  method?: string;
  steps?: string[];
  prep_time?: string;
  cook_time?: string;
  servings?: string;
  tags?: string[];
}

export async function createRecipe(
  token: string,
  data: CreateRecipeInput,
): Promise<RecipeRecord> {
  return e2eClient(token).collection<RecipeRecord>('recipes').create({
    title: data.title,
    source_pointer: data.source_pointer,
    parsed_ingredients: data.parsed_ingredients.map((ing) => ({
      ...ing,
      raw: ing.raw ?? `${ing.qty} ${ing.unit} ${ing.item}`.trim(),
    })),
    method: data.method,
    steps: data.steps,
    prep_time: data.prep_time,
    cook_time: data.cook_time,
    servings: data.servings,
    tags: data.tags,
  });
}

/** Merge-patch a recipe, as another device or the assistant would. */
export async function updateRecipe(
  token: string,
  id: string,
  patch: Partial<CreateRecipeInput> & { change_note?: string },
): Promise<RecipeRecord> {
  return e2eClient(token).collection<RecipeRecord>('recipes').record(id).update(patch);
}

export interface RecipeRevisionRecord {
  id: string;
  number: number;
  note?: string | null;
  author?: string | null;
  parsed_ingredients: RecipeIngredientInput[];
  steps?: string[];
}

/** A recipe's history, oldest first. */
export async function listRecipeRevisions(
  token: string,
  recipeId: string,
): Promise<RecipeRevisionRecord[]> {
  return e2eClient(token)
    .collection('recipes')
    .record(recipeId)
    .collection<RecipeRevisionRecord>('revisions')
    .listAll({ orderBy: 'number' });
}

/** The cookies the recipe-history specs edit (see the AI stub's `STUB_RECIPE_EDIT`). */
export const historyCookies: CreateRecipeInput = {
  title: 'Chocolate Chip Cookies',
  parsed_ingredients: [
    { item: 'flour', qty: 2.25, unit: 'cups', raw: '2 1/4 cups flour' },
    { item: 'sugar', qty: 1, unit: 'cup', raw: '1 cup sugar' },
    { item: 'butter', qty: 1, unit: 'cup', raw: '1 cup butter' },
  ],
  steps: [
    'Melt the butter.',
    'Mix in the sugar and flour.',
    'Chill the dough for 30 minutes.',
    'Bake at 350F for 12 minutes.',
  ],
};

export const testRecipes = [
  {
    title: 'Garlic Pasta',
    source_pointer: 'https://example.com/garlic-pasta',
    parsed_ingredients: [
      { item: 'spaghetti', qty: 200, unit: 'g', raw: '200g spaghetti' },
      { item: 'garlic', qty: 4, unit: 'clove', raw: '4 cloves garlic' },
      { item: 'olive oil', qty: 3, unit: 'tbsp', raw: '3 tbsp olive oil' },
    ],
    method: '1. Boil pasta. 2. Sauté garlic in oil. 3. Toss together.',
    tags: ['dinner', 'vegetarian', 'pasta'],
  },
  {
    title: 'Oat Milk Latte',
    source_pointer: 'Book: Coffee Lab pg 42',
    parsed_ingredients: [
      { item: 'oat milk', qty: 1, unit: 'cup', raw: '1 cup oat milk' },
      { item: 'espresso', qty: 2, unit: 'shot', raw: '2 shots espresso' },
    ],
    method: '1. Steam oat milk. 2. Pull espresso. 3. Pour over.',
    tags: ['drink', 'breakfast'],
  },
];

export interface CreateCookbookInput {
  name: string;
  description?: string;
  /** Recipe ids, in order. */
  recipes?: string[];
  auto?: 'social';
}

export interface CookbookRecord {
  id: string;
  name: string;
  description?: string;
  recipes?: string[];
  auto?: 'social';
}

export async function createCookbook(
  token: string,
  data: CreateCookbookInput,
): Promise<CookbookRecord> {
  return e2eClient(token).collection<CookbookRecord>('cookbooks').create({
    name: data.name,
    description: data.description,
    recipes: data.recipes ?? [],
    ...(data.auto ? { auto: data.auto } : {}),
  });
}
