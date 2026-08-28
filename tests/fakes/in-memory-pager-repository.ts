import { ConcurrencyConflictError } from '../../src/domain/errors.js'
import type { MonitoredServiceSnapshot } from '../../src/domain/state.js'
import type { ServiceId } from '../../src/domain/values/ids.js'
import type { PagerRepository } from '../../src/ports/driven.js'

/** Models exactly the guarantees the README asks a real database to provide, and no more. */
export class InMemoryPagerRepository implements PagerRepository {
  readonly #rows = new Map<string, MonitoredServiceSnapshot>()

  /** How many save() calls were rejected because the expected version did not match. */
  conflicts = 0

  /** Optional hook to yield control inside save(), used to interleave concurrent commands. */
  beforeSave: (() => Promise<void>) | undefined

  async findByServiceId(serviceId: ServiceId): Promise<MonitoredServiceSnapshot | null> {
    return this.#rows.get(serviceId) ?? null
  }

  async save(snapshot: MonitoredServiceSnapshot, expectedVersion: number): Promise<void> {
    if (this.beforeSave) await this.beforeSave()

    const currentVersion = this.#rows.get(snapshot.serviceId)?.version ?? 0
    if (currentVersion !== expectedVersion) {
      this.conflicts++
      throw new ConcurrencyConflictError()
    }
    this.#rows.set(snapshot.serviceId, snapshot)
  }
}
