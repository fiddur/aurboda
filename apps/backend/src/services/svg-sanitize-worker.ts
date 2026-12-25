import createDOMPurify from 'dompurify'
import { JSDOM } from 'jsdom'
import { parentPort, workerData } from 'node:worker_threads'

const LINK_ATTRIBUTES = ['href', 'xlink:href']

const isEmbeddedReference = (value: string): boolean =>
  value.startsWith('#') || /^data:image\/(png|jpeg|gif|webp);base64,/i.test(value)

const purifier = createDOMPurify(new JSDOM('').window)
purifier.addHook('afterSanitizeAttributes', (node) => {
  for (const name of LINK_ATTRIBUTES) {
    const value = node.getAttribute(name)
    if (value !== null && !isEmbeddedReference(value.trim())) node.removeAttribute(name)
  }
})

/** The HTML parser ends a DOCTYPE at its first `>`, so an internal subset would be left as text ahead of the root. */
const withoutDoctypeSubset = (svg: string): string =>
  svg.replace(/^([^[]*?<!DOCTYPE[^<>[]*)\[[^\]]*\]/i, '$1')

/** DOMPurify serialises as HTML, whose one named entity that XML does not define is `&nbsp;`. */
const asXml = (html: string): string => html.replaceAll('&nbsp;', '&#160;')

const sanitize = (svg: string): string | null => {
  const sanitized = purifier
    .sanitize(withoutDoctypeSubset(svg), {
      // Left out of the profile for what it can load from elsewhere, which the hook refuses.
      ADD_TAGS: ['use'],
      FORBID_TAGS: [
        'a',
        'animate',
        'animateMotion',
        'animateTransform',
        'set',
        'mpath',
        'discard',
        'foreignObject',
        'script',
      ],
      USE_PROFILES: { svg: true, svgFilters: true },
    })
    .trim()
  return /^<svg[\s>]/.test(sanitized) ? asXml(sanitized) : null
}

parentPort?.postMessage(sanitize(workerData as string))
