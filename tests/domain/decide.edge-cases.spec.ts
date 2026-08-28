/**
 * Behaviour the five scenarios leave implicit, pinned down so the presentation can
 * defend each choice: staleness, redelivery, the terminal level, and purity.
 */
import { describe, expect, it } from 'vitest'
import { decide } from '../../src/domain/decide.js'
import { healthy, unhealthy } from '../../src/domain/state.js'
import { InvalidArgumentError } from '../../src/domain/errors.js'
import { makeAlertId, makeAlertMessage, makeServiceId } from '../../src/domain/values/ids.js'
import { makeEmailTarget } from '../../src/domain/values/target.js'
import {
  makeEscalationLevel,
  makeEscalationPolicy,
} from '../../src/domain/values/escalation-policy.js'
import type { Command } from '../../src/domain/commands.js'

const SERVICE = makeServiceId('svc-payments')
const ALERT = makeAlertId('alert-1')
const OTHER_ALERT = makeAlertId('alert-2')
const MESSAGE = makeAlertMessage('CPU at 99%')

const first = makeEmailTarget('first@example.com')
const second = makeEmailTarget('second@example.com')

const TWO_LEVELS = makeEscalationPolicy(SERVICE, [
  makeEscalationLevel([first]),
  makeEscalationLevel([second]),
])
const ONE_LEVEL = makeEscalationPolicy(SERVICE, [makeEscalationLevel([first])])

const timeout = (levelIndex: number, alertId = ALERT): Command => ({
  type: 'ReceiveAcknowledgementTimeout',
  serviceId: SERVICE,
  alertId,
  levelIndex,
  message: MESSAGE,
})

describe('an acknowledgement timeout that is not the current one', () => {
  it('is ignored when it names a level already escalated past', () => {
    const state = unhealthy(ALERT, 1, false)
    expect(decide(state, timeout(0), TWO_LEVELS)).toEqual({ state, effects: [] })
  })

  it('is ignored when it names an alert that is no longer open', () => {
    const state = unhealthy(ALERT, 0, false)
    expect(decide(state, timeout(0, OTHER_ALERT), TWO_LEVELS)).toEqual({ state, effects: [] })
  })

  it('is ignored when the service is healthy', () => {
    expect(decide(healthy(), timeout(0), TWO_LEVELS)).toEqual({ state: healthy(), effects: [] })
  })

  it('is idempotent when the timer service redelivers it', () => {
    const once = decide(unhealthy(ALERT, 0, false), timeout(0), TWO_LEVELS)
    const twice = decide(once.state, timeout(0), TWO_LEVELS)
    expect(twice).toEqual({ state: once.state, effects: [] })
  })
})

describe('escalation past the last level', () => {
  it('stops escalating on a single-level policy', () => {
    const state = unhealthy(ALERT, 0, false)
    expect(decide(state, timeout(0), ONE_LEVEL)).toEqual({ state, effects: [] })
  })

  it('stops escalating after the final level of a multi-level policy', () => {
    const state = unhealthy(ALERT, 1, false)
    expect(decide(state, timeout(1), TWO_LEVELS)).toEqual({ state, effects: [] })
  })
})

describe('acknowledgement', () => {
  const ackFor = (alertId = ALERT): Command => ({
    type: 'ReceiveAcknowledgement',
    serviceId: SERVICE,
    alertId,
  })

  it('is ignored while the service is healthy', () => {
    expect(decide(healthy(), ackFor())).toEqual({ state: healthy(), effects: [] })
  })

  it('is ignored when it names an alert that is no longer open', () => {
    const state = unhealthy(ALERT, 0, false)
    expect(decide(state, ackFor(OTHER_ALERT))).toEqual({ state, effects: [] })
  })

  it('is idempotent when redelivered', () => {
    const state = unhealthy(ALERT, 0, true)
    expect(decide(state, ackFor())).toEqual({ state, effects: [] })
  })

  it('preserves the level reached so far', () => {
    const decision = decide(unhealthy(ALERT, 2, false), ackFor())
    expect(decision.state).toEqual(unhealthy(ALERT, 2, true))
  })
})

describe('healthy event', () => {
  const healthyEvent: Command = { type: 'ReceiveHealthyEvent', serviceId: SERVICE }

  it('is a no-op on an already healthy service', () => {
    expect(decide(healthy(), healthyEvent)).toEqual({ state: healthy(), effects: [] })
  })

  it('closes an acknowledged incident', () => {
    expect(decide(unhealthy(ALERT, 1, true), healthyEvent)).toEqual({
      state: healthy(),
      effects: [],
    })
  })

  it('lets the next alert page the first level again', () => {
    const command: Command = {
      type: 'ReceiveAlert',
      serviceId: SERVICE,
      alertId: OTHER_ALERT,
      message: MESSAGE,
    }
    const decision = decide(healthy(), command, TWO_LEVELS)

    expect(decision.state).toEqual(unhealthy(OTHER_ALERT, 0, false))
    expect(decision.effects.filter((effect) => effect.type === 'NotifyTarget')).toEqual([
      { type: 'NotifyTarget', target: first, alertId: OTHER_ALERT, message: MESSAGE },
    ])
  })
})

describe('policy misuse', () => {
  const alert: Command = {
    type: 'ReceiveAlert',
    serviceId: SERVICE,
    alertId: ALERT,
    message: MESSAGE,
  }

  it('rejects a policy belonging to another service', () => {
    const foreign = makeEscalationPolicy(makeServiceId('svc-other'), [makeEscalationLevel([first])])
    expect(() => decide(healthy(), alert, foreign)).toThrow(InvalidArgumentError)
  })

  it('rejects an alert with no policy supplied', () => {
    expect(() => decide(healthy(), alert)).toThrow(InvalidArgumentError)
  })
})

describe('purity', () => {
  it('never mutates the state it is given', () => {
    const state = Object.freeze(unhealthy(ALERT, 0, false))
    const command: Command = { type: 'ReceiveAcknowledgement', serviceId: SERVICE, alertId: ALERT }

    decide(state, command)

    expect(state).toEqual(unhealthy(ALERT, 0, false))
  })

  it('returns the identical state reference when nothing changed', () => {
    const state = unhealthy(ALERT, 0, false)
    expect(decide(state, timeout(0, OTHER_ALERT), TWO_LEVELS).state).toBe(state)
  })
})
