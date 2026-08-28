import type { AlertId, AlertMessage, ServiceId } from './values/ids.js'
import type { Target } from './values/target.js'

export const ACKNOWLEDGEMENT_DELAY_MINUTES = 15

export type NotifyTargetEffect = {
  readonly type: 'NotifyTarget'
  readonly target: Target
  readonly alertId: AlertId
  readonly message: AlertMessage
}

export type SetAcknowledgementTimeoutEffect = {
  readonly type: 'SetAcknowledgementTimeout'
  readonly serviceId: ServiceId
  readonly alertId: AlertId
  readonly levelIndex: number
  readonly message: AlertMessage
  readonly delayMinutes: number
}

/** What the core decided should happen. The core never performs an effect. */
export type Effect = NotifyTargetEffect | SetAcknowledgementTimeoutEffect
