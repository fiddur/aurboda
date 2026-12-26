import { Worker } from 'node:worker_threads'

export const SANITIZE_TIMEOUT_MS = 3000

const sanitizeInWorker = (svg: string, timeoutMs: number): Promise<string | null> =>
  new Promise((resolve) => {
    const worker = new Worker(new URL('./svg-sanitize-worker.ts', import.meta.url), {
      resourceLimits: { maxOldGenerationSizeMb: 256 },
      workerData: svg,
    })
    const finish = (result: string | null) => {
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      finish(null)
      void worker.terminate()
    }, timeoutMs)
    worker.once('message', finish)
    worker.once('error', (error) => {
      console.warn('⚠️ The SVG sanitizer failed:', error)
      finish(null)
    })
    worker.once('exit', () => finish(null))
  })

let lastRun: Promise<unknown> = Promise.resolve()

/**
 * The SVG with everything but static drawing removed, or null when no <svg> root survives or it
 * takes too long. The DOM parser is synchronous and a crafted SVG can keep it busy for many seconds,
 * so it runs in a worker that can be stopped, one at a time as each loads its own jsdom.
 */
export const sanitizeSvg = (
  svg: string,
  { timeoutMs = SANITIZE_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<string | null> => {
  const run = lastRun.then(() => sanitizeInWorker(svg, timeoutMs))
  lastRun = run.catch(() => undefined)
  return run
}
