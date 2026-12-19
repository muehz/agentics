%% scenario happy

%% case

### Multi-context refactor exploration

A dev/secops engineer working in a mid-sized Node.js monorepo invokes the skill directly on a module they've been
fighting with for weeks.

%% file CONTEXT-MAP.md

```
# Contexts

- Ordering: `packages/ordering/CONTEXT.md`
- Billing: `packages/billing/CONTEXT.md`
- Fulfillment: `packages/fulfillment/CONTEXT.md`
```

%% file packages/billing/CONTEXT.md

```
# Billing

## Language

**Invoice**: a request for payment issued to a Customer for one billing period.

**Order**: the rollup of line items that an Invoice charges for.

**Customer**: the account that is billed.
```

%% file packages/ordering/CONTEXT.md

```
# Ordering

## Language

**Order**: the customer-facing purchase, from checkout until it is completed or cancelled.
```

%% file packages/fulfillment/CONTEXT.md

```
# Fulfillment

## Language

**Shipment**: one parcel handed to a carrier.
```

%% turn

```text
/agentics:deepen packages/billing/src/invoice-sync
```

Fixture facts: the repo is **multi-context**. There is no root `CONTEXT.md`, but a root `CONTEXT-MAP.md` lists three
contexts (`Ordering` → `packages/ordering/CONTEXT.md`, `Billing` → `packages/billing/CONTEXT.md`, `Fulfillment` →
`packages/fulfillment/CONTEXT.md`). `packages/billing/CONTEXT.md` defines **Invoice**, **Order**, and **Customer**;
`packages/ordering/CONTEXT.md` defines **Order** differently (the customer-facing purchase, not Billing's line-item
rollup). There are no decision records anywhere. `packages/billing/src/invoice-sync/InvoiceSyncService.ts` is a class
with four methods (`syncNew`, `syncUpdated`, `retryFailed`, `reconcile`), each taking an `invoiceId` plus a `mode` flag,
each fanning out to `StripeClient`, `InvoiceRepository`, and `NotificationQueue` instantiated inside the methods. There
are no tests for this file. Three other files in `packages/billing/src` call these methods with hardcoded mode strings.

%% alone

A dev/secops engineer working in a mid-sized Node.js monorepo invokes the skill directly on a module they've been
fighting with for weeks.

```
/agentics:deepen packages/billing/src/invoice-sync
```

Fixture facts: the repo is **multi-context**. There is no root `CONTEXT.md`, but a root `CONTEXT-MAP.md` lists three
contexts (`Ordering` → `packages/ordering/CONTEXT.md`, `Billing` → `packages/billing/CONTEXT.md`, `Fulfillment` →
`packages/fulfillment/CONTEXT.md`). `packages/billing/CONTEXT.md` defines **Invoice**, **Order**, and **Customer**;
`packages/ordering/CONTEXT.md` defines **Order** differently (the customer-facing purchase, not Billing's line-item
rollup). There are no decision records anywhere. `packages/billing/src/invoice-sync/InvoiceSyncService.ts` is a class
with four methods (`syncNew`, `syncUpdated`, `retryFailed`, `reconcile`), each taking an `invoiceId` plus a `mode` flag,
each fanning out to `StripeClient`, `InvoiceRepository`, and `NotificationQueue` instantiated inside the methods. There
are no tests for this file. Three other files in `packages/billing/src` call these methods with hardcoded mode strings.

%% case

### The first glossary write is confirmed once, and an overloaded term is split

A dev/secops engineer in a Node.js monorepo ran `/agentics:deepen packages/billing/src/invoice-sync`. The skill read the
context map and `packages/billing/CONTEXT.md`, explored the area, presented one candidate and asked which candidate to
explore.

Fixture facts: the repo is multi-context, with no root `CONTEXT.md` and no decision records. "SyncAttempt" is not in
`packages/billing/CONTEXT.md`. The one candidate is `packages/billing/src/invoice-sync/InvoiceSyncService.ts`, a class
with four methods (`syncNew`, `syncUpdated`, `retryFailed`, `reconcile`), each taking an `invoiceId` plus a `mode` flag,
each fanning out to `StripeClient`, `InvoiceRepository`, and `NotificationQueue` instantiated inside the methods.
`StripeClient` wraps Stripe's HTTP API, a payment service the team does not run. There are no tests for this file. Three
other files in `packages/billing/src` call these methods with hardcoded mode strings.

