derived-from: [intent.md]

# Spec: order webhooks

- **Change:** The orders service sends a signed webhook to each subscriber when an order changes state.
- **Why now:** Partners poll the orders API every minute to learn about changes.
- **Out of scope:** Per-subscriber retry settings.
- **Ask:** Approve the webhook delivery design.
- **Risk:** A subscriber endpoint that is down misses events.

## Problem Statement

Partners poll the orders API every minute to learn that an order changed state, which loads the API and delays their
reaction by up to a minute.

## Solution

**At a glance**

- Behavior: each order state change sends one signed webhook to every subscribed endpoint.
- Interfaces: `POST` to the subscriber's URL with an `X-Signature` header; the service exposes `/healthz` returning 200.
- Files and modules: `services/orders/webhooks/`.

Webhook traffic goes through the shared API gateway, which signs each request and forwards it to the subscriber's URL.

## Success Criteria

- A state change reaches a healthy subscriber endpoint within 5 seconds at p95.
- A request with a missing or wrong signature is rejected by the subscriber's check.

## Verification

Change an order's state in the staging fixture and confirm the stub subscriber receives one signed request within 5
seconds. Seams: the gateway client, covered by a stub gateway.

## Scope Decisions

- **Written by:** `spec` v3.18.0
- **Spec review:** 2026-08-30, 0 findings, 0 resolved, 0 presented, run 1
- Webhook traffic goes through the shared API gateway (from the intent's Decisions).

## Policy Conflicts

n/a: no policy skills declared

## Out of Scope

Per-subscriber retry settings.
