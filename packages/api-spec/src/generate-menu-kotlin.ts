/**
 * Writes the shared menu (`menu.ts`) as Kotlin, for the Android app's More tab and bottom bar.
 *
 * Run with: pnpm generate:kotlin:menu
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

import { indent, kotlinString, listOf } from './kotlin-source.ts'
import {
  APP_ONLY_LINKS,
  APP_SCREENS,
  APP_TAB_GROUPS,
  CUSTOMIZE_MENU_LINK,
  DEFAULT_APP_TABS,
  HELP_LINK,
  MAX_APP_TABS,
  MENU_ALWAYS_SHOWN,
  NAV_SECTIONS,
  NAV_TOP_LINKS,
  type NavLink,
  type NavSection,
  NOTIFICATIONS_LINK,
  SETTINGS_LINK,
} from './menu.ts'

const outFile = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../generated/kotlin/src/main/kotlin/net/aurboda/api/menu/NavMenu.kt',
)

const navLink = (link: NavLink): string => {
  const args = [`href = ${kotlinString(link.href)}`, `label = ${kotlinString(link.label)}`]
  if (link.icon !== undefined) args.push(`icon = ${kotlinString(link.icon)}`)
  if (link.adminOnly) args.push('adminOnly = true')
  return `NavLink(${args.join(', ')})`
}

const navSection = (section: NavSection): string =>
  [
    'NavSection(',
    `    id = ${kotlinString(section.id)},`,
    `    label = ${kotlinString(section.label)},`,
    `    icon = ${kotlinString(section.icon)},`,
    `    links = ${indent(listOf(section.links.map(navLink)), 4).trimStart()},`,
    ')',
  ].join('\n')

const navMenuKotlin = (): string =>
  `// Generated from packages/api-spec/src/menu.ts by pnpm generate. Do not edit.
package net.aurboda.api.menu

data class NavLink(
    val href: String,
    val label: String,
    val icon: String? = null,
    val adminOnly: Boolean = false,
)

data class NavSection(
    val id: String,
    val label: String,
    val icon: String,
    val links: List<NavLink>,
)

val navTopLinks: List<NavLink> = ${listOf(NAV_TOP_LINKS.map(navLink))}

val navSections: List<NavSection> = ${listOf(NAV_SECTIONS.map(navSection))}

val helpLink: NavLink = ${navLink(HELP_LINK)}

val settingsLink: NavLink = ${navLink(SETTINGS_LINK)}

val customizeMenuLink: NavLink = ${navLink(CUSTOMIZE_MENU_LINK)}

val notificationsLink: NavLink = ${navLink(NOTIFICATIONS_LINK)}

val appOnlyLinks: List<NavLink> = ${listOf(APP_ONLY_LINKS.map(navLink))}

val menuAlwaysShown: List<String> = listOf(${MENU_ALWAYS_SHOWN.map(kotlinString).join(', ')})

val appScreens: List<NavLink> = ${listOf(APP_SCREENS.map(navLink))}

val appTabLinks: List<NavLink> = ${listOf(APP_TAB_GROUPS.flatMap((group) => group.links).map(navLink))}

val defaultAppTabs: List<String> = listOf(${DEFAULT_APP_TABS.map(kotlinString).join(', ')})

const val maxAppTabs: Int = ${MAX_APP_TABS}
`

fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, navMenuKotlin())
console.info(`Wrote ${path.relative(process.cwd(), outFile)}`)
