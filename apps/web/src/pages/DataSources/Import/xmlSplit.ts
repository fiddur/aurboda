/** An element directly under the root of an XML document, whole, as it is written there. */
export interface XmlElement {
  name: string
  /** Its `sourceName` attribute, decoded; undefined without one. */
  source?: string
  text: string
}

/** The elements a part of Apple Health's `export.xml` holds; the others (the export date, the person, correlations whose records are at the top level too) are not sent. */
export const XML_PART_ELEMENTS = new Set(['Record', 'Workout', 'ActivitySummary'])

/** A part is cut at this many elements or characters, whichever comes first. */
export const XML_PART_MAX_ELEMENTS = 5000
export const XML_PART_MAX_CHARS = 4 * 1024 * 1024

/** Markup not closed within this many characters is not waited for: the text is not XML. */
const MAX_MARKUP_CHARS = 1024 * 1024

const ENTITIES: Record<string, string> = { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' }

export const decodeXmlEntities = (text: string): string =>
  text.replaceAll(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name[0] !== '#') return ENTITIES[name] ?? entity
    const code =
      name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
    return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : entity
  })

/** A start or end tag from its `<`, a quoted `>` inside it skipped. */
const TAG = /<[^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*>/y
const NAME = /^<\/?([^\s/>]+)/
const SOURCE_NAME = /\ssourceName\s*=\s*(?:"([^"]*)"|'([^']*)')/

/** Where a `<!DOCTYPE …>` ends, past its internal subset in brackets with the quoted strings and comments in it; -1 when not yet. */
const declarationEnd = (text: string, from: number): number => {
  let brackets = 0
  for (let i = from + 2; i < text.length; i++) {
    const char = text[i]
    if (char === '"' || char === "'") {
      const close = text.indexOf(char, i + 1)
      if (close < 0) return -1
      i = close
    } else if (text.startsWith('<!--', i)) {
      const close = text.indexOf('-->', i + 4)
      if (close < 0) return -1
      i = close + 2
    } else if (char === '[') {
      brackets++
    } else if (char === ']') {
      brackets--
    } else if (char === '>' && brackets <= 0) {
      return i + 1
    }
  }
  return -1
}

const endOf = (text: string, from: number, close: string): number => {
  const at = text.indexOf(close, from)
  return at < 0 ? -1 : at + close.length
}

/** Where the markup starting at `from` ends (just past it), or -1 when the text does not hold all of it yet. */
const markupEnd = (text: string, from: number): number => {
  if (text.startsWith('<!--', from)) return endOf(text, from + 4, '-->')
  if (text.startsWith('<![CDATA[', from)) return endOf(text, from + 9, ']]>')
  if (text.startsWith('<?', from)) return endOf(text, from + 2, '?>')
  if (text.startsWith('<!', from)) return declarationEnd(text, from)
  TAG.lastIndex = from
  return TAG.test(text) ? TAG.lastIndex : -1
}

export interface XmlElementReader {
  /** The elements this piece of text completes. */
  push: (piece: string) => XmlElement[]
  /** Throws when the text ended in the middle of an element or the root. */
  end: () => void
  /** The root element's name, once read. */
  root: () => string | undefined
}

/**
 * Reads an XML document that comes in pieces, cut anywhere, handing over each element directly under the root once
 * it has all of it (its children included). Only the markup is read: text between tags is passed over.
 */
