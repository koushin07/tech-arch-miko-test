import { InvalidArgumentError } from '../errors.js'

export type ServiceId = string & { readonly __brand: 'ServiceId' }
export type AlertId = string & { readonly __brand: 'AlertId' }
export type AlertMessage = string & { readonly __brand: 'AlertMessage' }

const nonBlank = (raw: string, label: string): string => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    throw new InvalidArgumentError(`${label} must not be blank`)
  }
  return trimmed
}

export const makeServiceId = (raw: string): ServiceId => nonBlank(raw, 'ServiceId') as ServiceId
export const makeAlertId = (raw: string): AlertId => nonBlank(raw, 'AlertId') as AlertId
export const makeAlertMessage = (raw: string): AlertMessage =>
  nonBlank(raw, 'AlertMessage') as AlertMessage
