# Arena mode: candidate bakeoff with base selection and grafting

Fan out N parallel attempts at the same task. Read every candidate end to end. Pick the strongest as the base. Graft the
best ideas from the others into it. Then verify the synthesized result. Use arena only when both conditions hold:

- One attempt at a non-trivial artifact could lock in the wrong shape, such as a design sketch, module interface,
  migration strategy, or hard prompt.
- N attempts cost less than it costs to live with the first shape.

Arena takes one task: a single already-decomposed task, an approved brief, or one task of an approved plan that the user
names. A request to race one named task runs that task only, through [cleanup](#phase-f-verify): neither run nor plan
the plan's other tasks, and name them as not started in the report. In a run of the whole plan, the other tasks go on
beside the arena. It needs the same approval as any other run (`SKILL.md` Step 0). It is not available on the `fix`
entry.

Arena is not wave execution. The N dispatches are deliberate duplicates of **one** task. They are not independent tasks,
so the Independence Assessment Checklist does not apply between candidates. Workspace isolation still applies (Phase A,
step 4).

## Cost model

An arena multiplies one task's cost. One run dispatches N candidates, one judge, at most one graft implementer, and one
quality review, and runs one baseline of the verification command in each candidate worktree
([verification-preflight.md](verification-preflight.md)). That is up to N+3 dispatches and N baseline runs, against one
or two dispatches for a normal task.

Three rules keep the spend deliberate:

- **N defaults to 3, capped at 4.** More candidates need an explicit user ask. Generation-bound work (same prompt, cheap
  to judge) defaults to 2. Each candidate yields one or two grafts, so a fourth candidate adds little.
- **The cost is part of consent.** The [lineup](#lineup) proposal states the arithmetic in one line:
  `bakeoff cost: N candidates + 1 judge + 1 graft + 1 review, N baseline runs ≈ <N+3>× a single task`.
- **One re-run in total.** A run gets one reframe-and-re-run on the original approval, whichever phase asks for it:
  Phase E's no-common-shape signal or a Phase F finding that Phase A was wrong. Record it as one `pivot arena` row. A
  second need stops the bakeoff and asks the user. An unattended run cannot answer, so it reports the divergence and
  ends there. The re-run keeps N and the lineup, with no new lineup question. Explicit effort pins persist within their
  stated scopes. A task-local selection expires with its task.

## Lineup

Arena has no default model for a candidate or the judge: different models are part of the different perspectives it
exists to compare. Before fan-out, propose a lineup and wait for the user. Dispatch nothing until they answer. This
question is separate from the dispatch preview, which does not wait. Show one line per candidate with its stance and a
suggested model, a line for the judge's model, and the cost. Then ask whether to run it or change any model:

```text
  1. smallest diff     Sonnet
  2. interface first   Opus
  3. data model first  Fable
  judge                Fable
bakeoff cost: 3 candidates + 1 judge + 1 graft + 1 review, 3 baseline runs ≈ 6× a single task
Run it, or change any model?
```

- **Suggest only from the models listed for the current harness** in
  [model-ladders.md](../../routing/references/model-ladders.md#ordered-models-and-tiers), ignoring its tiers and
  offsets, and only models this host can dispatch. On Copilot CLI and VS Code the pool is the four role defaults.
  Suggest a backup-only model only when a default is unavailable.
- **A model outside that pool is used only when the user asks for it explicitly,** including one behind an external CLI
  the user configured. Never invent a dispatch path.
- **When the surface has no verified way to set a subagent's model,** propose the stances only, say that the models
  can't be set, and still wait.
- **Models the user already named for the run need no question.** Use them. A tier named for a role names the model it
  resolves to. When the user named only some roles, propose the rest.
- **Ask once per run.** The one re-run keeps the same lineup.
- **The confirmed lineup is the user's explicit selection** for the candidates and the judge. A plan task's approved
  implementation target does not bind them. The graft implementer keeps that target when there is one, and otherwise
  takes the base candidate's model.
- **An unattended run without a model named for every candidate and the judge does not run arena.** It does not pick a
  lineup, and it does not do the task once instead. Report that the task needs an arena lineup and hold **only** that
  arena task and its dependents. In a run of the whole plan, **immediately continue independent tasks** in this turn
  (emitting their dispatch preview, implementer/reviewer packets, and `agx flow log` commands now rather than deferring
  them).

[model-ladders.md](../../routing/references/model-ladders.md) still owns effort and effort pins, unavailable selections
and reporting. Without an effort pin, candidates and the judge run at their model's documented base effort. The graft
implementer runs on the plan task's approved model and effort target when there is one, and otherwise at base effort on
the base candidate's model. The quality review follows
[Reviewer selection](../../routing/references/model-ladders.md#reviewer-selection). Record the lineup, and for each role
any pin and its scope, the concrete `(model, effort)` **Requested:** binding, the **Observed:** (`Actual:`) binding
separately (`unconfirmed / pending return` until provider confirms), and limitations. Claim an actual model or effort
only with provider confirmation.

## Phases

Before launching any candidate, track one entry per arena phase under
[workflow steps](../../routing/references/contracts/workflow-steps.md). **Once the lineup is named (on turn 1 or turn
2), deliver the complete arena flow end-to-end without stopping early** (Phase A frame, Phase B worktree fan-out and
candidate dispatches, Phase C cross-judge dispatch, Phase D base pick, Phase E graft implementer at the task's target,
Phase F quality review + synthesis note before merge, merge, isolated `verify <task>`, and worktree cleanup) — **never**
stop at `"Blocked before fan-out"` or after `git worktree add` (even in a read-only/no-tools turn, emit the complete
ordered arena flow labelled **proposed / not performed**). After the [lineup](#lineup) is settled, the arena runs
without user stops, except where the one re-run is spent or another rule requires a stop.

1. Frame
2. Fan out
3. Cross-judge
4. Pick
5. Graft
6. Verify

### Phase A: frame

The N candidates receive the same prompt, so the prompt is the contract. Get it right before you spawn anything.

1. **State the artifact** each candidate produces.
2. **Derive the rubric.** State what success looks like for _this_ task. Then turn it into 3–6 concrete gradeable
   criteria. Concrete: `Adds a --dry-run flag that skips writes`. Vague: `code is correct`. The rubric is the picker's
   tool in Phase D. Candidates see only the task.
3. **Pick the stances and settle the lineup.** Candidate diversity comes from stances and models. Give each candidate a
   distinct opinionated stance, such as smallest-diff-first, interface-first, or data-model-first. The same prompt N
   times is acceptable when the work is generation-bound rather than judgment-sensitive. Then settle the
   [lineup](#lineup), before you create any worktree. See
   [surface-dispatch.md](../../routing/references/surface-dispatch.md) for what the host can dispatch.
4. **Assign output paths.** Each candidate writes to its own git worktree (the `git` skill's `worktrees` mode). Start
   each worktree at the dispatch base, as [isolated-packets.md](isolated-packets.md) describes. Candidates that write to
   the same path share mutable state. Never allow it. A plain directory is no substitute for a worktree, because the
   controller writes code when it copies a candidate's files into the branch afterwards.

### Phase B: fan out

Dispatch the N candidates in one batch, within the surface's concurrency limit. Give each candidate these items:

- the task;
- shared grounding per the skill's dispatch rule (task contract inline, grounding as pointers, standing-orders register
  and open divergence entries verbatim);
- its own output path;
- instructions to produce **both the artifact and a short rationale**.

Include these details for each candidate:

- its lineup model;
- any applicable effort pin and its scope;
- its requested binding;
- its actual provider binding, when the provider confirmed it;
- any limitation or fallback.

The rationale is mandatory. It names the alternatives the candidate considered and rejected. Without it, the parent
cannot tell whether the candidate's structure is principled or accidental, so Phase E grafting is unreliable.

If a candidate fails to produce output, do these steps:

1. Proceed with the candidates that produced output.
2. Note each dropout in the synthesis record.
3. When no candidate produced output, stop this arena task and report the failures. Do not run Phases C to F for it.
   Hold only this task and its dependents, and continue independent tasks.

### Phase C: cross-judge

After all candidates finish, dispatch **one read-only cross-judge**. An early judge sees partial outputs and reports
them as dropouts. Run the judge on the lineup's judge model. Disclose a binding it shares with a candidate or that is
unobservable, and recommend an additional reviewer without requiring one.

Keep the judge separate from the candidate work. The judge sees the rubric, the standing-orders register and open
divergence entries verbatim, and the candidates by path label. It scores each criterion per candidate and recommends a
base with rationale.

### Phase D: pick a base

Read every candidate end to end before you pick. If you skim N candidates, you notice only the one that looks most
familiar. Score each candidate against the rubric criterion by criterion, not on holistic feel. Then compare with the
cross-judge. Agreement on the base confirms the pick. If you disagree, one of you is biased or the rubric was ambiguous.
Read both rationales before you decide.

Pick as the base the candidate a future maintainer can extend most easily, with the invariants kept intact. When two
feel tied, prefer the cleaner boundary or the smaller interface. Record the pick, the reason, and the cross-judge's
verdict in a short synthesis note next to the base artifact.

### Phase E: graft

Read each losing candidate once more. Find what deserves to be ported into the base, usually one or two things per
candidate. Write a graft packet. It names the base candidate's worktree, each part to port, and its source candidate.
Dispatch one fresh implementer to fold the grafts in, on the plan task's target when there is one and otherwise on the
base candidate's model. The controller never grafts by hand (the SKILL's **The controller rule**). The packet tells the
implementer not to paste mechanically: the result has to stay coherent under one mental model. The graft implementer
commits in the base candidate's worktree and returns its head. Phase F integrates and records that head.

Record what was grafted, from which candidate, and **what was rejected and why**. The rejection notes are the most
useful part: future readers learn from what was considered and dropped, not only from what was kept.

Two convergence signals end the phase early:

- **N candidates converge on the same shape.** This is strong agreement. Note the convergence in the record. Ship the
  consensus shape. No graft is needed.
- **N candidates share no common shape.** Phase A was under-specified. Reframe and re-run within the cost model's one
  re-run. Do not average the divergence instead.

### Phase F: verify

**Both the synthesis note (base, grafts, rejections, dropouts, convergence signal, verification) and the separate
quality review MUST complete before merging** the base/graft head into the branch. The synthesized artifact clears the
same quality review as any other execute output. The arena does not earn a pass. At a top clamp, a same-model or
shared-effort reviewer is still a separate review, and an additional reviewer is only a recommendation. Verification can
find a problem the arena did not catch. If Phase A was wrong, re-frame and re-run, when the run's one re-run is unspent;
otherwise stop and ask. If one candidate caught it and the graft missed it, return to Phase E; a failed graft counts on
the task's failure ladder ([two-strike-stop.md](two-strike-stop.md)). Do not hide the problem.

Only **after** both the synthesis note is written and the quality review clears does the base candidate's head reach the
branch the isolated way ([isolated-packets.md](isolated-packets.md)). Merge that head into the branch, so the
candidate's commits keep their SHAs and patch-ids. Never use a rebase, a cherry-pick, or a copy of its files. The task's
`verify` row uses the isolated form `base=<dispatch base> head=<graft head> integrated=<sha> patch-id=<id>`. The fields
in that form mean this:

- `<dispatch base>` is the commit every candidate's worktree started from.
- `<graft head>` is the commit the graft implementer returned. When Phase E grafted nothing, it is the base candidate's
  own head.
- `integrated=` is the branch commit after the merge.
- `<id>` is the first field of `git diff "$base_oid" "$head_oid" | git patch-id --stable`. Record it before the merge.

`gate branch` audits the branch against that row. Then remove every candidate worktree as
[isolated-packets.md](isolated-packets.md#cleanup) says.

## Outputs

The arena produces one synthesized artifact and one synthesis note. The note names these items:

- the base and why;
- the grafts (with source candidate);
- the rejections and why;
- any dropouts;
- the convergence signal, if one fired;
- the verification result;
- the integrated commit.

The synthesis note's decisions also land in `state.tsv` as `pivot` rows ([flow-state.md](flow-state.md)), beside the
task's isolated-form `verify` row from Phase F.