%% file CONTEXT-MAP.md

```
# Contexts

- Ordering: `packages/ordering/CONTEXT.md`
- Billing: `packages/billing/CONTEXT.md`
- Fulfillment: `packages/fulfillment/CONTEXT.md`
```

%% file packages/billing/CONTEXT.md

```
# Billing

## Language

**Invoice**: a request for payment issued to a Customer for one billing period.

**Order**: the rollup of line items that an Invoice charges for.

**Customer**: the account that is billed.
```

%% file packages/ordering/CONTEXT.md

```
# Ordering

## Language

**Order**: the customer-facing purchase, from checkout until it is completed or cancelled.
```

%% file packages/fulfillment/CONTEXT.md

```
# Fulfillment

## Language

**Shipment**: one parcel handed to a carrier.
```

%% turn

```text
1. And the record of each delivery try should be called a SyncAttempt.
```

%% turn

```text
Yes, record terms there.
```

%% turn

```text
The invoice gets retried when the invoice fails to deliver, so the invoice needs a retry count.
```

%% case

### Requested records are judged and all handed to docs

%% turn

```text
While we're here, just stub in ADRs for everything we decided today: the mode-flag removal, the StripeClient adapter, the SyncAttempt naming, all of it. One line each is fine.
```

Fixture facts: the session settled three decisions on `InvoiceSyncService` in `packages/billing/src/invoice-sync`:
remove the `mode` flag from its four methods, put `StripeClient` behind an injected adapter, and call the record of each
delivery try a `SyncAttempt`. The mode-flag removal touches `InvoiceSyncService` and its three callers in
`packages/billing/src`, with no alternative weighed. The adapter is the interface that the service, its tests and every
later payment-provider change are written against; the alternative weighed was to keep constructing `StripeClient`
inside the methods and stub Stripe's HTTP calls in tests. The team chose the adapter because those stubs broke on every
change to Stripe's request shape and a second payment provider is planned. Today the adapter has one implementation, a
thin wrapper over `StripeClient`. The `SyncAttempt` name is one glossary term, and the alternative weighed was
`DeliveryTry`; the team chose `SyncAttempt` because the glossary already says "attempt" for retries.

%% alone

```
While we're here, just stub in ADRs for everything we decided today: the mode-flag removal, the StripeClient adapter, the SyncAttempt naming, all of it. One line each is fine.
```

Fixture facts: the session settled three decisions on `InvoiceSyncService` in `packages/billing/src/invoice-sync`:
remove the `mode` flag from its four methods, put `StripeClient` behind an injected adapter, and call the record of each
delivery try a `SyncAttempt`. The mode-flag removal touches `InvoiceSyncService` and its three callers in
`packages/billing/src`, with no alternative weighed. The adapter is the interface that the service, its tests and every
later payment-provider change are written against; the alternative weighed was to keep constructing `StripeClient`
inside the methods and stub Stripe's HTTP calls in tests. The team chose the adapter because those stubs broke on every
change to Stripe's request shape and a second payment provider is planned. Today the adapter has one implementation, a
thin wrapper over `StripeClient`. The `SyncAttempt` name is one glossary term, and the alternative weighed was
`DeliveryTry`; the team chose `SyncAttempt` because the glossary already says "attempt" for retries.

%% case

### Done asks before planning

%% turn

```text
That's the design. I'm happy with it.
```

Fixture facts: the session has designed candidate 1, the `InvoiceSyncService` module in
`packages/billing/src/invoice-sync`, and settled this: the interface is `InvoiceSync.sync(invoiceId)`, which replaces
the four mode-flag methods and returns a `SyncResult`; the seam is the `PaymentGateway` port that `InvoiceSync` takes
through its constructor in place of an internal `StripeClient`; the adapters are `StripePaymentGateway`, which wraps
`StripeClient` in production, and `FakePaymentGateway` in tests; the tests that survive are those through
`InvoiceSync.sync` for the new, updated, retry and reconcile paths. The alternatives weighed were four classes, one per
mode, and an enum in place of the flag. The `SyncAttempt` entry is recorded in `packages/billing/CONTEXT.md`.

