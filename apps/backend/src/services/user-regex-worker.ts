import { parentPort } from 'node:worker_threads'

import { regexJobs, type RegexJobMessage } from './user-regex-jobs.ts'

parentPort?.on('message', ({ input, kind }: RegexJobMessage) => {
  const run = regexJobs[kind] as (jobInput: RegexJobMessage['input']) => unknown
  parentPort?.postMessage(run(input))
})
parentPort?.postMessage('ready')
