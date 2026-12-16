import { describe, expect, test } from 'vitest'

import { runDueReminders } from './reminder-scheduler.ts'

describe('runDueReminders', () => {
  test('visits every user', async () => {
    const visited: string[] = []
    const count = await runDueReminders({
      listUsers: async () => ['alice', 'bob'],
      raiseDue: async (user) => visited.push(user),
    })
    expect(count).toBe(2)
    expect(visited).toEqual(['alice', 'bob'])
  })

  test('one failing user does not stop the rest, and is reported', async () => {
    const visited: string[] = []
    const errors: [string, unknown][] = []
    const boom = new Error('db gone')
    await runDueReminders({
      listUsers: async () => ['alice', 'bob', 'carol'],
      onUserError: (user, error) => errors.push([user, error]),
      raiseDue: async (user) => {
        if (user === 'bob') throw boom
        visited.push(user)
      },
    })
    expect(visited).toEqual(['alice', 'carol'])
    expect(errors).toEqual([['bob', boom]])
  })

  test('raises the important dates of every user as a second step', async () => {
    const visited: string[] = []
    await runDueReminders({
      listUsers: async () => ['alice', 'bob'],
      raiseDue: async () => {},
      raiseImportantDates: async (user) => visited.push(user),
    })
    expect(visited).toEqual(['alice', 'bob'])
  })

  test('a failing step leaves the other step and the other users', async () => {
    const reminders: string[] = []
    const dates: string[] = []
    const errors: [string, unknown][] = []
    const boom = new Error('reminders gone')
    await runDueReminders({
      listUsers: async () => ['alice', 'bob'],
      onUserError: (user, error) => errors.push([user, error]),
      raiseDue: async (user) => {
        if (user === 'alice') throw boom
        reminders.push(user)
      },
      raiseImportantDates: async (user) => {
        if (user === 'bob') throw boom
        dates.push(user)
      },
    })
    expect(reminders).toEqual(['bob'])
    expect(dates).toEqual(['alice'])
    expect(errors).toEqual([
      ['alice', boom],
      ['bob', boom],
    ])
  })
})

describe('runDueReminders with overdue timers', () => {
  test('stops overdue timers for every user as its own step', async () => {
    const calls: string[] = []
    await runDueReminders({
      listUsers: async () => ['alice', 'bob'],
      raiseDue: async (user) => calls.push(`reminders:${user}`),
      stopOverdueTimers: async (user) => calls.push(`timers:${user}`),
    })
    expect(calls).toEqual(['reminders:alice', 'timers:alice', 'reminders:bob', 'timers:bob'])
  })

  test('a failing timer stop is reported as Timer stop', async () => {
    const steps: string[] = []
    await runDueReminders({
      listUsers: async () => ['alice'],
      onUserError: (_user, _error, step) => steps.push(step),
      raiseDue: async () => {},
      stopOverdueTimers: async () => {
        throw new Error('db gone')
      },
    })
    expect(steps).toEqual(['Timer stop'])
  })
})

describe('runDueReminders with check-ins', () => {
  test('runs the check-in step for every user after the reminders', async () => {
    const calls: string[] = []
    await runDueReminders({
      listUsers: async () => ['alice', 'bob'],
      raiseDue: async (user) => calls.push(`reminders:${user}`),
      raiseDueCheckIns: async (user) => calls.push(`check-ins:${user}`),
    })
    expect(calls).toEqual(['reminders:alice', 'check-ins:alice', 'reminders:bob', 'check-ins:bob'])
  })

  test('a failing step is reported with its name and stops neither the other step nor the other users', async () => {
    const calls: string[] = []
    const errors: [string, unknown, string][] = []
    const boom = new Error('bad schedule')
    await runDueReminders({
      listUsers: async () => ['alice', 'bob'],
      onUserError: (user, error, step) => errors.push([user, error, step]),
      raiseDue: async (user) => {
        if (user === 'alice') throw boom
        calls.push(`reminders:${user}`)
      },
      raiseDueCheckIns: async (user) => {
        if (user === 'bob') throw boom
        calls.push(`check-ins:${user}`)
      },
    })
    expect(calls).toEqual(['check-ins:alice', 'reminders:bob'])
    expect(errors).toEqual([
      ['alice', boom, 'Reminder'],
      ['bob', boom, 'Check-in'],
    ])
  })
})

