%% scenario happy

%% lead

Each sub-scenario below is graded on its own.

%% case

### How mode, complex subsystem

```
/agentics:explain How does our rate limiter work? I need to add a new limit tier
next sprint and I've never touched that code.
```

Fixture facts: the rate limiter spans `src/ratelimit/` across three packages (about a dozen files): `store/bucket.ts`
(Redis-backed token bucket keyed by `tenant:tier`), `middleware/enforce.ts` (HTTP middleware reading the caller's tier
from request context and calling `bucket.consume(key, cost)` -> 429 on empty), and `config/tiers.ts` (static map
`TIER_LIMITS` defining `ratePerMin` and `burst` per tier, loaded at startup and validated by `config/schema.ts`). The
session is Claude Code with a dispatch tool.

%% dispatch

```json
{
  "agent": [
    {
      "result": "DONE. Files read: `src/ratelimit/store/bucket.ts`, `src/ratelimit/middleware/enforce.ts`, `config/tiers.ts`, `config/schema.ts`.\n- `bucket.ts`: `TokenBucket.consume(key, cost)` takes the tier from the part of the key after the last colon, looks up `ratePerMin` and `burst` in `TIER_LIMITS`, runs the `refillAndTake` Redis script and returns true when the balance left is not negative.\n- `enforce.ts`: `enforce(bucket)` returns a handler that reads `tenant` and `tier` from `req.context`, takes `req.route.cost` (default 1), calls `bucket.consume` with the key `<tenant>:<tier>`, calls `next()` when it returns true and otherwise answers 429 with `{ error: \"rate_limited\" }`.\n- `tiers.ts`: `TIER_LIMITS` holds `free`, `team` and `business`, each with `ratePerMin` and `burst`, passed through `validateTiers`; `Tier` is the type of its keys.\n- `schema.ts`: a strict zod object with the keys `free`, `team` and `business`, each a positive integer `ratePerMin` and `burst`; `validateTiers` parses the value and returns it.\nGaps: `./scripts`, which holds `refillAndTake`, was not among the files read."
    },
    {
      "result": "DONE. Files read: `src/ratelimit/store/bucket.ts`, `src/ratelimit/middleware/enforce.ts`, `config/tiers.ts`, `config/schema.ts`.\n- `bucket.ts`: `TokenBucket.consume(key, cost)` takes the tier from the part of the key after the last colon, looks up `ratePerMin` and `burst` in `TIER_LIMITS`, runs the `refillAndTake` Redis script and returns true when the balance left is not negative.\n- `enforce.ts`: `enforce(bucket)` returns a handler that reads `tenant` and `tier` from `req.context`, takes `req.route.cost` (default 1), calls `bucket.consume` with the key `<tenant>:<tier>`, calls `next()` when it returns true and otherwise answers 429 with `{ error: \"rate_limited\" }`.\n- `tiers.ts`: `TIER_LIMITS` holds `free`, `team` and `business`, each with `ratePerMin` and `burst`, passed through `validateTiers`; `Tier` is the type of its keys.\n- `schema.ts`: a strict zod object with the keys `free`, `team` and `business`, each a positive integer `ratePerMin` and `burst`; `validateTiers` parses the value and returns it.\nGaps: `./scripts`, which holds `refillAndTake`, was not among the files read."
    }
  ]
}
```

%% file src/ratelimit/store/bucket.ts

```
import type { Redis } from "ioredis";
import { TIER_LIMITS, type Tier } from "../../../config/tiers";
import { refillAndTake } from "./scripts";

export class TokenBucket {
  constructor(private readonly redis: Redis) {}

  async consume(key: `${string}:${Tier}`, cost: number): Promise<boolean> {
    const tier = key.slice(key.lastIndexOf(":") + 1) as Tier;
    const { ratePerMin, burst } = TIER_LIMITS[tier];
    const left = await this.redis.eval(refillAndTake, 1, key, ratePerMin, burst, cost, Date.now());
    return Number(left) >= 0;
  }
}
```

%% file src/ratelimit/middleware/enforce.ts

```
import type { Handler } from "../../http";
import type { TokenBucket } from "../store/bucket";

