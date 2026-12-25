import { describe, expect, test } from 'vitest'

import { keyedSerial } from './keyed-serial.ts'

const heldTask = (log: string[], name: string) => {
  const { promise, resolve } = Promise.withResolvers<void>()
  const task = async () => {
    log.push(`${name} started`)
    await promise
    log.push(`${name} done`)
    return name
  }
  return { release: resolve, task }
}

describe('keyedSerial', () => {
  test('runs the tasks of one key in order, one at a time', async () => {
    const serially = keyedSerial()
    const log: string[] = []
    const first = heldTask(log, 'first')
    const second = heldTask(log, 'second')
    second.release()

    const runs = [serially('a', first.task), serially('a', second.task)]
    await new Promise((resolve) => setImmediate(resolve))
    expect(log).toEqual(['first started'])

    first.release()
    expect(await Promise.all(runs)).toEqual(['first', 'second'])
    expect(log).toEqual(['first started', 'first done', 'second started', 'second done'])
  })

  test('does not hold up another key', async () => {
    const serially = keyedSerial()
    const held = heldTask([], 'held')
    const waiting = serially('a', held.task)

    expect(await serially('b', async () => 'other')).toBe('other')
    held.release()
    await waiting
  })

  test('a failed task rejects its own caller and lets the next run', async () => {
    const serially = keyedSerial()
    const failing = serially('a', () => Promise.reject(new Error('no')))
    const next = serially('a', async () => 'next')

    await expect(failing).rejects.toThrow('no')
    expect(await next).toBe('next')
  })
})
