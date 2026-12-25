import type { CalendarConfig } from '@aurboda/api-spec'

import { describe, expect, it } from 'vitest'

import {
  keepsSavedPassword,
  newCalendarNameError,
  withCalendarAdded,
  withCalendarRemoved,
  withSignIn,
  withSignInRemoved,
} from './calendars'

const work: CalendarConfig = { name: 'Work', password_set: false, url: 'https://cal.example.org/work.ics' }
const home: CalendarConfig = {
  name: 'Home',
  password_set: true,
  url: 'https://cloud.example.org/home.ics',
  username: 'alice',
}
const calendars = [work, home]
const sentWork = { name: 'Work', url: work.url }
const sentHome = { name: 'Home', url: home.url, username: 'alice' }

describe('newCalendarNameError', () => {
  it('refuses a name already in the list, trimmed', () => {
    expect(newCalendarNameError(calendars, ' Work ')).toBe('A calendar named Work exists already')
    expect(newCalendarNameError(calendars, 'work')).toBeNull()
    expect(newCalendarNameError([], 'Work')).toBeNull()
  })
})

describe('the list a save sends', () => {
  it('adds a calendar with its sign-in, and the others without a password', () => {
    const form = {
      name: ' Gym ',
      password: ' pw ',
      url: ' https://cal.example.org/gym.ics ',
      username: ' bob ',
    }
    const sent = withCalendarAdded(calendars, form)
    expect(sent).toEqual([
      sentWork,
      sentHome,
      { name: 'Gym', password: ' pw ', url: 'https://cal.example.org/gym.ics', username: 'bob' },
    ])
    expect(sent[1]).not.toHaveProperty('password')
    expect(sent[1]).not.toHaveProperty('password_set')
  })

  it('leaves a blank sign-in out', () => {
    const [added] = withCalendarAdded([], { name: 'Gym', password: '', url: work.url, username: ' ' })
    expect(Object.keys(added).sort()).toEqual(['name', 'url'])
  })

  it('removes a calendar', () => {
    expect(withCalendarRemoved(calendars, 0)).toEqual([sentHome])
  })

  it('changes one sign-in, where an empty password keeps the saved one', () => {
    expect(withSignIn(calendars, 0, { password: 'pw', username: ' bob ' })).toEqual([
      { ...sentWork, password: 'pw', username: 'bob' },
      sentHome,
    ])
    const kept = withSignIn(calendars, 1, { password: '', username: 'alice' })
    expect(kept).toEqual([sentWork, sentHome])
    expect(kept[1]).not.toHaveProperty('password')
  })

  it('removes a sign-in with nulls', () => {
    expect(withSignInRemoved(calendars, 1)).toEqual([
      sentWork,
      { ...sentHome, password: null, username: null },
    ])
  })
})

describe('keepsSavedPassword', () => {
  it('holds only for the stored user name', () => {
    expect(keepsSavedPassword(home, ' alice ')).toBe(true)
    expect(keepsSavedPassword(home, 'bob')).toBe(false)
    expect(keepsSavedPassword(work, '')).toBe(false)
  })
})
