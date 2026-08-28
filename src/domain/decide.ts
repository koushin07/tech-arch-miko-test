import type { Command } from './commands.js'
import { ACKNOWLEDGEMENT_DELAY_MINUTES, type Effect } from './effects.js'
import { InvalidArgumentError } from './errors.js'
import { healthy, unhealthy, type MonitoredServiceState } from './state.js'
import type { EscalationPolicy } from './values/escalation-policy.js'
import type { AlertId, AlertMessage, ServiceId } from './values/ids.js'

export type Decision = {
  readonly state: MonitoredServiceState
  readonly effects: readonly Effect[]
}

/** Returns the *same* state reference, so the shell can detect "nothing happened" cheaply. */
const doNothing = (state: MonitoredServiceState): Decision => ({ state, effects: [] })

const requirePolicy = (
  policy: EscalationPolicy | undefined,
  serviceId: ServiceId,
): EscalationPolicy => {
  if (!policy) {
    throw new InvalidArgumentError(`An escalation policy is required for service ${serviceId}`)
  }
  if (policy.serviceId !== serviceId) {
    throw new InvalidArgumentError(
      `Escalation policy for ${policy.serviceId} cannot be applied to ${serviceId}`,
    )
  }
  return policy
}

/** Notify every target of a level, then arm the acknowledgement timer for that same level. */
const engageLevel = (
  policy: EscalationPolicy,
  levelIndex: number,
  serviceId: ServiceId,
  alertId: AlertId,
  message: AlertMessage,
): readonly Effect[] => {
  const level = policy.levels[levelIndex]
  if (!level) {
    throw new InvalidArgumentError(`Escalation level ${levelIndex} does not exist`)
  }
  return [
    ...level.targets.map((target): Effect => ({ type: 'NotifyTarget', target, alertId, message })),
    {
      type: 'SetAcknowledgementTimeout',
      serviceId,
      alertId,
      levelIndex,
      message,
      delayMinutes: ACKNOWLEDGEMENT_DELAY_MINUTES,
    },
  ]
}

/**
 * The whole domain, as one total pure function. No I/O, no clock, no randomness — which is
 * why every scenario below is a plain equality assertion with no test double in sight.
 */
export const decide = (
  state: MonitoredServiceState,
  command: Command,
  policy?: EscalationPolicy,
): Decision => {
  switch (command.type) {
    case 'ReceiveAlert': {
      // An open incident absorbs any further alert: one incident, one set of notifications.
      if (state.status === 'Unhealthy') return doNothing(state)

      const resolved = requirePolicy(policy, command.serviceId)
      return {
        state: unhealthy(command.alertId, 0, false),
        effects: engageLevel(resolved, 0, command.serviceId, command.alertId, command.message),
      }
    }

    case 'ReceiveAcknowledgement': {
      // A stale acknowledgement must never silence the alert that is currently open.
      if (state.status !== 'Unhealthy' || state.alertId !== command.alertId) return doNothing(state)
      if (state.acknowledged) return doNothing(state)

      return { state: unhealthy(state.alertId, state.levelIndex, true), effects: [] }
    }

    case 'ReceiveAcknowledgementTimeout': {
      const isCurrent =
        state.status === 'Unhealthy' &&
        state.alertId === command.alertId &&
        state.levelIndex === command.levelIndex &&
        !state.acknowledged
      if (!isCurrent) return doNothing(state)

      const resolved = requirePolicy(policy, command.serviceId)
      const nextLevelIndex = command.levelIndex + 1

      // The last level is terminal: stop paging, stay unhealthy until acknowledged or healthy.
      if (nextLevelIndex >= resolved.levels.length) return doNothing(state)

      return {
        state: unhealthy(command.alertId, nextLevelIndex, false),
        effects: engageLevel(
          resolved,
          nextLevelIndex,
          command.serviceId,
          command.alertId,
          command.message,
        ),
      }
    }

    case 'ReceiveHealthyEvent':
      // Idempotent by construction, and it closes the incident whatever level it reached.
      return state.status === 'Healthy' ? doNothing(state) : { state: healthy(), effects: [] }
  }
}
