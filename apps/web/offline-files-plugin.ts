import type { Plugin } from 'vite'

/** Files of `public/` that a page asks for itself. `sw.js` lists the same. */
export const PLAIN_FILES = [
  '/android-chrome-192x192.png',
  '/apple-touch-icon.png',
  '/config.js',
  '/favicon-16x16.png',
  '/favicon-32x32.png',
  '/favicon.ico',
  '/logo.svg',
  '/manifest.webmanifest',
]

/** What a browser needs to open the app without the server; `state/offline-shell.ts` reads it. */
export interface OfflineFiles {
  /** The script that index.html starts. It changes with every version. */
  entry: string
  files: string[]
}

type Emitted = Record<string, { type: 'asset' | 'chunk'; isEntry?: boolean }>

export const offlineFilesOf = (bundle: Emitted): OfflineFiles => {
  const names = Object.keys(bundle)
  const entries = names.filter((name) => bundle[name]?.isEntry)
  const [entry] = entries
  if (entry === undefined || entries.length > 1) {
    throw new Error(`Expected one entry script, got ${entries.length}: ${entries.join(', ')}`)
  }
  const code = names.filter((name) => name.startsWith('assets/') && !name.endsWith('.map'))
  return { entry: `/${entry}`, files: [...code.map((name) => `/${name}`).sort(), ...PLAIN_FILES] }
}

/** Emits `/offline-files.json`, the list of what makes the app open without the server. */
export const offlineFiles = (): Plugin => ({
  apply: 'build',
  generateBundle: {
    handler(_options, bundle) {
      this.emitFile({
        fileName: 'offline-files.json',
        source: JSON.stringify(offlineFilesOf(bundle)),
        type: 'asset',
      })
    },
    // After what emits the styles, which is done here too.
    order: 'post',
  },
  name: 'aurboda-offline-files',
})
