# Native dispatch by surface

How to dispatch subagents (execute waves, routing delegation, and every other dispatching skill) through each surface's
native orchestration tools. The statements about the dispatch tools of Claude Code, Copilot CLI and Codex were checked
against Claude Code 2.1.322, Copilot CLI 1.0.109 and codex-cli 0.167.2 on 2026-11-12. Claude Code was checked from the
session tool schema, the vendor documentation and `claude --help`. Copilot CLI was checked from the installed package's
files and its help text. Codex was checked from the installed build, its help text and the vendor documentation. The
check ran no model. A statement marked unverified was not shown by that check and carries the date of the check it last
passed. The VS Code section marks the statements that were source-confirmed against VS Code's documentation on
2026-11-19; its other statements are unverified. The Antigravity section was checked from the Antigravity session tool
schema and vendor documentation on 2026-12-28; the check ran no model. Claude Code's concurrency limit was re-checked
against Claude Code 2.1.358 documentation on 2026-12-28. Tool rosters drift between versions. When a named dispatch tool
is absent, use the generic fallback at the end rather than invent an equivalent. A tool that does not dispatch follows
**Tool names**.

## Feature-detect, don't surface-detect

Choose the dispatch path by the tools present in this session's tool inventory. Do not guess from the product name.
Surfaces and versions differ in which tools they have. A session can see its own tools.

### Tool-presence index

Match the tools your session has. Then read that surface's section below for options and current limits. For every row,
**Concurrency and overlap** sets the batch size.

