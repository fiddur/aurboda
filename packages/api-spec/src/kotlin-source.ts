export const kotlinString = (value: string): string =>
  `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('$', '\\$')}"`

export const indent = (text: string, spaces: number): string =>
  text
    .split('\n')
    .map((line) => (line ? ' '.repeat(spaces) + line : line))
    .join('\n')

const collection =
  (builder: string) =>
  (items: string[]): string =>
    items.length === 0
      ? `${builder}()`
      : `${builder}(\n${items.map((item) => indent(`${item},`, 4)).join('\n')}\n)`

export const listOf = collection('listOf')

export const setOf = collection('setOf')

export const mapOf = collection('mapOf')
