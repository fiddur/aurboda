import { describe, expect, test } from 'vitest'

import { addsNothing, parseIngredientLine, withPackageSize } from './ingredient-rows.ts'

describe('parseIngredientLine', () => {
  test.each([
    ['500 g vetemjöl', 500, 'g', 'vetemjöl'],
    ['3 dl vetemjöl', 3, 'dl', 'vetemjöl'],
    ['1,5 dl mjölk', 1.5, 'dl', 'mjölk'],
    ['1.5 l water', 1.5, 'l', 'water'],
    ['½ dl socker', 0.5, 'dl', 'socker'],
    ['1½ tsk salt', 1.5, 'tsk', 'salt'],
    ['1 ½ tsk salt', 1.5, 'tsk', 'salt'],
    ['1 1/2 cups flour', 1.5, 'cups', 'flour'],
    ['1-1/2 cups flour', 1.5, 'cups', 'flour'],
    ['3/4 cup of milk', 0.75, 'cup', 'milk'],
    ['1⁄4 cup oil', 0.25, 'cup', 'oil'],
    ['⅛ tsp. cayenne', 0.125, 'tsp', 'cayenne'],
    ['2-3 msk olja', 2.5, 'msk', 'olja'],
    ['2–3 klyftor vitlök', 2.5, undefined, 'klyftor vitlök'],
    ['2 till 3 dl vatten', 2.5, 'dl', 'vatten'],
    ['2 to 4 tablespoons butter', 3, 'tablespoons', 'butter'],
    ['ca 2 dl grädde', 2, 'dl', 'grädde'],
    ['Cirka 400 g potatis', 400, 'g', 'potatis'],
    ['about 1 lb. carrots, peeled and sliced', 1, 'lb', 'carrots'],
    ['200g smör', 200, 'g', 'smör'],
    ['2dl mjölk', 2, 'dl', 'mjölk'],
    ['1 000 g nötfärs', 1000, 'g', 'nötfärs'],
    ['2 ägg', 2, undefined, 'ägg'],
    ['2 st ägg', 2, 'st', 'ägg'],
    ['3 large eggs', 3, undefined, 'large eggs'],
    ['en gul lök', 1, undefined, 'gul lök'],
    ['ett kryddmått saffran', 1, 'kryddmått', 'saffran'],
    ['a cup of rice', 1, 'cup', 'rice'],
    ['one onion', 1, undefined, 'onion'],
    ['halv citron', 0.5, undefined, 'citron'],
    ['en halv gurka', 0.5, undefined, 'gurka'],
    ['ett halvt äpple', 0.5, undefined, 'äpple'],
    ['half a lemon', 0.5, undefined, 'lemon'],
    ['1 burk (400 g) krossade tomater', 400, 'g', 'burk krossade tomater'],
    ['1 (14 oz) can tomatoes', 14, 'oz', 'can tomatoes'],
    ['1 can (14 oz) coconut milk', 14, 'oz', 'can coconut milk'],
    ['1 (14.5-ounce) can tomatoes', 14.5, 'ounce', 'can tomatoes'],
    ['a can (about 14 oz) of beans', 14, 'oz', 'can of beans'],
    ['1 burk kokosmjölk (400 ml)', 400, 'ml', 'burk kokosmjölk'],
    ['1 st gurka (ca 300 g)', 300, 'g', 'gurka'],
    ['Lax (cirka 1,2 kg, gärna hel)', 1.2, 'kg', 'Lax'],
    ['1 burk (400 g', 400, 'g', 'burk'],
    ['2 kycklingfiléer à 150 g', 300, 'g', 'kycklingfiléer'],
    ['2 kycklingfiléer a\u0300 150 g', 300, 'g', 'kycklingfiléer'],
    ['4 laxfiléer à ca 125 g, utan skinn', 500, 'g', 'laxfiléer'],
    ['2 burkar à 400 g krossade tomater', 800, 'g', 'burkar krossade tomater'],
    ['2 burkar krossade tomater (à 400 g/st)', 800, 'g', 'burkar krossade tomater'],
    ['2 burkar bönor (a 400 g)', 800, 'g', 'burkar bönor'],
    ['4 salmon fillets (à 6 oz)', 24, 'oz', 'salmon fillets'],
    ['Entrecote à 200 g', 200, 'g', 'Entrecote'],
    ['2 burkar (400 g) krossade tomater', 2, undefined, 'burkar krossade tomater'],
    ['2 cans (14 oz) coconut milk', 2, undefined, 'cans coconut milk'],
    ['½ burk (400 g) bönor', 0.5, undefined, 'burk bönor'],
    ['1 dl mjöl (60 g)', 1, 'dl', 'mjöl'],
    ['500 g köttfärs (à 250 g)', 500, 'g', 'köttfärs'],
    ['1 paket (2 st) pizzadeg', 1, undefined, 'paket pizzadeg'],
    ['1 burk (gärna 400 g) bönor', 1, undefined, 'burk bönor'],
    ['1 biff à la Lindström', 1, undefined, 'biff à la Lindström'],
    ['1 dl grädde (gärna vispgrädde, 40 %)', 1, 'dl', 'grädde'],
    ['2 dl mjölk 1,5 %', 2, 'dl', 'mjölk 1,5 %'],
    ['1 tsk salt efter smak', 1, 'tsk', 'salt'],
    ['Salt efter smak', undefined, undefined, 'Salt'],
    ['salt och peppar', undefined, undefined, 'salt och peppar'],
    ['Salt and pepper, to taste', undefined, undefined, 'Salt and pepper'],
    ['ris till servering', undefined, undefined, 'ris'],
    ['1 msk smör till stekning', 1, 'msk', 'smör'],
    ['Smör och ströbröd till formen', undefined, undefined, 'Smör och ströbröd'],
    ['1 ägg för pensling', 1, undefined, 'ägg'],
    ['persilja, till garnering', undefined, undefined, 'persilja'],
    ['2 tbsp oil for frying', 2, 'tbsp', 'oil'],
    ['parsley to serve', undefined, undefined, 'parsley'],
    ['lemon wedges, as garnish', undefined, undefined, 'lemon wedges'],
    ['salt to taste', undefined, undefined, 'salt'],
    ['kryddor för tacos', undefined, undefined, 'kryddor för tacos'],
    ['fond till såsen', undefined, undefined, 'fond till såsen'],
    ['anis', undefined, undefined, 'anis'],
    ['Ananas i bitar, avrunnen', undefined, undefined, 'Ananas i bitar'],
    ['7up', undefined, undefined, '7up'],
    ['3 % mjölk', undefined, undefined, '3 % mjölk'],
    ['calcium', undefined, undefined, 'calcium'],
    ['en', undefined, undefined, 'en'],
    ['2 dl', 2, 'dl', undefined],
    ['0 g salt', undefined, undefined, 'salt'],
    ['(valfritt)', undefined, undefined, undefined],
  ])('%s', (text, amount, unit, name) => {
    expect(parseIngredientLine(text)).toEqual({ amount, name, text, unit })
  })
})

