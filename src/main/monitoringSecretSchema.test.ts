import { describe, expect, it } from 'vitest'
import {
  MONITORING_SECRETS_MAX_PASSWORD_LENGTH,
  normalizeMonitoringSecrets
} from './monitoringSecretSchema'

describe('normalizeMonitoringSecrets', () => {
  it('keeps valid non-empty passwords and drops empty entries', () => {
    expect(
      normalizeMonitoringSecrets({
        'owl0101/': 'secret',
        'owl0202/': '',
        'owl0303/': 'другой-пароль'
      })
    ).toEqual({
      'owl0101/': 'secret',
      'owl0303/': 'другой-пароль'
    })
  })

  it.each([
    ['not an object', 'secret'],
    ['an array', ['secret']],
    ['an invalid object id', { 'owl0101': 'secret' }],
    ['a path-like object id', { '../owl0101/': 'secret' }],
    ['a non-string password', { 'owl0101/': 123 }],
    ['an overlong password', { 'owl0101/': 'x'.repeat(MONITORING_SECRETS_MAX_PASSWORD_LENGTH + 1) }]
  ])('rejects %s', (_label, value) => {
    expect(normalizeMonitoringSecrets(value)).toBeNull()
  })
})
