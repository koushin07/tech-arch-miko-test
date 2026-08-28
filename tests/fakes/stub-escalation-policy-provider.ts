import type { EscalationPolicy } from '../../src/domain/values/escalation-policy.js'
import type { ServiceId } from '../../src/domain/values/ids.js'
import type { EscalationPolicyProvider } from '../../src/ports/driven.js'

/** Looks policies up by service, the way the real EP Adapter would. */
export class StubEscalationPolicyProvider implements EscalationPolicyProvider {
  /** Counts lookups, so tests can prove the shell does not call out when it need not. */
  calls = 0

  readonly #policies = new Map<string, EscalationPolicy>()

  constructor(...policies: readonly EscalationPolicy[]) {
    for (const policy of policies) {
      this.#policies.set(policy.serviceId, policy)
    }
  }

  async policyFor(serviceId: ServiceId): Promise<EscalationPolicy> {
    this.calls++
    const policy = this.#policies.get(serviceId)
    if (!policy) {
      throw new Error(`No escalation policy registered for ${serviceId}`)
    }
    return policy
  }
}