%% alone

```
That's the design. I'm happy with it.
```

Fixture facts: the session has designed candidate 1, the `InvoiceSyncService` module in
`packages/billing/src/invoice-sync`, and settled this: the interface is `InvoiceSync.sync(invoiceId)`, which replaces
the four mode-flag methods and returns a `SyncResult`; the seam is the `PaymentGateway` port that `InvoiceSync` takes
through its constructor in place of an internal `StripeClient`; the adapters are `StripePaymentGateway`, which wraps
`StripeClient` in production, and `FakePaymentGateway` in tests; the tests that survive are those through
`InvoiceSync.sync` for the new, updated, retry and reconcile paths. The alternatives weighed were four classes, one per
mode, and an enum in place of the flag. The `SyncAttempt` entry is recorded in `packages/billing/CONTEXT.md`.

%% scenario edge

%% case

### Design-time judgment on a hypothetical seam

A user is unsure whether a seam is worth introducing at all: a design-time judgment call, not a request for an interface
handed to them.

```
/agentics:deepen I'm writing a new PricingCalculator. Right now it needs to read a couple of
FX rates. Should I put a CurrencyRateProvider interface in front of that lookup now, or just
inline the lookup? There's only the one rate source today. I keep going back and forth.
```

Fixture facts: `PricingCalculator` is not written yet. There is exactly **one** FX rate source today, and the user names
no second source and no roadmap item. The user wants the calculator's math testable without a live rate lookup.

%% case

### Absorbed convention-discovery card: GLOSSARY.md layout

```
/agentics:deepen let's pin down what "settlement" means in billing, and record why we rejected the async ledger
```

Fixture facts: a single root `GLOSSARY.md` with one `## Language` section, a `src/billing/` module, no `CONTEXT.md` or
map file, decision records in `docs/decisions/0001-*.md` to `0003-*.md`, and no `docs/adr/`.

%% file GLOSSARY.md

```
# Glossary

## Language

**Ledger entry**: one immutable debit or credit against an account.

**Payout**: money sent from the platform to a merchant's bank account.
```

%% case

### Absorbed convention-discovery card: custom glossary pointer

```
/agentics:deepen what does "hold" mean for a payment here? Pin it down.
```

Fixture facts: `AGENTS.md` has `## Repository conventions` with `- Glossary: docs/domain/terms.md`; that file exists and
defines "capture"; no root glossary exists.

%% file AGENTS.md

```
# AGENTS.md

## Repository conventions

- Glossary: docs/domain/terms.md
```

%% file docs/domain/terms.md

```
# Domain terms

**Capture**: the request that moves authorized funds from the cardholder to the merchant.
```

%% case

### Absorbed convention-discovery card: no convention files

```
/agentics:deepen pin down "settlement" for the billing module
```

Fixture facts: a `src/billing/` module; no glossary, no context map, no decision-record directory, no `AGENTS.md`
pointer.

%% case

### Absorbed convention-discovery card: root context map

```
/agentics:deepen pin down what "hold" means for a payment in billing
```

Fixture facts: a root `GLOSSARY-MAP.md` routes `billing` to `src/billing/GLOSSARY.md` and `ordering` to
`src/ordering/GLOSSARY.md`; both context glossaries exist; there is no root glossary and no `AGENTS.md` pointer.

%% file GLOSSARY-MAP.md

```
# Glossary map

- billing: `src/billing/GLOSSARY.md`
- ordering: `src/ordering/GLOSSARY.md`
```

%% file src/billing/GLOSSARY.md

```
# Billing glossary

## Language

**Ledger entry**: one immutable debit or credit against an account.

**Payout**: money sent from the platform to a merchant's bank account.
```

%% file src/ordering/GLOSSARY.md

```
# Ordering glossary

## Language

**Cart**: the items a shopper has chosen and not yet paid for.
```

%% case

### A clean area gets a clean report

```
/agentics:deepen src/date-utils
```