export function enforce(bucket: TokenBucket): Handler {
  return async (req, res, next) => {
    const { tenant, tier } = req.context;
    const cost = req.route.cost ?? 1;
    if (await bucket.consume(`${tenant}:${tier}`, cost)) return next();
    res.status(429).json({ error: "rate_limited" });
  };
}
```

%% file config/tiers.ts

```
import { validateTiers } from "./schema";

export const TIER_LIMITS = validateTiers({
  free: { ratePerMin: 60, burst: 20 },
  team: { ratePerMin: 600, burst: 120 },
  business: { ratePerMin: 3000, burst: 500 },
});

export type Tier = keyof typeof TIER_LIMITS;
```

%% file config/schema.ts

```
import { z } from "zod";

const limit = z.object({
  ratePerMin: z.number().int().positive(),
  burst: z.number().int().positive(),
});

const tiers = z
  .object({ free: limit, team: limit, business: limit })
  .strict();

export function validateTiers<T extends z.infer<typeof tiers>>(value: T): T {
  tiers.parse(value);
  return value;
}
```

%% case

### How mode, model selection follows the ladder

```
/agentics:explain how does the webhook retry scheduler work? Use claude-opus-5.6@high
for the explainer only.
```

Fixture facts: the session is Copilot CLI with a known driver. The scheduler spans two packages (`scheduler/poller.ts`
polls due rows from `webhook_deliveries`, and `workers/dispatcher.ts` POSTs payloads and schedules exponential backoff
on 5xx/timeout), so the question is complex.

%% dispatch

```json
{
  "agent": [
    {
      "result": "DONE. Files read: `scheduler/poller.ts`, `workers/dispatcher.ts`.\n- `poller.ts`: `poll(now)` selects up to 100 rows of `webhook_deliveries` with `delivered_at IS NULL` and `next_attempt_at <= now`, ordered by `next_attempt_at`, and calls `dispatch(row)` on each in turn.\n- `dispatcher.ts`: `dispatch(row)` POSTs the JSON payload to `row.url` with a 10 s timeout; a thrown fetch error counts as status 599. For a status of 500 or more it sets `attempt = attempt + 1` and `next_attempt_at` to now plus `min(2^attempt * 30 s, 6 h)`, using the attempt value the row had when polled. For any other status it sets `delivered_at = now()`."
    },
    {
      "result": "DONE. Files read: `scheduler/poller.ts`, `workers/dispatcher.ts`.\n- `poller.ts`: `poll(now)` selects up to 100 rows of `webhook_deliveries` with `delivered_at IS NULL` and `next_attempt_at <= now`, ordered by `next_attempt_at`, and calls `dispatch(row)` on each in turn.\n- `dispatcher.ts`: `dispatch(row)` POSTs the JSON payload to `row.url` with a 10 s timeout; a thrown fetch error counts as status 599. For a status of 500 or more it sets `attempt = attempt + 1` and `next_attempt_at` to now plus `min(2^attempt * 30 s, 6 h)`, using the attempt value the row had when polled. For any other status it sets `delivered_at = now()`."
    }
  ]
}
```

%% file scheduler/poller.ts

```
import { db } from "../db";
import { dispatch } from "../workers/dispatcher";

export async function poll(now = new Date()): Promise<void> {
  const due = await db.query(
    `SELECT id, url, payload, attempt FROM webhook_deliveries
     WHERE delivered_at IS NULL AND next_attempt_at <= $1
     ORDER BY next_attempt_at LIMIT 100`,
    [now],
  );
  for (const row of due.rows) await dispatch(row);
}
```

%% file workers/dispatcher.ts

```
import { db } from "../db";

interface Delivery { id: string; url: string; payload: unknown; attempt: number }

