import type { NutrientFields } from '@aurboda/api-spec'

import type { NutrientFieldName } from './types.ts'

import { isRecord } from './text.ts'

/**
 * Byggvir's nutrient ids and the field each one is here, from the table in its RECIPE-DATA.md. The
 * units are the same on both sides. `energy_kj` is left out: it is `energy_kcal` over again.
 */
export const BYGGVIR_NUTRIENTS: Readonly<Record<string, NutrientFieldName>> = {
  energy_kcal: 'calories',
  fat: 'fat',
  saturated_fat: 'saturated_fat',
  monounsaturated_fat: 'monounsaturated_fat',
  polyunsaturated_fat: 'polyunsaturated_fat',
  carbohydrate: 'carbs',
  sugars: 'sugars',
  added_sugar: 'added_sugars',
  free_sugar: 'free_sugars',
  monosaccharides: 'monosaccharides',
  disaccharides: 'disaccharides',
  sucrose: 'sucrose',
  fibre: 'fiber',
  whole_grain: 'whole_grain',
  protein: 'protein',
  salt: 'salt',
  alcohol: 'alcohol',
  water: 'water',
  ash: 'ash',
  cholesterol: 'cholesterol',
  short_fatty_acids: 'short_chain_fatty_acids',
  lauric_acid: 'lauric_acid',
  myristic_acid: 'myristic_acid',
  palmitic_acid: 'palmitic_acid',
  palmitoleic_acid: 'palmitoleic_acid',
  stearic_acid: 'stearic_acid',
  oleic_acid: 'oleic_acid',
  linoleic_acid: 'la',
  linolenic_acid: 'ala',
  arachidic_acid: 'arachidic_acid',
  arachidonic_acid: 'aa',
  epa: 'epa',
  dpa: 'dpa',
  dha: 'dha',
  vitamin_a: 'vitamin_a',
  retinol: 'retinol',
  beta_carotene: 'beta_carotene',
  vitamin_d: 'vitamin_d',
  vitamin_e: 'vitamin_e',
  thiamin: 'b1_thiamine',
  riboflavin: 'b2_riboflavin',
  niacin: 'b3_niacin',
  niacin_equivalents: 'niacin_equivalents',
  vitamin_b6: 'b6_pyridoxine',
  folate: 'folate',
  vitamin_b12: 'b12_cobalamin',
  vitamin_c: 'vitamin_c',
  calcium: 'calcium',
  phosphorus: 'phosphorus',
  magnesium: 'magnesium',
  potassium: 'potassium',
  iron: 'iron',
  zinc: 'zinc',
  iodine: 'iodine',
  selenium: 'selenium',
  sodium: 'sodium',
}

/** Ids this version does not know are skipped, and so is a nutrient without a figure. */
export const byggvirNutrients = (values: unknown): NutrientFields => {
  if (!isRecord(values)) return {}
  return Object.fromEntries(
    Object.entries(BYGGVIR_NUTRIENTS).flatMap(([id, field]) => {
      const value = values[id]
      return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? [[field, value]] : []
    }),
  )
}
