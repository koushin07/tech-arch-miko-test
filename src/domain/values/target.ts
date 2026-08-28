import { InvalidArgumentError } from '../errors.js'

export type EmailTarget = { readonly type: 'email'; readonly address: string }
export type SmsTarget = { readonly type: 'sms'; readonly phoneNumber: string }
export type Target = EmailTarget | SmsTarget

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_PATTERN = /^\+?[0-9]{7,15}$/

export const makeEmailTarget = (address: string): EmailTarget => {
  const trimmed = address.trim()
  if (!EMAIL_PATTERN.test(trimmed)) {
    throw new InvalidArgumentError(`"${address}" is not a valid email address`)
  }
  return { type: 'email', address: trimmed }
}

export const makeSmsTarget = (phoneNumber: string): SmsTarget => {
  const trimmed = phoneNumber.trim()
  if (!PHONE_PATTERN.test(trimmed)) {
    throw new InvalidArgumentError(`"${phoneNumber}" is not a valid phone number`)
  }
  return { type: 'sms', phoneNumber: trimmed }
}

/** Stable identity of a target: rejects duplicates, and doubles as a notification idempotency key. */
export const targetKey = (target: Target): string =>
  target.type === 'email' ? `email:${target.address}` : `sms:${target.phoneNumber}`