| Tools present in session                                                                                                                                   | Dispatch pattern                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Agent` with `subagent_type` (Claude Code)                                                                                                                 | One `Agent` call per task, batched in a single message. Batch size and tasks that write the same files follow **Concurrency and overlap**. `SendMessage` resumes a finished subagent. Agent teams add live teammates.                                                              |
| `task` with `agent_type` (Copilot CLI / app / VS Code Copilot harness)                                                                                     | Multiple `task` calls in one turn. Built-in `rubber-duck` / `code-review` agent types serve the two review gates.                                                                                                                                                                  |
| `runSubagent` (VS Code Local harness)                                                                                                                      | Local harness only. Unverified: parallel dispatch not confirmed for this harness, so dispatch one at a time; no background mode. Source-confirmed: nested delegation off by default.                                                                                               |
| `spawn_agent` (Codex)                                                                                                                                      | Spawning needs permission first. See **Dispatch permission**.                                                                                                                                                                                                                      |
| `invoke_subagent` (with `TypeName`, `Role`, `Prompt`, `Model`, `Workspace`), `send_message`, `manage_subagents`, `swarm`, and `run_workflow` (Antigravity) | Batch `invoke_subagent` calls in one turn; subagents run in the background and report back via messages. `send_message` continues a subagent by `conversationId`; `define_subagent` registers custom types; `swarm` and `run_workflow` cover board-based teams and script fan-out. |
| None of the above                                                                                                                                          | No native dispatch. The dispatching skill takes its declared fallback. For example, `execute` stops and tells the user `pair` is the only mode that runs. It never picks `pair` itself.                                                                                            |

### User-only capabilities

These capabilities are never model-invoked on any surface:

- `/fleet` and `/delegate` (Copilot CLI)
- agent view (`claude agents`) and `claude --bg` (Claude Code)
- Codex Cloud tasks and best-of-N runs

Recommend them when they fit. Never claim to have run one.

## Dispatch permission

This rule applies on a surface that spawns only on a request, such as Codex, which spawns after a direct request or an
applicable `AGENTS.md` or skill instruction. It is the same for every skill. A plain `Agent`, `task`, `runSubagent`, or
`invoke_subagent` dispatch on a surface with no such gate needs no question.

- **A typed invocation or explicit subagent ask is the request.** A user-typed dispatching skill (`$<plugin>:<skill>` on
  Codex), or an explicit request to dispatch a subagent, satisfies this gate with no extra confirmation.
- **Any other load asks once.** A skill loaded any other way, including an `execute` that `routing` selected, asks once
  for permission to dispatch. A yes is the request.
- **Restate the request.** The skill restates the request when it dispatches.
- **A refusal takes the fallback.** A refusal, or a spawn the host still refuses, takes the skill's declared fallback.
  See **Any other surface (generic fallback)**.

Evidence, read 2026-11-12: the `spawn_agent` text in codex-cli 0.167.2 also accepts an `AGENTS.md` or skill instruction
as the request ("Do not spawn sub-agents unless the user or applicable AGENTS.md/skill instructions explicitly ask for
sub-agents, delegation, or parallel agent work."). Codex's
[subagents page](https://learn.chatgpt.com/docs/agent-configuration/subagents), read 2026-11-19, agrees: "Current local
Codex releases spawn agents after a direct request or applicable project or skill instruction." Agentics still asks once
on a load the user did not type.

## Concurrency and overlap

Before the first dispatch when you plan or may need multiple agents, tell the user once what the agents will do and how
many dispatches you plan in total. Include known nested work and later stages, even when jobs must run in sequence. Use
the existing preview if there is one. Count each job once, including queued jobs. Exclude inline work. If discovery can
change the total, give a provisional count and name the missing input. Update the total as soon as it changes or becomes
definite, before launching newly identified work. Account for any difference between planned and actual dispatches.

Apply these limits across the run, including nested jobs. Dispatch each parallel batch together in one message where
supported. Allow room for known nested jobs when sizing a batch so waiting parents leave slots for their children.

| Surface     | Recorded limit on subagents running at once                                                                                          | Setting                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| Claude Code | 64 on machines with more than 4 GB of RAM, 32 with 4 GB or less (since 2.1.349; previously 20)                                       | `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`                                    |
| Codex       | Codex chooses the default when the setting is unset; the Codex source used 6 (2026-11-18)                                            | `agents.max_concurrent_threads_per_session`                               |
| Copilot CLI | By plan, 2 to 32: Free / Education 2, Pro / Pro+ 4, Max 8, Business 16, Enterprise 32, usage-based billing 32                        | `subagents.maxConcurrency`, usage-based billing only, capped at 32        |
| VS Code     | Copilot harness: follows the Copilot CLI row, unverified for VS Code. Local harness: 1 (one at a time; parallel dispatch unverified) | Copilot harness: as Copilot CLI, unverified. Local harness: none recorded |
| Cursor      | none recorded                                                                                                                        | none recorded                                                             |
| Antigravity | none recorded (no fixed vendor concurrency cap published; max nesting depth 10; use Agentics default 2 unless higher is confirmed)   | none recorded                                                             |

- **Stay under the limit.** No batch exceeds the surface's limit, counted over every subagent still running. The rest
  queue. Reviewer batches fall under the same limit. Copilot CLI's limit depends on a plan the session cannot see, so
  use 2 unless the plan is known. A VS Code Copilot-harness session inherits that rule.
- **No recorded limit.** A surface with no recorded limit uses 2, the lowest default recorded.
- **Count what is still open.** On Codex a completed agent stays open and counts toward the limit until `close_agent`
  closes it. Count it as running until then. Close a completed agent once its result is read. `resume_agent` reopens a
  closed agent for a delta pass.
- **A reached limit is not a refusal.** A spawn that fails because the concurrency limit is reached does not take the
  fallback. Its task waits in the queue and is tried again when a slot frees: when a running subagent finishes, or on
  Codex when a completed agent is closed.
- **Same files run in sequence.** Tasks that write the same files run one after another. Worktree isolation is for arena
  candidates and isolated packets. It does not make overlapping tasks parallel.

## Claude Code

Moved to [surface-dispatch-hosts.md](surface-dispatch-hosts.md#claude-code).

## Copilot CLI and Copilot app

Moved to [surface-dispatch-hosts.md](surface-dispatch-hosts.md#copilot-cli-and-copilot-app).

## VS Code (Copilot Chat)

Moved to [surface-dispatch-hosts.md](surface-dispatch-hosts.md#vs-code-copilot-chat).

## Codex

Moved to [surface-dispatch-hosts.md](surface-dispatch-hosts.md#codex).

## Cursor

Moved to [surface-dispatch-hosts.md](surface-dispatch-hosts.md#cursor).

## Antigravity

Moved to [surface-dispatch-hosts.md](surface-dispatch-hosts.md#antigravity).

## Any other surface (generic fallback)

These rules apply when dispatch is refused or the dispatch tool is missing. A reached concurrency limit is not a
refusal. It follows **Concurrency and overlap**.

- **One declared fallback.** Every dispatching skill declares exactly one fallback: a labelled in-session pass, or a
  stop that names what can still run. `execute` declares a stop: it tells the user `pair` is the only mode that runs
  here. It never selects `pair` on the user's behalf.
- **Label a self-read.** When the author substitutes for a required independent reader, include
  `self-read (not independent)` and the actual reason in both the saved review and the approval prompt. Keep `by=self`
  where the flow records the reviewer. A self-read never lets you skip a check that requires independent review. When
  the queue is full, wait for a slot.
- **On resume** recognize `by=self`, older `self-read` and simulated-reader labels such as `Simulated fresh-read`. Treat
  each as a self-read. Carry the reason forward or say it was not recorded.

## Tool names

Skill text uses Claude Code tool names. The translation tables are in [copilot-tools.md](copilot-tools.md). A surface
with no table detects tools by presence and never uses another surface's table.

## Cross-surface gotchas

- **Write every prompt as if the subagent is stateless.** Every prompt must be self-contained: objective, file
  boundaries, acceptance criteria, and reporting format.
- **No file locking anywhere.** Ownership boundaries from Step 0 are the only collision protection any surface provides.
- **Model naming differs; intent doesn't.** The four tiers are Light, Standard, Deep and Max.
  [model-ladders.md](model-ladders.md) says how each is bound on each surface. Expect some surfaces to silently
  downgrade out-of-tier requests.
- **Verification is surface-independent.** A subagent's "done" is a report, not a fact. The controller re-verifies
  integrated results itself, on every surface.

## Continuing a reviewer for a delta pass

`auto`'s integration review re-reviews with the first-pass agent, continued with the fix diff. It does not use a
cold-started reviewer that re-reads the whole group. The continuation path is native. It differs per surface:

| Tools present in session              | Continue the same agent with                                                                                                                                                                                                                              |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Agent` (Claude Code)                 | `SendMessage` to the completed reviewer's agent ID or name; no agent teams needed. With agent teams, the same call steers a teammate. Explore and Plan return no ID: dispatch as `general-purpose` or custom                                              |
| `task` (Copilot CLI)                  | Dispatched with `mode: "background"`: `write_agent` to the reviewer's `agent_id`, then `read_agent` with `wait` set for the result. Any other dispatch, `sync` mode included: **Re-dispatch fallback.** Re-dispatch with the prior findings and the delta |
| `runSubagent` (VS Code Local harness) | No continuation: each invocation is stateless (source-confirmed 2026-11-19). Unverified: the result returns synchronously. Re-dispatch with prior findings and the delta                                                                                  |
| `spawn_agent` (Codex)                 | `send_input` to the live agent; for a closed one, `resume_agent` first, then `send_input`; then `wait_agent`                                                                                                                                              |
| `invoke_subagent` (Antigravity)       | `send_message` to the reviewer's `conversationId` with the fix diff; no fresh subagent needed                                                                                                                                                             |
| None of the above                     | The review ran in-session; continue in-session with the delta                                                                                                                                                                                             |

Name the path in the boundary report. Say explicitly when a surface forced a re-dispatch instead of a continuation.

**On Copilot CLI, only a background agent can be continued.**

A reviewer dispatched with `mode: "background"` is continued with `write_agent`, addressed by the `agent_id` from its
`task` result or notification. Its result is read with `read_agent` with `wait` set, because `read_agent` otherwise
returns the current status. `write_agent` supports background agents only, so a reviewer from any other dispatch, `sync`
mode included, cannot be continued. Take the re-dispatch fallback for it rather than invent an operation. Plan and
configuration limits apply, so feature-detect `write_agent` and `read_agent`. When either is absent, re-dispatch.

If a future release exposes an operation that continues a `sync` agent in the session's tool inventory, do these steps:

- Feature-detect it per **Feature-detect, don't surface-detect**.
- Update this row with the operation's real name.
