import axios from 'axios'
import { expect, it, vi } from 'vitest'

import { cancelInvitations } from './admin'

vi.mock('axios', () => ({ default: { post: vi.fn() } }))
vi.mock('../../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('../auth', () => ({ auth: { value: { token: 'session' } } }))

it('cancelInvitations answers from when the invitations stopped working', async () => {
  vi.mocked(axios.post).mockResolvedValue({
    data: { cancelled_at: '2026-12-26T10:00:00.123Z', success: true },
  })
  expect(await cancelInvitations()).toEqual(new Date('2026-12-26T10:00:00.123Z'))
  expect(axios.post).toHaveBeenCalledWith(
    'http://api.test/admin/invitations/cancel',
    {},
    { headers: { Authorization: 'Bearer session' } },
  )
})
