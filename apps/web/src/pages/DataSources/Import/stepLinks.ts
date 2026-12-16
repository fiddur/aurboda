export type StepPart = string | { href: string; label: string }

// Lowercase hosts under a few common endings only, so file names (`export.zip`) and names (`Last.fm`) stay text.
const SITE = /\b(?:[a-z0-9-]+\.)+(?:com|net|nl|org)\b(?:\/[^\s),]*[^\s),.])?/g

/** An export step's text, with the sites it names as links: the steps come from the API as plain strings. */
export const stepParts = (step: string): StepPart[] => {
  const parts: StepPart[] = []
  let end = 0
  for (const match of step.matchAll(SITE)) {
    if (match.index > end) parts.push(step.slice(end, match.index))
    parts.push({ href: `https://${match[0]}`, label: match[0] })
    end = match.index + match[0].length
  }
  if (end < step.length) parts.push(step.slice(end))
  return parts
}
