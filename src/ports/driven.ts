import type { MonitoredServiceSnapshot } from '../domain/state.js'
import type { EscalationPolicy } from '../domain/values/escalation-policy.js'
import type { AlertId, AlertMessage, ServiceId } from '../domain/values/ids.js'

/** (4) on the diagram — the EP Adapter talks to the Escalation Policy Service. */
export interface EscalationPolicyProvider {
  policyFor(serviceId: ServiceId): Promise<EscalationPolicy>
}

/** (5) on the diagram — the Mail Adapter (SendGrid or similar). */
export interface MailNotifier {
  sendEmail(address: string, alertId: AlertId, message: AlertMessage): Promise<void>
}

/** (6) on the diagram — the SMS Adapter (Twilio or similar). */
export interface SmsNotifier {
  sendSms(phoneNumber: string, alertId: AlertId, message: AlertMessage): Promise<void>
}

/**
 * (7) on the diagram — the Timer Adapter. The payload handed over here is exactly what
 * comes back as a ReceiveAcknowledgementTimeoutCommand at (9).
 */
export interface TimerService {
  startAcknowledgementTimer(
    serviceId: ServiceId,
    alertId: AlertId,
    levelIndex: number,
    message: AlertMessage,
    delayMinutes: number,
  ): Promise<void>
}

/** The Persistence Adapter. See README for the guarantees an implementation must provide. */
export interface PagerRepository {
  findByServiceId(serviceId: ServiceId): Promise<MonitoredServiceSnapshot | null>

  /**
   * Compare-and-swap. `expectedVersion === 0` means insert-only-if-absent; any greater
   * value means update-only-if-the-stored-version-matches-exactly. Must throw
   * `ConcurrencyConflictError` when the condition does not hold.
   */
  save(snapshot: MonitoredServiceSnapshot, expectedVersion: number): Promise<void>
}
