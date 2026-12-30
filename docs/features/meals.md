# Meals & Nutrition

Track food intake with meal flag/allergen logging, imported nutrition data from Cronometer and Oura, and per-item micronutrient tracking.

## Quick Logging (Web UI)

The `/meals` page provides a day-by-day view with configurable meal slots (Breakfast, Lunch, Snack, Dinner). Each slot has:

- **Time preset buttons** -- quickly set the meal time to your default hour +/- 1
- **Meal Flag checkboxes** -- check which meal flags apply (e.g., gluten, dairy, red meat)
- **Food item chips** -- click any food item to map it to meal flags (saved globally)
- **"Logging complete" checkbox** -- mark a day as fully logged for data reliability

### Configuration (Settings page)

- **Meal Flags** -- define the areas you want to track (e.g., "gluten", "dairy", "red_meat", "legumes")
- **Meal Slots** -- define slot names and default hours (e.g., Breakfast at 7, Lunch at 12)
- **Food-to-Meal Flag Map** -- automatically built as you click food items and assign meal flags

### Meal Detail Page

Click a meal name or the "..." button on a slot row to open `/meals/:id`, where you can edit:

- Name/description
- Exact time (datetime picker)
- Notes

#### Adding food on a phone

On a wide screen **+ Add food item** adds a row to the meal. On a screen of at most 639 px, and so in the
Android app on a phone, it is a link to a page of its own, `/meals/:id/add`, headed **Add to `<meal>`** (the
meal's name, else its type). Edits of the meal that are not stored yet are stored before the page opens; when
that fails, or when a row has no amount, the meal's page stays open and says so.

The page has:

- A search field with its results listed in the page: foods, a barcode to look up, **Get the recipe from
  `<host>`** for a web address, and **+ Create** for a new food, by the same rules as the field of a row.
  After the foods come the recipes found at the person's [recipe sites](recipes.md#recipe-sites).
- **Scan barcode**, where the camera can be used, and **Paste a recipe address**, which fills the field from
  the clipboard, or focuses the field where the browser does not let the page read it.
- While the field is empty, the [recent recipes](recipes.md#recent-recipes) and the foods logged most often in
  meals of this type.

Picking a food shows its amount, starting at the food's default, with the energy and macros of it. **Add to
`<meal>`** reads the meal again, appends the food and returns to the meal, which says "`<name>` added to
`<meal>`." with **Undo**. The line goes away on the next edit. The back link and the browser's back button
return without adding.

A recipe page can also be [shared to Aurboda](recipes.md#sharing-a-page-to-aurboda) from a browser or the
Android app, which opens `/meals/share` to choose the meal it goes on.

## Data Model

Each meal has:

- `id` (UUID, client-generated for idempotent PUT)
- `time`, `meal_type`, `name`, `source`
- Macros: `calories`, `protein`, `carbs`, `fat`, `fiber`
- `food_items[]` -- individual food items, each with name, quantity, unit, macros, and micronutrients. A logged item may also carry `food_item_portion_id` + `portion_count` when logged via a portion (see [Food Items & Portions](#food-items--portions)).
- `minimum_fields[]` -- the nutrients whose value is a minimum ("at least", shown as **≥**), on each food item and, as their union, on the meal. Stored with the item's values when it is logged; left out when there are none. A macro typed over by hand on the meal keeps the mark. See [Recipes](recipes.md#minimums-in-meals)
- `micros` -- meal-level micronutrients (aggregated from food items)
- `meal flags[]` -- tagged meal flags
- `notes`

A meal can also carry [comments](./comments.md) -- threaded remarks anchored to
the meal's time, surfaced as `comments` on the meal in the daily summary.

A meal's sensitivity flags (its food items' flags plus its own) can be correlated on the Analyze page:
the meals carrying a flag per day against, say, the next night's sleep score, and HRV, heart rate and
stress around each such meal, compared with the meals without the flag on days marked as a complete meal
log. See [Meal sensitivities](./correlations.md#meal-sensitivities).

### Micronutrient Format

Micronutrients use structured `{ value, unit }` objects for explicit unit tracking:

```json
{
  "b1_thiamine": { "value": 0.57, "unit": "mg" },
  "vitamin_c": { "value": 14.86, "unit": "mg" },
  "iron": { "value": 3.1, "unit": "mg" },
  "vitamin_d": { "value": 80.0, "unit": "iu" }
}
```

Legacy data (from Oura) uses plain numbers: `{ "iron": 3.2 }`.

## Food Items & Portions

Meals reference a **canonical food item** by `food_item_id` rather than embedding nutrition inline. The food item carries the nutrient values; the meal junction (`meal_food_items`) snapshots scaled values at log time so historical meals stay frozen even when the food item is later edited.

A food item may be:

- **Atomic** -- its own nutrient columns are authoritative.
- **Composite (recipe)** -- nutrients are derived at read time by summing its ingredients (`food_item_ingredients`), each scaled by `quantity / default_quantity`. Like meal items, an ingredient can be measured in a **portion** of the ingredient food instead of a free-form quantity/unit: set `food_item_portion_id` (a portion of that food) + `portion_count` and it scales by `portion_count × portion.base_equivalent / default_quantity` -- e.g. "2 brödkaka". The portion must belong to the ingredient food; the request stores `portion_count` + the portion's `label_unit` in the legacy `quantity`/`unit` columns for display fallback. A recipe from a web address without numbers can become one too, see [Working it out from the ingredients](recipes.md#working-it-out-from-the-ingredients).
- **Reference-enriched** -- an atomic item with `reference_food_item_id` pointing at a richer canonical item (e.g. a Livsmedelsverket row) to inherit empty micronutrient fields, scaled by serving.

Food items live in the per-user `food_items` table or the central, read-only `shared_food_items` library (see [Livsmedelsverket docs](../livsmedelsverket.md)). `food_item_id` is a soft pointer across both stores.

A food item can also be imported from the web address of a recipe, see [Recipes from a web address](recipes.md).

### Base unit

Every food item has a **base unit** -- its `default_quantity` + `default_unit` (e.g. `100 g`, `2 wrap`). This is the amount the nutrient columns are measured _per_. All foods have at least this one unit (a backfill ensures it: per-user foods missing one default to `1 portion`, central shared foods to `100 g`).

### Additional units (portions)

A food item can define extra **units** in the `food_item_portions` table -- alternative units the user can pick when logging. Each is a named unit plus its conversion to the base unit:

> `1` `label_unit` = `base_equivalent` base units

`label_unit` is shown bare -- it never contains a number. The number lives in the quantity the user enters when logging.

Examples (per food):

| Food           | Base unit | Units (`1 label_unit` → `base_equivalent` base units) |
| -------------- | --------- | ----------------------------------------------------- |
| Fylld tortilla | `2 wrap`  | `1 wrap` → `1` (enter `1 wrap` ⇒ ×0.5)                |
| Lantmjölk      | `100 g`   | `1 glas` → `515`                                      |
| Choklad        | `100 g`   | `1 ruta` → `3.4`; `1 rad` → `13.6`                    |

When logging, the user enters a **quantity in the chosen unit**. To scale a nutrient for quantity `Q` of a unit:

```
nutrient_value × Q × base_equivalent / default_quantity
```

So `3 ruta` of a 100 g chocolate base at 500 kcal/100 g = `500 × 3 × 3.4 / 100` = 51 kcal. The base unit itself is just the unit with `base_equivalent = 1` (entering `58 g` on a 100 g base ⇒ ×0.58; entering `1 wrap` on a `2 wrap` base ⇒ ×0.5).

Conversions are **direct-to-base only** -- a unit never references another unit (no chaining).

`food_item_portions.food_item_id` is a soft pointer, so units can target a per-user food OR a central shared food. Deleting a per-user food cascades its units (app-level); deleting a unit clears any `default_portion_id` that pointed at it.

### Default logging amount

A food's preselected logging amount is a **unit + quantity** pair, resolved on the food-item detail response as `effective_default_portion_id` (the unit) and `effective_default_quantity` (the amount):

- **Per-user food** -- `food_items.default_portion_id` + `food_items.default_log_quantity`. A NULL unit means the base unit; a NULL quantity falls back to `default_quantity` (the base quantity).
- **Central shared food** -- the user's `shared_food_item_overrides.default_portion_id` + `default_log_quantity` (NULL ⇒ fall through to the central row's own default: its `default_log_quantity`, which an [Open Food Facts](../openfoodfacts.md) product sets to its serving, else the base). This lets a user pin e.g. "2 dl" as their default on a read-only LSV milk row without forking it.

The default amount can differ from the base sizing -- e.g. a base of `1 wrap` but a default of `2 wrap`.

### Logging with a unit

When a meal item is logged with `food_item_portion_id` + `portion_count` (the entered quantity in that unit):

- Nutrients are snapshotted using the formula above.
- The junction's legacy `quantity` / `unit` are populated from the entered count + the unit's `label_unit` so a meal still renders "3 ruta" even if the unit is later deleted.
- Re-snapshotting (`resnapshot_meals_for_food_item`) refetches the unit and rescales; if it was deleted since logging, the frozen snapshot is preserved rather than recomputed against a mismatched unit. The same holds for a row in a free-form unit that is not the food's `default_unit` (any more), and for such a row that is sent unchanged when its meal's foods are edited.

An item sent without `food_item_portion_id` whose `unit` is not the food's `default_unit` but is exactly the label of one of its units is logged in that unit, and the id is stored: "3 bullar" of a food in grams with a `bullar` unit is three buns.

Logging on the base unit uses the legacy free-form `quantity` + `unit` path, unchanged.

### Food-item REST endpoints

- `GET /food-items?q=&limit=` -- search the merged (user + central) library
- `GET /food-items/:id` -- detail; includes `portions[]`, `effective_default_portion_id`, composite ingredients/derived nutrients, reference enrichment, sensitivities
- `POST /food-items` -- create a per-user food item
- `POST /food-items/by-barcode` -- body `{ "barcode": "<8 to 14 digits>" }`; looks a branded product up at [Open Food Facts](../openfoodfacts.md), caches it in the central library and returns its detail (400 for a malformed barcode, 404 when Open Food Facts has no such product, 502 when it cannot be reached and nothing is cached)
- `POST /food-items/recipe-preview` / `POST /food-items/from-recipe` -- read the recipe at a web address / store it as a food item, see [Recipes](recipes.md)
- `POST /food-items/recipe-ingredients` -- the ingredient lines of a recipe with the foods they may be, see [Recipes](recipes.md#working-it-out-from-the-ingredients)
- `GET /food-items/recent-recipes?limit=` -- the imported recipes used last, see [Recipes](recipes.md#recent-recipes)
- `PATCH /food-items/:id` -- update a per-user food item (does **not** accept `default_portion_id` -- use the dedicated endpoint below)
- `DELETE /food-items/:id` -- delete a per-user food item (409 while it is an ingredient of a recipe: remove it from those recipes, or merge it into a replacement, first)
- `POST /food-items/:id/duplicate` -- duplicate into a fresh per-user copy named `"<name> (copy)"` (deduped); copies nutrients, defaults, composite ingredients, portions, reference, and sensitivities. Works on per-user **and** central items (a central copy becomes an editable per-user fork). Returns the new copy's detail.
- `GET /food-items/:id/portions` -- list portions
- `POST /food-items/:id/portions` -- add a portion
- `PATCH /food-items/:id/portions/:portionId` -- update a portion (404 if it doesn't belong to `:id`)
- `DELETE /food-items/:id/portions/:portionId` -- delete a portion (404 if it doesn't belong to `:id`)
- `PUT /food-items/:id/default-portion` -- set/clear the default logging amount; body `{ "portion_id": "<uuid>" | null, "quantity": <number> | null }` (`portion_id` null = base unit, `quantity` null = base quantity)
- `PUT /food-items/:id/override` -- per-user override on a central item; accepts `icon`, `default_portion_id`, and/or `default_log_quantity`
- Composite/reference helpers: `PUT|DELETE /food-items/:id/ingredients`, `PUT|DELETE /food-items/:id/reference`, `POST /food-items/:id/resnapshot-meals`, merge endpoints

## Data Sources

### Manual (Web UI)

Quick-log via meal flag checkboxes. Creates meals with `source: "manual"`.

### Oura

Meals synced from the Oura app. Includes meal name, food items (names only, no nutrition data), and meal type. See [Oura docs](../oura.md).

### Cronometer

Import a Cronometer CSV export under **Data sources → Import history → Cronometer**
(`/data-sources/import/cronometer`), with `POST /meals/import/cronometer`, or with the MCP tool
`import_cronometer`. All three take the text of two files from Cronometer's Export Data (in the
account settings on the web):

- **Food & Recipe Entries** (`servings.csv`), required: one row per food, with its day, diary group,
  amount and one column per nutrient.
- **Daily Nutrition** (`dailysummary.csv`), optional: the days it has as completed are marked as
  completely logged (`log_completed`).

What is imported:

- One meal (`source: "cronometer"`) per diary group per day, at 07:00 for Breakfast, 12:00 for
  Lunch, 15:00 for Snacks, 18:00 for Dinner and 12:00 for any other group, in the user's time zone
  (`device_timezone` in the user settings). The group is the meal type (`breakfast`, `lunch`,
  `snack`, `dinner`, or the group's name).
- The meal's calories, protein, carbs, fat and fiber, and its micronutrients (~50, each with its
  unit), summed from its foods.
- Its foods by name, amount and unit; each is matched or added by name as `POST /meals` does, so
  per-food nutrients come from the food library, not from the export.

A meal's ID is made from its day and group, so importing an export again (or one overlapping an
earlier one) replaces those meals instead of adding them twice. Rows without a day or food name,
and meals that cannot be stored, are listed in the answer's `errors`; the rest import. A request
takes up to 6,000,000 characters of `servings.csv`: export a longer history in shorter date ranges.

The parsing and mapping live in `apps/backend/src/services/cronometer-parse.ts`. The command-line
script uses the same parser and stores each meal with `PUT /meals`, reading the server and token
from `~/.config/aurboda/config` and placing the meals in the machine's time zone:

```bash
cd apps/backend && npx tsx ../../scripts/cronometer/import.ts <servings.csv> [dailysummary.csv]
```

## API

- `PUT /meals` -- upsert a meal (client-generated UUID, idempotent)
- `POST /meals` -- create a meal (server-generated UUID, backwards-compatible)
- `GET /meals?start=&end=&date=` -- query meals with optional log_completed
- `GET /meals/:id` -- get a single meal, with `journal_entries`: the journal entries related to it, newest first (see [Journal → Related](journal.md#related)); the meal's page lists them under **Mentioned in the journal**, and deleting the meal removes its links
- `PATCH /meals/:id` -- update meal fields
- `DELETE /meals/:id` -- delete a meal
- `PUT /meals/log-completed/:date` -- mark day as logging-complete
- `POST /meals/import/cronometer` -- import a Cronometer CSV export (see [Cronometer](#cronometer))
- `DELETE /meals/log-completed/:date` -- unmark
- `GET /meals/period-summary?start=&end=&tz=&count_only_completed=` -- daily-averaged nutrient intake + averaged calories_total burn. When `count_only_completed=true`, only days marked as log-completed contribute to averages; the response always reports `days_completed` so the UI can show "avg from N completed".
- `GET /nutrient-recommendations` -- effective merged list (NNR2023 + user overrides)
- `PUT /nutrient-recommendations/:nutrient_name` -- upsert a user override (pass null on a bound to suppress the central default)
- `DELETE /nutrient-recommendations/:nutrient_name` -- revert to central default

## MCP Tools

Meals:

- `add_meal` -- create/upsert a meal. `food_items[*]` accept either the legacy `quantity` + `unit` or `food_item_portion_id` + `portion_count` (portion path)
- `query_meals` -- query by date range and meal type
- `get_meal` -- get by ID, with its related `journal_entries`
- `update_meal` -- update fields
- `delete_meal` -- delete by ID
- `query_frequent_foods` -- the meals (`kind: "meals"`) or food items (`kind: "food_items"`) logged most often, for logging one again
- `query_meals_period_summary` -- daily-averaged nutrient intake + calories burned over a date range
- `import_cronometer` -- import a Cronometer CSV export (see [Cronometer](#cronometer))

Food items & portions:

- `search_food_items` / `get_food_item` -- search / fetch the merged library (detail includes `portions[]` + `effective_default_portion_id`)
- `find_food_by_barcode` -- look a branded product up by barcode at [Open Food Facts](../openfoodfacts.md); returns the same detail as `get_food_item`
- `preview_recipe` / `import_recipe` -- read the recipe at a web address / store it as a food item, see [Recipes](recipes.md)
- `match_recipe_ingredients` -- the ingredient lines of a recipe with the foods they may be, see [Recipes](recipes.md#working-it-out-from-the-ingredients)
- `list_recent_recipes` -- the imported recipes used last, see [Recipes](recipes.md#recent-recipes)
- `list_recipe_sites` / `add_recipe_site` / `update_recipe_site` / `remove_recipe_site` / `list_recipe_site_suggestions` -- the recipe sites the person keeps; `connect_recipe_site` / `disconnect_recipe_site` -- sign in to and out of a Byggvir collection, for private recipes; `search_recipes` -- search those that can be searched, see [Recipes](recipes.md#recipe-sites)
- `add_food_item` / `update_food_item` / `delete_food_item` -- per-user food item CRUD; the nutrients go in one object, `nutrients` (`{ "calories": 120, "protein": 3.2 }`), where REST has them at the top level
- `duplicate_food_item` -- copy a food item (per-user or central) into a fresh editable per-user `"<name> (copy)"`, including ingredients, portions, reference, and sensitivities
- `list_food_item_portions` -- list a food's portions
- `add_food_item_portion` / `update_food_item_portion` / `delete_food_item_portion` -- portion CRUD (per-user OR central food, soft pointer)
- `set_default_food_item_portion` -- set/clear a per-user food's default logging amount (`portion_id` + `quantity`; `portion_id: null` = base unit, `quantity: null` = base quantity)
- `set_shared_food_item_override` -- per-user overrides on a central item (`icon`, `default_portion_id`, `default_log_quantity`); `reset: true` removes them
- `set_food_item_ingredients` / `clear_food_item_ingredients` -- composite recipes (ingredients accept `quantity`+`unit` **or** `food_item_portion_id`+`portion_count`, like meal items); the second empties the food's nutrient values too, while an empty list with the first keeps them; `set_food_item_reference` -- reference enrichment; `resnapshot_meals_for_food_item` -- refresh historical meal snapshots; `merge_food_items` / `preview_food_item_merge`

Nutrient recommendations:

- `get_nutrient_recommendations` -- effective merged list
- `set_nutrient_recommendation` -- upsert a user override; `reset: true` reverts to the central default

## Multi-day Overview

The Meals page exposes a second tab, **Overview**, with averaged nutrient intake over four windows (1 / 7 / 30 / 90 days) shown side by side as columns, plus an energy-balance row comparing average kcal eaten against averaged daily `calories_total` burned. A window selector emphasizes one column but all four remain visible.

Each nutrient is rendered against a recommended min/max range using the same `ReferenceRangeBar` component reports use. The defaults come from a curated **NNR2023** seed in the central database; per-user overrides live in the `user_nutrient_recommendations` table and win whenever present. A user override can also explicitly suppress a nutrient's range (NULL/NULL) so the value is shown without a bar.

Averaging ignores days with no meal data — a sparse log is not dragged toward zero. A meal's nutrients come from its food items; a meal logged without items (quick-logged macros, or an import that only carries totals) contributes its own `calories`/`protein`/`carbs`/`fat`/`fiber` and any `micros` keyed by a nutrient field in that field's unit. `calories_burned` is `null` when no `calories_total` metric exists in the window (the UI prompts to connect Garmin / Health Connect in that case).
