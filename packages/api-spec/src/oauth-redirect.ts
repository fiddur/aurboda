const REFUSED_SCHEMES = new Set(['javascript:', 'data:', 'vbscript:', 'blob:', 'file:', 'about:'])

/**
 * Whether a browser may be sent to an OAuth client's redirect URI. The consent page navigates there
 * from script, where a `javascript:` URI would run in the web app's own origin with the user's
 * session, so the schemes a browser executes or resolves locally are refused. An app's own scheme
 * (`cursor://…`) is not: native MCP clients return that way.
 */
export const isSafeRedirectUri = (uri: string): boolean => {
  try {
    return !REFUSED_SCHEMES.has(new URL(uri).protocol)
  } catch {
    return false
  }
}
