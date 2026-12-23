/** The body of `response`, given up with `oversized()` as soon as more than `maxBytes` have arrived. */
export const readAtMost = async (
  response: globalThis.Response,
  maxBytes: number,
  oversized: () => Error,
): Promise<Uint8Array> => {
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length > maxBytes) throw oversized()
    return bytes
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.length
    if (length > maxBytes) {
      void reader.cancel().catch(() => undefined)
      throw oversized()
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}
