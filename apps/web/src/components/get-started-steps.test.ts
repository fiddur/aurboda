import { describe, expect, test } from 'vitest'

import { countDone, type GetStartedInput, getStartedSteps, isGetStartedVisible } from './get-started-steps'
import { hiddenForFocus } from './menu-focus'

const fresh: GetStartedInput = {
  challengeCount: 0,
  dismissed: false,
  focusUnsaved: false,
  followingCount: 0,
  hasDesktopScreenTime: false,
  hasHealthConnectData: false,
  hasManualLog: false,
  hiddenPages: [],
  manualDone: [],
  pinnedPages: [],
  wearableConnected: false,
}

const ids = (input: Partial<GetStartedInput>) =>
  getStartedSteps({ ...fresh, ...input }).map((step) => step.id)
const stepOf = (id: string, input: Partial<GetStartedInput>) =>
  getStartedSteps({ ...fresh, ...input }).find((s) => s.id === id)
const doneIds = (input: GetStartedInput) =>
  getStartedSteps(input)
    .filter((step) => step.done)
    .map((step) => step.id)

describe('getStartedSteps', () => {
  test('lists the steps in order, none done for a new account', () => {
    const steps = getStartedSteps(fresh)

    expect(steps.map((step) => step.id)).toEqual([
      'focus',
      'android_app',
      'wearable',
      'first_log',
      'computer_time',
      'social',
      'ask_ai',
    ])
    expect(countDone(steps)).toBe(0)
  })

  test.each<[string, Partial<GetStartedInput>, string]>([
    ['the menu tailored', { manualDone: ['focus'] }, 'focus'],
    ['a hidden page', { hiddenPages: ['/meals'] }, 'focus'],
    ['a pinned page', { pinnedPages: ['/meals'] }, 'focus'],
    ['Health Connect data', { hasHealthConnectData: true }, 'android_app'],
    ['a connected source', { wearableConnected: true }, 'wearable'],
    ['something logged by hand', { hasManualLog: true }, 'first_log'],
    ['desktop screen time', { hasDesktopScreenTime: true }, 'computer_time'],
    ['following someone', { followingCount: 2 }, 'social'],
    ['in a challenge', { challengeCount: 1 }, 'social'],
    ['asking the AI marked done', { manualDone: ['ask_ai'] }, 'ask_ai'],
  ])('%s completes only its step', (_name, signal, id) => {
    expect(doneIds({ ...fresh, ...signal })).toEqual([id])
  })

  test('the focus step asks until the answer is saved, then says so with a link to change it', () => {
    expect(
      stepOf('focus', { focusUnsaved: true, hiddenPages: ['/meals'], manualDone: ['focus'] }),
    ).toMatchObject({
      done: false,
      title: 'What are you tracking?',
    })
    expect(stepOf('focus', { manualDone: ['focus'] })).toMatchObject({
      action: { href: '/settings#menu', label: 'Change' },
      done: true,
      title: 'Your menu is tailored',
    })
  })

  test('leaves out the computer step with Screen time hidden', () => {
    expect(ids({ hiddenPages: ['/media'] })).toContain('computer_time')
    expect(ids({ hiddenPages: ['/screentime-categories'] })).not.toContain('computer_time')
  })

  test('leaves out the social step only with every sharing page hidden', () => {
    expect(ids({ hiddenPages: ['/feed', '/challenges'] })).toContain('social')
    expect(ids({ hiddenPages: ['/feed', '/challenges', '/dashboards'] })).not.toContain('social')
  })

  test.each<[string, Partial<GetStartedInput>, boolean]>([
    ['a wearable delivers', { wearableConnected: true }, false],
    ['the phone delivers', { hasHealthConnectData: true }, false],
    ['a wearable delivers and it is done', { hasManualLog: true, wearableConnected: true }, true],
  ])('the first log step when %s', (_name, input, shown) => {
    expect(ids(input).includes('first_log')).toBe(shown)
  })

  test('the first log goes to Meals when only nutrition is tracked', () => {
    const only = (...focus: Parameters<typeof hiddenForFocus>[0]) =>
      stepOf('first_log', { hiddenPages: hiddenForFocus(focus, []) })?.action?.href
    expect(only('nutrition')).toBe('/meals')
    expect(only('nutrition', 'health')).toBe('/add')
    expect(stepOf('first_log', {})?.action?.href).toBe('/add')
  })

  test('only the AI step is marked by hand', () => {
    expect(
      getStartedSteps(fresh)
        .filter((step) => step.manual)
        .map((step) => step.id),
    ).toEqual(['ask_ai'])
  })

  test('the focus and computer steps have no link of their own: what to do sits in the row', () => {
    expect(
      getStartedSteps(fresh)
        .filter((step) => !step.action)
        .map((step) => step.id),
    ).toEqual(['focus', 'computer_time'])
  })
})

describe('isGetStartedVisible', () => {
  const originalDone: GetStartedInput = {
    ...fresh,
    followingCount: 1,
    hasDesktopScreenTime: true,
    hasHealthConnectData: true,
    manualDone: ['ask_ai'],
    wearableConnected: true,
  }

  test('shows while any step is left', () => {
    expect(isGetStartedVisible(fresh)).toBe(true)
    expect(isGetStartedVisible({ ...originalDone, manualDone: ['focus'] })).toBe(true)
  })

  test('hides once all are done', () => {
    expect(
      isGetStartedVisible({ ...originalDone, hasManualLog: true, manualDone: ['ask_ai', 'focus'] }),
    ).toBe(false)
  })

  test('does not come back for an account that finished before the focus and first log steps', () => {
    expect(isGetStartedVisible(originalDone)).toBe(false)
  })

  test('a step left out does not keep it open', () => {
    const hiddenPages = ['/screentime-categories', '/feed', '/challenges', '/dashboards']
    const input = { ...originalDone, followingCount: 0, hasDesktopScreenTime: false }
    expect(isGetStartedVisible(input)).toBe(true)
    expect(isGetStartedVisible({ ...input, hiddenPages })).toBe(false)
  })

  test('hides once dismissed', () => {
    expect(isGetStartedVisible({ ...fresh, dismissed: true })).toBe(false)
  })
})
