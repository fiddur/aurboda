import { NUTRIENT_FIELD_NAMES, NUTRIENT_FIELDS } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import { BYGGVIR_NUTRIENTS, byggvirNutrients } from './byggvir-nutrients.ts'

/** Every id of the table in Byggvir's RECIPE-DATA.md, with its unit. */
const BYGGVIR_UNITS: Record<string, string> = {
  energy_kj: 'kJ',
  energy_kcal: 'kcal',
  fat: 'g',
  saturated_fat: 'g',
  monounsaturated_fat: 'g',
  polyunsaturated_fat: 'g',
  carbohydrate: 'g',
  sugars: 'g',
  added_sugar: 'g',
  free_sugar: 'g',
  monosaccharides: 'g',
  disaccharides: 'g',
  sucrose: 'g',
  fibre: 'g',
  whole_grain: 'g',
  protein: 'g',
  salt: 'g',
  alcohol: 'g',
  water: 'g',
  ash: 'g',
  cholesterol: 'mg',
  short_fatty_acids: 'g',
  lauric_acid: 'g',
  myristic_acid: 'g',
  palmitic_acid: 'g',
  palmitoleic_acid: 'g',
  stearic_acid: 'g',
  oleic_acid: 'g',
  linoleic_acid: 'g',
  linolenic_acid: 'g',
  arachidic_acid: 'g',
  arachidonic_acid: 'g',
  epa: 'g',
  dpa: 'g',
  dha: 'g',
  vitamin_a: 'µg',
  retinol: 'µg',
  beta_carotene: 'µg',
  vitamin_d: 'µg',
  vitamin_e: 'mg',
  thiamin: 'mg',
  riboflavin: 'mg',
  niacin: 'mg',
  niacin_equivalents: 'mg',
  vitamin_b6: 'mg',
  folate: 'µg',
  vitamin_b12: 'µg',
  vitamin_c: 'mg',
  calcium: 'mg',
  phosphorus: 'mg',
  magnesium: 'mg',
  potassium: 'mg',
  iron: 'mg',
  zinc: 'mg',
  iodine: 'µg',
  selenium: 'µg',
  sodium: 'mg',
}

describe('BYGGVIR_NUTRIENTS', () => {
  test('maps every id of the table except energy_kj', () => {
    expect(Object.keys(BYGGVIR_NUTRIENTS).toSorted()).toEqual(
      Object.keys(BYGGVIR_UNITS)
        .filter((id) => id !== 'energy_kj')
        .toSorted(),
    )
  })

  test('maps to nutrient fields, each once, in the same unit', () => {
    const fields = Object.values(BYGGVIR_NUTRIENTS)
    expect(fields.filter((field) => !NUTRIENT_FIELD_NAMES.includes(field))).toEqual([])
    expect(new Set(fields).size).toBe(fields.length)
    const units = new Map<string, string>(NUTRIENT_FIELDS.map(({ name, unit }) => [name, unit]))
    for (const [id, field] of Object.entries(BYGGVIR_NUTRIENTS)) {
      expect([id, units.get(field)]).toEqual([id, BYGGVIR_UNITS[id]])
    }
  })
})

describe('byggvirNutrients', () => {
  test('keeps a real zero, and leaves out what is unknown', () => {
    expect(
      byggvirNutrients({ alcohol: 0, energy_kcal: 41.45, energy_kj: 173, new_one: 3, salt: null }),
    ).toEqual({ alcohol: 0, calories: 41.45 })
    expect(byggvirNutrients(null)).toEqual({})
  })
})
