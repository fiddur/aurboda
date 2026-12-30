// @vitest-environment jsdom
import type { Goal } from '@aurboda/api-spec'

import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../AddToDashboardModal', () => ({ AddToDashboardModal: () => null }))
const setGoalModal = vi.hoisted(() => vi.fn((_props: { goal: Goal; onClose: () => void }) => null))
vi.mock('../SetGoalModal', () => ({ SetGoalModal: setGoalModal }))

import { goalsHref } from '../goalPrefill'
import { ChartMenu, type ChartMenuProps } from './ChartMenu'

const root = document.createElement('div')

const openAt = (left: number) => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left } as DOMRect)
  act(() => render(h(ChartMenu, { extraLinks: [{ href: '/challenges', label: 'Challenge friends' }] }), root))
  act(() => root.querySelector('button')?.click())
  return root.querySelector<HTMLElement>('[role="menu"]')
}

afterEach(() => {
  act(() => render(null, root))
  vi.restoreAllMocks()
  setGoalModal.mockClear()
})

describe('ChartMenu', () => {
  it('stays under its button where there is room', () => {
    expect(openAt(40)?.style.right).toBe('')
  })

  it('moves in from the left edge of the screen', () => {
    expect(openAt(-12)?.style.right).toBe('-20px')
  })
})

describe('ChartMenu goals', () => {
  const goalHref = goalsHref({ metric: 'steps', new: 'metric', window: '7d' })
  const trendHref = goalsHref({ new: 'trend', pattern: 'coffee', source_type: 'activity_type' })
  const onWindowClick = vi.fn((e: MouseEvent) => e.preventDefault())
  const items = () => [...root.querySelectorAll<HTMLAnchorElement>('[role="menuitem"]')]
  const open = (props: ChartMenuProps) => {
    act(() => render(h(ChartMenu, props), root))
    act(() => root.querySelector('button')!.click())
  }
  const click = (label: string, init: MouseEventInit = {}) => {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init })
    onWindowClick.mockClear()
    act(
      () =>
        void items()
          .find((i) => i.textContent === label)!
          .dispatchEvent(event),
    )
    return event
  }

  beforeEach(() => {
    document.body.append(root)
    window.addEventListener('click', onWindowClick)
  })
  afterEach(() => {
    window.removeEventListener('click', onWindowClick)
    root.remove()
  })

  it('a plain click sets the goal in a dialog, without the router seeing it', () => {
    open({ goalHref })
    expect(items()[0].getAttribute('href')).toBe(goalHref)
    expect(click('Set a goal').defaultPrevented).toBe(true)
    expect(onWindowClick).not.toHaveBeenCalled()
    expect(root.querySelector('[role="menu"]')).toBeNull()
    expect(setGoalModal.mock.lastCall![0].goal).toMatchObject({
      goal_type: 'metric',
      metric: 'steps',
      window: '7d',
    })
  })

  it('gives focus back to its button when the dialog closes', () => {
    open({ goalHref })
    click('Set a goal')
    act(() => setGoalModal.mock.lastCall![0].onClose())
    expect(document.activeElement).toBe(root.querySelector('button'))
  })

  it.each([{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }])(
    'leaves a click with %o to the browser',
    (modifier) => {
      open({ goalHref })
      click('Set a goal', modifier)
      expect(onWindowClick).toHaveBeenCalledTimes(1)
      expect(setGoalModal).not.toHaveBeenCalled()
    },
  )

  it('follows a link that holds no goal', () => {
    open({ goalHref: '/goals' })
    click('Set a goal')
    expect(onWindowClick).toHaveBeenCalledTimes(1)
    expect(setGoalModal).not.toHaveBeenCalled()
  })

  it('lists further goals before the further links, and sets them in the dialog too', () => {
    open({
      extraGoals: [{ href: trendHref, label: 'Set a trend goal' }],
      extraLinks: [{ href: '/chart', label: 'Open trend in Chart Explorer' }],
      goalHref,
    })
    expect(items().map((i) => i.textContent)).toEqual([
      'Set a goal',
      'Set a trend goal',
      'Open trend in Chart Explorer',
    ])
    click('Set a trend goal')
    expect(setGoalModal.mock.lastCall![0].goal).toMatchObject({ goal_type: 'trend', pattern: 'coffee' })
  })

  it('shows with nothing but a further goal', () => {
    open({ extraGoals: [{ href: trendHref, label: 'Set a trend goal' }] })
    expect(items()).toHaveLength(1)
  })
})
