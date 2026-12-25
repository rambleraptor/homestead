/**
 * Recipes App Types
 */

export interface RecipeIngredient {
  item: string;
  qty: number;
  unit: string;
  /**
   * Substitutions or other context that isn't part of the ingredient name —
   * e.g. "or 8 thighs, 4 breasts" for "1 whole chicken (or 8 thighs, 4
   * breasts)". Importers extract parenthetical asides here; absent when the
   * ingredient has no note.
   */
  notes?: string;
  raw: string;
  /**
   * Section heading the ingredient is listed under — e.g. "For the sauce" in
   * a two-component recipe. The view renders ingredients sharing a group under
   * one heading; absent for recipes without sections.
   */
  group?: string;
}

/**
 * Recipe record from aepbase.
 *
 * Matches the schema in packages/homestead-apps/recipes/resources.ts.
 * `created_by` holds the aepbase resource path of the author (`users/{id}`).
 */
export interface Recipe {
  id: string;
  path: string;
  title: string;
  source_pointer?: string;
  parsed_ingredients: RecipeIngredient[];
  steps?: string[];
  method?: string;
  prep_time?: string;
  cook_time?: string;
  servings?: string;
  tags?: string[];
  /**
   * File-field pointer for the recipe photo. On read, aepbase echoes back a
   * `:download` URL string; the bytes are fetched via `useRecipeImageUrl`.
   */
  image?: string;
  created_by?: string;
  /** Write-only in practice: the history sync records it with the edit, then clears it. */
  change_note?: string | null;
  create_time: string;
  update_time: string;
}

/** What a recipe says to cook — the part its history snapshots. */
export interface RecipeBody {
  parsed_ingredients: RecipeIngredient[];
  steps?: string[];
  method?: string;
  prep_time?: string;
  cook_time?: string;
  servings?: string;
}

/**
 * One version in a recipe's history (`recipes/{id}/revisions/{id}`), written
 * by the history sync. Revision 1 is the original.
 */
export interface RecipeRevision extends RecipeBody {
  id: string;
  path: string;
  number: number;
  note?: string | null;
  /** `users/{id}` of whoever made the edit; unset for the original. */
  author?: string | null;
  create_time: string;
  update_time: string;
}

/**
 * Form data for creating/updating recipes.
 */
export interface RecipeFormData {
  title: string;
  source_pointer?: string;
  parsed_ingredients: RecipeIngredient[];
  steps?: string[];
  method?: string;
  prep_time?: string;
  cook_time?: string;
  servings?: string;
  tags?: string[];
  /** Recipe photo to upload. Sent as a multipart file field on create. */
  image?: File | null;
  /** On an edit: what changed, recorded in the recipe's history. */
  change_note?: string;
}

/**
 * Cookbook record from aepbase — a named collection of recipes, shown to
 * people as a "collection".
 *
 * Matches the schema in `resources.ts`. `recipes` holds member recipe ids
 * (unordered); `auto` is set only on the server-kept "From social" one.
 */
export interface Cookbook {
  id: string;
  path: string;
  name: string;
  description?: string;
  recipes?: string[];
  /** Set on the server-kept "From social" cookbook; read back as null when unset. */
  auto?: 'social' | null;
  created_by?: string;
  create_time: string;
  update_time: string;
}

/** Form data for creating/updating a cookbook's own fields. */
export interface CookbookFormData {
  name: string;
  description?: string;
}
