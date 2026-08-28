/**
 * The shell's job: route effects to the right port, skip lookups it does not need, and
 * never write when the domain decided nothing.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { PagerService } from '../../src/application/pager-service.js'
import { ACKNOWLEDGEMENT_DELAY_MINUTES } from '../../src/domain/effects.js'
import { makeAlertId, makeAlertMessage, makeServiceId } from '../../src/domain/values/ids.js'
import { makeEmailTarget, makeSmsTarget } from '../../src/domain/values/target.js'
import {
  makeEscalationLevel,
  makeEscalationPolicy,
} from '../../src/domain/values/escalation-policy.js'
import {
  InMemoryPagerRepository,
  RecordingMailNotifier,
  RecordingSmsNotifier,
  RecordingTimerService,
  StubEscalationPolicyProvider,
} from '../fakes/index.js'

const SERVICE = makeServiceId('svc-payments')
const ALERT = makeAlertId('alert-1')
const MESSAGE = makeAlertMessage('CPU at 99%')

const OTHER_SERVICE = makeServiceId('svc-search')

const POLICY = makeEscalationPolicy(SERVICE, [
  makeEscalationLevel([makeEmailTarget('first@example.com'), makeSmsTarget('+33611111111')]),
  makeEscalationLevel([makeEmailTarget('second@example.com')]),
])

const OTHER_POLICY = makeEscalationPolicy(OTHER_SERVICE, [
  makeEscalationLevel([makeEmailTarget('search-oncall@example.com')]),
])

const alert = (alertId = ALERT) =>
  ({ type: 'ReceiveAlert', serviceId: SERVICE, alertId, message: MESSAGE }) as const

const timeout = (levelIndex: number, alertId = ALERT) =>
  ({
    type: 'ReceiveAcknowledgementTimeout',
    serviceId: SERVICE,
    alertId,
    levelIndex,
    message: MESSAGE,
  }) as const

const build = () => {
  const repository = new InMemoryPagerRepository()
  const mailNotifier = new RecordingMailNotifier()
  const smsNotifier = new RecordingSmsNotifier()
  const timerService = new RecordingTimerService()
  const escalationPolicies = new StubEscalationPolicyProvider(POLICY, OTHER_POLICY)
  const service = new PagerService({
    repository,
    escalationPolicies,
    mailNotifier,
    smsNotifier,
    timerService,
  })
  return { service, repository, mailNotifier, smsNotifier, timerService, escalationPolicies }
}

describe('PagerService', () => {
  let ctx: ReturnType<typeof build>

  beforeEach(() => {
    ctx = build()
  })

  it('routes first-level notifications to the mail and sms ports and arms the timer', async () => {
    await ctx.service.receiveAlert(alert())

    expect(ctx.mailNotifier.sent).toEqual([
      { address: 'first@example.com', alertId: ALERT, message: MESSAGE },
    ])
    expect(ctx.smsNotifier.sent).toEqual([
      { phoneNumber: '+33611111111', alertId: ALERT, message: MESSAGE },
    ])
    expect(ctx.timerService.armed).toEqual([
      {
        serviceId: SERVICE,
        alertId: ALERT,
        levelIndex: 0,
        message: MESSAGE,
        delayMinutes: ACKNOWLEDGEMENT_DELAY_MINUTES,
      },
    ])
  })

  it('persists the unhealthy state, so a second alert notifies nobody', async () => {
    await ctx.service.receiveAlert(alert())
    await ctx.service.receiveAlert(alert(makeAlertId('alert-2')))

    expect(ctx.mailNotifier.sent).toHaveLength(1)
    expect(ctx.smsNotifier.sent).toHaveLength(1)
    expect(ctx.timerService.armed).toHaveLength(1)
  })

  it('escalates to the second level on an unacknowledged timeout', async () => {
    await ctx.service.receiveAlert(alert())
    await ctx.service.receiveAcknowledgementTimeout(timeout(0))

    expect(ctx.mailNotifier.sent.map((sent) => sent.address)).toEqual([
      'first@example.com',
      'second@example.com',
    ])
    expect(ctx.timerService.armed.map((armed) => armed.levelIndex)).toEqual([0, 1])
  })

  it('sends nothing more once the alert is acknowledged', async () => {
    await ctx.service.receiveAlert(alert())
    await ctx.service.receiveAcknowledgement({
      type: 'ReceiveAcknowledgement',
      serviceId: SERVICE,
      alertId: ALERT,
    })
    await ctx.service.receiveAcknowledgementTimeout(timeout(0))

    expect(ctx.mailNotifier.sent).toHaveLength(1)
    expect(ctx.timerService.armed).toHaveLength(1)
  })

  it('sends nothing more once healthy, and pages the first level again on the next alert', async () => {
    await ctx.service.receiveAlert(alert())
    await ctx.service.receiveHealthyEvent({ type: 'ReceiveHealthyEvent', serviceId: SERVICE })
    await ctx.service.receiveAcknowledgementTimeout(timeout(0))

    expect(ctx.timerService.armed).toHaveLength(1)

    await ctx.service.receiveAlert(alert(makeAlertId('alert-2')))

    expect(ctx.timerService.armed.map((armed) => armed.levelIndex)).toEqual([0, 0])
  })

  it('does not load an escalation policy for commands that cannot notify', async () => {
    await ctx.service.receiveHealthyEvent({ type: 'ReceiveHealthyEvent', serviceId: SERVICE })
    await ctx.service.receiveAcknowledgement({
      type: 'ReceiveAcknowledgement',
      serviceId: SERVICE,
      alertId: ALERT,
    })

    expect(ctx.escalationPolicies.calls).toBe(0)
  })

  it('writes nothing when the decision changes neither state nor effects', async () => {
    await ctx.service.receiveHealthyEvent({ type: 'ReceiveHealthyEvent', serviceId: SERVICE })

    expect(await ctx.repository.findByServiceId(SERVICE)).toBeNull()
  })

  it('keeps monitored services independent of one another', async () => {
    await ctx.service.receiveAlert(alert())
    await ctx.service.receiveAlert({
      type: 'ReceiveAlert',
      serviceId: OTHER_SERVICE,
      alertId: makeAlertId('alert-9'),
      message: MESSAGE,
    })

    // An open incident on one service must not suppress paging for another.
    expect(ctx.timerService.armed.map((armed) => armed.serviceId)).toEqual([SERVICE, OTHER_SERVICE])
    expect(ctx.mailNotifier.sent.map((sent) => sent.address)).toEqual([
      'first@example.com',
      'search-oncall@example.com',
    ])
  })
})
