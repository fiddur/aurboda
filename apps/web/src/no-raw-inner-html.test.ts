import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const srcDir = fileURLToPath(new URL('.', import.meta.url))

const rawHtmlSinks = [
  /\.innerHTML\s*=/,
  /\.outerHTML\s*=/,
  /insertAdjacentHTML\(/,
  /document\.write\(/,
  /\.html\(/,
]

const allowedFiles = new Set([
  // The tooltip assignments, fed by the Timeline builders that escape every data value.
  'pages/Timeline/index.tsx',
])

// Every file that may use `dangerouslySetInnerHTML`: a new one is added here on purpose.
const dangerousHtmlFiles = [
  'components/CommentThread/index.tsx',
  'components/MarkdownEditor/index.tsx',
  'components/MastodonStatusPreview.tsx',
  'components/RemoteHtml.tsx',
  'components/ShareActivityDialog.tsx',
  'components/ShareChallengeDialog.tsx',
  'components/ShareDashboardPeriodDialog.tsx',
  'components/ShareExerciseDialog.tsx',
  'pages/EntityDetail/index.tsx',
  'pages/Feed/ArticleContent.tsx',
  'pages/Feed/ChallengeShareContent.tsx',
  'pages/Feed/DashboardShareContent.tsx',
  'pages/Feed/ExerciseShareContent.tsx',
  'pages/Feed/FeedPostCard.tsx',
  'pages/Feed/TimelineArticle.tsx',
  'pages/Feed/TimelineChallenge.tsx',
  'pages/Journal/EntryEditor.tsx',
  'pages/Journal/EntryReadView.tsx',
  'pages/Journal/JournalList.tsx',
]

const isTest = (name: string): boolean => /\.test\.tsx?$/.test(name)

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(entry.name) && !isTest(entry.name) ? [path] : []
  })

describe('raw HTML sinks', () => {
  it('assigns HTML strings only in the allow-listed files', () => {
    const offenders = sourceFiles(srcDir).flatMap((path) => {
      const file = relative(srcDir, path).split('\\').join('/')
      if (allowedFiles.has(file)) return []
      return readFileSync(path, 'utf8')
        .split('\n')
        .flatMap((line, i) =>
          rawHtmlSinks.some((pattern) => pattern.test(line)) ? [`${file}:${i + 1}: ${line.trim()}`] : [],
        )
    })

    expect(
      offenders,
      'Build DOM nodes with textContent instead, or escape every data value through escapeHtml (pages/Timeline/formatting.ts) and add the file to allowedFiles with a reason.',
    ).toEqual([])
  })

  it('uses dangerouslySetInnerHTML only in the listed files', () => {
    const files = sourceFiles(srcDir)
      .filter((path) => /dangerouslySetInnerHTML['"\]]*\s*[=:]/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(srcDir, path).split('\\').join('/'))

    expect(
      files.sort(),
      'Show a remote post through components/RemoteHtml.tsx and markdown through utils/markdown.ts; a new use needs an entry in dangerousHtmlFiles.',
    ).toEqual(dangerousHtmlFiles)
  })
})
