import { describe, expect, test, vi } from 'vitest'

import { readAtMost } from './read-at-most.ts'

const oversized = () => new Error('too big')

describe('readAtMost', () => {
  test('joins the chunks of a body of exactly the cap', async () => {
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(new Uint8Array([1, 2]))
        controller.enqueue(new Uint8Array([3]))
        controller.close()
      },
    })
    expect(await readAtMost(new Response(body), 3, oversized)).toEqual(new Uint8Array([1, 2, 3]))
  })

  test('stops reading and cancels the body once more than the cap has arrived', async () => {
    const cancel = vi.fn()
    let sent = 0
    const endless = new ReadableStream<Uint8Array>({
      cancel,
      pull: (controller) => {
        sent++
        controller.enqueue(new Uint8Array(4))
      },
    })
    await expect(readAtMost(new Response(endless), 10, oversized)).rejects.toThrow('too big')
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(sent).toBeLessThan(6)
  })

  test('checks the length of a response without a body stream', async () => {
    const bodyless = {
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
      body: null,
    } as unknown as globalThis.Response
    expect(await readAtMost(bodyless, 3, oversized)).toEqual(new Uint8Array([1, 2, 3]))
    await expect(readAtMost(bodyless, 2, oversized)).rejects.toThrow('too big')
  })
})
