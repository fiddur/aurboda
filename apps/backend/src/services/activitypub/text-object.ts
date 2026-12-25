/**
 * The AS2 `content` for a text post: the author's plain text as HTML. Nothing typed is read as
 * markup, so every piece is escaped and the only tags are the ones written here.
 */
import { findHandles, handleKey, type PostMention } from '@aurboda/api-spec'

import { escapeXml } from '../charts/chart-svg.ts'
import { httpUrl } from './note-prose.ts'
import { mentionLink } from './object.ts'

const WEB_ADDRESS = /\bhttps?:\/\/[^\s<>"]+/gi

const CLOSERS: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

/** The address without the sentence punctuation, quote or emphasis mark, or the bracket around it, that follows it. */
const trimAddress = (address: string): string => {
  const trimmed = address.replace(/[.,;:!?'*]+$/, '')
  const opener = CLOSERS[trimmed.at(-1) ?? '']
  if (opener !== undefined && !trimmed.includes(opener)) return trimAddress(trimmed.slice(0, -1))
  return trimmed
}

interface Link {
  index: number
  written: string
  html: string
}

const addressLinks = (text: string): Link[] =>
  [...text.matchAll(WEB_ADDRESS)].flatMap((match) => {
    const written = trimAddress(match[0])
    if (httpUrl(written) == null) return []
    const escaped = escapeXml(written)
    const html = `<a href="${escaped}" rel="nofollow noopener noreferrer" target="_blank">${escaped}</a>`
    return [{ html, index: match.index, written }]
  })

const mentionLinks = (text: string, mentions: readonly PostMention[]): Link[] => {
  const actors = new Map(mentions.map((mention) => [handleKey(mention.handle), mention.actor_uri]))
  return findHandles(text).flatMap(({ handle, index }) => {
    const actor_uri = actors.get(handleKey(handle))
    return actor_uri == null ? [] : [{ html: mentionLink({ actor_uri, handle }), index, written: handle }]
  })
}

/**
 * `text` as paragraphs (split on blank lines) with `<br>` for a single line break, its http(s)
 * addresses linked and each typed handle among `mentions` linked to its account. Hashtags are left
 * to `linkifyHashtags`.
 */
export const renderTextPostHtml = (text: string, mentions: readonly PostMention[] = []): string => {
  const source = text.replaceAll(/\r\n?/g, '\n').trim()
  if (source === '') return ''
  const links = [...addressLinks(source), ...mentionLinks(source, mentions)].sort((a, b) => a.index - b.index)
  let html = ''
  let cursor = 0
  for (const link of links) {
    if (link.index < cursor) continue
    html += escapeXml(source.slice(cursor, link.index)) + link.html
    cursor = link.index + link.written.length
  }
  html += escapeXml(source.slice(cursor))
  return html
    .split(/\n(?:[^\S\n]*\n)+/)
    .map((paragraph) => `<p>${paragraph.replaceAll('\n', '<br>')}</p>`)
    .join('')
}
