# Tests mode

The mutation-review workflow for `/agentics:zealot tests`. Run Steps 1 to 8 in order. SKILL.md's Step 0 preflight has
already run. This mode never deletes or edits a test. It proves which tests prove nothing and names the next step for
the remove-or-replace work.

The session running this workflow is the **wrapper**. It needs file read, file write into the mutant root, and a shell
for `git` and the test command. If a step cannot run for want of one, affected candidates are `unproven`. Never
improvise a substitute, substitute plain copies for Step 2 worktrees, or skip the snapshot. Name the step in the report
and continue with steps that can run.

The Step 4 finder and Step 5 reviewers are fresh subagents. **Read
[model-ladders.md](../../../routing/references/model-ladders.md) first before dispatching** to resolve tiers and
surface-native dispatch parameters for the active surface; on **every** Step 5 Deep reviewer dispatch, bind the resolved
Deep tier using the active tool's documented per-dispatch model parameter and alias (plus effort where supported)
whenever the tool schema exposes it — never rely on the session default or write "Deep" only inside prompt text — and
follow `model-ladders.md`'s unavailable-binding rules (omitting unsupported selectors and reporting the
`unbound`/`unverified` limitation, or holding where required). Lacking a shell (no-shell) **never** disables subagent
dispatch when the host permits subagents: missing shell access is not a dispatch refusal and never triggers
`self-read (not independent)`. Dispatch permission, refusal rules, and concurrency follow
[surface-dispatch.md](../../../routing/references/surface-dispatch.md): a typed `/agentics:zealot tests` (or a
user-requested test audit forwarded from `tdd`) is the request; "model-loaded asks once" applies **only** on surfaces
requiring explicit user request to spawn (such as Codex) — elsewhere model-loaded runs dispatch directly; a reached
concurrency limit waits and is not a refusal. Restate the user's request in the wrapper's dispatch text outside the
embedded charter. The declared fallback for a genuinely refused or missing dispatch is the labelled
`self-read (not independent)` pass in Steps 4–5; never stop at unavailable dispatch with no proof attempt.

## Steps

