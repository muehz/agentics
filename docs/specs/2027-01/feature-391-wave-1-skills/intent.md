# Intent: Wave 1 of the January skill improvements

- **Change:** PR triage does less repeated work and gains a watch mode, and the review, worktree and stack guidance closes five known gaps.
- **Why now:** The January review in #391 put these eight issues first, and #392 has merged the progress model they depend on.
- **Out of scope:** Waves 2 to 5 of #391, including the benchmark skill in #411, stay open and unchanged.
- **Risk:** A triage shortcut or an early watch wake could skip a safeguard and push or post something wrong.
- **Source:** The conversation, which cites issue #391 and its Wave 1 issues.

## Problem

Agentics skills give wrong, incomplete or slow results in eight known places. Each issue holds its own evidence.

- **Superseded failures (#394).** Triage filters for failed checks first. An old failure can stay visible after a rerun
  starts or passes, so triage can start repairing a problem that is already being rechecked.
- **Slow triage (#426).** Every PR takes the full orchestration path. A stale comment can trigger a specialist worktree,
  project setup, baseline checks and a second checkout for integration.
- **No watch (#395).** "Watch this PR" and "babysit this PR" have no mode. Starting a repair when the first check fails
  forces a restart when a slower job or bot review finishes.
- **Lost findings (#396).** The Standards and Spec reviewer briefs cap findings at 400 words, so a large diff forces a
  choice between citations and completeness.
- **Missing review axes (#363).** Review has no lane for large performance problems or for module design.
- **Wrong starting commit (#397).** A native worktree tool can start from the remote default and omit unpublished work.
  The general git workflow goes straight to setup without checking.
- **Lost ignored files (#398).** A worktree can look clean while it holds the only copy of a handoff, run log or local
  plan. Removal and prune rely on ordinary Git checks that do not show those files.
- **Inverted stack order (#399).** One passage calls the bottom layer of a stack the one nothing else depends on. That
  describes the top.

## Outcome

Wave 1 succeeds when the acceptance criteria of all eight issues hold on `main`. These results decide it:

- **Current checks (#394).** Replays show that a pending or passing rerun clears an old failure, and a failing rerun is
  reported once. Missing pages and ambiguous attempts never read as clean.
- **Less triage work (#426).** All 14 improvements ship. The same six cases run before and after: a stale finding, one
  mechanical fix, duplicate bot reports, a clean sync, five matrix failures with one cause, and independent concurrent
  fixes.
    - No count rises in any case. The counts are GitHub reads, worktrees, setups, verification calls, specialist
      dispatches and user prompts.
    - The counts each case targets fall. A read-only outcome uses zero repair worktrees, an eligible direct repair uses
      one, and a shared defect gets one repair.
    - Elapsed time is recorded, with external waiting shown separately from active work. It is not a pass mark.
- **Watch (#395).** Replays with checks and both bot reviews finishing in any order start no repair early. One confirmed
  snapshot starts one repair batch.
- **Complete findings (#396).** On a large diff with 12 standards violations and one spec mismatch near the end, all 13
  stay traceable and the totals reconcile.
- **Optional axes (#363).** Performance and Deepen are each chosen on their own merits and reported separately. A review
  that selects neither is complete to gate.
- **Worktree start (#397).** A worktree that starts one commit behind an unpublished plan is caught before setup.
- **Ignored files (#398).** An ignored handoff survives both direct removal and prune until the user decides.
  Regenerable build output alone blocks nothing.
- **Stack order (#399).** A UI that depends on an API that depends on a schema reads trunk, schema, API, UI. A schema
  correction lands on the schema branch.

## Affected users and systems

- **People who run Agentics skills**, on every supported coding tool and on smaller models.
- **Pull requests that triage acts on**, including its pushes, thread replies and summary comment. Fork and human
  feedback limits apply there.
- **Skills:** `triage`, `review`, `git` and `gh` change directly. `gate` reads the review result and has its own one-time
  check-back. `routing` holds the shared severity contract and must send watch requests to the new mode. `deepen`
  supplies vocabulary to the new axis. `execute` has a stricter base check that must stay.
- **External systems:** GitHub checks, commit statuses, reviews, comments and reactions, plus Copilot and Codex reviews.
- **Repository records:** the scenario and trigger banks for changed skills, usage documentation and the third-party
  notices.

## Constraints

- **Safeguards stay.** Isolation, complete finding coverage, protected paths, fork restrictions, approval boundaries,
  verification of the outgoing tree, one authorized push per batch and one summary per execution all hold.
- **Waiting is read-only.** A watch does no repair setup, base sync, specialist dispatch or edit while it waits. It
  confirms one complete, consistent snapshot immediately before the repair batch.
- **Permissions stay separate.** A watch grants no push, reply, summary, rerun, review request, thread resolution or
  merge. "Notify only" stays read-only.
- **Ordinary triage keeps its behavior.** It still acts on independent failures while other checks run. Gate's one-time
  check-back does not change.
- **Order.** #394 lands before #426, and #426 before #395. #396 and #363 are coordinated, and so are #397 and #398.
- **Evaluation.** The unchanged skills at commit `3542c6d` are the baseline, and measurable cases exist before any
  behavior changes. Runs and raw results stay local or in a local container. No paid provider run starts without separate
  explicit authorization. Holdout files are never read or changed. Recorded evidence is never rewritten.
- **Skill limits.** The file-size caps, progressive loading and repository independence rules apply. Instructions must
  work for smaller models.
- **Attribution.** Adapted upstream material keeps its license notices and recorded source revisions.
- **Issue state.** #391 and unfinished children stay open until their merged acceptance criteria are met.

## Decisions

- **Scope (user).** These eight issues are Wave 1, in the order #394, #426, #395, #396, #363, #397, #398, #399. The
  upstream research is complete and is not repeated.
- **One effort, separate deliveries (user).** Wave 1 has one intent and one coordinated plan, delivered in slices that
  can be reviewed independently, with safe parallel work identified.
- **All of #426 together (user).** The 14 improvements belong to one scope.
- **Both watch verbs repair (user).** "Watch" and "babysit" authorize verified repairs after everything settles. No
  second instruction is needed.
- **What settled means (user).** All current checks, including optional ones, and all expected Copilot and Codex reviews
  have finished on the current commit. A completed failure is settled. A pending replacement supersedes an earlier
  failure.
- **Both review axes (user).** #363 delivers Performance and Deepen, each selected by judgment and reported separately.
- **Less work is the bar for #426 (user, Q1).** The Outcome states the counts.
- **A watch runs one round (user, Q2).** It waits, repairs once, reports and stops. This replaces the sentence in #395
  that says to watch a new head after an authorized push. A head that changes before the repair makes the snapshot
  stale, and the wait continues on the new head.
- **A watch asks when the repair is ready (user, Q3).** For any push or post not already granted, it shows the exact
  result and asks then, as triage does today.
- **Evaluation holds each PR (user, Q4).** Free checks come first. The user then gets one request per PR that lists the
  exact runs, and the PR stays a draft until its results are in. This authorizes no run.
- **Codex results (lookup, 2027-01-01).** On four recent PRs in this repository where Codex found nothing, it posted no
  review. It edited one status comment that names the reviewed commit and the state of each of its reviews. The 👍
  reaction names no commit.
- **Copilot results (lookup, 2027-01-01).** Across the 12 most recent PRs, Copilot reviewed the commit it was requested
  on and did not review later pushes on its own.
- **`gh event listen` (user suggestion, checked 2027-01-01).** This preview command can wake a watch without polling on
  `github.com` for enabled accounts. It replays no missed events, can repeat an event, and lists no event for an edited
  comment or a commit status. It can therefore prompt a fresh read but never prove that a round has settled.
- **Challenge record:**
    1. Target `intent.md`, scope the direction of Wave 1.
    2. Executed 2027-01-01, 1 round asked and answered, Q1 to Q4.
    3. Resolutions: Q1 less work with time recorded only, Q2 one round, Q3 ask when the repair is ready, and Q4 each PR
       waits for its evaluation results. The user answered all four.
    4. Remaining questions: none about direction. The items under Open questions belong to `spec` and `decompose`.
    5. Concerns weighed and set aside: a watch that could never confirm a clean Codex review is resolved by the Codex
       lookup. A permission question that waits for hours is accepted by the user's Q3 answer.
- **Next owner (assistant routing judgment):** spec — define the check selection, triage paths, watch states, review
  axes and worktree and stack rules.

## Open questions

- `downstream` (`spec`): Can a finding from an optional review axis block gate, how does gate treat a selected axis that
  returns nothing, and does plain language suffice to request one? #363 recommends a Minor cap and reporting the failure
  without marking the review incomplete.
- `downstream` (`spec`): Which signals make a bot review expected, and how does a watch treat a Codex status comment it
  cannot parse or a review that ends in an error?
- `downstream` (`spec`): Which wake sources does a watch use on each host, how long does it wait, and what does it report
  when it cannot be woken?
- `downstream` (`spec`): Is check selection written as instructions, a bundled script or both?
- `downstream` (`spec`): Which locations count as known local work for #398, and how is regenerable output recognized?
- `downstream` (`decompose`): How do the eight issues map to pull requests, and which can be built in parallel?
