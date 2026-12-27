import { describe, expect, test } from 'vitest'

import { lastWord, relevantFoods } from './relevant-foods.ts'

const named = (name: string, foods: string[]) =>
  relevantFoods(
    name,
    foods.map((food) => ({ name: food })),
  ).map((food) => food.name)

describe('relevantFoods', () => {
  test.each([
    [
      'röda linser',
      ['Linssoppa', 'Linser torkade', 'Röda linser konserv. u. lag'],
      ['Röda linser konserv. u. lag', 'Linser torkade'],
    ],
    ['gula lökar', ['Gula ärtor', 'Purjolök', 'Lök gul'], ['Lök gul', 'Gula ärtor']],
    ['riven ingefära', ['Ost riven', 'Ingefära färsk'], ['Ingefära färsk', 'Ost riven']],
    ['pkt jäst', ['Pytt i panna', 'Gästabud'], []],
    ['jäst', ['Gästabud', 'Jäst färsk'], ['Jäst färsk']],
    ['svartpeppar', ['Svartrot'], []],
    ['krossade tomater', ['Tomat', 'Tomater krossad'], ['Tomater krossad', 'Tomat']],
    ['kyckling', ['Kycklingfilé', 'Kyckling hel'], ['Kycklingfilé', 'Kyckling hel']],
    ['CREME fraiche', ['Crème fraîche 34 %'], ['Crème fraîche 34 %']],
    ['te', ['Tegel', 'Te, svart'], ['Te, svart']],
    ['mjölk 1,5 %', ['Mellanmjölk', 'Mjölk (3 %)', 'Mjölk 1.5%'], ['Mjölk 1.5%', 'Mjölk (3 %)']],
    ['salt', [], []],
  ])('%s', (name, foods, expected) => {
    expect(named(name, foods)).toEqual(expected)
  })
})

describe('lastWord', () => {
  test.each([
    ['pkt jäst', 'jäst'],
    ['salt', 'salt'],
    ['basilika/oregano', 'oregano'],
    ['%', undefined],
  ])('%s', (text, expected) => {
    expect(lastWord(text)).toBe(expected)
  })
})
