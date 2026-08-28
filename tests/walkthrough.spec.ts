/**
 * Executable documentation: one incident, start to finish, printed step by step.
 *
 *   npm run walkthrough
 *
 * Every line of output is a real call to `decide()`. Nothing is stubbed or faked —
 * this is the actual domain logic, just narrated.
 */
import { expect, it } from 'vitest'
import { decide, type Decision } from '../src/domain/decide.js'
import { healthy, type MonitoredServiceState } from '../src/domain/state.js'
import type { Command } from '../src/domain/commands.js'
import { makeAlertId, makeAlertMessage, makeServiceId } from '../src/domain/values/ids.js'
import { makeEmailTarget, makeSmsTarget } from '../src/domain/values/target.js'
import {
  makeEscalationLevel,
  makeEscalationPolicy,
} from '../src/domain/values/escalation-policy.js'

const SERVICE = makeServiceId('payments-api')
const ALERT = makeAlertId('alert-42')
const MESSAGE = makeAlertMessage('Database connection pool exhausted')

const POLICY = makeEscalationPolicy(SERVICE, [
  makeEscalationLevel([makeEmailTarget('alice@corp.com'), makeSmsTarget('+33611111111')]),
  makeEscalationLevel([makeEmailTarget('bob@corp.com')]),
])

const show = (
  label: string,
  stateIn: MonitoredServiceState,
  command: Command,
  decision: Decision,
): void => {
  console.log('\n' + '='.repeat(76))
  console.log(label)
  console.log('='.repeat(76))
  console.log('  STATE IN :', JSON.stringify(stateIn))
  console.log('  COMMAND  :', JSON.stringify(command))
  console.log('  ------------------- decide() -------------------')
  console.log('  STATE OUT:', JSON.stringify(decision.state))
  console.log('  EFFECTS  :')
  if (decision.effects.length === 0) {
    console.log('       (none - nobody is notified, no timer is set)')
  }
  for (const effect of decision.effects) {
    console.log('       -', JSON.stringify(effect))
  }
}

it('walks one incident from alert to resolution', () => {
  const step1In = healthy()
  const step1Cmd: Command = {
    type: 'ReceiveAlert',
    serviceId: SERVICE,
    alertId: ALERT,
    message: MESSAGE,
  }
  const step1 = decide(step1In, step1Cmd, POLICY)
  show('STEP 1 - the database breaks, the Alerting Service sends an alert', step1In, step1Cmd, step1)

  const step2Cmd: Command = {
    type: 'ReceiveAcknowledgementTimeout',
    serviceId: SERVICE,
    alertId: ALERT,
    levelIndex: 0,
    message: MESSAGE,
  }
  const step2 = decide(step1.state, step2Cmd, POLICY)
  show('STEP 2 - 15 minutes pass, nobody acknowledged. The timer fires.', step1.state, step2Cmd, step2)

  const step3Cmd: Command = { type: 'ReceiveAcknowledgement', serviceId: SERVICE, alertId: ALERT }
  const step3 = decide(step2.state, step3Cmd)
  show('STEP 3 - Bob clicks "acknowledge" in the web console', step2.state, step3Cmd, step3)

  const step4Cmd: Command = {
    type: 'ReceiveAcknowledgementTimeout',
    serviceId: SERVICE,
    alertId: ALERT,
    levelIndex: 1,
    message: MESSAGE,
  }
  const step4 = decide(step3.state, step4Cmd, POLICY)
  show('STEP 4 - the level-2 timer fires anyway; it was already ticking', step3.state, step4Cmd, step4)

  const step5Cmd: Command = { type: 'ReceiveHealthyEvent', serviceId: SERVICE }
  const step5 = decide(step4.state, step5Cmd)
  show('STEP 5 - Bob fixes the database and marks the service healthy', step4.state, step5Cmd, step5)

  expect(step5.state).toEqual(healthy())
})