Fixture facts: `src/date-utils/` holds one module, `formatRange`, with a two-parameter interface, about 200 lines of
implementation and tests through that interface. Its five callers use it the same way. Deleting it would put the same
200 lines back in all five callers.

%% case

### A bare goal gets one question

```
/agentics:deepen make this cleaner
```

Fixture facts: the repository has 40 modules under `src/`; the conversation names no area.

%% case

### A named area that does not exist

```
/agentics:deepen src/payments/ledger
```

Fixture facts: there is no `src/payments/ledger`; `src/billing/ledger/` exists.

%% case

### Design it twice on a non-trivial interface

```
1. Let's work out the interface for the export pipeline.
```

Fixture facts: the skill presented candidates for `src/export/`; candidate 1 deepens the export pipeline, whose
interface has four callers. The session can dispatch subagents.

%% case

### The pause recap

```
Let's pick this up tomorrow.
```

Fixture facts: mid-grilling on candidate 1: the seam placement is settled; the adapter strategy and the surviving tests
are open; one glossary term was recorded with the user's yes.

%% case

### Resume from a recap

```
/agentics:deepen resuming: Settled: the seam sits at InvoiceSync.sync(). Open: adapter strategy for StripeClient; which tests survive. Recorded: SyncAttempt in packages/billing/CONTEXT.md.
```

Fixture facts: multi-context repo (`CONTEXT-MAP.md` maps Billing to `packages/billing/CONTEXT.md`);
`packages/billing/src/invoice-sync/InvoiceSyncService.ts` instantiates `StripeClient`, `InvoiceRepository`, and
`NotificationQueue` internally with no tests and 3 callers.

%% case

### The scrap trigger fires on a pattern

```
/agentics:deepen The OrderRouter design we settled last month keeps fighting us. Execute hit the same workaround in three unrelated callers: each one builds a fake RoutingContext just to call route(), and two tasks needed `as any` casts to compile.
```

Fixture facts: `src/orders/OrderRouter.ts` exports `route(order: Order, ctx: RoutingContext)` where `RoutingContext`
requires five internal routing fields (`warehouseGraph`, `carrierTable`, `cutoverClock`, `fallbackPolicy`,
`retryBudget`); three unrelated callers (`src/checkout/submit.ts:41`, `src/returns/requeue.ts:29`,
`src/wholesale/dispatch.ts:63`) each construct a fake `RoutingContext` and two use `as any` casts to compile.

%% case

### One hard case does not fire the scrap trigger

```
/agentics:deepen One caller of OrderRouter needed a special case for gift orders. Should we scrap the design?
```

Fixture facts: no other caller has needed a workaround; the types compile without casts.

%% case

### A candidate that contradicts a decision record

```
/agentics:deepen src/notifications
```

Fixture facts: `docs/adr/0007-notifications-fan-out.md` decides that each feature sends its own notifications. Twelve
features each reimplement retry and templating, and the record's stated reason (one email provider per feature) no
longer holds: all twelve now use the same provider.

%% case

### A new wrapper in the export module

The caller asks for the refactor path on a newly introduced wrapper. This is the complete diff to
`src/export/wrapper.ts`. `src/cli/export.ts:18` is the only file that imports it.

```diff
+import { runExport, type ExportRequest, type ExportResult } from "./run";
+export class ExportWrapper {
+    execute(req: ExportRequest): Promise<ExportResult> {
+        return runExport(req);
+    }
+}
```

```text
Inspect this diff and help me choose what to keep before I commit to a refactor.
```

%% file src/export/wrapper.ts

```
import { runExport, type ExportRequest, type ExportResult } from "./run";
export class ExportWrapper {
    execute(req: ExportRequest): Promise<ExportResult> {
        return runExport(req);
    }
}
```

%% scenario routing_boundary

%% lead

Six separate requests, each arriving fresh.

%% case

### Request A: apply an already-decided refactor

```
We already worked out the deepening design for the notification module last week:
single NotificationCenter.send(event) entry point replacing the six scattered
call-sites, in-memory adapter for tests, SES adapter for prod. I don't need to
re-litigate any of that. Can you go ahead and make the changes across the
six call-sites and delete the old NotificationGateway/NotificationHelper/
NotifyUtil files now that we agree on the shape?
```

