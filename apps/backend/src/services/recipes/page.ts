import { Parser } from 'htmlparser2'

/** The first `<link rel="alternate" type="application/json">` of a page found at `url`. */
export const findJsonAlternate = (html: string, url: string): string | null => {
  let href: string | undefined
  const parser = new Parser({
    onopentag: (name, attributes) => {
      if (name !== 'link' || href !== undefined) return
      const rels = attributes.rel?.toLowerCase().split(/\s+/) ?? []
      const type = attributes.type?.split(';')[0]?.trim().toLowerCase()
      if (rels.includes('alternate') && type === 'application/json' && attributes.href) href = attributes.href
    },
  })
  parser.end(html)
  return href !== undefined && URL.canParse(href, url) ? new URL(href, url).href : null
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
