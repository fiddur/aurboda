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
`key`, else by the address it was asked for with, so a page that moved and redirects is still the same recipe.
Importing it again returns the food item as it is, unless its [new numbers](#when-a-recipe-changes) are
asked for. Meals keep the values they were logged with.

The address stored is the one the redirects ended at, so a short link and the page it leads to are one recipe. The `?key=` of a recipe shared by private link is kept.

## In the web app

Type or paste the address of a recipe into the food field of a meal, or on a phone into the field of the
[Add to `<meal>` page](meals.md#adding-food-on-a-phone). When the whole text is one address
(`https://…`, `http://…`, or `site.tld/…` with a path) the dropdown offers **Get the recipe from `<host>`**.
With `https://` or `http://` in front that is the only row and the foods are not searched. Text without it
may also be a food's name, so it is searched as usual and the recipe row comes after the foods found.
Choosing the row opens a card with the recipe's picture, title, site, label and the energy, protein,
carbohydrate, fat and fiber of the chosen amount. **Add to `<meal>`** imports the recipe and puts that amount
on the meal. Closing the card without adding empties the field, unless the address could not be read (then it
stays, to be corrected) or the recipe was found by [searching the sites](#recipe-sites).

The amount is counted in one of three ways, of which the card shows those the recipe allows:

| Tab                                    | Offered when                                                                      | On the meal row                    |
| -------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------- |
| The recipe's own unit, else "Portions" | It has values per portion                                                         | The food's base unit               |
| Grams                                  | The weight of a portion is known, or it is stored per 100 g                       | The `g` unit, or the base unit     |
| Share (¼, ⅓, ½, All, or a percentage)  | The number of portions is known, or the total weight of a recipe stored per 100 g | The `recipe` unit, e.g. 0.25 for ¼ |

- The labels are those of the table above. "Full nutrition" also says how many values there are, and "At
  least" lists the ingredients that were not counted. A value in `minimum_fields` has **≥** in front.
- Without numbers on the page, the recipe is either logged by its name or given typed numbers (energy,
  protein, carbohydrate and fat per portion). One portion goes on the meal.
- For a recipe that is already in the foods, the card counts in the numbers stored on the food, which may have
  been edited, and with the units it has there. Adding it reads no page, so it also works when the page is gone.
  When the page differs, the card [says so](#when-a-recipe-changes).
- When the food has been edited so that it no longer has a unit for the chosen way to count, the card says so
  and nothing is added.

The food item page shows the site with a link, the label, when the recipe was read, the credit and **Check for
changes**, and **≥** before the values in `minimum_fields`. The mark says what the recipe was read as, and it stays on a value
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
- While the date field is empty nothing can be added.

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

## When a recipe changes

Nothing is checked in the background. The page is compared with what is stored when the person meets the recipe
again: when its card opens, or on **Check for changes** on its food item page.

It has changed when a [new import](#how-it-is-stored) would store other numbers: a nutrient, the number of
portions, a weight, which values are minimums or how far the numbers reach. A new title, picture, unit name or
address is no change, and neither is a value that is only rounded differently. The time of the last edit at the
site is not used, since the numbers can change without it. Then the notice says what changed (the energy before and
now, which other nutrients differ, the number of portions, or a weight) and has two choices:

- **Use the new numbers** reads the page again and replaces all nutrient values (one the page lacks becomes
  unknown), the base quantity, the `g` and `recipe` portions, the picture and the source row. When the page no
  longer gives the weight of a portion or the number of portions, the `g` or `recipe` portion stays as it was. When
  the food was edited by hand since the last read, the notice says that those edits are replaced.
- **Keep mine** closes the notice. It is there again the next time.

A refresh keeps the food's name, icon, default amount, the name of its base unit and the portions the person
added. When a recipe goes from per portion to per 100 g, or the other way, the base unit follows. With the weight of
a portion, the person's own portions are converted, and the old base unit becomes a portion that meals and composite
foods counted in it now use, so "2 bullar" stays two buns. Without a known weight the person's portions are removed,
since their size would be wrong, a default amount that counted in them or in the old base unit is cleared, and what was
logged in the old base unit keeps its numbers for good.

**Meals already logged keep their numbers.** To update them on purpose, press **Re-snapshot meals** on the food
item page. Changing which foods a logged meal has, or their amounts, also works its numbers out from the foods as
they are then, as after any edit of a food.

Some cases offer no new numbers:

- **The page has no numbers any more**: that is said, and the stored ones stay, also when a refresh is asked for.
- **A composite food**: its values come from its ingredients, so there is nothing to replace.
- **The page never had numbers**: what the person typed, or nothing, stands for as long as the page has none.
- **The page cannot be read.** The card shows what is stored and can add it, and says why: the recipe is no longer
  at the site (`gone`: a 404 or 410, or a page without a recipe), the site could not be read just now (`unreadable`), or a
  private recipe needs a [sign-in](#signing-in-to-a-collection) that is missing or has ended (`needs_sign_in`). For a
  recipe that was read with the sign-in, only what the sign-in now gets decides this.
- **A Byggvir recipe whose own data cannot be read**, only the few numbers in its page: that counts as `unreadable`,
  since a refresh would lose the vitamins and minerals. A refresh asked for then is refused in the same way.

**Another recipe at the same address.** When the page's recipe has another id at the site than the saved one, it is
a different recipe: the card treats it as new, and importing it makes a new food. The old food keeps its numbers
and its link.

Over REST and MCP the preview of a saved recipe has `saved`: the stored numbers, `changed`, `changed_fields`,
`edited_by_hand`, `fetched_at` and `page_status` (`read`, `gone`, `unreadable`, `needs_sign_in`). Importing with
`refresh: true` takes the new numbers.

## Recipe sites

A person keeps a list of the recipe sites they use, and the food search also searches those of them that can
be searched. There is no built-in list. The list is on `/recipe-sites`, linked from the Add to `<meal>` page
and the Food items page.

### What is stored

A row in `recipe_sites`: the origin of the address that was given (`https://host`, once per person), a name,
the kind, how the site is searched and its place in the list. The name is the page's `og:site_name`, else its
`<title>`, else the host, and it can be changed.

| `kind`    | `search_kind` | Shown as                                                                                                      |
| --------- | ------------- | ------------------------------------------------------------------------------------------------------------- |
| `byggvir` | `byggvir`     | Byggvir collection · public recipes are searched, or [signed in](#signing-in-to-a-collection) when that is so |
| `site`    | null          | Search is not set up                                                                                          |

When the start page only redirects between the address with and without `www.`, the one it ends at is stored,
since that is the host its recipes get. A redirect to any other host leaves the address as it was given.

A site counts as listed with or without `www.`, also when it answers at both without redirecting: adding the
other address answers the site that is there. "From your log" and the offer after a meal count it the same way.

A person can list at most 20 sites; a further one is refused until one is removed.

A site is taken for a Byggvir collection by what it answers, not by its host:

1. `GET <origin>/api/recipes?limit=1` answers JSON with a `recipes` list, and
2. the data of its first recipe, `<origin>/r/<slug>.json`, has the format `byggvir-recipe`; or, when the
   collection is empty, `<origin>/.well-known/oauth-authorization-server` names the origin as its `issuer`.

Anything else is listed as a plain site, provided its start page can be read. The kind is decided when the site
is added; to have it looked at again, remove the site and add it.

### Searching them

Only Byggvir collections are searched: `GET <origin>/api/recipes?q=<text>&limit=10`. Their public recipes are
found, and the private ones and drafts where the person has [signed in](#signing-in-to-a-collection).

- The web app searches when the typing pauses for 600 ms or on Enter, for a text of 3 to 100 characters that is
  neither a barcode nor an address, and only when the person has a site that can be searched. In the food field
  of a meal, a name that was there already or was picked from the list is searched on Enter only.
- All sites are asked at once and have five seconds each. The results come after the person's own foods, one
  group per site. A site that fails says "Could not search `<name>`" and does not hide the others; one that finds
  nothing is left out. Enter asks again after a failure.
- A recipe whose address is longer than 2000 characters is left out, since it could not be read either.
- A recipe that is in the person's foods already says **In your foods** (`food_item_id` in the answer). This is
  looked up for each search, by the address, so it also holds for a kept answer.
- Picking a recipe opens its card, as for a pasted address. The results themselves have no nutrition.
- An answer is kept in memory for five minutes per person, site, sign-in and text; a failure is not kept.
- A search that has to ask at least one site counts as one of the 30 recipes a person can read a minute (see
  [Fetching](#fetching)), however many sites it asks. Past that, the sites whose answer is not kept are `failed`
  and the answer has `rate_limited: true`, which the web app says instead of "Could not search". Adding a site
  counts as one too.

### Signing in to a collection

**Sign in** on a Byggvir collection at `/recipe-sites` lets the search and the recipe card reach the person's
private recipes and drafts there. It opens the collection's own approval page, where the person signs in to
Byggvir if needed and approves; then they are sent back, and the page says "Signed in to `<name>`."

- **What is asked for:** read access only (the scope `recipes:read`). Aurboda can then read every recipe the
  person can, and cannot create or change anything. A collection whose Byggvir is too old to give read-only
  access is refused, and so is an answer that gives more than was asked for.
- **What is read:** the searches, and a recipe whose address is `<origin>/r/<slug>` (or its `.json`) and that
  cannot be read without signing in, with or without `www.`. Search results say **Private** or **Draft** (`visibility`). An imported
  private recipe is a food item like any other; its source row has `needs_connection`.
- **Signing out:** **Sign out** withdraws the access at the collection and forgets it here. Removing the site
  does the same, and **Undo** then adds it signed out. Deleting the Aurboda account signs out of every collection. The app can also be removed under Settings in Byggvir.
- **When it ends:** when the collection no longer accepts the sign-in, the site is searched as if signed out,
  its group in the results says "Sign in again to search your private recipes" (`status: "needs_sign_in"`), and
  the page offers **Sign in again**. The address of a recipe that cannot be read there, with the sign-in ended or
  never made, is answered with a hint to sign in.

**In the Android app** the approval page opens in the phone's browser, where the person's Byggvir passkey is.
The sign-in ends on Aurboda's page in that browser, which asks for an Aurboda login first when there is none
there. Back in the app, the Recipe sites page reads the list again and shows the result.

**How Aurboda is known.** Byggvir's sign-in is OAuth 2.1 with PKCE, found through
`<origin>/.well-known/oauth-authorization-server`
([Private recipes](https://github.com/fiddur/byggvir/blob/main/docs/RECIPE-DATA.md#private-recipes)). Aurboda
has no secret and registers nothing: its `client_id` is the address of a public document it serves itself,
`GET <API_BASE_URL>/recipe-sites/oauth/client.json`, which the collection reads. So a self-hosted Aurboda has to
be reachable from the internet over `https` with `API_BASE_URL` set to that address. When `API_BASE_URL` is not
`https`, or the collection does not take such documents, Aurboda registers as an app at the collection instead,
anew for each sign-in, and keeps the `client_id` it gets with the tokens.

**The way back.** The collection redirects to `GET /recipe-sites/oauth/callback`, which carries no Aurboda login
and therefore finishes nothing: it checks the sealed state (ten minutes) and hands the code to the page, where
the signed-in person, who has to be the one who started, finishes with `POST /recipe-sites/oauth/complete`. The
callback also refuses an answer whose `iss` is not the collection the sign-in was started at, or that lacks it
when the collection said that it sends it (RFC 9207), so one collection cannot be handed the code of another.

**The tokens** are in `recipe_site_connections` in the person's own database, written only when a sign-in is
complete, and stored and [exported](../data-export.md) like the tokens of the other integrations. They are sent
to the collection's own origin only: every endpoint in its discovery document has to be there, and no request
with a token or a code follows a redirect, except that a renamed recipe is asked for once more at the address
its old one leads to, when that is a recipe at the same origin. An access token is refreshed when it has less than a minute left, or
once when it is refused, by one request at a time, since each refresh ends the refresh token it uses. A refresh
that is turned down, or a second refusal, marks the row `needs_sign_in`; a network failure does not.

### The page and the offer

`/recipe-sites` shows the list with **Rename** and **Remove** (with **Undo**, which adds the site again with its
name and place, and says so when a collection does not answer as one just then), the
[sign-in](#signing-in-to-a-collection) of a collection, a field to add a site by its
address, and **From your log**: the sites recipes were imported from that are not in the list.

After a recipe was added to a meal, the meal page asks once per site and browser whether to add its site to the
list, unless it is there already.

### What Byggvir could add

Not needed, but it would make this better: the energy and the nutrition state of each recipe in the search
results, and a public answer with the collection's name.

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

| REST                                | MCP                            | Body                                   | Answer                                           |
| ----------------------------------- | ------------------------------ | -------------------------------------- | ------------------------------------------------ |
| `POST /food-items/recipe-preview`   | `preview_recipe`               | `{ url }`                              | The recipe, and what is `saved`; stores nothing  |
| `POST /food-items/from-recipe`      | `import_recipe`                | `{ url, name?, nutrients?, refresh? }` | The food item detail, as `GET /food-items/:id`   |
| `GET /food-items/recent-recipes`    | `list_recent_recipes`          | `limit` in the query (5, at most 20)   | The recipes used last; reads no page             |
| `GET /recipe-sites`                 | `list_recipe_sites`            |                                        | The recipe sites, in their order                 |
| `POST /recipe-sites`                | `add_recipe_site`              | `{ url }`                              | The site; 201 when new, 200 when it was listed   |
| `PATCH /recipe-sites/:id`           | `update_recipe_site`           | `{ name?, sort_order? }`               | The site                                         |
| `DELETE /recipe-sites/:id`          | `remove_recipe_site`           |                                        | Signs out first                                  |
| `POST /recipe-sites/:id/connect`    | `connect_recipe_site`          |                                        | `authorize_url`, to open in the person's browser |
| `POST /recipe-sites/:id/disconnect` | `disconnect_recipe_site`       |                                        | The site, signed out                             |
| `GET /recipe-sites/suggestions`     | `list_recipe_site_suggestions` |                                        | Sites imported from that are not listed          |
| `GET /recipe-sites/search`          | `search_recipes`               | `q` and `site_id?` in the query        | What each site found, with its `status`          |

`nutrients` are values per portion, used only when the page has no usable numbers. `refresh` (default false)
puts [the page's numbers](#when-a-recipe-changes) on a recipe that is already a food item.

The rest of the sign-in has no tool: `GET /recipe-sites/oauth/client.json`, `GET /recipe-sites/oauth/callback`
and `POST /recipe-sites/oauth/complete` (see [Signing in to a collection](#signing-in-to-a-collection)). A refused
sign-in says why in `error`.

| Status | Message                                                                                       |
| ------ | --------------------------------------------------------------------------------------------- |
| 400    | Only public https addresses can be read                                                       |
| 409    | You have 20 recipe sites, which is the most. Remove one first.                                |
| 422    | No recipe was found on the page                                                               |
| 429    | Too many recipes read at once. Try again in a minute.                                         |
| 502    | The page could not be read                                                                    |
| 502    | The recipe could not be read. If it is private, sign in to its collection under Recipe sites. |

## Fetching

The server fetches the page, as `Aurboda/1.0 (+https://aurboda.net; recipe reader)`. Only `https`, only
public addresses (checked again at each redirect), at most 3 redirects and 5 seconds per request. The first
2 MB of a page are read, and a JSON of at most 512 kB. A person can read 30 recipes a minute, REST and MCP
together, counting the recipe sites added and searched and the sign-ins started and finished. Reading a private recipe with
the person's sign-in after it could not be read without counts as one.

## Credit

Show the site (`host`) with a link when showing a recipe. Byggvir's numbers come mostly from
[Livsmedelsverkets livsmedelsdatabas](https://www.livsmedelsverket.se/livsmedelsdatabasen), CC BY 4.0: name
it as the source.
