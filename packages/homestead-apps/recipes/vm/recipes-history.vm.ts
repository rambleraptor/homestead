/**
 * Recipe history, on the VM tier: every edit to what a recipe says to cook is
 * saved as a revision (a server-side resource sync, so these poll while it
 * runs after the write); the recipe page shows the current version, opens
 * older ones, compares them with now, and restores them; and the edit box
 * turns "what we changed" into an edit through the AI stub.
 */

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { bootHomestead, type Harness } from '@rambleraptor/homestead-test-harness/vm/boot';
import { e2eClient } from '../../../../tests/e2e/utils/aepbase-helpers';
import { RECIPE_EDIT_MARKERS } from '../../../../tests/e2e/config/ai-stub';
import { RecipesPage } from '../e2e/RecipesPage';
import { RecipeHistoryPage } from '../e2e/RecipeHistoryPage';
import {
  createRecipe,
  historyCookies,
  listRecipeRevisions,
  updateRecipe,
} from '../e2e/helpers';

const numbers = async (token: string, id: string) =>
  (await listRecipeRevisions(token, id)).map((r) => r.number);

/** The cookies with less sugar, as a quick edit from another device. */
const lessSugar = {
  parsed_ingredients: [
    { item: 'flour', qty: 2.25, unit: 'cups', raw: '2 1/4 cups flour' },
    { item: 'sugar', qty: 0.75, unit: 'cup', raw: '3/4 cup sugar' },
    { item: 'butter', qty: 1, unit: 'cup', raw: '1 cup butter' },
  ],
};

