import { recipeAddressFromText } from './recipeAddress'

const ADDRESS = /https?:\/\/[^\s<>"]+/gi
const SENTENCE_END = /[.,;:!?'*\]}»”’…]$/

const count = (text: string, character: string): number => text.split(character).length - 1

/** The address without the punctuation of the sentence it stands in. A bracket opened in the address stays. */
const withoutSentenceEnd = (address: string): string => {
  const closesOutside = address.endsWith(')') && count(address, ')') > count(address, '(')
  return closesOutside || SENTENCE_END.test(address) ? withoutSentenceEnd(address.slice(0, -1)) : address
}

/** What a share sends. Android puts the address in `text`, often inside a sentence. */
export interface SharedText {
  url?: string
  text?: string
  title?: string
}

/** The first web address in `url`, else in `text`, else in `title`, as https. */
export const sharedRecipeAddress = ({ url, text, title }: SharedText): string | null => {
  for (const shared of [url, text, title]) {
    for (const [address] of (shared ?? '').matchAll(ADDRESS)) {
      const recipe = recipeAddressFromText(withoutSentenceEnd(address))
      if (recipe) return recipe.url
    }
  }
  return null
}
