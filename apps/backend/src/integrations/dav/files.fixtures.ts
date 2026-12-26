export const FILES_HOME_PATH = '/remote.php/dav/files/alice'

/** `/Sport/` as Nextcloud 35 answers. */
export const SPORT_FOLDER_XML = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:s="http://sabredav.org/ns" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">
 <d:response>
  <d:href>/remote.php/dav/files/alice/Sport/</d:href>
  <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype><d:getetag>&quot;6b2efde41284b&quot;</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  <d:propstat><d:prop><d:getcontentlength/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat>
 </d:response>
 <d:response>
  <d:href>/remote.php/dav/files/alice/Sport/2026%20%c3%a5r/</d:href>
  <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype><d:getetag>&quot;7c3f&quot;</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  <d:propstat><d:prop><d:getcontentlength/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat>
 </d:response>
 <d:response>
  <d:href>/remote.php/dav/files/alice/Sport/morning.fit</d:href>
  <d:propstat><d:prop><d:resourcetype/><d:getetag>&quot;3ea686d7a799476f3c1932ec0f6717b3&quot;</d:getetag><d:getcontentlength>1</d:getcontentlength></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
 </d:response>
</d:multistatus>
`

export const listingXml = (
  responses: { href: string; etag?: string; folder?: boolean; size?: number }[],
): string => `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:">${responses
  .map(
    ({ etag = 'e', folder = false, href, size }) =>
      `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype>${folder ? '<d:collection/>' : ''}</d:resourcetype><d:getetag>&quot;${etag}&quot;</d:getetag>${size === undefined ? '' : `<d:getcontentlength>${size}</d:getcontentlength>`}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
  )
  .join('')}</d:multistatus>`
