# Recipes from a web address

Give Aurboda the address of a recipe and it reads the page, shows the recipe with its nutrition, and can
store it as a food item of your own. From there it is logged like any other food (see
[Meals & Nutrition](meals.md)).

This is available in the web app, over REST and over MCP.

## What an address gives

The address may lead to:

- **A [Byggvir](https://github.com/fiddur/byggvir) recipe**, its page or its `.json`. The page links to a
  JSON version with up to 57 nutrients per portion and per 100 g. Byggvir is recognised by the format of the
  JSON, not by the host, since anyone can run a site
  ([format](https://github.com/fiddur/byggvir/blob/main/docs/RECIPE-DATA.md)).
- **Any page with schema.org `Recipe` markup** in JSON-LD (`<script type="application/ld+json">`), which many
  recipe sites have. It covers energy, protein, carbohydrate, fat, saturated and trans fat, fiber, sugars,
  cholesterol and sodium per serving. Microdata and RDFa are not read.

Other software uses the same `application/json` link, so the first three such links of a page are tried and
the first that answers a Byggvir recipe is used; no further link is started once they have taken ten seconds. The markup is used when the page has no Byggvir JSON, when the JSON has a `format_version` newer than
Aurboda knows, or when the JSON has no usable numbers and the markup has.

`nutrition_state` says how far the numbers reach:

| State       | Label                    | When                                                            |
| ----------- | ------------------------ | --------------------------------------------------------------- |
| `full`      | Full nutrition           | Byggvir `complete` or `nearly`                                  |
| `at_least`  | At least                 | Byggvir `at_least`: some ingredients lack values                |
| `main_only` | Main nutrients only      | schema.org nutrition                                            |
| `none`      | No nutrition on the page | No numbers, or Byggvir `incomplete`, whose numbers are not used |

`minimum_fields` names the nutrients whose value is a minimum. With `at_least` that is all of them; a `full`
recipe can have single ones. A nutrient that is left out is **unknown**, never 0, and salt and sodium are
copied as given, not worked out from each other.

With `weight_basis: "ingredients"` the weight is the sum of the ingredients. Water that boils off is not
counted, so the finished food holds more per 100 g than stated; portions are not affected.

## How it is stored

An imported recipe is a food item with `source` `recipe`:

- **Values are per portion**: `default_quantity` 1, `default_unit` the recipe's own word (`bullar`,
  `servings`), else `portion`.
- **Portions**: `g` when the weight of a portion is known, and `recipe` (the whole of it) when the number of
  portions is.
- A Byggvir recipe that does not say how many portions it makes is stored **per 100 g**, with `recipe` as
  its whole weight.
- When another food item has the recipe's name, the new one is named `<title> (<host>)`, then
  `<title> (<host>) 2` and so on.

Where it came from is a row in `food_item_recipe_sources`, returned as `recipe_source` on the food item
detail: address, host, format, state, minimum fields, picture and when it was read. `nutrition_state` there
can also be `typed`: the page had no numbers and they were given at import. A duplicate of the food item has
no source; deleting the food item, or merging it into another, removes it.

The same recipe is recognised by its host and its id at the site, else by its address without fragment and
`key`. Importing it again returns the food item as it is; it is not updated. Meals keep the values they were
logged with.

The address stored is the one the redirects ended at, so a short link and the page it leads to are one recipe. The `?key=` of a recipe shared by private link is kept.

## In the web app

Type or paste the address of a recipe into the food field of a meal, or on a phone into the field of the
[Add to `<meal>` page](meals.md#adding-food-on-a-phone). When the whole text is one address
(`https://…`, `http://…`, or `site.tld/…` with a path) the dropdown offers **Get the recipe from `<host>`**.
With `https://` or `http://` in front that is the only row and the foods are not searched. Text without it
may also be a food's name, so it is searched as usual and the recipe row comes after the foods found.
Choosing the row opens a card with the recipe's picture, title, site, label and the energy, protein,
carbohydrate, fat and fiber of the chosen amount. **Add to `<meal>`** imports the recipe and puts that amount
on the meal. Closing the card without adding empties the field, unless the address could not be read: then it
stays, to be corrected.

The amount is counted in one of three ways, of which the card shows those the recipe allows:

| Tab                                    | Offered when                                                                      | On the meal row                    |
| -------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------- |
| The recipe's own unit, else "Portions" | It has values per portion                                                         | The food's base unit               |
| Grams                                  | The weight of a portion is known, or it is stored per 100 g                       | The `g` unit, or the base unit     |
| Share (¼, ⅓, ½, All, or a percentage)  | The number of portions is known, or the total weight of a recipe stored per 100 g | The `recipe` unit, e.g. 0.25 for ¼ |

- The labels are those of the table above. "Full nutrition" also says how many values there are, and "At
  least" lists the ingredients that were not counted. A value in `minimum_fields` has **≥** in front.
- Without numbers on the page, the recipe is either logged by its name or given typed numbers (energy,
  protein, carbohydrate and fat per portion). One portion goes on the meal. For a recipe that is already in
  the foods the numbers are not asked for, since importing it again changes nothing. The card of such a recipe
  shows the page's numbers, while the meal gets the values stored on the food, which may have been edited.
- When the food has been edited so that it no longer has a unit for the chosen way to count, the card says so
  and nothing is added.

The food item page shows the site with a link, the label, when the recipe was read and the credit, and **≥**
before the values in `minimum_fields`. The mark says what the recipe was read as, and it stays on a value
that is typed over by hand.

### Sharing a page to Aurboda

While looking at a recipe in a browser, share the page to Aurboda:

- **Android app:** the browser's **Share** offers Aurboda (see
  [Android app](../android-app.md#shared-recipe-pages)).
- **Installed web app:** a browser that supports share targets, such as Chrome on Android, offers the site
  once it is [installed](#installing-the-web-app).
- **iPhone and iPad:** there is no way. Safari does not offer installed web apps as share targets, and there
  is no iOS app. Paste the address instead.

The share opens `/meals/share?url=…&text=…&title=…`, which uses the first web address in `url`, else in
`text`, else in `title`. Someone who is not signed in signs in first and comes back to it. The page has the
meal on top and the recipe's card under it:

- The date is today. The meal is one of the person's meal slots, the one whose hour is nearest now. Without
  slots of their own the known meal types are offered and the clock proposes breakfast before 10, lunch
  before 15, a snack before 17, dinner before 21 and a snack after that. Both can be changed.
- **Add to `<meal>`** imports the recipe and appends the amount to the latest meal of that type on that day.
  When there is none, a meal is created: at the current time when it is the proposed meal of today, else at
  the hour of its slot. Then the meal opens and says what was added, with **Undo**.
- **Cancel** goes to the meals without adding.

When nothing that was shared looks like a web address, the page says so and has a field to paste one.

#### Installing the web app

The site has a web app manifest (`apps/web/public/manifest.webmanifest`), so a browser that supports it can
install Aurboda from its menu (**Install app** or **Add to home screen**), where it opens in a window of its
own. It works the same on a self-hosted instance, which has to be reached over `https://`. The manifest is
what declares the share target; it needs no service worker, and installing changes nothing else: Aurboda
still needs a connection.

### Recent recipes

The Add to `<meal>` page lists the five imported recipes used last, each with its picture, its site and its
energy per default amount (**≥** in front when that is a minimum). They come from
`GET /food-items/recent-recipes`: the person's food items that have a recipe source, ordered by the time of
the latest meal with the food, else by when the recipe was read.

## Minimums in meals

A minimum follows the recipe into the meals. The food item detail has the effective `minimum_fields`: the
recipe's own that the food has a value for; for a composite food those of its ingredients, however deep they
nest; and for a food with a reference, those of the values it takes from it. Logging the food stores the
fields the row has a value for with the row's values, so a later change of the food leaves past meals alone
and re-snapshotting updates them, as for the values themselves.

A meal's `minimum_fields` is the union of its rows', and a day's that of its meals. The meal page shows **≥**
on the food rows and the nutrient totals (a row logged by a portion shows the mark of the food as it is now,
like the values such a row displays there), and the day page on each meal's energy and the day totals.

What does not show it yet: the Macros fields of the meal page, the averages of the
[multi-day overview](meals.md#multi-day-overview), the daily summary, dashboards, goals, charts and
search results. A total worked out from another nutrient, as salt from sodium, is not marked when only
the other one is a minimum. A duplicate of the food has no source and so no minimums. Meals logged before
the mark existed get it when they are re-snapshotted.

## Endpoints and tools

| REST                              | MCP                   | Body                                 | Answer                                         |
| --------------------------------- | --------------------- | ------------------------------------ | ---------------------------------------------- |
| `POST /food-items/recipe-preview` | `preview_recipe`      | `{ url }`                            | The recipe; stores nothing                     |
| `POST /food-items/from-recipe`    | `import_recipe`       | `{ url, name?, nutrients? }`         | The food item detail, as `GET /food-items/:id` |
| `GET /food-items/recent-recipes`  | `list_recent_recipes` | `limit` in the query (5, at most 20) | The recipes used last; reads no page           |

`nutrients` are values per portion, used only when the page has no usable numbers.

| Status | Message                                               |
| ------ | ----------------------------------------------------- |
| 400    | Only public https addresses can be read               |
| 422    | No recipe was found on the page                       |
| 429    | Too many recipes read at once. Try again in a minute. |
| 502    | The page could not be read                            |

## Fetching

The server fetches the page, as `Aurboda/1.0 (+https://aurboda.net; recipe reader)`. Only `https`, only
public addresses (checked again at each redirect), at most 3 redirects and 5 seconds per request. The first
2 MB of a page are read, and a JSON of at most 512 kB. A person can read 30 recipes a minute, REST and MCP
together.

## Credit

Show the site (`host`) with a link when showing a recipe. Byggvir's numbers come mostly from
[Livsmedelsverkets livsmedelsdatabas](https://www.livsmedelsverket.se/livsmedelsdatabasen), CC BY 4.0: name
it as the source.
