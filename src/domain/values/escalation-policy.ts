import { InvalidArgumentError } from '../errors.js'
import type { ServiceId } from './ids.js'
import { targetKey, type Target } from './target.js'

export type EscalationLevel = { readonly targets: readonly Target[] }

export type EscalationPolicy = {
  readonly serviceId: ServiceId
  readonly levels: readonly EscalationLevel[]
}

export const makeEscalationLevel = (targets: readonly Target[]): EscalationLevel => {
  if (targets.length === 0) {
    throw new InvalidArgumentError('An escalation level must contain at least one target')
  }
  const keys = new Set(targets.map(targetKey))
  if (keys.size !== targets.length) {
    throw new InvalidArgumentError('An escalation level must not contain duplicate targets')
  }
  return { targets: [...targets] }
}

export const makeEscalationPolicy = (
  serviceId: ServiceId,
  levels: readonly EscalationLevel[],
): EscalationPolicy => {
  if (levels.length === 0) {
    throw new InvalidArgumentError('An escalation policy must contain at least one level')
  }
  return { serviceId, levels: [...levels] }
}
