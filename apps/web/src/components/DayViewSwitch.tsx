import { useLocation } from 'preact-iso'

import { timelineDayHref } from '../pages/Timeline/viewHash'
import { claimClick, isPlainLeftClick } from '../utils/plainClick'
import { tabHref } from './tab-href'

/** The view already shown stays as it is, with the filter or range in its address. */
const stay = (e: MouseEvent) => {
  if (isPlainLeftClick(e)) claimClick(e)
}

/** Switches a day between the Timeline and the Data page's list. `date` is the local day, yyyy-MM-dd. */
export function DayViewSwitch({ current, date }: { current: 'timeline' | 'list'; date: string }) {
  const { query } = useLocation()
  const views = [
    { href: current === 'timeline' ? '/timeline' : timelineDayHref(date), id: 'timeline', label: 'Timeline' },
    { href: `/data?${new URLSearchParams({ date }).toString()}`, id: 'list', label: 'List' },
  ]
  return (
    <nav class="segmented day-view-switch" aria-label="Day view">
      {views.map((view) => (
        <a
          key={view.id}
          href={tabHref(view.href, query)}
          class={`segmented-item${view.id === current ? ' active' : ''}`}
          aria-current={view.id === current ? 'page' : undefined}
          onClick={view.id === current ? stay : undefined}
        >
          {view.label}
        </a>
      ))}
    </nav>
  )
}
