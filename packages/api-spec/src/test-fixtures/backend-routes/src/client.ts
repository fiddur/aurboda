interface HttpClient {
  get: (url: string, options: { timeout: number }) => Promise<unknown>
}

const createClient = (): HttpClient => ({ get: async () => undefined })

export const fetchStatus = () => createClient().get('/status', { timeout: 1 })
