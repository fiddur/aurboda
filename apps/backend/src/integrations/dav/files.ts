import {
  child,
  decodedPath,
  foundProperties,
  isNode,
  multistatusResponses,
  pathBelow,
  text,
} from './multistatus.ts'

export interface FolderEntry {
  name: string
  /** Below the files home, decoded, starting with `/`; a folder's ends with `/`. */
  path: string
  is_folder: boolean
  etag: string | undefined
  size: number | undefined
}

export interface FolderListing {
  /** The folder's own. */
  etag: string | undefined
  entries: FolderEntry[]
}

export const FOLDER_PROPFIND = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:resourcetype/>
    <d:getetag/>
    <d:getcontentlength/>
  </d:prop>
</d:propfind>`

const withoutTrailingSlashes = (path: string): string => path.replace(/\/+$/, '')

export const asFolderPath = (path: string): string => `${withoutTrailingSlashes(path)}/`

/** The address of a file or folder. Throws on a path that could lead out of the home. */
export const folderUrl = (homeUrl: string, path: string): string => {
  const home = withoutTrailingSlashes(homeUrl)
  if (path === '/') return `${home}/`
  const segments = path.replace(/^\//, '').replace(/\/$/, '').split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new Error('Not a path below the files')
  }
  return `${home}/${segments.map(encodeURIComponent).join('/')}${path.endsWith('/') ? '/' : ''}`
}

/** The home itself is `/`; undefined when the href is not in it. */
const pathInHome = (href: string, homePath: string): string | undefined => {
  const path = decodedPath(href)
  const home = decodedPath(homePath)
  if (path === undefined || home === undefined) return undefined
  if (withoutTrailingSlashes(path) === withoutTrailingSlashes(home)) return '/'
  const below = pathBelow(href, asFolderPath(homePath))
  return below === undefined ? undefined : `/${below}`
}

const byteCount = (value: string | undefined): number | undefined =>
  value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined

const toEntry = (response: unknown, homePath: string): FolderEntry[] => {
  const href = text(child(response, 'href'))
  const path = href && pathInHome(href, homePath)
  if (!path) return []
  const { getcontentlength, getetag, resourcetype } = foundProperties(response)
  const is_folder = isNode(resourcetype) && 'collection' in resourcetype
  return [
    {
      etag: text(getetag),
      is_folder,
      name: path.split('/').at(-1) ?? '',
      path: is_folder ? asFolderPath(path) : path,
      size: byteCount(text(getcontentlength)),
    },
  ]
}

const isDirectlyIn = (folder: string, { name, path }: FolderEntry): boolean =>
  name !== '' && name !== '.' && withoutTrailingSlashes(path) === `${folder}${name}`

/**
 * What is directly in a folder, from the answer to `FOLDER_PROPFIND` one level deep. Null when that is no
 * multistatus, or says nothing of the folder itself, or says that it is a file.
 */
export const parseFolderListing = (
  xml: string,
  homePath: string,
  folderPath: string,
): FolderListing | null => {
  const listed = multistatusResponses(xml)?.flatMap((response) => toEntry(response, homePath))
  const folder = asFolderPath(folderPath)
  const own = listed?.find(({ is_folder, path }) => is_folder && path === folder)
  if (!listed || !own) return null
  return { entries: listed.filter((entry) => isDirectlyIn(folder, entry)), etag: own.etag }
}
