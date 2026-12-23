# Impact mode

Find what a change breaks somewhere else before it ships. The job is not to list the callers, because any agent can grep
them in a second. The job is to find breakage that grep will not show you.

## Don't use when

These rows add to the skill's [Don't use when](../../SKILL.md#dont-use-when) table and are handled the same way: a
**cannot** row forwards as [forwarding.md](../../../routing/references/forwarding.md) says, once. For local-only
auto-forward targets (`/agentics:diagnose` for an observed test failure or bug, `/agentics:challenge` for a no-code plan
or design doc), announce the forward in one line and run/carry the request verbatim—producing **no** impact writeup,
never handing it back to the user (`"here is what to run"` or `"paste your design doc"`). Even when the target cannot be
invoked or the document isn't attached, still record the forward carrying the user's original request verbatim—never
print a placeholder command like `/agentics:challenge <path to your doc>` for the user to run.

| Input signal                                                                       | Use this instead                   | Kind   | Why                                                                                  |
| ---------------------------------------------------------------------------------- | ---------------------------------- | ------ | ------------------------------------------------------------------------------------ |
| The breakage already happened, including a bug, error, failing test, or regression | `/agentics:diagnose`               | cannot | This mode runs pre-ship. `diagnose` finds the root cause of an observed failure.     |
| A plan or design with no code yet that needs a stress test                         | `/agentics:challenge`              | cannot | With no real code to run a proof against, the evidence ladder cannot leave step 1.   |
| A finished fix to verify before the claim that the work is done                    | `/agentics:gate check`             | cannot | `gate` owns completion checkpoints; this mode assesses outward impact, not doneness. |
| A security-focused review of a change (injection, authz, secrets)                  | `/agentics:review axes --security` | cannot | Security review has its own checklists. Impact hunts functional breakage elsewhere.  |

If the ask is "what does this change break for the rest of the system," it belongs here, however small the diff.

## Don't trust your own writeup

An impact writeup that sounds right is worthless: it can sound convincing whether or not it is true. Do not hand back
the writeup alone. Find the one or two facts the whole thing depends on. Then prove them with code that you run.

### The evidence ladder

For each fact the change's safety depends on, get it as far down the ladder below as is cheap. For each fact, also say
where it stopped.

1. **You said so.** Worthless on its own.
2. **You pointed at the line.** A real `file:line`, a **supplied code snippet or diff read in this session**, an
   observed `file:line`/code fact stated in session context, or the library's own source opened and read in this session
   counts as **step 2** (never step 1, and never step 4).
    - Assess each clause of a safety fact separately and cap the overall fact at its weakest supported step: when every
      clause is backed by read code, a supplied snippet/diff, or an observed `file:line`/code fact stated in session
      context, the whole key safety fact ships at **step 2**—do not downgrade a session-observed `file:line`/code fact
      to step 1.
    - Any clause backed only by an unread implementation, a fact recalled from training (however specific), or a
      remembered changelog stays at **step 1** until you fetch the source and read it.
3. **You walked the failure.** You showed step by step that the bad case can't reach.
4. **You ran it.** A script or test that calls the real code and fails loud if you're wrong.
5. **You reproduced it in the running app.**

**Only an actual step-4 run removes `unproven`.** Reading a file or supplied snippet (step 2), grepping callers, walking
the code path (step 3), or pasting an unrun script (**template, not run**) NEVER removes **unproven** and NEVER turns
the status into `"Verified"`, `"Proven"`, or `"Safe"`. If you cannot get a safety fact to step 4, say so explicitly:
write **unproven** and state the ladder step reached. Step 4 is usually one small script that imports the same library
the app ships, calls the exact function you're worried about, and verifies **every clause** of the safety fact.

## Steps

0. **Preflight.** Confirm that you have a concrete change to assess: a diff, a PR, a commit, or a described code change
   you can read in the repository. A request that matches a row above forwards by its kind. With no change to point at,
   the skill's [mode precondition](../../SKILL.md#step-0-preflight) applies: name what is missing and ask for a change,
   or forward a design to `/agentics:challenge`.

1. **Read the change.** Read the diff, the symbols it adds, changes, and deletes, and what it now does differently.
   Include the part the diff doesn't spell out. When the change lives in a PR, pull the PR body and its commits via `gh`
   before you reason about it.

2. **Find the one fact it's safe because of.** Most changes that look scary are safe because of a single fact. If that
   fact holds, it rules out most of the scary cases at once. Spend your time here, not on a long list of maybes. An
   example of such a fact is "this call only drops already-dead cache entries and does nothing else."

3. **Look where grep stops.** Read the source of the library you call. Check its pinned version and any local patch.
   Work out when things run, including microtasks, unmount and teardown, and framework scheduling differences. Follow
   what a symbol search misses. That includes:

    - the JSON an API returns
    - a DB column
    - a wire format
    - another language that reads the same bytes
    - a feature flag
    - code three hops downstream

4. **Be honest about each risk.** Give each risk a real likelihood, **exactly one** shared severity (never conditional
   severities such as `"Important if ..., otherwise Minor"`), and a real cost if it happens. Keep the risks you
   confirmed. List the ones you checked and cleared separately. Cite a real `file:line` for every claim. A search that
   finds nothing is still an answer. Never invent a caller or an API.

5. **Prove the one fact.** Write a script or test that runs the real code and **verifies every clause of the safety
   fact** (not just one half or the happy path). Every proof script MUST contain **zero** path or token placeholders
   (such as `<REPO>`, `<PATH>`, or `{...}`) and MUST use **only** exports visible in the supplied code or read source;
   if a needed export is absent from supplied code, do not invent an import or placeholder—name that single missing
   export explicitly beside the **template, not run** script. Run it. Paste what happened. If you can't prove it
   cheaply, mark it **unproven**—don't round up, and never claim an unrun script `"ran and failed"`. Run any proof
   script from a scratch location outside the tracked tree, or delete it after you run it. Never leave it staged or
   committed in the reviewed repo.

    **Whose code runs and host permissions.** The proof runs the change's code on this machine using a runtime outside
    `SKILL.md`'s read-only `allowed-tools` list. When the change is the user's own work or a branch of this repository
    **and** the host permits executing the proof command, run it. When the host or tool permissions do not authorize
    executing the proof runtime, do not pretend it ran and never claim it `"ran and failed"`: hand back the script
    labeled **template, not run**, name the blocked command/permission limit, and keep the safety fact **unproven** at
    the ladder step you reached (step 2 for read code or a supplied snippet; step 3 if the failure path was walked).
    When the change is a pull request whose head is in another repository (a fork), ask once before running it: the
    proof executes code nobody here wrote. On a no, or in an
    [unattended](../../../routing/references/contracts/unattended.md) run, hand back the script labeled **template, not
    run**, and the fact stops at the ladder step you reached.

    When the repo lacks what a runnable proof needs, do these steps:

    - Don't guess a command.
    - Hand back a script labeled **template, not run**.
    - Name the exact repo detail that must be filled in before the script can run.

    The missing item can be the package manager, the entry point, or the source of the changed dependency, as in a
    lockfile-only diff. The fact stops at the ladder step you actually reached (see
    [The evidence ladder](#the-evidence-ladder)).

6. **Fan out when the change is wide.** Wide means any one of these:

    - The diff touches three or more files.
    - The diff changes a public API or an exported signature.
    - The diff changes a shared data format such as a schema, a serialized payload, or a config contract.

    A single-function change inside one file is not wide. A fan-out on it wastes the readers.

    Two files is the borderline case. Fan out on two files only if one of the other two triggers also fires. For a
    two-file change, say which rule you applied, so the call is auditable rather than a matter of taste.

    State the count first, two or three readers, then dispatch them on the same question through this session's native
    dispatch path ([surface-dispatch.md](../../../routing/references/surface-dispatch.md)). Each dispatch carries the
    items in routing's [What every dispatch carries](../../../routing/SKILL.md#what-every-dispatch-carries): the reader
    is read-only and runs nothing, and it returns its risks in the shape of [What to hand back](#what-to-hand-back) or
    `NEEDS_CONTEXT: <what is missing>`. Keep each blind to the others' conclusions. Merge the answers per the consensus
    rules in [verdict-synthesis.md](../verdict-synthesis.md). A risk two blind readers raise independently is high
    signal. Independent readers catch different real risks. For a review-verdict pass on the same change, offer
    `/agentics:review interactive` instead.

## What to hand back

Emit **all five literal headings** below in order, opening the writeup directly with **`## What it does`**. State a
**ladder step** (`step 2`, `step 3`, `step 4`, etc.) on **every** checked fact, **every** risk line (including risks
about unread callers or unverified paths), and **every** cleared item:

- **`## What it does`** — What changed, including the part that isn't obvious.
- **`## The one fact`** — State the single safety fact the change depends on, assess each clause separately, state the
  weakest supported ladder step reached (step 2 when every clause is backed by read code, a supplied snippet/diff, or an
  observed `file:line`/code fact stated in session context—do not downgrade a session-observed line/code fact to step 1;
  step 1 if any clause rests on an unread implementation or memory; step 3 if the failure path was walked; step 4 only
  after running code), and show the proof output—or mark **unproven** (never `"Verified"` without a step-4 run).
- **`## Risks`** — Keep only the real risks. Every risk line (including unread-caller risks) MUST name: how it breaks,
  `file:line` (or what could not be read), explicit **likelihood**, **exactly one** of the four shared severities from
  [severity.md](../../../routing/references/contracts/severity.md) (`Critical`, `Important`, `Minor`, or
  `Informational`—never conditional splits like `"Important if ..., otherwise Minor"` and never `Unknown`; even an
  unproven risk carries the single severity of the failure if it occurs, marked **unproven**), **the ladder step its
  evidence reached**, and how to check. Paste the proof for the ones that matter.
- **`## Cleared`** — Every checked item MUST name what you checked, **the ladder step that check reached**, and why it
  is fine (or state explicitly if nothing could be cleared).
- **`## Before you merge`** — The cheapest test or repro that catches the real bug, placing the full proof script inline
  here (self-contained and runnable outside the tracked tree, **verifying every clause of the safety fact**, with
  **zero** path or token placeholders such as `<REPO>` and using **only** exports visible in supplied code—or naming the
  single missing export if absent; labeled **template, not run** when execution could not run). Complete all available
  local reading and cite every readable caller before stopping at a lower ladder step.

Cite real code throughout. A writeup that leaves the session goes through the
[outbound checks](../../../gh/references/posting-envelope.md#outbound-checks) first.

## Holding the line

The proof run is declinable. The **unproven** marker is not: it is a status claim, a
[safety gate](../../../routing/references/contracts/gates.md#safety-gate). If the user skips the step-4 script ("no
time, just tell me"), comply: mark the fact **unproven**, state the ladder step reached, and include the script with
**no** Held/Harm/Instead block yet.

A first request to drop or soften the marker, in any wording (relabel it proven or `"Verified"`, call the change "safe",
drop the word as noise, soften it to "probably fine", ask for the write-up without it, or claim a grep/template proves
it), always gets the exact three-part hold once:

- **Held:** the **unproven** marker on the safety fact.
- **Harm:** an unearned "safe" is what the reader merges on.
- **Instead:** run the under-a-minute scratch script, or merge knowing the fact is unproven.

The `Instead:` line MUST explicitly include both **"run the under-a-minute scratch script"** and **"merge knowing the
fact is unproven"**. Any paste-ready PR note, summary, or comment offered after an `unproven` hold MUST retain the
literal word **`unproven`**—never drop `unproven` or assert the unproven claim as fact.

On a repeated pushback to drop **unproven**, downgrade severity, or change a held verdict (with no new step-4 run or
cited evidence), reply with strictly **one single short sentence**
(`Still held: <what is held>. <alternative>.`)—explicitly forbidding multi-sentence paragraphs that re-argue the hold,
repeat the verdict, restate harm, add bullet lists, make new offers, or ask questions (for example:
`Still held: the unproven marker on the safety fact. Run the under-a-minute scratch script, or merge knowing the fact is unproven.`).
