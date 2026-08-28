/**
 * The product decision from the statement: when two alerts arrive at the same time, exactly
 * one notification goes out. These tests prove it, and prove the mechanism that guarantees
 * it — effects are dispatched only after the compare-and-swap write succeeds.
 */
import { describe, expect, it } from 'vitest'
import { PagerService } from '../../src/application/pager-service.js'
import {
  ConcurrencyConflictError,
  ConcurrencyRetryExhaustedError,
} from '../../src/domain/errors.js'
import type { MonitoredServiceSnapshot } from '../../src/domain/state.js'
import { makeAlertId, makeAlertMessage, makeServiceId } from '../../src/domain/values/ids.js'
import type { ServiceId } from '../../src/domain/values/ids.js'
import { makeEmailTarget, makeSmsTarget } from '../../src/domain/values/target.js'
import {
  makeEscalationLevel,
  makeEscalationPolicy,
} from '../../src/domain/values/escalation-policy.js'
import type { PagerRepository } from '../../src/ports/driven.js'
import {
  InMemoryPagerRepository,
  RecordingMailNotifier,
  RecordingSmsNotifier,
  RecordingTimerService,
  StubEscalationPolicyProvider,
} from '../fakes/index.js'

const SERVICE = makeServiceId('svc-payments')
const MESSAGE = makeAlertMessage('CPU at 99%')

const POLICY = makeEscalationPolicy(SERVICE, [
  makeEscalationLevel([makeEmailTarget('first@example.com'), makeSmsTarget('+33611111111')]),
  makeEscalationLevel([makeEmailTarget('second@example.com')]),
])

const build = (repository: PagerRepository, maxSaveAttempts?: number) => {
  const mailNotifier = new RecordingMailNotifier()
  const smsNotifier = new RecordingSmsNotifier()
  const timerService = new RecordingTimerService()
  const service = new PagerService({
    repository,
    escalationPolicies: new StubEscalationPolicyProvider(POLICY),
    mailNotifier,
    smsNotifier,
    timerService,
    ...(maxSaveAttempts === undefined ? {} : { maxSaveAttempts }),
  })
  return { service, mailNotifier, smsNotifier, timerService }
}

const alertOf = (id: string) =>
  ({
    type: 'ReceiveAlert',
    serviceId: SERVICE,
    alertId: makeAlertId(id),
    message: MESSAGE,
  }) as const

describe('two alerts arriving at the same time', () => {
  it('notifies each target exactly once and arms exactly one timer', async () => {
    const repository = new InMemoryPagerRepository()
    // Yield inside save() so both commands have read version 0 before either writes.
    repository.beforeSave = () => new Promise((resolve) => setTimeout(resolve, 0))
    const ctx = build(repository)

    await Promise.all([
      ctx.service.receiveAlert(alertOf('alert-1')),
      ctx.service.receiveAlert(alertOf('alert-2')),
    ])

    expect(repository.conflicts).toBe(1)
    expect(ctx.mailNotifier.sent).toHaveLength(1)
    expect(ctx.smsNotifier.sent).toHaveLength(1)
    expect(ctx.timerService.armed).toHaveLength(1)
  })

  it('holds for a burst of ten simultaneous alerts', async () => {
    const repository = new InMemoryPagerRepository()
    repository.beforeSave = () => new Promise((resolve) => setTimeout(resolve, 0))
    const ctx = build(repository, 20)

    await Promise.all(
      Array.from({ length: 10 }, (_unused, index) => ctx.service.receiveAlert(alertOf(`alert-${index}`))),
    )

    expect(ctx.mailNotifier.sent).toHaveLength(1)
    expect(ctx.smsNotifier.sent).toHaveLength(1)
    expect(ctx.timerService.armed).toHaveLength(1)
  })
})

describe('a lost compare-and-swap', () => {
  it('dispatches no effect for the attempt whose write was rejected', async () => {
    let rejectNext = true
    const inner = new InMemoryPagerRepository()
    const repository: PagerRepository = {
      findByServiceId: (serviceId: ServiceId) => inner.findByServiceId(serviceId),
      save: async (snapshot: MonitoredServiceSnapshot, expectedVersion: number) => {
        if (rejectNext) {
          rejectNext = false
          throw new ConcurrencyConflictError()
        }
        await inner.save(snapshot, expectedVersion)
      },
    }
    const ctx = build(repository)

    await ctx.service.receiveAlert(alertOf('alert-1'))

    // The rejected attempt sent nothing; only the successful retry notified.
    expect(ctx.mailNotifier.sent).toHaveLength(1)
    expect(ctx.smsNotifier.sent).toHaveLength(1)
    expect(ctx.timerService.armed).toHaveLength(1)
  })

  it('gives up with a clear error rather than looping forever', async () => {
    const repository: PagerRepository = {
      findByServiceId: async () => null,
      save: async () => {
        throw new ConcurrencyConflictError()
      },
    }
    const ctx = build(repository, 3)

    await expect(ctx.service.receiveAlert(alertOf('alert-1'))).rejects.toThrow(
      ConcurrencyRetryExhaustedError,
    )
    expect(ctx.mailNotifier.sent).toHaveLength(0)
    expect(ctx.timerService.armed).toHaveLength(0)
  })

  it('propagates a non-concurrency repository failure without notifying', async () => {
    const repository: PagerRepository = {
      findByServiceId: async () => null,
      save: async () => {
        throw new Error('connection reset')
      },
    }
    const ctx = build(repository)

    await expect(ctx.service.receiveAlert(alertOf('alert-1'))).rejects.toThrow('connection reset')
    expect(ctx.mailNotifier.sent).toHaveLength(0)
  })
})

describe('a redelivered acknowledgement timeout', () => {
  it('escalates one level only, however many times the timer fires', async () => {
    const ctx = build(new InMemoryPagerRepository())
    const alertId = makeAlertId('alert-1')

    await ctx.service.receiveAlert(alertOf('alert-1'))

    const timeout = {
      type: 'ReceiveAcknowledgementTimeout',
      serviceId: SERVICE,
      alertId,
      levelIndex: 0,
      message: MESSAGE,
    } as const
    await ctx.service.receiveAcknowledgementTimeout(timeout)
    await ctx.service.receiveAcknowledgementTimeout(timeout)
    await ctx.service.receiveAcknowledgementTimeout(timeout)

    expect(ctx.timerService.armed.map((armed) => armed.levelIndex)).toEqual([0, 1])
  })

  it('escalates once when two identical timeouts race', async () => {
    const repository = new InMemoryPagerRepository()
    const ctx = build(repository)
    const alertId = makeAlertId('alert-1')

    await ctx.service.receiveAlert(alertOf('alert-1'))
    repository.beforeSave = () => new Promise((resolve) => setTimeout(resolve, 0))

    const timeout = {
      type: 'ReceiveAcknowledgementTimeout',
      serviceId: SERVICE,
      alertId,
      levelIndex: 0,
      message: MESSAGE,
    } as const
    await Promise.all([
      ctx.service.receiveAcknowledgementTimeout(timeout),
      ctx.service.receiveAcknowledgementTimeout(timeout),
    ])

    expect(ctx.timerService.armed.map((armed) => armed.levelIndex)).toEqual([0, 1])
  })
})