export const xmlElementReader = (): XmlElementReader => {
  let buffer = ''
  let position = 0
  let depth = 0
  let rootName: string | undefined
  let element: { start: number; name: string; source?: string } | null = null

  const sourceOf = (tag: string): string | undefined => {
    const match = SOURCE_NAME.exec(tag)
    return match ? decodeXmlEntities(match[1] ?? match[2]) : undefined
  }

  const endTag = (close: number): XmlElement | undefined => {
    depth--
    if (depth !== 1 || !element) return undefined
    const whole = { name: element.name, source: element.source, text: buffer.slice(element.start, close) }
    element = null
    return whole
  }

  const startTag = (open: number, close: number): XmlElement | undefined => {
    const tag = buffer.slice(open, close)
    const name = NAME.exec(tag)?.[1] ?? ''
    const selfClosing = tag.endsWith('/>')
    let whole: XmlElement | undefined
    if (depth === 0) rootName ??= name
    if (depth === 1 && selfClosing) whole = { name, source: sourceOf(tag), text: tag }
    else if (depth === 1) element = { name, source: sourceOf(tag), start: open }
    if (!selfClosing) depth++
    return whole
  }

  /** The element the markup from `open` to `close` completes, if it completes one. */
  const markup = (open: number, close: number): XmlElement | undefined => {
    const second = buffer[open + 1]
    if (second === '!' || second === '?') return undefined
    return second === '/' ? endTag(close) : startTag(open, close)
  }

  /** Drops what is read, keeping an element not yet whole. */
  const compact = () => {
    const keep = element ? element.start : position
    buffer = buffer.slice(keep)
    position -= keep
    if (element) element.start = 0
  }

  const push = (piece: string): XmlElement[] => {
    buffer += piece
    const found: XmlElement[] = []
    for (;;) {
      const open = buffer.indexOf('<', position)
      const close = open < 0 ? -1 : markupEnd(buffer, open)
      if (close < 0) {
        position = open < 0 ? buffer.length : open
        break
      }
      position = close
      const whole = markup(open, close)
      if (whole) found.push(whole)
    }
    if (buffer.length - position > MAX_MARKUP_CHARS) throw new Error('Not XML: markup that does not end')
    compact()
    return found
  }

  return {
    end: () => {
      if (element || depth > 0 || buffer.slice(position).includes('<')) {
        throw new Error('The XML ends in the middle of an element')
      }
    },
    push,
    root: () => rootName,
  }
}

export interface XmlSplitOptions {
  /** Whether an element goes into a part; elements left out are not counted. */
  keep: (element: XmlElement) => boolean
  maxElements?: number
  maxChars?: number
}

/**
 * Cuts an XML document, read from pieces of text, into parts of whole elements of its root, in document order, each
 * wrapped in the root element: at most `maxElements` elements and about `maxChars` characters each (an element is
 * never cut, so a single larger one is a part on its own).
 */
export async function* splitXml(
  pieces: AsyncIterable<string>,
  { keep, maxChars = XML_PART_MAX_CHARS, maxElements = XML_PART_MAX_ELEMENTS }: XmlSplitOptions,
): AsyncGenerator<string> {
  const reader = xmlElementReader()
  let elements: string[] = []
  let chars = 0
  const wrap = () => {
    const root = reader.root() ?? 'HealthData'
    const part = `<${root}>\n${elements.join('\n')}\n</${root}>\n`
    elements = []
    chars = 0
    return part
  }
  for await (const piece of pieces) {
    for (const element of reader.push(piece)) {
      if (!keep(element)) continue
      if (elements.length > 0 && chars + element.text.length > maxChars) yield wrap()
      elements.push(element.text)
      chars += element.text.length + 1
      if (elements.length >= maxElements) yield wrap()
    }
  }
  reader.end()
  if (elements.length > 0) yield wrap()
}

/** How many elements of the root each `sourceName` has, of those `keep` takes. */
export const countXmlSources = async (
  pieces: AsyncIterable<string>,
  keep: (element: XmlElement) => boolean = (element) => XML_PART_ELEMENTS.has(element.name),
): Promise<Map<string, number>> => {
  const reader = xmlElementReader()
  const counts = new Map<string, number>()
  for await (const piece of pieces) {
    for (const element of reader.push(piece)) {
      if (element.source !== undefined && keep(element)) {
        counts.set(element.source, (counts.get(element.source) ?? 0) + 1)
      }
    }
  }
  reader.end()
  return counts
}

/** An Apple Health element goes into a part unless its source is left out. */
export const keepHealthElement =
  (leftOut: ReadonlySet<string>) =>
  (element: XmlElement): boolean =>
    XML_PART_ELEMENTS.has(element.name) && !(element.source !== undefined && leftOut.has(element.source))

/** The text of a stream of UTF-8 bytes, a piece at a time; stopping early cancels the stream. */
export async function* textOf(bytes: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = bytes
    .pipeThrough(new TextDecoderStream() as ReadableWritablePair<string, Uint8Array>)
    .getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      yield value
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}
