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

const work: CalendarConfig = {
  host: 'cal.example.org',
  name: 'Work',
  password_set: false,
  ref: '0123456789abcdef',
}
const home: CalendarConfig = {
  host: 'cloud.example.org',
  name: 'Home',
  password_set: true,
  ref: 'fedcba9876543210',
  username: 'alice',
}
const calendars = [work, home]
const sentWork = { name: 'Work', ref: work.ref }
const sentHome = { name: 'Home', ref: home.ref, username: 'alice' }

describe('newCalendarNameError', () => {
  it('refuses a name already in the list, trimmed', () => {
    expect(newCalendarNameError(calendars, ' Work ')).toBe('A calendar named Work exists already')
    expect(newCalendarNameError(calendars, 'work')).toBeNull()
    expect(newCalendarNameError([], 'Work')).toBeNull()
  })
})

describe('the list a save sends', () => {
  it('adds a calendar with its sign-in, and the others without a URL or password', () => {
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
    expect(Object.keys(sent[1]).sort()).toEqual(['name', 'ref', 'username'])
  })

  it('leaves a blank sign-in out', () => {
    const [added] = withCalendarAdded([], {
      name: 'Gym',
      password: '',
      url: 'https://cal.example.org/gym.ics',
      username: ' ',
    })
    expect(Object.keys(added).sort()).toEqual(['name', 'url'])
  })

  it('removes a calendar', () => {
    expect(withCalendarRemoved(calendars, 0)).toEqual([sentHome])
  })

  it('removes one of two calendars sharing a name, naming the other by its ref', () => {
    const pair = [work, { ...home, name: 'Work' }]
    expect(withCalendarRemoved(pair, 0)).toEqual([{ ...sentHome, name: 'Work' }])
    expect(withCalendarRemoved(pair, 1)).toEqual([sentWork])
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
