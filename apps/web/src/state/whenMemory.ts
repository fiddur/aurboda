import type { WhenMode } from '../pages/AddData/when'
import type { AccountStorage } from './account-storage'

const STORAGE_KEY = 'aurboda.add.whenModes'
const WHEN_MODES: readonly unknown[] = ['now', 'earlier', 'moment'] satisfies WhenMode[]

/** The When choice an account last used for each activity type on this device. */
export type WhenModes = ReadonlyMap<string, WhenMode>

const isEntry = (entry: [string, unknown]): entry is [string, WhenMode] => WHEN_MODES.includes(entry[1])

export const readWhenModes = (storage: AccountStorage | undefined): WhenModes => {
  try {
    const stored: unknown = JSON.parse(storage?.getItem(STORAGE_KEY) ?? '{}')
    if (typeof stored !== 'object' || stored === null) return new Map()
    return new Map(Object.entries(stored).filter(isEntry))
  } catch {
    return new Map()
  }
}

export const rememberWhenMode = (type: string, mode: WhenMode, storage: AccountStorage | undefined): void => {
  try {
    const modes = new Map(readWhenModes(storage)).set(type, mode)
    storage?.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(modes)))
  } catch {
    // Without storage the form starts at Starting now, as it does for a new type.
  }
}

export const whenModeFor = (type: string, stored: WhenModes): WhenMode => stored.get(type) ?? 'now'
