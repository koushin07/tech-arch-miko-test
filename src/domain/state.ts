import type { AlertId, ServiceId } from './values/ids.js'

/**
 * A Monitored Service is either Healthy, or Unhealthy with exactly one open incident.
 * `levelIndex` is the escalation level whose targets were most recently notified.
 */
export type MonitoredServiceState =
  | { readonly status: 'Healthy' }
  | {
      readonly status: 'Unhealthy'
      readonly alertId: AlertId
      readonly levelIndex: number
      readonly acknowledged: boolean
    }

export const healthy = (): MonitoredServiceState => ({ status: 'Healthy' })

export const unhealthy = (
  alertId: AlertId,
  levelIndex: number,
  acknowledged: boolean,
): MonitoredServiceState => ({ status: 'Unhealthy', alertId, levelIndex, acknowledged })

/** The persisted form: identity, state, and the optimistic-concurrency token. */
export type MonitoredServiceSnapshot = {
  readonly serviceId: ServiceId
  readonly state: MonitoredServiceState
  readonly version: number
}
