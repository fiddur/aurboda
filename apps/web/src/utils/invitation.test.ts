import { describe, expect, test } from 'vitest'

import { invitationFromInput } from './invitation'

const TOKEN = 'ab+c/d=-EF+g/h==-ij+K/l='

describe('invitationFromInput', () => {
  test('takes the invite parameter of a full link, decoded', () => {
    const link = `https://aurboda.example/signup?invite=${encodeURIComponent(TOKEN)}`
    expect(link).toContain('%2B')
    expect(link).toContain('%2F')
    expect(link).toContain('%3D')
    expect(invitationFromInput(link)).toBe(TOKEN)
    expect(
      invitationFromInput(`http://localhost:5173/signup?next=%2Fx&invite=${encodeURIComponent(TOKEN)}`),
    ).toBe(TOKEN)
  })

  test('refuses a link without an invite parameter', () => {
    expect(invitationFromInput('https://aurboda.example/signup')).toBeNull()
    expect(invitationFromInput('https://aurboda.example/signup?invite=')).toBeNull()
  })

  test('takes a bare token', () => {
    expect(invitationFromInput(TOKEN)).toBe(TOKEN)
  })

  test('ignores surrounding whitespace', () => {
    expect(invitationFromInput(`  ${TOKEN}\n`)).toBe(TOKEN)
    expect(invitationFromInput(` https://aurboda.example/signup?invite=${encodeURIComponent(TOKEN)} `)).toBe(
      TOKEN,
    )
  })

  test('refuses anything else', () => {
    expect(invitationFromInput('')).toBeNull()
    expect(invitationFromInput('hello world')).toBeNull()
    expect(invitationFromInput('abc-def')).toBeNull()
    expect(invitationFromInput('a b-c-d')).toBeNull()
    expect(invitationFromInput(`ftp://aurboda.example/signup?invite=${encodeURIComponent(TOKEN)}`)).toBeNull()
    expect(invitationFromInput(`javascript:alert(1)//?invite=${TOKEN}`)).toBeNull()
  })
})
