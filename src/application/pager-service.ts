import {
  commandNeedsPolicy,
  type Command,
  type ReceiveAcknowledgementCommand,
  type ReceiveAcknowledgementTimeoutCommand,
  type ReceiveAlertCommand,
  type ReceiveHealthyEventCommand,
} from '../domain/commands.js'
import { decide } from '../domain/decide.js'
import type { Effect } from '../domain/effects.js'
import { ConcurrencyConflictError, ConcurrencyRetryExhaustedError } from '../domain/errors.js'
import { healthy, type MonitoredServiceSnapshot } from '../domain/state.js'
import type { ServiceId } from '../domain/values/ids.js'
import type {
  EscalationPolicyProvider,
  MailNotifier,
  PagerRepository,
  SmsNotifier,
  TimerService,
} from '../ports/driven.js'
import type {
  AcknowledgementReceiver,
  AcknowledgementTimeoutReceiver,
  AlertReceiver,
  HealthyEventReceiver,
} from '../ports/driving.js'

export type PagerServiceDependencies = {
  readonly repository: PagerRepository
  readonly escalationPolicies: EscalationPolicyProvider
  readonly mailNotifier: MailNotifier
  readonly smsNotifier: SmsNotifier
  readonly timerService: TimerService
  readonly maxSaveAttempts?: number
}

const DEFAULT_MAX_SAVE_ATTEMPTS = 5

/**
 * The imperative shell. It owns exactly one policy: load -> decide -> compare-and-swap ->
 * dispatch. Effects leave the process only after the new state is durable, which is what
 * makes "two simultaneous alerts send one notification" a structural property rather than
 * something the tests merely happen to observe.
 */
export class PagerService
  implements
    AlertReceiver,
    AcknowledgementReceiver,
    AcknowledgementTimeoutReceiver,
    HealthyEventReceiver
{
  readonly #deps: PagerServiceDependencies
  readonly #maxSaveAttempts: number

  constructor(deps: PagerServiceDependencies) {
    this.#deps = deps
    this.#maxSaveAttempts = deps.maxSaveAttempts ?? DEFAULT_MAX_SAVE_ATTEMPTS
  }

  async receiveAlert(command: ReceiveAlertCommand): Promise<void> {
    await this.#handle(command)
  }

  async receiveAcknowledgement(command: ReceiveAcknowledgementCommand): Promise<void> {
    await this.#handle(command)
  }

  async receiveAcknowledgementTimeout(
    command: ReceiveAcknowledgementTimeoutCommand,
  ): Promise<void> {
    await this.#handle(command)
  }

  async receiveHealthyEvent(command: ReceiveHealthyEventCommand): Promise<void> {
    await this.#handle(command)
  }

  async #handle(command: Command): Promise<void> {
    for (let attempt = 1; attempt <= this.#maxSaveAttempts; attempt++) {
      const snapshot = await this.#load(command.serviceId)

      // Skip the Escalation Policy Service entirely for commands that cannot notify.
      const policy = commandNeedsPolicy(command)
        ? await this.#deps.escalationPolicies.policyFor(command.serviceId)
        : undefined

      const decision = decide(snapshot.state, command, policy)

      // `decide` returns the same reference when nothing changed.
      if (decision.state === snapshot.state && decision.effects.length === 0) return

      try {
        await this.#deps.repository.save(
          { serviceId: command.serviceId, state: decision.state, version: snapshot.version + 1 },
          snapshot.version,
        )
      } catch (error) {
        // Someone else won the race. Re-read and re-decide: the loser will find the
        // service already Unhealthy and produce no effects at all.
        if (error instanceof ConcurrencyConflictError) continue
        throw error
      }

      await this.#dispatchAll(decision.effects)
      return
    }

    throw new ConcurrencyRetryExhaustedError(
      `Gave up applying ${command.type} to ${command.serviceId} after ${this.#maxSaveAttempts} attempts`,
    )
  }

  async #load(serviceId: ServiceId): Promise<MonitoredServiceSnapshot> {
    const found = await this.#deps.repository.findByServiceId(serviceId)
    // A service we have never paged for is Healthy at version 0.
    return found ?? { serviceId, state: healthy(), version: 0 }
  }

  async #dispatchAll(effects: readonly Effect[]): Promise<void> {
    for (const effect of effects) {
      await this.#dispatch(effect)
    }
  }

  async #dispatch(effect: Effect): Promise<void> {
    switch (effect.type) {
      case 'NotifyTarget':
        if (effect.target.type === 'email') {
          await this.#deps.mailNotifier.sendEmail(
            effect.target.address,
            effect.alertId,
            effect.message,
          )
        } else {
          await this.#deps.smsNotifier.sendSms(
            effect.target.phoneNumber,
            effect.alertId,
            effect.message,
          )
        }
        return

      case 'SetAcknowledgementTimeout':
        await this.#deps.timerService.startAcknowledgementTimer(
          effect.serviceId,
          effect.alertId,
          effect.levelIndex,
          effect.message,
          effect.delayMinutes,
        )
        return
    }
  }
}
