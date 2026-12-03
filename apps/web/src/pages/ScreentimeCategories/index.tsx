import { ScreentimeCategoriesSettings } from '../../components/ScreentimeCategoriesSettings'
import { auth } from '../../state/auth'
import { RecategorizingNotice } from './RecategorizingNotice'
import { UncategorizedApps } from './UncategorizedApps'
import '../../components/page-layout.css'
import './style.css'

export function ScreentimeCategories() {
  const isLoggedIn = auth.value.token
  if (!isLoggedIn) {
    return (
      <div class="page page--full data-sources-page">
        <p>Please log in to manage screen time categories.</p>
      </div>
    )
  }

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Screen time categories</h1>
        <p class="page-subtitle">
          Sort your screen time into categories. A category matches apps and window titles, and is shared by
          every screen time source (RescueTime, ActivityWatch desktop and Android).
        </p>
      </div>

      <UncategorizedApps />

      <h2>Categories</h2>
      <ScreentimeCategoriesSettings />
      <RecategorizingNotice />
    </div>
  )
}
