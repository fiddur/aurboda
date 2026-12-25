import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const srcDir = fileURLToPath(new URL('.', import.meta.url))

const LINK_ROLE = /role="link"|'role', 'link'/
const NAVIGATES = /\broute\(|\blocation\./
const NAVIGATION =
  /^\(?(?:void |return )?(?:route\(|(?:window\.)?location(?:(?:\.href)?\s*=(?!=)|\.assign\(|\.replace\())/
const EVENT_HOUSEKEEPING = /^\w+\.(?:preventDefault|stopPropagation)\(\)$/
const COMMENT = /^(?:\/\/.*|\/\*[\s\S]*\*\/)$/
const OPENERS = '([{'
const CLOSERS = ')]}'
const QUOTES = '\'"`'

/** The index just past the string literal that opens at `start`. */
const skipString = (source: string, start: number): number => {
  const quote = source[start]
  let i = start + 1
  while (i < source.length && source[i] !== quote) i += source[i] === '\\' ? 2 : 1
  return i + 1
}

/** The index of the bracket closing the one just before `start`, strings skipped. */
const closingIndex = (source: string, start: number): number => {
  let depth = 1
  let i = start
  while (i < source.length) {
    const char = source[i]
    if (QUOTES.includes(char)) {
      i = skipString(source, i)
      continue
    }
    if (OPENERS.includes(char)) depth++
    if (CLOSERS.includes(char) && --depth === 0) return i
    i++
  }
  return source.length
}

/** The source with every string literal emptied, so that only code is left to match. */
const withoutStrings = (source: string): string => {
  let out = ''
  let i = 0
  while (i < source.length) {
    if (QUOTES.includes(source[i])) {
      out += source[i].repeat(2)
      i = skipString(source, i)
    } else {
      out += source[i++]
    }
  }
  return out
}

/** A block's statements: split on `;` and line ends outside any bracket or string. */
const statements = (block: string): string[] => {
  const out: string[] = []
  let from = 0
  let i = 0
  while (i < block.length) {
    const char = block[i]
    if (QUOTES.includes(char)) {
      i = skipString(block, i)
    } else if (OPENERS.includes(char)) {
      i = closingIndex(block, i + 1) + 1
    } else {
      if (char === ';' || char === '\n') {
        out.push(block.slice(from, i))
        from = i + 1
      }
      i++
    }
  }
  return [...out, block.slice(from)].map((statement) => statement.trim()).filter(Boolean)
}

/** Whether an `onClick` handler does nothing but go somewhere: what a link is for. */
const onlyNavigates = (handler: string): boolean => {
  const body = /^(?:async\s+)?(?:\([^)]*\)|\w+)\s*=>\s*([\s\S]*)$/.exec(handler.trim())?.[1]
  if (body == null) return false
  const steps = (body.startsWith('{') ? statements(body.slice(1, -1)) : [body]).filter(
    (step) => !EVENT_HOUSEKEEPING.test(step) && !COMMENT.test(step),
  )
  return steps.length === 1 && NAVIGATION.test(steps[0])
}

const lineOf = (source: string, index: number): number => source.slice(0, index).split('\n').length

/** The 1-based lines of a source file that fake a link. */
const fakeLinkLines = (source: string): number[] => {
  const lines = source.split('\n').flatMap((line, i) => (LINK_ROLE.test(line) ? [i + 1] : []))
  for (const match of source.matchAll(/\bonClick=\{/g)) {
    const start = match.index + match[0].length
    const handler = source.slice(start, closingIndex(source, start))
    const tag = /<([A-Za-z][\w.]*)[^<]*$/.exec(source.slice(0, match.index))?.[1]
    if (onlyNavigates(handler) || (tag === 'tr' && NAVIGATES.test(withoutStrings(handler)))) {
      lines.push(lineOf(source, match.index))
    }
  }
  return [...new Set(lines)].toSorted((a, b) => a - b)
}

const isTest = (name: string): boolean => /\.test\.tsx?$/.test(name)

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(entry.name) && !isTest(entry.name) ? [path] : []
  })

describe('fakeLinkLines', () => {
  it.each([
    ['a handler that only routes', `<button onClick={() => route('/x')}>Go</button>`],
    ['one that takes the event', `<button onClick={(e) => route('/x')}>Go</button>`],
    ['one with a bare parameter', `<button onClick={e => route('/x')}>Go</button>`],
    [
      'one split across lines',
      `<button\n  onClick={() =>\n    route(\n      '/x',\n    )\n  }\n>Go</button>`,
    ],
    ['one in a block', `<div onClick={() => {\n  route('/x')\n}}>Go</div>`],
    [
      'one that first stops the event',
      `<div onClick={(e) => {\n  e.preventDefault()\n  route(\`/x/\${id}\`)\n}}>Go</div>`,
    ],
    ['one that sets the location', `<span onClick={() => (window.location.href = '/x')}>Go</span>`],
    ['one that replaces the location', `<span onClick={() => (window.location = '/x')}>Go</span>`],
    ['one whose address holds a bracket', `<button onClick={() => route('/a}b')}>Go</button>`],
    ['one in a block under a comment', `<div onClick={() => {\n  // off we go\n  route('/x')\n}}>Go</div>`],
    ['one that assigns the location in a block', `<span onClick={() => { location.assign('/x') }}>Go</span>`],
    ['a link role', `<span role="link">Go</span>`],
    ['a table row that routes after other work', `<tr onClick={() => { select(id); route('/x') }}>`],
    [
      'a table row split across lines',
      `<tr\n  class="row"\n  onClick={() => {\n    open(id)\n    route('/x')\n  }}\n>`,
    ],
  ])('flags %s', (_name, source) => {
    expect(fakeLinkLines(source)).not.toEqual([])
  })

  it.each([
    ['a real link', `<a href="/x">Go</a>`],
    ['a button that does work', `<button onClick={() => setOpen(true)}>Open</button>`],
    [
      'a button that saves and then leaves',
      `<button onClick={async () => {\n  await save()\n  route('/x')\n}}>Save</button>`,
    ],
    ['a named handler', `<button onClick={onSave}>Save</button>`],
    ['a table row naming a route in a string', `<tr onClick={() => track('route(')}>`],
    [
      'a handler that compares the location',
      `<button onClick={() => location.href === x && close()}>Close</button>`,
    ],
    ['a handler naming a route in a string', `<button onClick={() => track('route(')}>Go</button>`],
  ])('passes %s', (_name, source) => {
    expect(fakeLinkLines(source)).toEqual([])
  })

  it('names the line the handler starts on', () => {
    expect(
      fakeLinkLines(`<div>\n  <button\n    onClick={() =>\n      route('/x')\n    }\n  />\n</div>`),
    ).toEqual([3])
  })
})

describe('web links', () => {
  it('navigates with real links, not click handlers', () => {
    const offenders = sourceFiles(srcDir).flatMap((path) => {
      const file = relative(srcDir, path).split('\\').join('/')
      const source = readFileSync(path, 'utf8')
      const lines = source.split('\n')
      return fakeLinkLines(source).map((line) => `${file}:${line}: ${lines[line - 1].trim()}`)
    })

    expect(
      offenders,
      'Use a real <a href> so middle-click, open in new tab, copy link and bookmarks work; see issue #2510.',
    ).toEqual([])
  })
})
