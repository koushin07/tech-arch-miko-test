# Alert Pager — Domain Design

**Date:** 2026-08-27
**Scope:** Pure domain logic for the Pager Service. Ports are defined; adapters are explicitly out of scope.
**Stack:** TypeScript (strict), Vitest.

## 1. Problem Summary

The Pager Service receives four kinds of inbound signal about a Monitored Service and,
based on that service's Escalation Policy, notifies targets and arms an acknowledgement
timer.

| # | Signal | Source |
|---|--------|--------|
| 1 | Alert | Alerting Service |
| 2 | Acknowledgement | Web Console |
| 3 | Acknowledgement Timeout | Timer Service |
| 4 | Healthy event | Web Console |

Outbound, it needs an Escalation Policy, two notification channels (mail, SMS), a timer,
and persistence.

## 2. Architecture

Hexagonal, with a **functional core / imperative shell** split.

```
        driving ports                         driven ports
  AlertReceiver          ┌───────────────┐   EscalationPolicyProvider
  AcknowledgementReceiver│               │   MailNotifier
  AckTimeoutReceiver ───▶│  PagerService │──▶SmsNotifier
  HealthyEventReceiver   │  (shell)      │   TimerService
                         └───────┬───────┘   PagerRepository
                                 │
                         ┌───────▼───────┐
                         │  decide()     │  pure: (state, command) → { state, effects }
                         │  (core)       │  no I/O, no clock, no randomness
                         └───────────────┘
```

**Core** — `decide(state, command, policy?) → Decision`. Total function, no I/O.
**Shell** — `PagerService` loads state, calls `decide`, persists with compare-and-swap,
then dispatches the returned effects.

The ordering is deliberate: **effects are dispatched only after the state write succeeds.**
A lost write race therefore produces zero notifications rather than duplicate ones.

## 3. Domain Model

### 3.1 Aggregate

`MonitoredService` is the aggregate root and the consistency boundary. One aggregate per
`ServiceId`. All four commands target exactly one aggregate, so no cross-aggregate
transaction is ever required.

State is a discriminated union:

```ts
type MonitoredServiceState =
  | { status: 'Healthy' }
  | { status: 'Unhealthy'; alertId: AlertId; levelIndex: number; acknowledged: boolean }
```

`levelIndex` is the zero-based index of the escalation level whose targets were most
recently notified.

The persisted aggregate wraps this with identity and a concurrency token:

```ts
type MonitoredServiceSnapshot = {
  serviceId: ServiceId
  state: MonitoredServiceState
  version: number   // incremented on every successful save
}
```

### 3.2 Value objects

