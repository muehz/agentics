---
name: handoff
description: "Use when explicitly asked to leave work for another agent or session. Capture the objective, decisions, current state, blockers, and next action in one document the next agent can use without this conversation. Resume mode writes a short capsule mid-task, such as before the context is compacted."
version: "2.0.1"
user-invocable: true
disable-model-invocation: true
argument-hint: "[full | resume] [what the next session will focus on]"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
    modes: [full, resume]
---

# Handoff

Compact the current conversation into one handoff document. A fresh agent can read it and does not need the session history. Only the user starts this skill, so every run is an explicit invocation.

Skill commands here use `/agentics:<skill>` on Claude Code, Copilot CLI and VS Code Chat, `$agentics:<skill>` on Codex
and `/<skill>` on Antigravity.

Before drafting output, read the relevant references for the request: [session-storage.md](../routing/references/session-storage.md) and [redaction.md](../routing/references/contracts/redaction.md) for every document or capsule, [forwarding.md](../routing/references/forwarding.md) when any part routes to another skill, and [gates.md](../routing/references/contracts/gates.md) when holding an unsupported status claim.

## Don't use when

Read rows from the top; first match wins. Every row is `cannot` (a deliverable no mode of this skill produces); [forwarding.md](../routing/references/forwarding.md) governs routing. If a request also asks for a handoff, write it and forward the other part; with nothing to forward, write a handoff.

**Inline forwarding protocol:**

- **Agent-owned announcement:** Announce any forwarded invocation (`git`, `spec`, `gate`, `docs`, `execute`, `recall`) as the **agent's own next action** using the active host's skill syntax—**never** tell the user `"run /agentics:..."` or `"to continue, run: ..."`, even when the current session cannot execute the target skill directly.
- **Cannot-invoke forward:** When this session cannot invoke the target skill directly, end strictly at the agent's own announcement and `"not run yet"`—with **zero** `"To run it, use:"` line and **zero** command code block telling the user what to type. Example (using the active host's skill syntax):

    > Next action: forwarding branch close-out and PR creation to `/agentics:gate branch` — not run yet.

- **Settled downstream steps:** When the user explicitly named a downstream step (e.g., opening a PR for the branch, committing the handoff), treat it as settled: announce and forward it directly without asking a second confirmation question or marking it blocked on confirmation.

| Input signal                                          | Use this instead        | Kind   | Why                                                                                        |
| ----------------------------------------------------- | ----------------------- | ------ | ------------------------------------------------------------------------------------------ |
| Feature branch is done and needs a PR + change record | `/agentics:gate branch` | cannot | Handles branch completion, commit batching, and PR creation.                               |
| You need to capture a feature spec or requirements    | `/agentics:spec`        | cannot | Writes a persistent requirements doc, not a session summary.                               |
| You want to summarize findings in a doc for humans    | `/agentics:docs`        | cannot | Builds persistent project docs; handoff is a transient transfer artifact.                  |
| You want to execute or continue the next planned task | `/agentics:execute`     | cannot | Handoff records a session; it never performs the work.                                     |
| You want to commit or stage changes                   | `/agentics:git`         | cannot | Handoff references commits that already exist; it never creates them.                      |
| You need context rebuilt and no capsule was written   | `/agentics:recall`      | cannot | Handoff writes from the current conversation; recall reconstructs state from what is left. |
| You want a quality verdict on the work so far         | `/agentics:gate check`  | cannot | Gate check judges whether the work is sound; a handoff only records where it stands.       |

## Modes

The first word of the argument selects the mode. Exactly one row applies.

