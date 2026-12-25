# Recipe history

A recipe keeps a linear history of how the household cooks it, like a Git log
without branches. The recipe page always shows the current version ("our
way"); older versions can be opened, compared with now, and restored.

## Model

- **The recipe record is the current version.** Everything that reads a
  recipe — the library, cook mode, groceries, collections, search, the
  assistant — reads it unchanged.
- **`recipe-revision`** (`recipes/{id}/revisions/{id}`) is a full snapshot of
  what the recipe says to cook: `parsed_ingredients`, `steps`, `method`,
  `prep_time`, `cook_time`, `servings` (shared with `recipe` as
  `recipeBodyFields` in `resources.ts`), plus `number` (1 = the original),
  `note` and `author`. Title, photo, tags and source describe the dish, not how
  to cook it, and aren't tracked.
- **`change_note`** on `recipe` carries a note with an edit. It is recorded on
  that edit's revision and then cleared from the recipe.

Revisions are children of the recipe, so they follow its access and are
deleted with it. They are left out of the chat and MCP tools: the assistant
edits the recipe (with a `change_note`) and the history follows.

## Recording

A resource sync on `recipe` (`recipes-history`, `syncs/record-revision.ts`)
runs after every committed create or update whose cooking content changed or
that carries a new note (`isHistoryChange`), however the write was made — the
edit form, the edit box, the assistant, an import, the API.

- A create saves revision 1, the original.
- A recipe with no revisions (it predates history) saves its pre-edit state as
  revision 1 on its first edit.
- An edit saves revision *n + 1*, unless the same person made the latest
  revision less than 10 minutes ago and this edit has no note — then it folds
  into that revision, so a run of quick fixes is one entry. Revision 1 never
  folds.
- Revision ids are derived from the recipe and the write, and a revision that
  already matches the recipe means the change was recorded, so a redelivered
  change adds nothing.

## The page

- `/recipes/{id}` — the current version, with a history line ("Our way ·
  revision #4") once there is more than one revision: Original, Changes,
  History.
- `?rev=N` — revision *N*, read-only but cookable, with Compare and Restore.
  Restoring saves that revision's contents as a new edit ("Restored revision
  #N"); history is never rewritten.
- `?compare=N` — revision *N* against now (`utils/diffRecipe.ts`: ingredients
  matched by name, steps aligned with changed words marked, times and servings
  side by side).
- `?history` — every revision, newest first, with its note or a generated
  summary ("Changed 2 steps").

The edit form has an optional "What changed?" field that becomes the
revision's note.

## The edit box

"What did you change?" sits under the history line when AI is configured.
`recipes/{id}:propose-edit` (`methods/propose-edit.ts`) sends the recipe and
the text to the model, which returns the whole recipe with only the described
changes made, plus a note. It saves nothing: the page shows the proposal as a
comparison with an editable note, and Save writes it as an ordinary edit.
Ingredient lines that come back unchanged keep their original parsed form;
new or edited ones go through the importers' `parseIngredientLine`.

## Not modeled

Branches (two ways of cooking the same dish side by side). Duplicating the
recipe covers that for now; branches could be added on top of the same
history.