describe('Recipe history', () => {
  let h: Harness;
  let recipes: RecipesPage;
  let history: RecipeHistoryPage;
  let token: string;

  beforeEach(async () => {
    h = await bootHomestead();
    ({ token } = await h.loginAs(h.admin));
    recipes = new RecipesPage(h.driver);
    history = new RecipeHistoryPage(h.driver);
  });

  afterEach(async () => {
    await h.close();
  });

  test('a new recipe saves its original, and shows no history until it changes', async () => {
    const recipe = await createRecipe(token, historyCookies);
    await expect.poll(() => numbers(token, recipe.id), { timeout: 5000 }).toEqual([1]);

    await recipes.gotoRecipe(recipe.id);
    await recipes.expectRecipeViewStep('Chill the dough for 30 minutes.');
    await history.expectNoHistoryBar();
  });

  test('the edit box proposes an edit, and saving it records a revision with its note', async () => {
    const recipe = await createRecipe(token, historyCookies);
    await expect.poll(() => numbers(token, recipe.id), { timeout: 5000 }).toEqual([1]);

    await recipes.gotoRecipe(recipe.id);
    await history.describeChange(`browned the butter, less sugar ${RECIPE_EDIT_MARKERS.edit}`);
    await history.expectProposedChange('changed', '3/4 cup sugar');
    await history.expectProposedChange('added', 'Cook the butter until nutty and brown');
    await history.expectProposedNote('Brown the butter; less sugar; chill overnight');
    await history.setProposedNote('Browned butter, less sugar (too sweet)');
    await history.saveProposal();

    await recipes.expectRecipeViewStep('Chill the dough overnight.');
    await recipes.expectRecipeViewIngredient('sugar');
    await history.expectCurrentRevision(2);

    const revisions = await listRecipeRevisions(token, recipe.id);
    expect(revisions.map((r) => [r.number, r.note ?? null])).toEqual([
      [1, null],
      [2, 'Browned butter, less sugar (too sweet)'],
    ]);
    expect(revisions[1].author).toBe(`users/${h.admin.id}`);
    // The note went into the history, not onto the recipe.
    await expect
      .poll(async () => (await e2eClient(token).collection<{ change_note?: string | null }>('recipes').get(recipe.id)).change_note ?? null, { timeout: 5000 })
      .toBeNull();
  });

  test('the edit box says so when there is nothing to change, and saves nothing', async () => {
    const recipe = await createRecipe(token, historyCookies);
    await expect.poll(() => numbers(token, recipe.id), { timeout: 5000 }).toEqual([1]);

    await recipes.gotoRecipe(recipe.id);
    await history.describeChange(`it was great ${RECIPE_EDIT_MARKERS.none}`);
    await h.driver
      .expect(h.driver.getByTestId('recipe-edit-box-problem'))
      .toContainText("doesn't describe a change");
    await h.driver.expect(h.driver.getByTestId('recipe-edit-box-save')).toBeHidden();
    await history.discardProposal();
    expect(await numbers(token, recipe.id)).toEqual([1]);
  });

  test('opens the original, compares it with now, and restores it as a new revision', async () => {
    const recipe = await createRecipe(token, historyCookies);
    await expect.poll(() => numbers(token, recipe.id), { timeout: 5000 }).toEqual([1]);
    await updateRecipe(token, recipe.id, { ...lessSugar, change_note: 'Less sugar' });
    await expect.poll(() => numbers(token, recipe.id), { timeout: 5000 }).toEqual([1, 2]);

    await recipes.gotoRecipe(recipe.id);
    await history.expectCurrentRevision(2);

    await history.openChanges();
    await history.expectComparing('the original');
    await history.expectComparedChange('changed', '3/4 cup sugar');
    await history.expectEditBoxHidden();

    await history.backToOurWay();
    await history.openOriginal();
    await history.expectViewing('the original');
    await recipes.expectRecipeViewIngredient('sugar');
    await h.driver.expect(h.driver.getByTestId('recipe-view-ingredients')).toContainText('1');

    await history.restore();
    await history.expectCurrentRevision(3);
    await expect.poll(() => numbers(token, recipe.id), { timeout: 5000 }).toEqual([1, 2, 3]);
    const revisions = await listRecipeRevisions(token, recipe.id);
    expect(revisions[2].note).toBe('Restored the original');
    expect(revisions[2].parsed_ingredients.map((i) => i.raw)).toContain('1 cup sugar');
  });

  test('lists the history with notes, and a summary for an edit without one', async () => {
    const recipe = await createRecipe(token, historyCookies);
    await expect.poll(() => numbers(token, recipe.id), { timeout: 5000 }).toEqual([1]);
    await updateRecipe(token, recipe.id, { ...lessSugar, change_note: 'Less sugar' });
    await expect.poll(() => numbers(token, recipe.id), { timeout: 5000 }).toEqual([1, 2]);
    // Someone else's edit never folds into another person's revision.
    const samToken = h.householdMember.token;
    await updateRecipe(samToken, recipe.id, {
      steps: [...historyCookies.steps!.slice(0, 3), 'Bake at 375F for 10 minutes.'],
    });
    await expect.poll(() => numbers(token, recipe.id), { timeout: 5000 }).toEqual([1, 2, 3]);

    await recipes.gotoRecipe(recipe.id);
    await history.openHistory();
    await history.expectHistoryEntries(3);
    await history.expectHistoryEntry(3, 'Changed 1 step');
    await history.expectHistoryEntry(3, 'Current');
    await history.expectHistoryEntry(2, 'Less sugar');
    await history.expectHistoryEntry(1, 'Original');

    await history.viewRevision(2);
    await history.expectViewing('revision #2');
    await recipes.expectRecipeViewStep('Bake at 350F for 12 minutes.');
  });

  test("quick edits by one person fold into one revision; a note starts a new one", async () => {
    const recipe = await createRecipe(token, historyCookies);
    await expect.poll(() => numbers(token, recipe.id), { timeout: 5000 }).toEqual([1]);

    await updateRecipe(token, recipe.id, lessSugar);
    await expect.poll(() => numbers(token, recipe.id), { timeout: 5000 }).toEqual([1, 2]);
    await updateRecipe(token, recipe.id, { servings: '24 cookies' });
    await expect
      .poll(async () => (await listRecipeRevisions(token, recipe.id)).map((r) => (r as { servings?: string }).servings ?? null), { timeout: 5000 })
      .toEqual([null, '24 cookies']);

    await updateRecipe(token, recipe.id, { cook_time: '12 mins', change_note: 'Timed it' });
    await expect.poll(() => numbers(token, recipe.id), { timeout: 5000 }).toEqual([1, 2, 3]);
  });

  test('edits to the title or tags are not history', async () => {
    const recipe = await createRecipe(token, historyCookies);
    await expect.poll(() => numbers(token, recipe.id), { timeout: 5000 }).toEqual([1]);
    await updateRecipe(token, recipe.id, { title: 'Brown Butter Cookies', tags: ['dessert'] });
    // A later edit that is history lands as #2: the title change made none.
    await updateRecipe(token, recipe.id, { ...lessSugar, change_note: 'Less sugar' });
    await expect.poll(() => numbers(token, recipe.id), { timeout: 5000 }).toEqual([1, 2]);
  });

  test('a recipe with no history yet saves what it said as the original on its first edit', async () => {
    const recipe = await createRecipe(token, historyCookies);
    await expect.poll(() => numbers(token, recipe.id), { timeout: 5000 }).toEqual([1]);
    // As if the recipe predated history.
    const revisions = e2eClient(token).collection('recipes').record(recipe.id).collection('revisions');
    for (const rev of await listRecipeRevisions(token, recipe.id)) await revisions.record(rev.id).delete();

    await updateRecipe(token, recipe.id, { ...lessSugar, change_note: 'Less sugar' });
    await expect.poll(() => numbers(token, recipe.id), { timeout: 5000 }).toEqual([1, 2]);
    const [original, edit] = await listRecipeRevisions(token, recipe.id);
    expect(original.parsed_ingredients.map((i) => i.raw)).toContain('1 cup sugar');
    expect(edit.parsed_ingredients.map((i) => i.raw)).toContain('3/4 cup sugar');
  });
});
