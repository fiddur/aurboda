import type { WhenMode } from '../pages/AddData/when'

const STORAGE_KEY = 'aurboda.add.whenModes'
const WHEN_MODES: readonly unknown[] = ['now', 'earlier', 'moment'] satisfies WhenMode[]

/** The When choice last used for each activity type on this device. */
export type WhenModes = ReadonlyMap<string, WhenMode>

const isEntry = (entry: [string, unknown]): entry is [string, WhenMode] => WHEN_MODES.includes(entry[1])

export const readWhenModes = (): WhenModes => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    if (typeof stored !== 'object' || stored === null) return new Map()
    return new Map(Object.entries(stored).filter(isEntry))
  } catch {
    return new Map()
  }
}

export const rememberWhenMode = (type: string, mode: WhenMode): void => {
  try {
    const modes = new Map(readWhenModes()).set(type, mode)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(modes)))
  } catch {
    // Without storage the form starts at Starting now, as it does for a new type.
  }
}

/** Forgets the choices: the next to log in on this browser may be someone else. */
export const clearWhenModes = (): void => {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Unreadable storage holds nothing to clear.
  }
}

export const whenModeFor = (type: string, stored: WhenModes): WhenMode => stored.get(type) ?? 'now'