describe('runDueReminders with goal streaks', () => {
  test('runs the goal streak step for every user after the others', async () => {
    const calls: string[] = []
    await runDueReminders({
      listUsers: async () => ['alice', 'bob'],
      raiseDue: async (user) => calls.push(`reminders:${user}`),
      raiseGoalStreaks: async (user) => calls.push(`streaks:${user}`),
      raiseImportantDates: async (user) => calls.push(`dates:${user}`),
    })
    expect(calls).toEqual([
      'reminders:alice',
      'dates:alice',
      'streaks:alice',
      'reminders:bob',
      'dates:bob',
      'streaks:bob',
    ])
  })

  test('a failing goal streak step is reported under its name', async () => {
    const errors: [string, unknown, string][] = []
    const boom = new Error('no goals')
    await runDueReminders({
      listUsers: async () => ['alice'],
      onUserError: (user, error, step) => errors.push([user, error, step]),
      raiseDue: async () => {},
      raiseGoalStreaks: async () => {
        throw boom
      },
    })
    expect(errors).toEqual([['alice', boom, 'Goal streak']])
  })
})

describe('runDueReminders with goals out of range', () => {
  test('runs the goal out of range step for every user right after the goal streaks', async () => {
    const calls: string[] = []
    await runDueReminders({
      listUsers: async () => ['alice', 'bob'],
      raiseDue: async (user) => calls.push(`reminders:${user}`),
      raiseGoalRanges: async (user) => calls.push(`ranges:${user}`),
      raiseGoalStreaks: async (user) => calls.push(`streaks:${user}`),
      raiseScorecardRetests: async (user) => calls.push(`retests:${user}`),
    })
    expect(calls).toEqual([
      'reminders:alice',
      'streaks:alice',
      'ranges:alice',
      'retests:alice',
      'reminders:bob',
      'streaks:bob',
      'ranges:bob',
      'retests:bob',
    ])
  })

  test('a failing goal out of range step is reported under its name and stops neither the other steps nor users', async () => {
    const errors: [string, unknown, string][] = []
    const calls: string[] = []
    const boom = new Error('no range table')
    await runDueReminders({
      listUsers: async () => ['alice', 'bob'],
      onUserError: (user, error, step) => errors.push([user, error, step]),
      raiseDue: async () => {},
      raiseGoalRanges: async (user) => {
        if (user === 'alice') throw boom
        calls.push(`ranges:${user}`)
      },
      raiseScorecardRetests: async (user) => calls.push(`retests:${user}`),
    })
    expect(errors).toEqual([['alice', boom, 'Goal out of range']])
    expect(calls).toEqual(['retests:alice', 'ranges:bob', 'retests:bob'])
  })
})

describe('runDueReminders with scorecard retests', () => {
  test('runs the scorecard retest step for every user after the goal streaks', async () => {
    const calls: string[] = []
    await runDueReminders({
      listUsers: async () => ['alice', 'bob'],
      raiseDue: async (user) => calls.push(`reminders:${user}`),
      raiseGoalStreaks: async (user) => calls.push(`streaks:${user}`),
      raiseScorecardRetests: async (user) => calls.push(`retests:${user}`),
    })
    expect(calls).toEqual([
      'reminders:alice',
      'streaks:alice',
      'retests:alice',
      'reminders:bob',
      'streaks:bob',
      'retests:bob',
    ])
  })

  test('a failing scorecard retest step is reported under its name and stops no other user', async () => {
    const errors: [string, unknown, string][] = []
    const visited: string[] = []
    const boom = new Error('no scorecard table')
    await runDueReminders({
      listUsers: async () => ['alice', 'bob'],
      onUserError: (user, error, step) => errors.push([user, error, step]),
      raiseDue: async () => {},
      raiseScorecardRetests: async (user) => {
        if (user === 'alice') throw boom
        visited.push(user)
      },
    })
    expect(errors).toEqual([['alice', boom, 'Scorecard retest']])
    expect(visited).toEqual(['bob'])
  })
})

describe('runDueReminders with strength plans', () => {
  test('runs the strength plan step for every user after the scorecard retests', async () => {
    const calls: string[] = []
    await runDueReminders({
      listUsers: async () => ['alice', 'bob'],
      raiseDue: async (user) => calls.push(`reminders:${user}`),
      raiseScorecardRetests: async (user) => calls.push(`retests:${user}`),
      raiseStrengthPlans: async (user) => calls.push(`plans:${user}`),
    })
    expect(calls).toEqual([
      'reminders:alice',
      'retests:alice',
      'plans:alice',
      'reminders:bob',
      'retests:bob',
      'plans:bob',
    ])
  })

  test('a failing strength plan step is reported under its name and stops neither the other steps nor users', async () => {
    const errors: [string, unknown, string][] = []
    const visited: string[] = []
    const boom = new Error('no strength_plans table')
    await runDueReminders({
      listUsers: async () => ['alice', 'bob'],
      onUserError: (user, error, step) => errors.push([user, error, step]),
      raiseDue: async (user) => visited.push(`reminders:${user}`),
      raiseStrengthPlans: async (user) => {
        if (user === 'alice') throw boom
        visited.push(`plans:${user}`)
      },
    })
    expect(errors).toEqual([['alice', boom, 'Strength plan']])
    expect(visited).toEqual(['reminders:alice', 'reminders:bob', 'plans:bob'])
  })
})
