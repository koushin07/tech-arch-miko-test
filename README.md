# Alert Pager — Pager Service domain

Domain logic for the Pager Service of an in-house alert notification system.

When a Monitored Service starts misbehaving, the Alerting Service raises an **Alert**. The
Pager Service looks up that service's **Escalation Policy**, notifies every target of the
first level by email or SMS, and arms a 15-minute acknowledgement timer. If nobody
acknowledges before the timer fires, it escalates to the next level. An acknowledgement or a
Healthy event stops the escalation.

This repository contains **only the domain**: the state machine, the ports it needs, and the
unit tests. Adapters (HTTP, SendGrid, Twilio, a timer service, a database) are deliberately
not implemented — see [Ports](#ports).

## Running the tests

Requires **Node 20+**.

```bash
npm install
npm test          # run the whole suite once
npm run typecheck # TypeScript strict-mode check
npm run walkthrough # narrates one incident through the model, step by step
npm run test:watch
```

58 tests across 6 files. There are no runtime dependencies and no network access.

## Design

Hexagonal, with a **functional core / imperative shell** split.

```
        driving ports                          driven ports
  AlertReceiver           ┌───────────────┐   EscalationPolicyProvider
  AcknowledgementReceiver │               │   MailNotifier
  AckTimeoutReceiver ────▶│  PagerService │──▶ SmsNotifier
  HealthyEventReceiver    │   (shell)     │   TimerService
                          └───────┬───────┘   PagerRepository
                                  │
                          ┌───────▼───────┐
                          │   decide()    │  pure: (state, command) → { state, effects }
                          │    (core)     │  no I/O, no clock, no randomness
                          └───────────────┘
```

`decide` is a total pure function. It decides *what should happen* and returns a list of
effects; it never performs one. The shell does the I/O:

```
load snapshot → decide → compare-and-swap save → dispatch effects
```

That ordering is the whole concurrency story, and it is why the core tests contain no test
doubles at all — every scenario is a plain equality assertion on a returned value.

## The model

### State

A Monitored Service is the aggregate root and the consistency boundary. It is either healthy,
or unhealthy with exactly one open incident:

```ts
type MonitoredServiceState =
  | { status: 'Healthy' }
  | { status: 'Unhealthy'; alertId: AlertId; levelIndex: number; acknowledged: boolean }
```

`levelIndex` is the escalation level whose targets were most recently notified. The persisted
form adds identity and a concurrency token: `{ serviceId, state, version }`.

### Commands and effects

Four commands in, two kinds of effect out:

```ts
type Command =
  | { type: 'ReceiveAlert';                  serviceId; alertId; message }
  | { type: 'ReceiveAcknowledgement';        serviceId; alertId }
  | { type: 'ReceiveAcknowledgementTimeout'; serviceId; alertId; levelIndex; message }
  | { type: 'ReceiveHealthyEvent';           serviceId }

type Effect =
  | { type: 'NotifyTarget';              target; alertId; message }
  | { type: 'SetAcknowledgementTimeout'; serviceId; alertId; levelIndex; message; delayMinutes: 15 }
```

### Decision table

| State | Command | Next state | Effects |
|---|---|---|---|
| Healthy | Alert | Unhealthy(alertId, level 0, unacked) | notify all level-0 targets, arm timer |
| Unhealthy | Alert | unchanged | none |
| Unhealthy, alert matches, not yet acked | Acknowledgement | acknowledged = true | none |
| Unhealthy, alert does not match | Acknowledgement | unchanged | none |
| Healthy | Acknowledgement | unchanged | none |
| Unhealthy, matches current alert **and** level, unacked, next level exists | Timeout | level + 1 | notify all next-level targets, arm timer |
| Unhealthy, matches current alert **and** level, unacked, on last level | Timeout | unchanged | none |
| anything else | Timeout | unchanged | none |
| any | Healthy event | Healthy | none |

### Why the timeout command carries `alertId` and `levelIndex`

Two of the required scenarios describe a timeout arriving *after* the situation resolved, and
any real timer service delivers at-least-once. Matching the timeout against the currently
notified level of the currently open alert makes every stale or duplicated timeout a no-op.
Without it, a redelivered timeout would silently skip an escalation level.

It also carries `message`, so escalation can re-notify without the pure core performing a
lookup. The Timer Adapter simply round-trips the payload it was handed.

## Ports

Adapters are out of scope by instruction; these are the interfaces they would implement.

**Driven** (`src/ports/driven.ts`)

| Port | Purpose |
|---|---|
| `EscalationPolicyProvider` | Read the policy for a service |
| `MailNotifier` | Send an email |
| `SmsNotifier` | Send an SMS |
| `TimerService` | Arm the acknowledgement timer |
| `PagerRepository` | Load and compare-and-swap the aggregate |

**Driving** (`src/ports/driving.ts`): `AlertReceiver`, `AcknowledgementReceiver`,
`AcknowledgementTimeoutReceiver`, `HealthyEventReceiver` — all four implemented by
`PagerService`.

Mail and SMS are separate ports because the architecture diagram shows two independent
adapters. A small dispatcher in the shell routes each `NotifyTarget` effect by target type.

## Concurrency

> *Is the Pager Service allowed to send 2 notifications to the same target when 2 alerts are
> received at the same time? The answer is no.*

Every command targets exactly one aggregate, so no multi-aggregate transaction is ever
needed. `PagerService` runs a bounded optimistic-concurrency loop:

1. Load the snapshot (a service never paged for is Healthy at version 0)
2. Load the escalation policy — **only** for `ReceiveAlert` and `ReceiveAcknowledgementTimeout`,
   the two commands that can notify
3. `decide(state, command, policy)`
4. If the state is unchanged and there are no effects, return without writing
5. `save(next, expectedVersion: snapshot.version)`
6. On `ConcurrencyConflictError`, go back to step 1
7. On success, dispatch the effects

Two simultaneous alerts: both read version 0, one writes and notifies, the other's write is
rejected. It re-reads, finds the service already Unhealthy, produces **zero** effects, and
returns. Exactly one notification per target.

Because dispatch happens strictly *after* the write, a lost race can never leave a duplicate
notification behind. This is verified in `tests/application/concurrency.spec.ts`, including a
burst of ten simultaneous alerts and two racing timeouts.

The retry count is capped (5 by default, injectable). Under sustained contention it fails
loudly with `ConcurrencyRetryExhaustedError` rather than spinning forever.

### Expected database guarantees

The domain does not persist anything, but a `PagerRepository` implementation must provide:

- **Atomic single-aggregate write.** One snapshot written in one atomic operation. Nothing in
  this design requires a transaction spanning two monitored services.
- **Linearizable compare-and-swap on `(serviceId, version)`.** The write must fail when the
  stored version differs. `expectedVersion: 0` means *insert only if absent*; any greater
  value means *update only if the stored version matches exactly*. A DynamoDB conditional
  update, or Postgres `UPDATE ... WHERE service_id = $1 AND version = $2` checking the
  affected row count, both satisfy this.
- **Read-your-writes consistency** for reads by `serviceId`, so the retry loop converges.
  (On DynamoDB: use a strongly consistent read.)

Nothing beyond that is required — no cross-key isolation, no serializable isolation level.

Effect dispatch is at-least-once, so notification adapters should carry an idempotency key of
`(alertId, levelIndex, target)`; `targetKey()` in `src/domain/values/target.ts` supplies the
target half.

## Test strategy

Three layers, 58 tests, no mocking library — the fakes are a few lines each and stay readable.

| Layer | Location | What it proves |
|---|---|---|
| Value objects | `tests/domain/values.spec.ts` | Invalid values cannot exist inside the domain |
| Core scenarios | `tests/domain/decide.scenarios.spec.ts` | The five required scenarios, transcribed one-for-one |
| Core edge cases | `tests/domain/decide.edge-cases.spec.ts` | Staleness, redelivery, the terminal level, purity |
| Shell | `tests/application/pager-service.spec.ts` | Effect routing, skipped lookups, no needless writes |
| Concurrency | `tests/application/concurrency.spec.ts` | One notification under racing alerts and timeouts |

The five scenarios from the statement are the specification, so they are transcribed as test
names verbatim and assert the *entire* decision — state and effects together — rather than
picking at individual fields.

## Assumptions and trade-offs

Where the statement is silent, a decision was made and pinned by a test:

- **Escalation stops at the last level.** A timeout on the final level leaves the service
  Unhealthy and notifies nobody. The statement's *"and so on..."* does not say what follows
  the last level; re-paging the last level forever seemed worse than stopping.
- **Any alert arriving while Unhealthy is absorbed**, regardless of its identifier. One
  incident per service at a time. This is the direct reading of scenario 4.
- **A stale acknowledgement cannot silence the current alert.** Acknowledgements are matched
  on `alertId`, so an ack for a closed incident is a no-op.
- **The domain never generates identifiers or reads a clock.** `alertId` comes from the
  Alerting Service; the 15-minute delay is handed to the Timer Service, which owns time. This
  is what keeps `decide` pure and the tests free of fake clocks.
- **A notifier failure surfaces after the state is already durable.** A retried alert will
  therefore be a no-op and will not re-notify. Recovery belongs to the adapter's own
  retry/DLQ, not to the domain. This is the deliberate cost of never double-notifying.

## Project layout

```
src/
  domain/                    # pure — imports nothing outside this folder
    values/
      ids.ts                 # branded ServiceId, AlertId, AlertMessage
      target.ts              # email / sms targets, idempotency key
      escalation-policy.ts   # levels and their targets
    state.ts                 # MonitoredServiceState, snapshot
    commands.ts              # the four inbound commands
    effects.ts               # NotifyTarget, SetAcknowledgementTimeout
    errors.ts                # domain errors
    decide.ts                # the decision function — the whole domain
  ports/
    driven.ts                # interfaces the domain needs
    driving.ts               # interfaces the adapters call
  application/
    pager-service.ts         # the shell: load, decide, CAS-save, dispatch
  index.ts
tests/
  fakes/                     # hand-written in-memory test doubles
  domain/                    # core tests
  application/               # shell and concurrency tests
docs/design.md               # the design decisions behind the model
```
