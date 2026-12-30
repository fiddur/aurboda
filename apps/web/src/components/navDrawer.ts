import { signal } from '@preact/signals'

/** Whether the menu drawer of a narrow screen is open: the top bar's ☰ and the bottom bar's Menu both open it. */
export const navDrawerOpen = signal(false)

export const closeNavDrawer = (): void => {
  navDrawerOpen.value = false
}

export const toggleNavDrawer = (): void => {
  navDrawerOpen.value = !navDrawerOpen.value
}