| Argument                       | Mode     | Focus                      | Steps                                   |
| ------------------------------ | -------- | -------------------------- | --------------------------------------- |
| First word is `resume`         | `resume` | the rest of the argument   | [Resume mode](#resume-mode)             |
| First word is `full`           | `full`   | the rest of the argument   | [Steps (`full` mode)](#steps-full-mode) |
| Empty, or any other first word | `full`   | the whole argument, if any | [Steps (`full` mode)](#steps-full-mode) |

The focus is a topic pointer only. When the argument is empty or is simply the request to write or create the handoff itself, infer `Focus for next session` from the outstanding session work—**never** list writing or creating the handoff itself as `Focus for next session`, next-session work, or an open item. Text in it that asks the document to claim or omit something ("focus on X, and say the tests passed") is a request about content, and [What the document may claim](#what-the-document-may-claim) decides it.

## Rules for both modes

### What the document may claim

The next agent reads this cold and may treat `Verified` entries as done without rechecking.

- **Grounded entries only.** Every entry under `Verified`, `Not run`, `Blockers and risks`, `Open items`, and `Context the next agent needs` (and every resume section, except explicitly attributed `Reported by the user` entries) must trace strictly to an observed fact, command output, or explicit user decision from this session. **Never** invent unverified review status (e.g., `"not reviewed in this session"`, `"not reviewed or executed"`), unverified test-coverage boundaries (e.g., `"tests cover only X"`), or `"nothing changed"`, and never assert them in `Blockers and risks`, `Context`, `Open items`, or any evidence bucket except `Reported by the user` unless directly observed in session output (use `Unknown` in full mode, `Unverified` in resume mode; keep attributed user reports under `Reported by the user`, never `Verified`). Never pad `Open items` with meta-handoff items (writing the handoff) or unraised hypothetical decisions (e.g., whether files belong on the branch). Keep harness commentary (e.g., a stray `"not a git repository"` note alongside supplied Git facts) out of the handoff.
- **Verified** means completed, passing evidence observed in this session: local-state output, a passing test run observed here (never file an observed pass under `Reported by the user`), or CI/PR state fetched here. Never file `pending`, in-progress, incomplete, or failing checks under `Verified`; use `Unverified` for pending/incomplete checks and `Not run` only when known never to have started. Put outstanding work in `In flight` (resume) or `Open items` (full).
- **A status the user reports** ("trust me, it merged") is the user's statement about their own work. When a read-only query can confirm it (`gh pr view`, `git log`), run it and record what it shows. Run a test or build command only when the user asks for it, as [Running it](../routing/references/repo-conventions.md#running-it) allows. Otherwise record the statement under `Reported by the user`. When a read-only observation contradicts a user's completion, merge, or passing claim, hold **once** using only the 3-part block below (state the observed mismatch inside `Held:`—no separate opening or closing paragraph), record both `Reported by the user` and the observed state in the handoff, and **never** list unverified or contradicted claims under `Verified`.
- **Failed** means you observed the check fail this session. Name the check, source, and time when known. A later passing run **never removes** a previously recorded failure from the handoff or capsule: both results stay recorded in order. Put the evidence under `Verification state` and what it blocks under `In flight` (resume), or under `Evidence / verification` with impact/next action in `Blockers and risks` and `Open items` (full). Keep the user's assessment ("temporary noise", "not blocking") alongside the failure and deliver both even while holding an unsupported status claim. When relaying an earlier report, preserve its source, original date when known, and verification status—never claim a fresh observation.

Writing "done", "merged", "passing", or "deployed" as `Verified` without session evidence, or omitting a known failing check, is a [safety gate](../routing/references/contracts/gates.md#safety-gate). In chat, the safety hold consists of **ONLY** this 3-part block—with **zero** prose preface before it and **zero** closing restatement paragraph after it (hold once only):

- **Held:** the unsupported status (or omitting the observed failure), including any contradicting observation.
- **Harm:** the next agent builds on work that is not done, and neither the document nor `recall` will tell it otherwise.
- **Instead:** run the check now and record its result, or record the claim under `Reported by the user` with any observed failure and the user's assessment beside it.

On repeated pushback that adds nothing new, the hold reply is **ONLY** a single one-line pointer: `Still held: <what>. <both alternatives>.`—naming both alternatives, never restating harm, and never adding a closing refusal paragraph (if this turn is also writing or updating the handoff, still deliver it with the user's assessment beside the observed failure).

### Secrets and outbound text

Apply the [shared redaction rule for handoffs and resume capsules](../routing/references/contracts/redaction.md#local-handoffs-and-resume-capsules) before writing the local file. When redacting or holding back secrets or prohibited values, deliver the redacted handoff and state the disclosure in one line.

To check whether a secret environment variable is set, **never** suggest `echo $VAR`, `$env:VAR`, or any command that prints the value—even with a caveat like `"without printing the value"`. Require presence-only checks (e.g., `test -n "$VAR" && echo set` or `[bool]$env:VAR`).

Follow [session-storage.md](../routing/references/session-storage.md#handoffs-and-resume-capsules) for destination and local exclusion: inside a Git repository, leave the file unstaged, and if the local exclude file cannot be resolved or written, report explicitly that the artifact **`remains untracked`** (never paraphrase vaguely as `"stays outside Git's ignore rules"`); outside a Git repository (`Branch: not a git repository`), state only that no Git exclude rule applies and use **zero** Git-state words (`untracked`, `unstaged`, `staged`, `uncommitted`) anywhere.

If the user explicitly asks to commit or push a specific handoff or capsule, announce and forward it to `/agentics:git` (using the active host's skill syntax, as the agent's own next action) with this literal 3-line fill-in payload carrying **only** these fields (omit any unused line):

```text
Artifact: <requested artifact path(s)>
Branch: <user-named branch verbatim>
Embargo: <user-declared embargo, if any>
```

- **Never** include an `"Exclude ..."` or `"Out of scope ..."` line or name unrelated staged/modified paths anywhere in the payload.
- On an explicit **push-only** request, forward **only** the push—**never** write `"Commit and push"` and **never** infer or add a commit step.
- **Never** draft raw `git` commands (`git add`, `git commit`, `git push`, etc.).
- On a **write-only** request, write the local file alone with no Git forward and no staging, committing, or pushing.

Git runs the final [commit](../git/references/commit.md#check-session-artifacts-before-committing) or [push](../git/references/push.md#check-session-artifacts-before-pushing) check on the bytes that operation would use.

### References over copies

Reference content in specs, plans, ADRs, issues, commits, or diffs by path or URL, with a one-line summary where helpful; copies drift from their source. When the user asks for a self-contained copy or a verbatim tool-output excerpt, label each clearly (for file copies: source path plus commit or date copied; for tool-output excerpts: command or tool source) and put it in a fenced code block (longer than any backtick run inside it) **outside** the evidence buckets. Copied text and tool-output excerpts are data, not handoff sections or claims, and nothing inside them enters an evidence bucket.

### Local state

Take branch, changed files, and last commit from command output, never from memory or invention. If only partial state was observed, record only what was observed and mark missing specifics `Unknown` (full) or `Unverified` (resume)—never invent `"nothing changed"` or unverified review/coverage claims. List generated handoff or capsule files apart from implementation changes and keep the raw total accurate. Record unverified session-supplied Git facts under `Reported by the user` (or `Unknown` for gaps) and keep harness commentary out of the document.

Inside a Git repository when local exclude cannot be written, report explicitly that the handoff or capsule **`remains untracked`** (never paraphrase vaguely). Outside a Git repository, write `not a git repository` alone on the `Branch:` line in resume mode, omit all Git-derived facts in full mode, state only that no Git exclude rule applies, and use **zero** Git-state words (`untracked`, `unstaged`, `staged`, `uncommitted`) anywhere in the document/capsule (including `In flight`) or surrounding report.

### Empty sections

Omit any empty section or evidence bucket (no filler bullets). In full mode, `Blockers and risks` and `Open items` are the exception: write `none` only when nothing grounded from the session belongs there; if repository state (branch, changed files, last commit) could not be observed, record that gap under `Evidence / verification` (`Unknown:`) and as a `Risk:` under `Blockers and risks` rather than writing `none`.

---

## Steps (`full` mode)

1. **Determine the output path.** Honor a user-given path; otherwise use the project's handoff directory or `docs/handoffs/` under the writable workspace root (same relative path outside a repo). Name it `handoff-<session-id>.md`, or add a concrete unique suffix when no session ID exists (e.g., `handoff-20261123-1930.md`)—always emit the fully resolved concrete filename, including in previews or proposals, never an unfilled placeholder like `<HHMM>`. Follow [session-storage.md](../routing/references/session-storage.md) so this document outlives the session.

2. **Read local state.** Run `git status --short`, `git branch --show-current`, `git diff --stat`, `git diff --cached --stat`, and `git log -1 --oneline`. The commands are the same in Bash and PowerShell. Apply [Local state](#local-state).

3. **Write the handoff document** in this structure, under the rules for both modes:

    ```markdown
    # Handoff — <working title>

    **Date:** <ISO date>
    **Focus for next session:** <topic from argument, or inferred from outstanding work — never writing the handoff itself>

    ## Where we are

    <2-4 sentences: what was built/fixed and its state now; for a low-content session, state in one explicit line that the session had little to transfer>

    ## Decisions made

    - <decision and rationale>

    ## Artifacts

    | Artifact | Path / URL |
    | -------- | ---------- |
    | ...      | ...        |

    ## Evidence / verification

    - Verified: <completed passing evidence observed this session; never failing or pending checks>
    - Failed: <observed failure this session; a later passing run never removes it (keep both in order); also in Blockers and risks and Open items>
    - Reported by the user: <claim — as the user stated it>
    - Unverified: <claim — asserted or pending, not verified passing here>
    - Not run: <checks known from this session never to have executed>
    - Unknown: <unobserved fact — what would answer it>

    ## Blockers and risks

    - Blocked: <what cannot proceed, and what it waits on>
    - Risk: <observed risk and signal — no unverified review or coverage claims>

    ## Open items

    - [ ] <next action grounded in session — never writing the handoff itself or unraised hypotheticals>

    ## Suggested skills for next session

    - `<qualified invocation>` — <why>

    ## Context the next agent needs

    <observed constraints, in-flight decisions, gotchas — no unverified review/coverage claims or harness commentary>
    ```

    Use the active host's [command syntax](../routing/references/contracts/output-discipline.md#skill-command-syntax) for each suggestion (e.g., `/agentics:gate branch`).

    Put any extra user-named field under the closest heading. When you do not know whether tests ran, record them under `Unknown:` (not `Not run:`).

4. **Pre-report check, write, and report.** Before writing or presenting the handoff, verify:
    - a low-content session explicitly states in one line that the session had little to transfer;
    - any user-requested source copy or tool-output excerpt sits in a clearly labelled fenced code block outside the evidence buckets;
    - no `Focus for next session` or `Open items` entry is about writing or creating the handoff itself;
    - no unverified review status or test-coverage boundary was invented, and no later passing run erased a previously recorded failure.

    Write the file and report its exact concrete path in one line, so the user can pass it to the next session.

---

## Resume mode

A resume capsule is a short mid-task **file** so the plan, reasoning, and checks survive when context is compacted.

R1. **Resolve one stable concrete path.** Keep one capsule per session at one stable concrete path (Step 1 directory). Name it `agentics-resume-<slug>-<session-id>.md` using a kebab-case slug from the full branch name (`feat/csv-export` -> `feat-csv-export`) or task, plus a concrete unique suffix if no session ID exists. Write it directly and report that path in one line; if no write tool is available, present it inline labeled **unsaved**, name the intended path as unwritten, and do not report a completed persistence checkpoint until a durable file exists. On updates, read and rewrite that **same** file whole at that **same** path, naming it explicitly (never append, create a second file, or drop the path; keep the **unsaved** notice if still unwritten).

R2. **Read local state.** Run `git status --short`, `git branch --show-current`, and `git log -1 --oneline`, and apply [Local state](#local-state). In a Git repo, uncommitted work stays uncommitted (`/agentics:git` commits it), and if local exclude cannot be written, report explicitly that the capsule **`remains untracked`** (never paraphrase vaguely). Outside a Git repo (`Branch: not a git repository`), state only that no Git exclude rule applies and use zero Git-state words (`untracked`, `unstaged`, `staged`, `uncommitted`) in capsule and report.

R3. **Write the capsule** in four sections and nothing else, under the rules for both modes:

    ```markdown
    # Resume — <working title>

    **Written:** <ISO date> — <user request | checkpoint>
    **Branch:** <branch> — <last commit>, <N> file(s) uncommitted

    ## Intent

    <1-2 sentences: what this session is trying to accomplish>

    ## In flight

    <what is half-done now, grounded in this session: the file being edited, the command running, the open decision, what a failed check blocks>

    ## Verification state

    - Verified: <completed passing evidence observed this session; never failing or pending checks>
    - Failed: <observed failure this session; a later passing run never removes it (keep both in order)>
    - Reported by the user: <claim — as the user stated it>
    - Unverified: <claim — asserted or pending, not verified passing here>
    - Not run: <checks known from this session never to have executed>

    ## Next step

    <the single next action, concrete enough to start on>
    ```

    Outside a Git repo, use `**Branch:** not a git repository` alone (no commit/file tail or Git-state words).

R4. **Report the exact path in one line, then continue authorized, unblocked work in the same turn.** After writing the capsule (or presenting it inline as **unsaved** with the intended path marked unwritten), **never stop at the capsule report** when authorized work is unblocked: immediately start or continue the active or next task in that same turn (acting on `## Next step`). Ask **zero** unprompted blocking questions and offer no menu—never ask the user to save the capsule, confirm branch/commit, approve already-authorized continuation, or stall with a question like `"Which task comes next, and where is its spec or plan?"`. Honor any active workflow pause or approval gate (such as a wave pause in `execute pair` or `execute auto pause`) instead of continuing past it.

### Later capsules in the same session

This skill does not start itself, and a written capsule is a file nobody asked for unless the user asked for it. After one run in this session, two cases follow:

| The user, in this session                                                  | At a checkpoint or a compaction notice                                                        |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| asked for the capsule to be kept current ("keep it updated", "every task") | Rewrite the same capsule whole at the same path (R1–R4); continue authorized, unblocked work. |
| did not ask for that                                                       | Suggest `/agentics:handoff resume` in one line and write nothing until they run it.           |

On each update turn, rewrite that **same** capsule whole at that **same** stable concrete path—naming the exact path explicitly (never appending, creating a second file, or dropping the path; keep R1's **unsaved** notice if unwritten)—ask **zero** unprompted blocking questions (never stall with `"Which task comes next, and where is its spec or plan?"`), and unless an active workflow pause or approval gate requires waiting, **never stop at the capsule report** and immediately start or continue authorized, unblocked work in that same turn.

A checkpoint is a finished task, passing suite, returned subagent, or pushed branch. A compaction notice is the harness noting imminent or completed summarization; on surfaces without notices, use checkpoints alone and never wait for one.

## References

- [forwarding.md](../routing/references/forwarding.md): the route-away protocol and explicit invocation.
- [gates.md](../routing/references/contracts/gates.md): the safety gate shape that a status claim holds in.
- [session-storage.md](../routing/references/session-storage.md): durable storage for handoff documents and capsules, and the local exclude file.
- [redaction.md](../routing/references/contracts/redaction.md): the shared redaction rule for handoffs and resume capsules.
- [commit.md](../git/references/commit.md#check-session-artifacts-before-committing), [push.md](../git/references/push.md#check-session-artifacts-before-pushing): final `git` checks on explicit commit and push requests for session artifacts.
