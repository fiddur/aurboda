import type { IndexablePage } from './indexable-pages.ts'

/** The most URLs one sitemap file may hold (sitemaps.org). */
export const SITEMAP_URL_LIMIT = 50_000

const escapeXml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')

/** The pages in the order given, up to {@link SITEMAP_URL_LIMIT}, as absolute URLs on `webHost`. */
export const buildSitemapXml = (webHost: string, pages: readonly IndexablePage[]): string => {
  const base = webHost.replace(/\/+$/, '')
  const urls = pages.slice(0, SITEMAP_URL_LIMIT).map(({ lastmod, path }) => {
    const loc = `<loc>${escapeXml(`${base}${path}`)}</loc>`
    return lastmod ? `  <url>${loc}<lastmod>${escapeXml(lastmod)}</lastmod></url>` : `  <url>${loc}</url>`
  })
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    '</urlset>',
    '',
  ].join('\n')
}
