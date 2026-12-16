import type { Timer } from '@aurboda/api-spec'

import type { WhenMode } from './when'

/** The type's timers to offer as chips: only for Starting now, and only a type that has some. */
export const timerChoices = (def: { timers?: Timer[] } | undefined, when: WhenMode): Timer[] =>
  when === 'now' ? (def?.timers ?? []) : []

/** The chosen chip's timer; undefined is No timer, also when the choice is no longer offered. */
export const chosenTimer = (choices: Timer[], id: string | undefined): Timer | undefined =>
  id === undefined ? undefined : choices.find((t) => t.id === id)
