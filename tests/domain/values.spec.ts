import { describe, expect, it } from 'vitest'
import { InvalidArgumentError } from '../../src/domain/errors.js'
import { makeAlertId, makeAlertMessage, makeServiceId } from '../../src/domain/values/ids.js'
import { makeEmailTarget, makeSmsTarget, targetKey } from '../../src/domain/values/target.js'
import {
  makeEscalationLevel,
  makeEscalationPolicy,
} from '../../src/domain/values/escalation-policy.js'

describe('identifiers', () => {
  it('accepts a non-empty value and preserves it', () => {
    expect(makeServiceId('svc-1')).toBe('svc-1')
    expect(makeAlertId('alert-1')).toBe('alert-1')
    expect(makeAlertMessage('disk full')).toBe('disk full')
  })

  it('trims surrounding whitespace', () => {
    expect(makeServiceId('  svc-1  ')).toBe('svc-1')
  })

  it.each([
    ['ServiceId', () => makeServiceId('   ')],
    ['AlertId', () => makeAlertId('')],
    ['AlertMessage', () => makeAlertMessage('  ')],
  ])('rejects a blank %s', (_name, build) => {
    expect(build).toThrow(InvalidArgumentError)
  })
})

describe('targets', () => {
  it('builds an email target', () => {
    expect(makeEmailTarget('ops@example.com')).toEqual({
      type: 'email',
      address: 'ops@example.com',
    })
  })

  it('builds an sms target', () => {
    expect(makeSmsTarget('+33612345678')).toEqual({ type: 'sms', phoneNumber: '+33612345678' })
  })

  it.each(['', 'not-an-email', 'ops@example', 'a b@example.com'])(
    'rejects invalid email "%s"',
    (address) => {
      expect(() => makeEmailTarget(address)).toThrow(InvalidArgumentError)
    },
  )

  it.each(['', '123', 'not-a-phone', '+33 6 12'])('rejects invalid phone "%s"', (phone) => {
    expect(() => makeSmsTarget(phone)).toThrow(InvalidArgumentError)
  })

  it('derives a stable idempotency key per channel and address', () => {
    expect(targetKey(makeEmailTarget('ops@example.com'))).toBe('email:ops@example.com')
    expect(targetKey(makeSmsTarget('+33612345678'))).toBe('sms:+33612345678')
  })
})

describe('escalation policy', () => {
  const email = makeEmailTarget('ops@example.com')

  it('builds a policy with ordered levels', () => {
    const policy = makeEscalationPolicy(makeServiceId('svc-1'), [makeEscalationLevel([email])])
    expect(policy.levels).toHaveLength(1)
    expect(policy.levels[0]?.targets).toEqual([email])
  })

  it('rejects a level with no targets', () => {
    expect(() => makeEscalationLevel([])).toThrow(InvalidArgumentError)
  })

  it('rejects duplicate targets within a level', () => {
    expect(() => makeEscalationLevel([email, makeEmailTarget('ops@example.com')])).toThrow(
      InvalidArgumentError,
    )
  })

  it('rejects a policy with no levels', () => {
    expect(() => makeEscalationPolicy(makeServiceId('svc-1'), [])).toThrow(InvalidArgumentError)
  })
})
