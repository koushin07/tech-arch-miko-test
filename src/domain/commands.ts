import type { AlertId, AlertMessage, ServiceId } from './values/ids.js'

export type ReceiveAlertCommand = {
  readonly type: 'ReceiveAlert'
  readonly serviceId: ServiceId
  readonly alertId: AlertId
  readonly message: AlertMessage
}

export type ReceiveAcknowledgementCommand = {
  readonly type: 'ReceiveAcknowledgement'
  readonly serviceId: ServiceId
  readonly alertId: AlertId
}

/**
 * Carries `alertId` and `levelIndex` so a stale or redelivered timeout is a no-op, and
 * `message` so escalation can re-notify without the pure core performing any lookup.
 * The Timer Service round-trips the payload it was handed.
 */
export type ReceiveAcknowledgementTimeoutCommand = {
  readonly type: 'ReceiveAcknowledgementTimeout'
  readonly serviceId: ServiceId
  readonly alertId: AlertId
  readonly levelIndex: number
  readonly message: AlertMessage
}

export type ReceiveHealthyEventCommand = {
  readonly type: 'ReceiveHealthyEvent'
  readonly serviceId: ServiceId
}

export type Command =
  | ReceiveAlertCommand
  | ReceiveAcknowledgementCommand
  | ReceiveAcknowledgementTimeoutCommand
  | ReceiveHealthyEventCommand

/** Only these commands can produce notifications, so only these need a policy loaded. */
export const commandNeedsPolicy = (command: Command): boolean =>
  command.type === 'ReceiveAlert' || command.type === 'ReceiveAcknowledgementTimeout'