- `ServiceId` — non-empty string, branded type.
- `AlertId` — non-empty string, branded type. Supplied by the caller (the Alerting
  Service's alert identity); the domain never generates one, keeping `decide` pure.
- `AlertMessage` — non-empty string.
- `Target` — discriminated union: `{ type: 'email', address: EmailAddress }` or
  `{ type: 'sms', phoneNumber: PhoneNumber }`.
- `EscalationPolicy` — `{ serviceId, levels: Level[] }`, `Level = { targets: Target[] }`.
  Invariant: at least one level; each level has at least one target. Enforced at
  construction.

Value objects are constructed through smart constructors that throw on invalid input, so
an invalid value cannot exist inside the domain.

### 3.3 Commands

```ts
type Command =
  | { type: 'ReceiveAlert';                  serviceId; alertId; message }
  | { type: 'ReceiveAcknowledgement';        serviceId; alertId }
  | { type: 'ReceiveAcknowledgementTimeout'; serviceId; alertId; levelIndex; message }
  | { type: 'ReceiveHealthyEvent';           serviceId }
```

### 3.4 Effects

```ts
type Effect =
  | { type: 'NotifyTarget';              target: Target; alertId; message }
  | { type: 'SetAcknowledgementTimeout'; serviceId; alertId; levelIndex; message; delayMinutes: 15 }
```

`decide` returns effects; it never performs them.

The timeout command and the timer effect both carry `message` because escalation must
re-notify with the text of the alert that opened the incident, and `decide` is pure — it
cannot look the message up. The Timer Adapter round-trips the payload it was handed.
(Amended during implementation; see the plan's self-review.)

## 4. Decision Rules

Written as `state + command → next state + effects`.

**ReceiveAlert**
- `Healthy` → `Unhealthy { alertId, levelIndex: 0, acknowledged: false }`; effects =
  one `NotifyTarget` per target of level 0, plus `SetAcknowledgementTimeout` for level 0.
- `Unhealthy` → unchanged, no effects. (Covers scenario 4 and the "two simultaneous
  alerts" product decision.)

**ReceiveAcknowledgement**
- `Unhealthy` and `alertId` matches → `acknowledged: true`, no effects.
- `Unhealthy` and `alertId` does not match → unchanged, no effects. A stale
  acknowledgement for a closed alert must not silence the current one.
- `Healthy` → unchanged, no effects.

**ReceiveAcknowledgementTimeout**
- Ignored (unchanged, no effects) unless **all** of:
  - state is `Unhealthy`
  - `command.alertId === state.alertId`
  - `command.levelIndex === state.levelIndex`
  - `state.acknowledged === false`
- When accepted and a next level exists → `levelIndex + 1`; effects = one `NotifyTarget`
  per target of the next level, plus `SetAcknowledgementTimeout` for that level.
- When accepted and the current level is the last → unchanged, no effects. Escalation
  stops at the last level; the service stays `Unhealthy` until acknowledged or healthy.

**ReceiveHealthyEvent**
- Any state → `Healthy`, no effects.

### 4.1 Why the timeout command carries `alertId` and `levelIndex`

Scenarios 3 and 5 both describe a timeout arriving *after* the situation resolved, and a
real timer service delivers at-least-once. Matching on `(alertId, levelIndex)` makes every
stale or duplicated timeout a no-op, which is what both scenarios require and what makes
escalation idempotent. Without it, a redelivered timeout would skip a level.

## 5. Ports

### Driving (implemented by `PagerService`)
```ts
interface AlertReceiver                  { receiveAlert(cmd): Promise<void> }
interface AcknowledgementReceiver        { receiveAcknowledgement(cmd): Promise<void> }
interface AcknowledgementTimeoutReceiver { receiveAcknowledgementTimeout(cmd): Promise<void> }
interface HealthyEventReceiver           { receiveHealthyEvent(cmd): Promise<void> }
```

### Driven (implemented by adapters — out of scope)
```ts
interface EscalationPolicyProvider { policyFor(serviceId): Promise<EscalationPolicy> }
interface MailNotifier             { sendEmail(address, alertId, message): Promise<void> }
interface SmsNotifier              { sendSms(phoneNumber, alertId, message): Promise<void> }
interface TimerService             { startAcknowledgementTimer(serviceId, alertId, levelIndex, delayMinutes): Promise<void> }
interface PagerRepository {
  findByServiceId(serviceId): Promise<MonitoredServiceSnapshot | null>
  save(snapshot, expectedVersion): Promise<void>   // throws ConcurrencyConflictError
}
```

`save` contract: `expectedVersion: 0` means *insert only if absent* — it must fail with
`ConcurrencyConflictError` if a row already exists for that `serviceId`. Any
`expectedVersion > 0` means *update only if the stored version matches exactly*. On
success the adapter stores `expectedVersion + 1`. This single rule covers both the
first-ever alert for a service and every subsequent transition.

Mail and SMS stay separate ports because the architecture diagram shows two independent
adapters; a small dispatcher in the shell routes each `NotifyTarget` effect by target type.

## 6. Concurrency

The product decision is: two alerts arriving at once produce **one** notification.

`PagerService` runs the following loop, bounded to a small number of attempts:

1. `findByServiceId` → snapshot, or a synthetic `{ status: 'Healthy' }` at version 0 when
   absent
2. Fetch the escalation policy **only** for commands that can produce effects —
   `ReceiveAlert` and `ReceiveAcknowledgementTimeout`. `ReceiveAcknowledgement` and
   `ReceiveHealthyEvent` never notify, so `decide` receives `undefined` for the policy and
   the shell skips the `EscalationPolicyProvider` call entirely.
3. `decide(snapshot.state, command, policy)`
4. If the state is unchanged **and** there are no effects → return without writing
5. `save(nextSnapshot, expectedVersion: snapshot.version)`
6. On `ConcurrencyConflictError` → go to 1
7. On success → dispatch effects

The loser of a race re-reads, sees `Unhealthy`, produces no effects, and writes nothing.
Exactly one set of notifications is sent. Because dispatch happens strictly after the
write, a conflict can never leave duplicate notifications behind.

Retries are capped (5 attempts) and then surface as an error; an unbounded loop under
sustained contention would be worse than a visible failure.

### Expected database guarantees

Documented in the README as the contract an adapter must satisfy:

- **Atomic single-aggregate write.** One `MonitoredService` snapshot is written in one
  atomic operation. The design never needs a multi-aggregate transaction.
- **Linearizable compare-and-swap on `(serviceId, version)`.** The write must fail if the
  stored version differs. DynamoDB conditional update, or Postgres
  `UPDATE ... WHERE service_id = $1 AND version = $2` checking the affected row count.
- **Read-your-writes consistency** for reads by `serviceId`, so the retry loop converges.
- **No requirement of cross-key or cross-service isolation** beyond the above.

Effect dispatch is at-least-once, so notification adapters should carry an idempotency key
of `(alertId, levelIndex, target)`.

## 7. Error Handling

- Invalid value objects throw at construction (`InvalidArgumentError`).
- `ConcurrencyConflictError` is handled internally by the retry loop; exhausting retries
  throws `ConcurrencyRetryExhaustedError`.
- Policy lookup failures propagate — the caller (Alerting adapter) retries.
- A failing notifier propagates after the state write. The state is already durable, so a
  retry of the inbound alert is a no-op and will not re-notify; recovery belongs to the
  adapter's own retry/DLQ, not the domain. Noted as a deliberate trade-off.

## 8. Testing Strategy

Three layers, all Vitest.

1. **Core decision tests** (`decide`) — pure, no test doubles. The five README scenarios
   are transcribed verbatim as `Given / when / then` test names. Plus edge cases:
   timeout on the last level, stale timeout by `alertId`, stale timeout by `levelIndex`,
   acknowledgement for an unknown alert, acknowledgement while `Healthy`, healthy event
   while already `Healthy`, single-level policy.
2. **Application tests** (`PagerService`) — hand-written in-memory fakes that record
   calls: `InMemoryPagerRepository`, `RecordingMailNotifier`, `RecordingSmsNotifier`,
   `RecordingTimerService`, `StubEscalationPolicyProvider`. Asserts routing by target
   type, timer arming, and that nothing is dispatched when the write fails.
3. **Concurrency tests** — a repository fake scripted to reject the first `save` with
   `ConcurrencyConflictError`, plus a two-concurrent-alerts test. Asserts exactly one
   notification per target and exactly one timer armed.

No mocking library; fakes are a few lines each and keep the test intent readable during
the presentation.

## 9. Out of Scope

- Any adapter (HTTP, SendGrid, Twilio, DynamoDB, timer service).
- Persistence implementation beyond the in-memory fakes used by tests.
- Authentication, the web console, and the Escalation Policy Service itself.
- Alert deduplication across *different* alert identifiers — while a service is
  `Unhealthy`, any further alert is a no-op regardless of its identifier, per scenario 4.