1. **Resolve the scope.** Explicit paths win: caller-named test files, directories, or a diff range. Otherwise use the
   default scope: changed files are the **union** of `git diff <base>...HEAD --name-only` and `git status --short`,
   where `<base>` is resolved per [repo-conventions.md](../../../routing/references/repo-conventions.md#base-branch).
   Treat the base name as data: hold it in a variable and pass `git diff --name-only "${base}...HEAD"`.
   [Comments mode](../comments/workflow.md) shares this definition. Tests in scope are:
    - changed test files,
    - every test in the same package or directory as a changed production file,
    - tests of packages importing a changed production package when the project can enumerate importers (Go:
      `go list -f '{{.ImportPath}}: {{join .Deps " "}}' ./...`, keeping lines whose dependency list contains the changed
      package; other languages use their own dependency lister).

    An explicit file or directory scope needs no importer question. In a non-Go project without a dependency lister,
    record `importer set: not enumerable` (or grep imports) and continue to Step 5's package baseline. Only for a
    default diff scope where importers cannot be enumerated, ask which importing packages to include; never guess. If
    the resolved scope is empty, stop with **exactly one line** naming the empty scope and asking one question on what
    to sweep (e.g., "Nothing to sweep: the working tree is clean and the branch has no commits past the base. Which test
    files, directory, or diff range should I sweep?") — no extra paragraphs, shell/git caveats, invented scope, or
    worktree/finder/reviewer.

    Only `all` or the user's explicit request for the whole project widens scope to the whole project. Split it into at
    most eight nonempty package groups balanced by test count (via the project's test lister, e.g. Go
    `go test -list . ./<package>`, or counting declarations like `^func Test` or `def test_`). Approximate balance is
    fine; the cap of eight is not. Every nonempty group gets its own Deep reviewer in Step 5.

    **Before any dispatch (never buried inside later candidate entries)**, state **every selected test file path** and
    package explicitly by name, emit the one-line dispatch count in the same message (one Standard finder and one Deep
    reviewer per group), and on `all` / whole-project scope place **every** listed package into concrete balanced groups
    (`<= 8`, with member packages and test counts) and dispatch without asking confirmation. The wrapper owns scope and
    passes it explicitly to the Step 4 finder.

2. **Determine the mutant root, snapshot the caller, and prepare mutant worktrees.** Run in this order so snapshots
   exist under the mutant root before creating worktrees.

    - **Mutant root.** Worktrees live only under `<OS temp directory>/zealot-mutants/`. Resolve in order: (1) a
      host-granted additional working directory whose basename is `zealot-mutants`, (2) OS temp (`$TMPDIR`, `$TEMP`, or
      `$TMP`) joined with `zealot-mutants` if env reads are allowed, (3) otherwise ask the caller once and stop until
      answered (never work around a refused env read). Refuse any root under `git -C <caller> rev-parse --show-toplevel`
      or resolved `git -C <caller> rev-parse --git-common-dir`. Mutants never run inside the repository tree.
    - **Snapshot.** Run `git rev-parse HEAD`, `git status --porcelain=v2 --untracked-files=all`, and
      `git worktree list --porcelain` in the caller checkout. Write each under
      `<mutant-root>/<run-id>/caller-snapshot-before/` (unique `<run-id>`, e.g. `snapshot-` + UTC timestamp + random
      suffix) via file-write. On refused write, keep the three outputs in memory and report in Step 6 that comparison
      ran from memory; never stop on a refused write.
    - **Owner.** Between Steps 4 and 5, the wrapper creates one worktree per candidate via
      `git -C <caller> worktree add --detach <mutant-root>/<unique-name> HEAD`, saving absolute caller and worktree
      paths as literal data in scratch for Step 6 removal. Reviewers create no worktrees. Before creating them, state
      the worktree count and implied runs (per candidate: baseline + mutant named-test run and mutant
      package-and-importer run; plus one original-tree package-and-importer run per package).
    - **Carry caller state.** Pipe `git diff --binary HEAD` (from caller) into `git -C <worktree> apply --binary` (never
      `--index`/`--cached`; skip when empty). Build `<scope-pathspecs>` from Step 1: keep caller-named files/directories
      as named; resolve diff ranges/default scope to each selected **package directory** pathspec (e.g., `<pkg>/`, never
      a single source file). For each path from
      `git -C <caller> ls-files --others --exclude-standard -- <scope-pathspecs>`, copy **only** those listed in-scope
      untracked helpers to the same relative path in the worktree (**never** copy out-of-scope files). Binary/non-text
      or out-of-scope untracked files are uncarried (a failing baseline for that reason is `unproven`:
      `uncarried file`). Refused mutant-root writes are `unproven` (never retry elsewhere). Use paths verbatim.
    - **No-shell proposed-command checklist.** In a no-shell run, emit all six steps explicitly labelled as proposed:
      (1) caller before-snapshot, (2) resolved `<scope-pathspecs>` (package directory like `<pkg>/` for diff ranges,
      never a single source file) + `git -C <caller> ls-files --others --exclude-standard -- <scope-pathspecs>` before
      copying **only** in-scope untracked helpers (**never** out-of-scope files), (3) worktree creation + tracked diff
      carry, (4) clean original-tree named-test + package/importer baseline, (5) mutant build + named-test +
      package/importer runs, and (6) explicit `git -C <caller> worktree remove --force -- <worktree-path>` for **every**
      recorded worktree path under `<mutant-root>`, plus after-snapshot and `git diff --no-index` for all three files
      (and `<run-id>` cleanup).

3. **Mutation tool.** The finder may run an already-installed mutation tool only to list candidate mutants without
   writing to the checkout. Only the reviewer may mutate files, using an already-installed targeted mutation tool or
   hand-editing inside the worktree. Never install a mutation tool or let it choose the mutant: apply the candidate's
   named edit or a stated correction of it.

4. **Spawn the read-only Standard finder.** Read [test-zealot.md](test-zealot.md) at run time. Embed everything below
   its horizontal rule verbatim in a fresh **read-only** Standard-tier subagent prompt
   ([model-ladders.md](../../../routing/references/model-ladders.md); never Light, because false candidates cost
   worktrees and Deep reviewers), followed by the Step 1 scope
   ([surface-dispatch.md](../../../routing/references/surface-dispatch.md)). Do not restate, soften, summarize, or frame
   the charter or exception list. Its output is candidates only (test identity, location, claimed behavior, candidate
   mutant, evidence) plus exceptions. It edits nothing and runs nothing beyond Step 3's read-only listing. Nothing is
   confirmed until Step 5 proves it.

    **Finder fallback and no-shell shape.** When the finder genuinely cannot be dispatched, run the charter verbatim in
    this session. In any fallback or no-shell run, **print the complete finder candidate list in charter shape as its
    own explicitly labelled block BEFORE any Step 5 proof record appears**, then treat that list exactly as if a
    subagent produced it.

5. **Dispatch the Deep mutation reviewer.** Read [model-ladders.md](../../../routing/references/model-ladders.md) first;
   dispatch one fresh Deep-tier reviewer per package group (or one total), neither finder nor wrapper, bound via the
   active tool's documented per-dispatch model parameter and alias (plus effort where supported) whenever the tool
   schema exposes it — never rely on the session default or write "Deep" only inside prompt text, and follow
   `model-ladders.md`'s unavailable-binding rules when a selector is unsupported. Give it its group's candidates,
   worktree paths, module layout, and the rules below verbatim. It edits only inside its worktrees.

    **Reviewer fallback, no-shell, and supplied output.** When a reviewer genuinely cannot be dispatched (never merely
    for no shell), run the reviewer pass yourself only after the finder candidate list block is complete (an in-session
    finder with a dispatchable reviewer still gets a fresh dispatched reviewer): take only candidate identities,
    locations, and mutants, ignore finder reasoning, and run every command. Whenever a dispatched reviewer returns a
    proof record for a candidate (including in a no-shell or supplied-output run), preserve that returned record
    verbatim as Step 7 requires — never overwrite it with a wrapper-composed summary. Only for a candidate where **no**
    reviewer produced a proof record (fallback, or a no-shell or supplied-output run with no returned reviewer record
    for that candidate), emit **one complete, standalone proof record explicitly labelled wrapper-composed** (never
    label wrapper synthesis as a reviewer record). When supplied context **already provides** command outputs (e.g.,
    passing test or `go build ./...` exit 0), **record and quote them in full as given** and label wrapper-synthesized
    lines **wrapper-derived** — **never** mark already-supplied output as `"unrun"` or `"not supplied"`. Mark only
    genuinely absent proof `unproven` naming every missing fact.

    Run per candidate in its worktree. Every test runner (Go and non-Go) must use fresh/uncached runs, **exact
    single-test selection** (Go `-run '^<Name>$'` / `'^<Parent>$/^<Sub>$'`, pytest `--cache-clear -v <file>::<test>` or
    exact `-k`, Vitest/Jest exact `-t` + verbose, Cargo `--exact`), and **verbose output**.

    - **Baseline.** Run the original named test from module/project root (Go:
      `go test -C <worktree>/<module dir> ./<package> -run '^<Name>$' -count=1 -v`, `.` at root; subtests
      `-run '^<Parent>$/^<Sub>$'` with spaces as `_` and escaped regex metacharacters). Explicitly confirm in the record
      that the exact named test — and for subtests (e.g., `-run '^TestFoo$/^sub$'`), the **exact subtest name** (not
      just the parent) — appears as executed in verbose output on both baseline and mutant runs. Zero executed tests
      (`0 passed`, `collected 0 items`, `no tests to run`, `(cached)`) is **not executed**. Failing, skipped, or
      unexecuted baseline -> `unproven`.
    - **Package baseline.** Before the first mutant of a package, run that package's and its transitive importers' tests
      on the clean original tree once (`-count=1`/fresh; Go importers via
      `go list -f '{{.ImportPath}}: {{join .Deps " "}}' ./...`). Record empty importers as `importer set: empty` (or
      `importer set: not enumerable` only when Step 1 permitted it for an explicitly scoped non-Go audit without a
      dependency lister). Restore a clean tree first if mutated early.
    - **Mutant.** Apply the candidate mutant at file:line (or stated behavior-relevant correction). **Claimed behavior
      of tautological tests:** A candidate test's **claimed behavior** is **always** the **production behavior the
      test's name or call exercises/targets** — **never** the literal reflexive equality (`x == x`) or
      recomputed-formula tautology itself. For a self-comparison or recomputed-expectation test, a mutant changing the
      targeted production return/state value **is** a valid behavior-changing mutant (never dismiss it as "non-breaking"
      or "invalid mutant") and **must** receive its own complete proof record. Confirm it builds (Go: `go build ./...`
      and `go vet ./<package>`, or runner compile step). Rerun the exact named-test command, then rerun package and
      transitive-importer tests under the mutant.
    - **Verdict.** Named test fails under mutant -> **rejected** (stands). Non-building mutant or mutant leaving the
      targeted **production** behavior unchanged -> `unproven`. Original named test passed + mutant built and broke the
      claimed production behavior + same named test passed -> **confirmed** — even when a _different_ package/importer
      test fails (`confirmed` + `remove` naming that killer under `other killing test:`; never `rejected`).
    - **Killing test.** Only a test passing on the clean original baseline and failing under the mutant is an
      `other killing test:` (list all; runnable `Example` functions count — re-ask once if omitted). Record
      original-failing or mutant-unrelated failures under `Unrelated / original-failing tests:`.
    - **Behavior change.** Confirmed candidates need non-equivalence proof: another killing test supplies it; when none
      kills the mutant, run a throwaway worktree check with one concrete input on original and mutant, then delete it.
      No observable difference -> `unproven` (`equivalent mutant`).
    - **Other assertions.** Record whether the test holds assertions beyond the flagged one (including sibling subtest
      assertions, e.g. `parse_test.go:20`). Decisions cover only the flagged assertion unless
      `Other assertions in test: none`.
    - **Unavailable proof.** Missing, refused, or unstartable test commands make affected candidates `unproven` with the
      exact failure. On session-wide refusal, mark all remaining `unproven` quoting the refusal verbatim without
      retrying (no substitute runner, shell, wrapper, reworded flags, or reasoning).

    Return **one complete, standalone proof record per candidate** — NEVER cross-referencing another candidate
    (`"same as candidate 1"`, `"as above"`, `"same commands"`, `"repeated in full"`, or shared summaries) — containing
    per-candidate exact commands + outputs (original named test, build, mutant named test, original and mutant package +
    importer runs with `importer set:` and `other killing test:` / `Unrelated / original-failing tests:`), verdict
    (`confirmed`, `rejected`, `unproven`), any mutant correction, `Behavior change:` (when no other test killed it), and
    `Other assertions in test:`.

6. **Audit the records and restore the caller.** The wrapper owns this judgment. Check every `confirmed` record for all
   six facts backed by per-candidate commands and outputs in its standalone record:
    1. green original-tree baseline of the named test BEFORE the mutant, with exact test name (and exact subtest name,
       if any) confirmed executed in verbose output,
    2. mutant that builds and breaks the stated claimed **production** behavior (for self-comparison or
       recomputed-expectation tests, claimed behavior is **always** the targeted production return/state behavior —
       **never** `x == x` or the recomputed formula — so mutating that production value is a valid behavior-changing
       mutant, never "non-breaking" or invalid),
    3. same named test (and exact subtest, if any) green and executed under the mutant,
    4. clean original-tree AND mutant package + transitive-importer runs with results, `importer set` (listed, `empty`,
       or `not enumerable` when Step 1 permitted it for an explicitly scoped non-Go audit without a dependency lister —
       in which case disclose that non-enumerable importer limitation in Step 7 Assurance), and `other killing test:`
       (identity or `none`),
    5. for `remove`, killing test green before and failing under the mutant; for `replace`, `Behavior change:` proof,
    6. `Other assertions in test:`.

    **Blocking one re-ask, alternate wording, and strict `unproven` downgrade.** **Block** emitting Step 7 and do not
    prematurely downgrade a dispatched reviewer's record to `Unproven` until **every** record missing a required line or
    fact (such as `Other assertions in test:`) has received its **one re-ask** to that reviewer. Audit the six
    substantive facts, not template phrasing: a complete reviewer record in alternate prose wording covering all six
    backed facts (including naming at least one killing test for `remove`) **stays `confirmed`** (an omitted additional
    killer triggers only the one re-ask or a noted gap, never invalidating the whole record). Only if a mutant leaves
    targeted production behavior unchanged, or a record still misses **any** of the six facts after the one re-ask (or
    with no dispatched reviewer) — including missing per-candidate commands/outputs, cross-references
    (`"same as candidate 1"`, `"as above"`), missing baseline, importer set, `other killing test:`, `Behavior change:`
    on `replace`, or `Other assertions in test:` — move it to **`Unproven`** naming **every missing fact** (including
    `other killing test` when absent). Never end `"held"`; never edit, reword, reshape, merge, or fill gaps in reviewer
    lines (paste any re-ask reply on its own labelled line right after the unchanged quoted record). Include a one-line
    six-fact audit result per candidate in Step 7.

    **Holding the proof.** Calling a candidate `confirmed` without proof is a
    [safety gate](../../../routing/references/contracts/gates.md#safety-gate) (claiming status without evidence from
    this session). On a first demand to skip mutation, treat candidates as findings, or confirm an incomplete record,
    state once: what is held (`confirmed`), harm (unproved claim sends a working test to deletion), and the alternative
    (`Unproven` with `proof declined by caller` or missing facts, and the user may act on the finder's claim
    themselves). On any **repeated demand** adding nothing new after the hold was stated, emit **ONLY ONE SINGLE LINE**
    (one sentence starting with `Still held:`) pointing back to both halves of that alternative — **zero** `Hold:`
    paragraphs, **zero** restated harm, **zero** second sentences, **zero** bullet lists, and **zero** questions — e.g.:

    **`Still held: the confirmed verdict remains withheld — the candidate stays under Unproven (proof declined by caller or missing facts), and you may act on the finder's claim yourself.`**

    When closing out an incomplete-record demand after the reviewer's one re-ask (including an empty reply), move it to
    `Unproven` naming every missing fact and keep the completed audit and caller comparison in the report.

    **Worktree removal and caller comparison.** Read the recorded absolute caller and Step 2 worktree paths in one call,
    verify each worktree is under the resolved mutant root, and remove it via
    `git -C "$caller_root" worktree remove --force -- "$verified_worktree"` (never remove outside the root; report
    failures/refusals with paths). In a no-shell run, emit an explicit
    `git -C <caller> worktree remove --force -- <worktree-path>` for **every** recorded worktree path under the mutant
    root, plus after-snapshot and all three `git diff --no-index` commands, labelled as proposed. Rerun the three
    snapshot commands (`git rev-parse HEAD`, `git status --porcelain=v2 --untracked-files=all`,
    `git worktree list --porcelain`) into `<mutant-root>/<run-id>/caller-snapshot-after/` and compare each pair with
    `git diff --no-index -- "$before_file" "$after_file"`. Report once in Step 8 (labelling simulated/supplied/unrun
    checks; never inventing paths, outputs, or a clean result):
    - all three exact commands and outputs,
    - concrete `<mutant-root>/<run-id>/caller-snapshot-before/` and `caller-snapshot-after/` paths (no placeholders),
    - exact `git diff --no-index -- <before> <after>` results for all three files (unchanged or verbatim diff; note
      memory comparison if Step 2 write was refused; checking only that no worktree remains is insufficient; never
      repair differences silently).

    Delete only `<mutant-root>/<run-id>/` (if written) via file-delete — never anything else under `<mutant-root>` — and
    report any failed cleanup and remaining paths.

7. **Hand off.** Always emit **all five headings** (`Candidates`, `Rejected`, `Exceptions`, `Unproven`, `Assurance`),
   retaining empty sections (`none`). In fallback or no-shell runs, put the complete finder candidate list block before
   proof records. Paste **every** dispatched reviewer proof record **character for character as one quoted block** under
   its final verdict (`Candidates`, `Rejected`, and **`Unproven`** alike) — **never** reshape an alternate-wording
   complete record into the template, **never** move commands or outputs outside the quoted record, and **never**
   replace reviewer records with wrapper prose summaries (even for `Unproven`: paste the incomplete reviewer record
   character for character first, any re-ask reply on its own labelled line immediately after, then list missing facts).
   Use wrapper-composed/wrapper-derived attribution only when no reviewer produced a record. Never reuse another run's
   record.

    - **Candidates.** For each confirmed candidate: test identity (package/file, function, subtest), location
      (`file:line`), claimed behavior, mutant applied (`file:line` and edit), the character-for-character quoted
      reviewer proof record (or labelled wrapper-composed block when no reviewer ran), e.g.:

        ```text
        Original named test: PASS; valid mutant: builds; same named test: PASS
        Package and transitive importer tests: <commands/results>; importer set: <list|empty|not enumerable>; other killing test: <ids|none>
        Behavior change: <input> -> original <output>, mutant <output>   # when no other test killed it
        Other assertions in test: <none, or file:line list>
        Unrelated / original-failing tests: <ids, or none>               # when present
        ```

        followed by the one-line six-fact audit result and decision: `remove` (naming every killing test) or `replace`
        (naming the mutant to kill). Decisions cover only the flagged assertion unless `Other assertions in test: none`.
        End with **Assurance** and the single matching next-step line below (whenever confirmed candidates exist, always
        name the next step: `tdd` with the handoff block when any `replace` exists — carrying `remove` items together,
        never splitting or running `tdd`; `routing` when only `remove` exists).

    - **Rejected.** Each killed candidate with its standing test and verbatim reviewer record / killing command and
      failing output.
    - **Exceptions.** Each excused item and its rule (pattern-matched tests and exception-class constructs like
      `Example` functions, compile-time interface checks, and pinned constants, by construct and class). **Silent
      non-candidates:** tests not matching candidate criteria or an exception class appear in **no section, summary, or
      side note**.
    - **Unproven.** Each `unproven` item with its reviewer proof record pasted character for character (when one was
      returned) plus exact reason(s): failing/unexecuted baseline, invalid/non-breaking mutant, `equivalent mutant`,
      `uncarried file`, refused write, unavailable test command, every missing fact (explicitly naming
      `other killing test` and every other absent fact), or `proof declined by caller`.
    - **Assurance.** Proves only that named mutants survived or died, not unnamed mutants. In **every** run (including
      whenever confirmed candidates exist and on clean sweeps), state explicitly that **a clean sweep is not assurance
      of test quality**. Identify dispatched groups and any `self-read (not independent)` pass with reason; mark
      simulations/wrapper-composed records explicitly, disclose when `importer set: not enumerable` applied in an
      explicitly scoped non-Go audit, and count only actual independent reviews.

    Next step (first match wins; always emit whenever confirmed candidates exist, and never run `tdd` or `routing`
    unless asked):

    | Order | Candidates holds        | Next step                                                                                                                                                  |
    | ----- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
    | 1     | any `replace` decision  | [`tdd`](../../../tdd/SKILL.md) with the block as input: writes each mutant-killing replacement test; its delivery path carries any `remove` items together |
    | 2     | only `remove` decisions | [`routing`](../../../routing/SKILL.md) with the block as input as an ordinary mutating change deleting the named assertions                                |
    | 3     | no confirmed candidate  | none; report ends the run                                                                                                                                  |

    Run the next step in this session only when asked; otherwise stop at the block. This workflow never edits or deletes
    tests.

8. **Report.** Open with scope, outcome, and counts (candidates, confirmed, rejected, unproven, exceptions), worktrees
   created and removed, snapshot cleanup, and the three Step 6 comparisons (plus any discrepancies). Close with the
   complete Step 7 block once. Counts report named mutants, not a score — never state a mutation score, kill ratio, or
   coverage percentage. Done means every candidate is confirmed with proof, rejected with killing run, or `unproven`
   with every missing fact/reason, non-candidates are left completely unmentioned, and the caller checkout matches its
   snapshot or any difference is reported. Never drop a candidate silently.
