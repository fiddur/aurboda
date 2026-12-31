import preact from '@preact/preset-vite'
import { defineConfig } from 'vitest/config'

import { offlineFiles } from './offline-files-plugin'
import { scalarBundle } from './scalar-bundle-plugin'

// https://vitejs.dev/config/
export default defineConfig({
  envDir: '../..',
  plugins: [preact(), scalarBundle(), offlineFiles()],
  build: {
    sourcemap: true,
  },
  test: {
    // Pin the test timezone so date-formatting cases (same-day vs cross-day
    // windows) are deterministic on any machine, without individual test files
    // mutating the worker-shared `process.env.TZ` (#1014).
    env: { TZ: 'UTC' },
    // Its build imports React, which is mapped to Preact only in modules Vite transforms.
    server: { deps: { inline: ['@tanstack/react-query'] } },
  },
})
