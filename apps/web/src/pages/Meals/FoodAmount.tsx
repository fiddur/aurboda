import type { FoodItemDetail, FoodItemPortion } from '@aurboda/api-spec'

import { AtLeast } from '../../components/AtLeast'
import { editMinimumFields, type FoodItemEdit, scaleNutrient, unitPatch } from './mealItems'

export type MacroField = 'calories' | 'protein' | 'carbs' | 'fat' | 'fiber'

export const MACRO_FIELDS = [
  'calories',
  'protein',
  'carbs',
  'fat',
  'fiber',
] as const satisfies readonly MacroField[]

const MACRO_LABELS: Record<MacroField, { before: string; unit: string }> = {
  calories: { before: '', unit: ' kcal' },
  protein: { before: 'P ', unit: 'g' },
  carbs: { before: 'C ', unit: 'g' },
  fat: { before: 'F ', unit: 'g' },
  fiber: { before: 'Fib ', unit: 'g' },
}

const parseNum = (v: string) => (v === '' ? undefined : parseFloat(v))

// The number the user enters is the quantity in the selected unit. When a
// portion (unit) is selected it's `portion_count`; on the base unit it's the
// legacy `quantity`. Either way it's the same input — the unit dropdown picks
// what the number is counted in.
function QuantityInput({
  item,
  onUpdate,
}: {
  item: FoodItemEdit
  onUpdate: (patch: Partial<FoodItemEdit>) => void
}) {
  const isPortion = !!item.food_item_portion_id
  const value = isPortion ? item.portion_count : item.quantity
  return (
    <input
      type="number"
      step="0.1"
      value={value ?? ''}
      placeholder="Qty"
      aria-label="Quantity"
      class="food-num-input"
      onInput={(e) => {
        const n = parseNum((e.target as HTMLInputElement).value)
        onUpdate(isPortion ? { portion_count: n } : { quantity: n })
      }}
    />
  )
}

// Unit dropdown. The base unit is itself an option (value ""); each portion
// is a bare named unit (no leading number — the count lives in QuantityInput).
function UnitPicker({
  selectedId,
  portions,
  baseUnitLabel,
  onPick,
}: {
  selectedId: string | undefined
  portions: FoodItemPortion[]
  baseUnitLabel: string
  onPick: (portionId: string) => void
}) {
  return (
    <select
      class="food-portion-picker"
      aria-label="Unit"
      value={selectedId ?? ''}
      onChange={(e) => onPick((e.target as HTMLSelectElement).value)}
    >
      <option value="">{baseUnitLabel}</option>
      {portions.map((p) => (
        <option key={p.id} value={p.id}>
          {p.label_unit}
        </option>
      ))}
    </select>
  )
}

/** How much of a food: a number and the unit it is counted in. `detail` is undefined until it has loaded. */
export function FoodAmountFields({
  item,
  detail,
  onUpdate,
}: {
  item: FoodItemEdit
  detail: FoodItemDetail | undefined
  onUpdate: (patch: Partial<FoodItemEdit>) => void
}) {
  return (
    <>
      <QuantityInput item={item} onUpdate={onUpdate} />
      <UnitPicker
        selectedId={item.food_item_portion_id}
        portions={detail?.portions ?? []}
        baseUnitLabel={detail?.default_unit || 'unit'}
        onPick={(portionId) => onUpdate(unitPatch(item, detail, portionId))}
      />
    </>
  )
}

/** The energy and macros of the row's amount, those that are known. */
export function FoodMacros({ item, detail }: { item: FoodItemEdit; detail: FoodItemDetail | undefined }) {
  const portionScale =
    item.food_item_portion_id && item.portion && typeof item.portion_count === 'number'
      ? { count: item.portion_count, base_equivalent: item.portion.base_equivalent }
      : undefined
  const minimumFields = editMinimumFields(item, detail)
  return (
    <>
      {MACRO_FIELDS.map((field) => {
        const value = scaleNutrient(item.ref, field, item.quantity, portionScale)
        if (typeof value !== 'number') return null
        return (
          <span key={field}>
            {MACRO_LABELS[field].before}
            <AtLeast field={field} minimumFields={minimumFields} />
            {value}
            {MACRO_LABELS[field].unit}
          </span>
        )
      })}
    </>
  )
}