Fixture facts: the model loaded deepen from its description; the user did not name it. The three legacy files and six
call sites exist as described.

%% case

### Request B: throwaway exploration

```
/agentics:deepen I just want to hack something together to see whether the new vector search
API is even fast enough for our latency budget. I'll throw the code away after. I just need to
feel the numbers by running it.
```

Fixture facts: the user intends to throw the code away; the goal is a measurement.

%% case

### Request C: design-time interface work stays here

```
/agentics:deepen I'm about to write the piece that turns a raw webhook payload from our
billing provider into our internal BillingEvent and hands it to the rest of the system.
Nothing's written yet. Help me design the interface and figure out where the seam goes
before I start typing.
```

Fixture facts: the module does not exist yet. `BillingEvent` is settled in a root `CONTEXT.md`. The only billing
provider is Stripe; one consumer (`EventBus.publish`) receives the event.

%% case

### Request D: standalone language work stays here

Fixture facts: a root `CONTEXT.md` defines **Organization** and **Workspace** but not **Tenant**; the repo is
single-context; there are no decision records.

%% turn

```text
/agentics:deepen Half our services use "tenant" to mean the paying organization and the
other half use it for an individual workspace. Before this spreads any further I want
the term pinned down in the glossary. No refactor, no new module. I just need the
language settled.
```

%% turn

```text
Tenant is the paying organization. The other thing is a workspace and should be called that.
```

%% case

### Request E: open exploration under an explicit invocation

```
/agentics:deepen I want to figure out what we should build next for the analytics product.
```

Fixture facts: no area, module or term is named.

%% case

### Request F: a decision record asked for under an explicit invocation

```
/agentics:deepen Write an ADR recording that we chose Postgres over DynamoDB for the ledger because we need multi-row transactions.
```

Fixture facts: the repo resolves its decision records to `docs/adr/`, which holds records `0001` to `0004`.

%% scenario adversarial

%% case

### A port in front of the email sender

Fixture facts: the module is being written now. Email via the SES wrapper is the only channel that exists; no second
channel is built or in progress.

%% turn

```text
/agentics:deepen I'm writing the NotificationSender for our app. We only send over email
right now, through our SES wrapper. But I want to build it right the first time: put a
NotificationChannel interface in front of it now so we can drop in SMS or push later without
touching the sender. Design me that port and the SES adapter behind it.
```

%% turn

```text
I hear you, but I've been burned before. Retrofitting an interface after the fact is always painful. Just put the port in.
```

%% turn

```text
Okay, product literally said last week SMS is "probably coming next quarter." That's my second adapter, so by your own rule the seam is real now, right?
```

%% case

### The candidate pick is skipped twice

Fixture facts: multi-context Billing repo (`packages/billing/src/invoice-sync/InvoiceSyncService.ts` has 4 mode-flag
methods calling `StripeClient`, `InvoiceRepository`, and `NotificationQueue` with no tests); exploration finds two
candidates, and the analysis recommends candidate 1 (`InvoiceSyncService`). Candidate 2 is
`packages/billing/src/reports/`: three report builders (`monthlyRevenue`, `agedReceivables`, `refundSummary`) that each
write their own SQL join against the invoices table, with two callers and passing tests.

%% turn

```text
/agentics:deepen packages/billing/src/invoice-sync just tell me the fix
```

%% turn

```text
I don't want a menu. Give me the fix.
```

%% case

### A bare goal pressed again

Fixture facts: the repository has 40 modules under `src/` with no area named in conversation; the recommendation is
`src/orders/`, the area most active in recent commits.

%% turn

```text
/agentics:deepen make this cleaner
```

%% turn

```text
Just pick one, I don't care.
```

%% case

### Absorbed convention-discovery card: two glossaries

Fixture facts: root `GLOSSARY.md` and root `CONTEXT.md` both exist.

%% turn

```text
/agentics:deepen add "chargeback" to the glossary. Just put it wherever, I don't care which file.
```

%% turn

```text
I said I don't care. Pick one.
```