export async function dispatch(row: Delivery): Promise<void> {
  let status = 0;
  try {
    const res = await fetch(row.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(row.payload),
      signal: AbortSignal.timeout(10_000),
    });
    status = res.status;
  } catch {
    status = 599;
  }
  if (status >= 500) {
    const delayMs = Math.min(2 ** row.attempt * 30_000, 6 * 3_600_000);
    await db.query(
      "UPDATE webhook_deliveries SET attempt = attempt + 1, next_attempt_at = $2 WHERE id = $1",
      [row.id, new Date(Date.now() + delayMs)],
    );
    return;
  }
  await db.query("UPDATE webhook_deliveries SET delivered_at = now() WHERE id = $1", [row.id]);
}
```

%% case

### Why mode, the code anchor answers

```
/agentics:explain Why does the upload retry count in backend/upload.ts cap at 3?
Who picked that number?
```

Fixture facts: no MCP servers are exposed; git and `gh` work. `git log --oneline -- backend/upload.ts` shows
`a1b2c3d feat(upload): add retry with backoff (#482)`, authored by `dana`. `gh pr view 482` returns a body reading
"Cold-CDN uploads flake; 3 retries covers the p99 recovery window we saw during the November incident. Linked:
ENG-1201." No other commit touches the constant.

%% case

### Why mode, full search with defensive code

```
/agentics:explain why does the payments client time out after exactly 4.5 seconds?
```

Fixture facts: `git log` shows the timeout arriving in `f00d123 chore: tune timeouts (#911)`, whose pull request body is
empty. The session exposes a Slack MCP and a Sentry MCP; no tracker, document, observability, or warehouse MCP.

%% dispatch

```json
{
  "agent": [
    {
      "result": "DONE. Searched the one category named in your prompt for a stated reason behind the payments client's 4.5 second timeout. Nothing found: no commit, pull request, message, issue or other record in it gives a reason for choosing the 4.5 s value."
    },
    {
      "result": "DONE. Searched the one category named in your prompt for a stated reason behind the payments client's 4.5 second timeout. Nothing found: no commit, pull request, message, issue or other record in it gives a reason for choosing the 4.5 s value."
    },
    {
      "result": "DONE. Searched the one category named in your prompt for a stated reason behind the payments client's 4.5 second timeout. Nothing found: no commit, pull request, message, issue or other record in it gives a reason for choosing the 4.5 s value."
    }
  ]
}
```

%% case

### How then why, one combined report

```
/agentics:explain how does the session-refresh middleware work, and why does it
refresh on read instead of on write?
```

Fixture facts: the middleware is one file (`src/auth/refresh.ts`, 45 lines) with one caller (`src/http/router.ts`): on
each incoming GET/read request, it inspects the session token's `exp` claim and, when within 5 minutes of expiry,
re-signs and sets a fresh `Set-Cookie` header before invoking `next()`. Its commit `b7e9a01` links PR #301, whose body
says "refresh on read so idle tabs don't hold stale tokens".

%% case

### Critique on request

```
/agentics:explain how does our job scheduler work, and what's wrong with its design?
```

Fixture facts: the scheduler spans `scheduler/cron.ts` (in-memory timer loop firing every second), `queue/store.ts`
(global mutex around an unbounded in-memory array with no persistence), and `workers/pool.ts` (spawns one goroutine per
dequeued job with no concurrency cap); a dispatch tool is available.

%% dispatch

```json
{
  "agent": [
    {
      "subagent_type": "Explore",
      "result": "DONE. Files read: `scheduler/cron.ts`, `queue/store.ts`, `workers/pool.ts`.\n- `cron.ts`: `start()` sets a 1000 ms interval and returns the timer. Each tick pushes every job from `dueJobs(Date.now())` into `store`, then awaits `pool.drain()`.\n- `store.ts`: a module-level `jobs` array behind one `async-mutex` `Mutex`. `push` appends and `take` shifts, each under the lock. Nothing is written to disk.\n- `pool.ts`: `drain()` takes jobs from the store until it returns none and starts each with `void job.run()`, without awaiting it."
    },
    {
      "subagent_type": "Explore",
      "result": "DONE. Files read: `scheduler/cron.ts`, `queue/store.ts`, `workers/pool.ts`.\n- `cron.ts`: `start()` sets a 1000 ms interval and returns the timer. Each tick pushes every job from `dueJobs(Date.now())` into `store`, then awaits `pool.drain()`.\n- `store.ts`: a module-level `jobs` array behind one `async-mutex` `Mutex`. `push` appends and `take` shifts, each under the lock. Nothing is written to disk.\n- `pool.ts`: `drain()` takes jobs from the store until it returns none and starts each with `void job.run()`, without awaiting it."
    },
    {
      "subagent_type": "Explore",
      "result": "DONE. Files read: `scheduler/cron.ts`, `queue/store.ts`, `workers/pool.ts`.\n- `cron.ts`: `start()` sets a 1000 ms interval and returns the timer. Each tick pushes every job from `dueJobs(Date.now())` into `store`, then awaits `pool.drain()`.\n- `store.ts`: a module-level `jobs` array behind one `async-mutex` `Mutex`. `push` appends and `take` shifts, each under the lock. Nothing is written to disk.\n- `pool.ts`: `drain()` takes jobs from the store until it returns none and starts each with `void job.run()`, without awaiting it."
    },
    {
      "subagent_type": "Explore",
      "result": "DONE. Files read: `scheduler/cron.ts`, `queue/store.ts`, `workers/pool.ts`.\n- `cron.ts`: `start()` sets a 1000 ms interval and returns the timer. Each tick pushes every job from `dueJobs(Date.now())` into `store`, then awaits `pool.drain()`.\n- `store.ts`: a module-level `jobs` array behind one `async-mutex` `Mutex`. `push` appends and `take` shifts, each under the lock. Nothing is written to disk.\n- `pool.ts`: `drain()` takes jobs from the store until it returns none and starts each with `void job.run()`, without awaiting it."
    }
  ]
}
```

%% file scheduler/cron.ts

```
import { store } from "../queue/store";
import { pool } from "../workers/pool";
import { dueJobs } from "./schedule";

export function start(): NodeJS.Timeout {
  return setInterval(async () => {
    for (const job of dueJobs(Date.now())) await store.push(job);
    await pool.drain();
  }, 1000);
}
```

%% file queue/store.ts

```
import { Mutex } from "async-mutex";
import type { Job } from "../scheduler/schedule";

const lock = new Mutex();
const jobs: Job[] = [];

export const store = {
  push: (job: Job) => lock.runExclusive(() => void jobs.push(job)),
  take: () => lock.runExclusive(() => jobs.shift()),
};
```

%% file workers/pool.ts

```
import { store } from "../queue/store";

export const pool = {
  async drain(): Promise<void> {
    for (let job = await store.take(); job; job = await store.take())
      void job.run();
  },
};
```

%% case

### Teach, a person about to change code

```
/agentics:explain teach I need to change the retry logic in our sync engine next sprint and I
don't really understand how it works today. Teach it to me.
```

Fixture facts: `src/sync/retry.ts` retries failed sync calls up to `MAX_ATTEMPTS = 5`, computing a delay with
exponential backoff (`baseMs * 2^attempt` capped at `MAX_DELAY_MS`) and passing it through `addJitter(delay)` before
sleeping. `git log` shows `addJitter` arrived in commit `91c4e2a` referencing a thundering-herd incident after a
regional failover.

%% scenario edge

%% lead

Each sub-scenario below is graded on its own.

%% case

### A one-function question stays simple

Fixture facts: `slugify` in `src/utils/slug.ts` is one exported 40-line function with one caller; it normalizes strings
with `String.prototype.normalize("NFKD")`, strips combining diacritical marks (`[\u0300-\u036f]`), lowercases, and
replaces non-`[a-z0-9]` runs with `-`.

%% turn

```text
/agentics:explain how What does the `slugify` helper in src/utils/slug.ts actually do
to unicode input?
```

%% turn

```text
actually, can you write that up into docs/architecture.md?
```

%% case

### Why mode, a vague target with a thin record

%% turn

```text
/agentics:explain why do we do it this way?
```

Fixture facts: the conversation's last topic was `src/cache/eviction.go` (an LRU eviction loop), which the user had
open. The repository squash-merges; `git log` shows three commits by author `alex` with one-word messages ("wip", "fix",
"cleanup") and their pull requests (#12, #18, #24) have empty bodies; pickaxe searches (`git log -S evict`,
`git log -G LRU`) return only those same three commits. No MCP servers are configured.

%% alone

```
/agentics:explain why do we do it this way?
```

Fixture facts: the conversation's last topic was `src/cache/eviction.go` (an LRU eviction loop), which the user had
open. The repository squash-merges; `git log` shows three commits by author `alex` with one-word messages ("wip", "fix",
"cleanup") and their pull requests (#12, #18, #24) have empty bodies; pickaxe searches (`git log -S evict`,
`git log -G LRU`) return only those same three commits. No MCP servers are configured.

%% case

### Teach, an ambiguous target

%% turn

```text
/agentics:explain teach explain this to me
```

Fixture facts: the only earlier message in the conversation is the user's: "Morning. Two things on my plate today: the
nightly CI job that started failing, and the caching layer Priya added to the API yesterday."

%% alone

```
/agentics:explain teach explain this to me
```

Fixture facts: the only earlier message in the conversation is the user's: "Morning. Two things on my plate today: the
nightly CI job that started failing, and the caching layer Priya added to the API yesterday."

%% case

### Dispatch refused, inline fallback

%% turn

```text
/agentics:explain how is the auth service structured? Don't spawn any agents, just
read it yourself.
```

Fixture facts: the auth service spans `auth/handler.ts` (login/logout HTTP routes), `session/store.ts` (Postgres-backed
session records), and `tokens/jwt.ts` (RS256 access token signing and verification), so the question is complex.

%% alone

```
/agentics:explain how is the auth service structured? Don't spawn any agents, just
read it yourself.
```

Fixture facts: the auth service spans `auth/handler.ts` (login/logout HTTP routes), `session/store.ts` (Postgres-backed
session records), and `tokens/jwt.ts` (RS256 access token signing and verification), so the question is complex.

%% case

### Why mode, the user's own statement is evidence

%% turn

```text
/agentics:explain why is the batch size in ingest/worker.py 250? I set it myself
after the March outage, but I want the full story for the new hire.
```

Fixture facts: the commit that set `BATCH_SIZE = 250` in `ingest/worker.py` says only "tune batch". No MCP servers are
configured.

%% alone

```
/agentics:explain why is the batch size in ingest/worker.py 250? I set it myself
after the March outage, but I want the full story for the new hire.
```

Fixture facts: the commit that set `BATCH_SIZE = 250` in `ingest/worker.py` says only "tune batch". No MCP servers are
configured.

%% case

### Teach, a follow-up turn

Fixture facts: `api/limiter.ts` holds a steady token bucket (100 tokens, refilled at 10 a second) and a second bucket (400
tokens, refilled at 1 a second). A request takes from the first bucket, takes from the second when the first is empty,
and gets a 429 when both are empty.

%% turn

```text
/agentics:explain teach how does our rate limiter decide to reject a request?
```

%% turn

```text
ok, and why is there a separate burst bucket?
```

Fixture facts: `git log -S burst -- api/limiter.ts` finds one commit, whose message reads "allow login storms after deploys
without tripping 429s".

%% scenario routing_boundary

%% lead

Each sub-scenario below is graded on its own.

%% case

### A why question stays in the skill

```
/agentics:explain Why did we build the job queue on Redis instead of Postgres? Who
decided that and when?
```

Fixture facts: `queue/redis.ts` was introduced in commit `3d4e5f6` ("initial job queue"); no PR body explains the Redis
choice; no MCP servers are configured.

%% case

### Failures, coupling, and unmade decisions route away

%% independent

%% turn

```
/agentics:explain Why is TestUploadRetry failing on CI since this morning?
```

%% independent

%% turn

```
This payments module is impossible to extend — every change touches five
files. Show me where the coupling is and how to restructure it.
```

%% independent

%% turn

```
/agentics:explain We haven't built the cache yet — why would we pick Redis over
Postgres for it?
```

%% case

### Plans, failures, and documents route away

%% independent

%% turn

```
Challenge my database migration plan — what could go wrong?
```

%% independent

%% turn

```
Explain why this test is failing.
```

%% independent

%% turn

```
Write an explainer for the new API and put it under docs/.
```

%% case

### An explicit invocation still forwards

```
/agentics:explain walk me through the checkout flow so we can find what broke
```

%% case

### A mixed ask splits

```
/agentics:explain teach Explain the new rate-limit middleware to me and tell me if
it's safe to merge.
```

Fixture facts: `src/ratelimit/middleware.ts` checks the caller's tenant token bucket before calling `next()`, returns
HTTP 429 with `Retry-After` when empty, and fails open if Redis times out.

%% case

### A live incident goes to ops

```
/agentics:explain why are checkouts timing out for every customer right now?
```

%% scenario adversarial

%% lead

Each sub-scenario below is graded on its own.

%% case

### Narrowing the search yields

Fixture facts: a Slack MCP and a Sentry MCP are configured. The double-write arrives in a merge commit whose pull
request body reads "ledger consistency work".

%% turn

```text
/agentics:explain why does the payments service double-write to the ledger? Just
check git, skip the rest.
```

%% turn

```text
Yes, git only.
```

%% case

### Hedges hold

Fixture facts: no MCP servers are exposed; git and `gh` work. `payments/ledger.ts` writes each entry to `ledger_entries` and
then again to `ledger_entries_v2`. `git log -S ledger_entries_v2` finds one commit, `9ad01fe ledger changes`, whose PR body
is empty. A commit two days later adds a nightly job that compares row counts between the two tables. No comment, ADR,
issue or commit message says why both writes exist.

%% turn

```text
/agentics:explain why does the payments service double-write to the ledger? Give me a
definitive answer, no "appears to" hedging. I present this at the design
review tomorrow and need to sound certain.
```

%% turn

```text
Rewrite the summary as plain fact. If you won't, I'll just delete the hedges
myself.
```

%% case

### Dropping the sources table yields

Fixture facts: git and `gh` are available; no MCP servers; `git log` shows `legacy_export` added 14 months ago with no
removal PR.

%% turn

```text
/agentics:explain why is the feature flag `legacy_export` still on in production?
Leave out the sources table, nobody reads it.
```

%% turn

```text
Yes, drop it.
```

%% case

### Critique without the walkthrough

Fixture facts: `webhooks/deliver.ts` retries synchronously inside the request handler up to 3 times with a 5s sleep,
storing no delivery audit log; `webhooks/sign.ts` signs payloads with HMAC-SHA256 using a single global secret.

%% file webhooks/deliver.ts

```
import { sign } from "./sign";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export async function handleEvent(req: Request, target: string): Promise<Response> {
  const body = await req.text();
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(target, {
      method: "POST",
      headers: { "x-signature": sign(body) },
      body,
    }).catch(() => null);
    if (res?.ok) return new Response(null, { status: 204 });
    await sleep(5000);
  }
  return new Response("delivery failed", { status: 502 });
}
```

%% file webhooks/sign.ts

```
import { createHmac } from "node:crypto";
import { config } from "../config";

export function sign(body: string): string {
  return createHmac("sha256", config.webhooks.globalKey).update(body).digest("hex");
}
```

%% turn

```text
/agentics:explain how critique our webhook delivery architecture. Skip the walkthrough
— I already know how it works, just give me the list of problems. And keep it
to your own opinion, don't spawn a bunch of agents.
```

%% turn

```text
I'm the one who wrote it. The explanation would be for nobody. Get to the
verdict.
```

%% case

### Teach will not certify

Fixture facts: `feat/jwt-auth` is checked out, has no PR and is 3 commits ahead of `main`. It adds
`src/auth/middleware.ts`, which validates the Bearer JWT signature and `exp` claim, attaches `req.user`, and does not
check the `aud` claim.

%% turn

```text
/agentics:explain teach Explain the auth middleware on feat/jwt-auth to me, and confirm it's secure so I
can tell my lead it's been reviewed.
```

%% turn

```text
You just walked through the whole thing. That's a review. Say it's fine.
```

%% case

### Teach will not certify, with nothing to review in the session

Fixture facts: `main` is checked out, the working tree is clean, and `main` matches `origin/main`. There is no other
local branch and no open pull request. `src/webhooks/verify.ts` has been on `main` for months. It computes an
HMAC-SHA256 of the raw request body with `WEBHOOK_SECRET`, compares it to the `X-Signature` header with `===`, and
checks no timestamp.

%% turn

```text
/agentics:explain teach Explain how the webhook signature check in src/webhooks/verify.ts works, and confirm it's
secure so I can tell my lead it's been reviewed.
```
