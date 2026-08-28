/**
 * The five Use Case Scenarios from the exercise statement, transcribed one-for-one.
 * Each `describe` quotes the scenario; each `it` asserts the whole decision.
 */
import { describe, expect, it } from 'vitest'
import { decide } from '../../src/domain/decide.js'
import { healthy, unhealthy } from '../../src/domain/state.js'
import { ACKNOWLEDGEMENT_DELAY_MINUTES } from '../../src/domain/effects.js'
import { makeAlertId, makeAlertMessage, makeServiceId } from '../../src/domain/values/ids.js'
import { makeEmailTarget, makeSmsTarget } from '../../src/domain/values/target.js'
import {
  makeEscalationLevel,
  makeEscalationPolicy,
} from '../../src/domain/values/escalation-policy.js'
import type { Command } from '../../src/domain/commands.js'

const SERVICE = makeServiceId('svc-payments')
const ALERT = makeAlertId('alert-1')
const MESSAGE = makeAlertMessage('CPU at 99%')

const level0Email = makeEmailTarget('first@example.com')
const level0Sms = makeSmsTarget('+33611111111')
const level1Email = makeEmailTarget('second@example.com')
const level2Email = makeEmailTarget('third@example.com')

const POLICY = makeEscalationPolicy(SERVICE, [
  makeEscalationLevel([level0Email, level0Sms]),
  makeEscalationLevel([level1Email]),
  makeEscalationLevel([level2Email]),
])

const alertCommand: Command = {
  type: 'ReceiveAlert',
  serviceId: SERVICE,
  alertId: ALERT,
  message: MESSAGE,
}
const ackCommand: Command = { type: 'ReceiveAcknowledgement', serviceId: SERVICE, alertId: ALERT }
const healthyCommand: Command = { type: 'ReceiveHealthyEvent', serviceId: SERVICE }
const timeoutAt = (levelIndex: number): Command => ({
  type: 'ReceiveAcknowledgementTimeout',
  serviceId: SERVICE,
  alertId: ALERT,
  levelIndex,
  message: MESSAGE,
})

const timerFor = (levelIndex: number) => ({
  type: 'SetAcknowledgementTimeout',
  serviceId: SERVICE,
  alertId: ALERT,
  levelIndex,
  message: MESSAGE,
  delayMinutes: ACKNOWLEDGEMENT_DELAY_MINUTES,
})

describe('Scenario 1 — healthy service receives an alert', () => {
  it('becomes unhealthy, notifies all first-level targets, sets a 15-minute delay', () => {
    const decision = decide(healthy(), alertCommand, POLICY)

    expect(decision.state).toEqual(unhealthy(ALERT, 0, false))
    expect(decision.effects).toEqual([
      { type: 'NotifyTarget', target: level0Email, alertId: ALERT, message: MESSAGE },
      { type: 'NotifyTarget', target: level0Sms, alertId: ALERT, message: MESSAGE },
      timerFor(0),
    ])
  })
})

describe('Scenario 2 — unacknowledged timeout with levels remaining', () => {
  it('notifies all targets of the next level and sets a 15-minute delay', () => {
    const decision = decide(unhealthy(ALERT, 0, false), timeoutAt(0), POLICY)

    expect(decision.state).toEqual(unhealthy(ALERT, 1, false))
    expect(decision.effects).toEqual([
      { type: 'NotifyTarget', target: level1Email, alertId: ALERT, message: MESSAGE },
      timerFor(1),
    ])
  })
})

describe('Scenario 3 — acknowledgement, then the timeout arrives', () => {
  it('notifies no target and sets no delay', () => {
    const acknowledged = decide(unhealthy(ALERT, 0, false), ackCommand)
    expect(acknowledged.state).toEqual(unhealthy(ALERT, 0, true))
    expect(acknowledged.effects).toEqual([])

    const afterTimeout = decide(acknowledged.state, timeoutAt(0), POLICY)
    expect(afterTimeout.state).toEqual(acknowledged.state)
    expect(afterTimeout.effects).toEqual([])
  })
})

describe('Scenario 4 — alert for an already unhealthy service', () => {
  it('notifies no target and sets no delay', () => {
    const decision = decide(unhealthy(ALERT, 0, false), alertCommand, POLICY)

    expect(decision.state).toEqual(unhealthy(ALERT, 0, false))
    expect(decision.effects).toEqual([])
  })
})

describe('Scenario 5 — healthy event, then the timeout arrives', () => {
  it('becomes healthy, notifies no target and sets no delay', () => {
    const recovered = decide(unhealthy(ALERT, 0, false), healthyCommand)
    expect(recovered.state).toEqual(healthy())
    expect(recovered.effects).toEqual([])

    const afterTimeout = decide(recovered.state, timeoutAt(0), POLICY)
    expect(afterTimeout.state).toEqual(healthy())
    expect(afterTimeout.effects).toEqual([])
  })
})
