/** Runs the tasks given for one key one at a time, in order; tasks of different keys run side by side. */
export const keyedSerial = () => {
  const tails = new Map<string, Promise<void>>()

  return <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const run = (tails.get(key) ?? Promise.resolve()).then(task)
    const tail = run.then(
      () => undefined,
      () => undefined,
    )
    tails.set(key, tail)
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key)
    })
    return run
  }
}
