import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const srcDir = fileURLToPath(new URL('.', import.meta.url))

// Every file that may use the browser's storage directly, with whose the kept value is.
const storageFiles: Record<string, string> = {
  'components/PlanBanner.tsx': 'the tab: banner dismissed',
  'components/PushOffer.tsx': 'the browser: offer dismissed',
  'components/Sidebar.tsx': 'the browser: menu width',
  'components/useOpenSections.ts': 'the browser: open menu sections',
  'components/usePeriodDashboard.ts': 'account in the key, cleared on sign-out',
  'components/useScrollRestore.ts': 'the tab: scroll positions',
  'embed.ts': 'the tab: shown in the app',
  'lazyPage.ts': 'the tab: reloaded for a new version',
  'pages/Dashboard/index.tsx': 'account in the key, cleared on sign-out',
  'pages/Meals/RecipeSiteOffer.tsx': 'the browser: sites offered',
  'pages/Meals/addedNotice.ts': 'the tab: shown once',
  'pages/Strength/draftStorage.ts': 'older settings, carried over once',
  'state/account-storage.ts': 'account in the key',
  'state/auth.ts': 'the session itself',
  'state/kept-answers.ts': 'account in the key, deleted on sign-out',
  'state/leave-session.ts': 'clears what the tab kept',
  'utils/confirmNotes.ts': 'the tab: a sign-in under way',
  'utils/oidc.ts': 'a sign-in under way',
}

const isTest = (name: string): boolean => /\.test\.tsx?$/.test(name)

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(entry.name) && !isTest(entry.name) ? [path] : []
  })

const withoutComments = (code: string): string => code.replaceAll(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')

const filesUsing = (pattern: RegExp): string[] =>
  sourceFiles(srcDir)
    .filter((path) => pattern.test(withoutComments(readFileSync(path, 'utf8'))))
    .map((path) => relative(srcDir, path).split('\\').join('/'))
    .sort()

describe('what the browser keeps', () => {
  it('is written only by the listed files', () => {
    expect(
      filesUsing(/\b(localStorage|sessionStorage|indexedDB)\b/),
      'Keep what belongs to an account through useAccountStorage (state/account-storage.ts), so that the next account in the browser never gets it. Anything else needs an entry in storageFiles that says whose it is.',
    ).toEqual(Object.keys(storageFiles).sort())
  })

  it('is kept apart from the start of the page, before anything is shown', () => {
    const index = withoutComments(readFileSync(join(srcDir, 'index.tsx'), 'utf8'))
    const [separate, reload, follow, show] = [
      '\nseparateAccounts(auth, queryClient, dropKept)\n',
      '\nreloadStaleRestoredPages()\n',
      '\nfollowOtherTabs()\n',
      '\nrender(<App />',
    ].map((call) => index.indexOf(call))
    expect(separate).toBeGreaterThan(-1)
    expect(reload).toBeGreaterThan(-1)
    expect(follow).toBeGreaterThan(-1)
    expect(show).toBeGreaterThan(Math.max(separate, reload, follow))
  })

  it('is left behind only by signing out through signOut, which loads the page anew', () => {
    expect(
      filesUsing(/\blogout\b(?!-)/),
      'Sign out with signOut (state/leave-session.ts): logout alone leaves what the page had in memory to the next account.',
    ).toEqual(['state/auth.ts', 'state/leave-session.ts'])
  })
})
