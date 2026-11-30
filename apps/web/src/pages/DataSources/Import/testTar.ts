/** Writes tar archives for tests: ustar headers with a valid checksum. */

const encode = (text: string) => new TextEncoder().encode(text)

export const BLOCK = 512

export const concat = (chunks: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

export interface HeaderFields {
  name: string
  size: number
  type?: string
  prefix?: string
  gnu?: boolean
  /** The size field as written, when not the octal of `size`. */
  sizeField?: Uint8Array
}

export const header = ({
  gnu = false,
  name,
  prefix = '',
  size,
  sizeField,
  type = '0',
}: HeaderFields): Uint8Array => {
  const block = new Uint8Array(BLOCK)
  const put = (text: string, offset: number) => block.set(encode(text), offset)
  put(name, 0)
  put('0000644\0', 100)
  put('0001750\0', 108)
  put('0001750\0', 116)
  if (sizeField) block.set(sizeField, 124)
  else put(`${size.toString(8).padStart(11, '0')}\0`, 124)
  put('15123456701\0', 136)
  put(type, 156)
  put(gnu ? 'ustar  \0' : 'ustar\u000000', 257)
  if (prefix) put(prefix, 345)
  block.fill(0x20, 148, 156)
  const sum = block.reduce((total, byte) => total + byte, 0)
  put(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
  return block
}

export const padding = (size: number): Uint8Array => new Uint8Array((BLOCK - (size % BLOCK)) % BLOCK)

export const member = (fields: Omit<HeaderFields, 'size'>, data: Uint8Array | string): Uint8Array => {
  const bytes = typeof data === 'string' ? encode(data) : data
  return concat([header({ ...fields, size: bytes.length }), bytes, padding(bytes.length)])
}

export const paxRecord = (key: string, value: string): string => {
  const body = ` ${key}=${value}\n`
  const bodyLength = encode(body).length
  let length = bodyLength + 1
  while (String(length).length + bodyLength !== length) length++
  return `${length}${body}`
}

export const END = new Uint8Array(BLOCK * 2)

/** A ustar archive of the files, in order, with its end blocks. */
export const tarOf = (files: Record<string, Uint8Array | string>): Uint8Array =>
  concat([...Object.entries(files).map(([name, data]) => member({ name }, data)), END])