describe('withPackageSize', () => {
  test.each([
    [{ amount: 1, unit: 'burk' }, '1 burk kokosmjölk (400 ml)', { amount: 400, unit: 'ml' }],
    [{ amount: 2, unit: 'burk' }, '2 burkar kokosmjölk (400 ml)', { amount: 2, unit: 'burk' }],
    [{ amount: 2, unit: 'st' }, '2 filéer à 150 g', { amount: 300, unit: 'g' }],
    [{ amount: 1, unit: 'dl' }, '1 dl mjöl (60 g)', { amount: 1, unit: 'dl' }],
    [{ amount: 1, unit: 'burk' }, '1 burk bönor', { amount: 1, unit: 'burk' }],
  ])('%o of "%s"', (own, text, expected) => {
    expect(withPackageSize(own, text)).toEqual(expected)
  })
})

describe('addsNothing', () => {
  test.each([
    ['5 dl vatten', true],
    ['2 dl kallt vatten', true],
    ['1 cup boiling water', true],
    ['is', true],
    ['Vatten, 37 grader', true],
    ['kallt smör', false],
    ['varmt', false],
    ['vattenmelon', false],
    ['sparkling water', false],
    ['2 dl', false],
  ])('%s: %s', (text, expected) => {
    expect(addsNothing(parseIngredientLine(text))).toBe(expected)
  })
})
