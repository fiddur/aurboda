import { Parser } from 'htmlparser2'

const MAX_JSON_ALTERNATES = 3

/**
 * The first few `<link rel="alternate" type="application/json">` of a page found at `url`. Other
 * software than Byggvir uses the same link, so the reader tries each.
 */
export const findJsonAlternates = (html: string, url: string): string[] => {
  const found: string[] = []
  const parser = new Parser({
    onopentag: (name, attributes) => {
      if (name !== 'link' || !attributes.href) return
      const rels = attributes.rel?.toLowerCase().split(/\s+/) ?? []
      const type = attributes.type?.split(';')[0]?.trim().toLowerCase()
      if (!rels.includes('alternate') || type !== 'application/json') return
      if (URL.canParse(attributes.href, url)) found.push(new URL(attributes.href, url).href)
    },
  })
  parser.end(html)
  return [...new Set(found)].slice(0, MAX_JSON_ALTERNATES)
}

/** The parsed `<script type="application/ld+json">` blocks; a broken one does not stop the others. */
export const jsonLdBlocks = (html: string): unknown[] => {
  const blocks: unknown[] = []
  let script: string | null = null
  const parser = new Parser({
    onclosetag: (name) => {
      if (name !== 'script' || script === null) return
      try {
        blocks.push(JSON.parse(script))
      } catch {
        // Not JSON: skipped.
      }
      script = null
    },
    onopentag: (name, attributes) => {
      const type = attributes.type?.split(';')[0]?.trim().toLowerCase()
      if (name === 'script' && type === 'application/ld+json') script = ''
    },
    ontext: (text) => {
      if (script !== null) script += text
    },
  })
  parser.end(html)
  return blocks
}
