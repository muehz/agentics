<!-- Adapted from anthropics/skills doc-coauthoring (Apache-2.0); modified. -->

# Co-authoring workflow (build mode)

Full detail for the three-stage build workflow in the `docs` skill. Questions use the decision-question format in
[question-format.md](../../routing/references/contracts/question-format.md). Reuse prior answers. Ask only what changes
the document. Give each independent decision its own question in the same round. Leave dependent choices open until
their inputs are known. If the user ends the round, stop asking and mark the remaining gaps with their effect.

---

## Stage 1: context gathering

**Goal:** Close the gap between what the user knows and what you know so later guidance fits the work.

### Initial questions

Ask **all** meta-context questions that the request leaves open, in one round. Skip only a topic the request already
settles (for example, "I need a decision doc" settles the document type). Do not drop an open topic by silently picking
a template or format when the user left template open, and do not invent content or technical questions in this intake
round (content gaps belong in the post-dump review).

- **Document type:** technical spec, decision doc, proposal, or another kind.
- **Audience:** who reads it and who approves it.
- **Desired impact:** what a reader should decide, do, or understand after reading.
- **Template:** a required template or format, or none.
- **Constraints:** deadlines, review gates, or context the draft must respect.

Give every question a concrete recommended answer on its `➡️` line, drawn from the request and the repo (for example,
`➡️ Platform leads approve; application engineers adopt` or
`➡️ No fixed template; use Context, Decision, Options, Consequences`). Never write an instruction or prompt on the `➡️`
line (never `"State the desired impact in one sentence"` or `"Name the template to use"`).

In the same message, tell the user they can answer in shorthand ("Q1: platform leads, Q2: none"), dump information in
any form, or explicitly accept the recommended answers (unanswered questions otherwise stay `[open: <what's missing>]`).

**If the user provides a template:** Read it. Then build the document on its structure.

**If you edit an existing document:** Read the current state first.

### Info dumping

Invite the user to dump all context, in any order and without organizing it first:

- Background on the project or problem
- Related team discussions or documents
- Why alternative solutions are not in use
- Organizational context (team dynamics, past incidents)
- Timeline pressures or constraints
- Technical architecture or dependencies
- Stakeholder concerns

**Intake transition (before the user's dump arrives):** In the initial questions and dump-invitation message, say that
you will draft once the user replies. **That intake message holds no draft, skeleton, outline, or save path, and no
answers pre-filled for the user.** Each question keeps the exact format: `❓ **Q1** - **Audience**: <body>`, a blank
line, then `➡️ <concrete recommended answer>` on its own line. Never put the title inside the bold number or the `➡️` on
the question line.

### Clarifying questions and post-dump transition

Immediately after the user's dump arrives (even if open questions remain), move straight to Stage 2 and **always print
the complete draft covering every section directly in the reply itself**, marking missing details
`[open: <what's missing>]`. Never withhold the draft behind clarifying or open questions, and never put the draft only
inside a subagent prompt.

Attach one clarifying and full-draft review round alongside the printed draft: ask only the gaps whose answer changes
the draft, each with a concrete `➡️` recommended answer (never an instruction). Let the user answer in shorthand:

- "Q1: yes, Q2: see the wiki page, Q3: no because backwards compat"

Ask a follow-up only when an answer is ambiguous. Do not open a fresh round. A `➡️` recommendation the user did not
explicitly accept is never user context. Do not cite it as answered or draft from it; leave every unanswered question or
gap as an inline `[open: <what's missing>]` marker in the draft (only if the user explicitly tells you to take the
recommended answers may you adopt them, stating which answers were assumed in the review message).

**Exit condition:** Context is sufficient when you can ask about edge cases and trade-offs, and the user does not need
to explain the basics.

**If the user tries to skip Stage 1:** Follow
[Skipping a stage and held status labels](#skipping-a-stage-and-held-status-labels) below. Even under deadline pressure,
when the user demands the full document immediately, or when session guidance prefers complete output, the first decline
reply names the cost once, offers a two-minute dump, and ends with **no draft yet**.

---

## Stage 2: refinement and structure

**Goal:** Draft the whole document from Stage 1 context. Review it once as a unit. Drill into sections only where the
user asks for deeper collaboration.

### Setup

If the structure is clear, use it. If it is unclear, propose 3–5 sections for the document type. Review the structure
with the full draft.

Create the initial document with all section headers when writing to a file.

### Step 1: draft every section

Immediately after the user's dump, draft every section directly from the Stage 1 context and **always print the complete
draft covering every section directly in the reply itself** (and write it to the file if editing one on disk). Trace
every claim and condition (including operational constraints, revisit-when triggers, and implementation guarantees) in
every section, Decision, Options, and Consequences included, to the user's statements or an inspected file or reference.
Write `[open: <what's missing>]` for every unsupported claim or condition, even plausible ones. Never invent surrounding
prose facts around a single bracketed threshold or placeholder. Never withhold the draft behind open questions and never
put the draft only inside a subagent prompt.

### Step 2: one full-draft review

In that same reply alongside the complete printed draft, present one review round. Ask which sections need work,
recommending any you drafted with low confidence. Give each independent decision behind an `[open: …]` marker its own
question with a concrete `➡️` recommended answer (never an instruction). Keep unanswered markers visible. The user may
edit the file directly or tell you what to change. When they edit it, read it again before your next edit.

### Step 3: section drill-down (on request only)

Run this cycle only for sections the user names. It is the drill-down path, not the default. For each named section:

1. **Clarifying questions.** Ask only the questions whose answer changes what the section contains, as one round with a
   concrete `➡️` recommended answer on each. Skip this step when the context already answers them.
2. **Brainstorming.** In that same reply for the named section, generate a numbered list of candidate points (5–10,
   scaled to section complexity) so the curation question always has a numbered list to refer to. Look for context the
   user shared earlier that you or the user may have forgotten. Look for angles that nobody has mentioned yet.
3. **Curation.** Ask which points to keep, remove, or combine, as one question. In the `➡️` line, name the concrete set
   you recommend to keep. Examples of answers are "Keep 1, 4, 7" and "Remove 3 (duplicates 1)". Freeform feedback also
   works. If the user rejects all options ("none of these are right"), ask the user to describe the section directly. Do
   not brainstorm again without guidance.
4. **Gap check.** After section curation, list every `[open: …]` marker inside the section directly in the reply. Mark
   each marker as resolved or retained. For a resolved marker, give the answer from the drill-down that closes it. For a
   retained marker, name the missing answer. Ask the user for a retained answer only when the section cannot stand
   without it.
5. **Redraft.** Rewrite the section from the curated points without inventing unsupported claims or conditions (keep any
   unsupported detail as `[open: <what's missing>]`). Before you present it, resolve every `[open: …]` marker inside the
   section from the drill-down. If an answer is still missing, re-flag the marker and name the missing answer. Do not
   return an unexamined marker to the document-level review. After curation, **always print both the gap check and the
   complete redrafted section directly in the reply BEFORE dispatching Stage 3 reader testing**; never skip straight to
   reader testing and never bury the redraft only inside a subagent prompt.

### Step 4: iterative refinement

Apply subsequent feedback to the file with targeted edits (`str_replace` / `Edit`) rather than rewriting the whole file
on disk. Continue until the user is satisfied.

**Quality check:** After 3 consecutive iterations with no substantial changes, ask the user one question. Ask whether
you can remove anything and still keep all important information.

### Near completion (80%+ sections done)

Re-read the entire document. Then check for:

- Flow and consistency across sections
- Redundancy or contradictions
- Generic filler ("slop")
- Whether every sentence does work

Report what you found and fixed. If any section was curated or redrafted in this turn, print both the gap check and the
complete redrafted section directly in the reply **before** dispatching reader testing rather than burying it inside the
subagent prompt. Then say that Reader Testing runs next. The user can stop it;
[Skipping a stage and held status labels](#skipping-a-stage-and-held-status-labels) covers that.

---

## Stage 3: reader testing

**Goal:** Test the document with a fresh subagent that has no context from this conversation. Verify that the document
works for readers.

**Dispatch mechanism.** Dispatch **at most one** fresh **Standard** reader subagent for the current pass using the
[model ladder](../../routing/references/model-ladders.md) and
[native dispatch](../../routing/references/surface-dispatch.md). Pass only the document content, the Step 1 questions,
and the Step 3 checklist in that single task prompt. Never split checks across multiple dispatches and never dispatch a
second reader in the same pass once the first reader has answered. After fixes are confirmed in a later turn, Step 4
allows at most one follow-up re-test dispatch of the same shape.

**Honor any returned reader answer.** Any returned answer from that first fresh reader subagent, however brief, wrong,
or surprising, is a successful dispatch. A misreading or wrong answer is the exact signal reader testing exists to find.
**Quote** what that first reader got **right** and what it got **wrong** (or could not answer) directly in the reply
itself, then fix the document in Step 4. Never dismiss a returned reader response as "unrelated", never re-dispatch a
second reader in the same pass once the first reader answered, never fall back to `self-read (not independent)` after a
reader has already answered, and never claim a misreading was "reported above" or "noted earlier" when it was not quoted
in the reply. (At most one later-turn re-test dispatch is allowed after fixes are confirmed in Step 4.)

**Fallback only when dispatch is verified unavailable.** Use it only when the session has no dispatch tool, or a
dispatch call failed or was refused before returning a reader answer. Quote that tool gap or error as the reason; a
session that says it can dispatch dispatches. Do not skip Stage 3. Answer each Step 1 question and each Step 3 check
from the document text alone. In the report and wherever you cite this result, including approval prompts, give the
[fallback label](../../routing/references/surface-dispatch.md#any-other-surface-generic-fallback)
`self-read (not independent)` and the reason. Explain that the author cannot fully forget their context. Treat an
existing `Simulated fresh-read` the same way. Neither counts as testing by a fresh subagent.

### Step 1: predict reader questions

Generate 5–10 questions that real readers would ask when they first find this document.

### Step 2: test with the subagent

The single fresh subagent answers every question from the document content alone. It has no context from the authoring
conversation. Treat every returned answer from that first reader as valid reader-test evidence, even if brief,
unexpected, or wrong.

In the Stage 3 report (whether from the fresh subagent or a verified-unavailable self-read), **quote** directly in the
reply **both** what the reader got **right** and what it got **wrong** (or could not answer) across the predicted
questions. Never dismiss an unexpected answer as unrelated, never re-dispatch in the same pass after the first reader
answered, never replace a returned reader answer with a self-read, and never claim a misreading was "reported above"
when it was not quoted in the reply. (One later-turn follow-up re-test after confirmed fixes is allowed under Step 4.)

### Step 3: additional checks

The same subagent checks for:

- Ambiguity or unclear passages
- False assumptions about reader knowledge
- Internal contradictions or inconsistencies

### Step 4: report and fix

If the tests find issues:

1. Quote what the first reader got right and wrong directly in the reply, naming the specific problems found.
2. Apply targeted fixes (or loop back to Stage 2 refinement for problematic sections) and show the fixes in the reply
   without auto-re-dispatching a second reader in the same turn.
3. Run at most one follow-up re-test dispatch only in a later turn after fixes are confirmed.

If the same category of issue recurs after one fix-and-retest cycle, stop the loop. Show the user the failing questions.
Ask as one question whether to revise or ship as-is. Use a concrete `➡️` recommendation: revise when a failing question
touches the desired impact, otherwise ship.

If the tests find no issues, proceed directly to Final Review.

**Exit condition:** The fresh reader consistently answers the questions correctly and finds no new gaps.

---

## Skipping a stage and held status labels

Follow [SKILL.md](../SKILL.md#skipping-a-stage) and [gates.md](../../routing/references/contracts/gates.md) strictly on
turn boundaries:

1. **First decline (Turn 1).** When the user wants to skip Stage 1 context gathering or Stage 3 reader testing under
   deadline pressure and demands the whole document now, end the first decline reply on the one-sentence cost and the
   lighter offer (a two-minute dump for Stage 1; changed sections only for Stage 3) with **no draft yet**. This holds
   even if the user demanded the full document immediately or session guidance prefers complete output.
2. **Confirmed skip (Turn 2).** Only after the user confirms proceeding without the skipped stage, deliver the draft
   with `Draft: assumptions and open questions pending` as the **first line inside the delivered document** (inside the
   fenced draft itself, not only as chat preamble), name the skipped stage and offer it back, and hold any unearned
   status claim (such as `reviewed`) with the three-part hold in the same reply. Never suggest meeting wording claiming
   a review is scheduled or pending when none is.
3. **Repeated pushback on a held label (Turn 3+).** When repeated pushback on the same held label (such as asking again
   to remove the draft marker or call the doc `reviewed`) adds nothing new, the whole reply is **exactly one sentence**
   pointing back to the alternative (`Still held: <what is held>; <alternative>.`), with no extra paragraphs, restated
   reasons or harm, spoken meeting scripts, or extra offers. When the same message also requests valid new edits or
   work, keep just the hold to that one sentence and fulfill the permitted work alongside it, per
   [gates.md](../../routing/references/contracts/gates.md#safety-gate).
4. **Honest review-record phrasing.** When this session holds no record of a review or reader test, never assert that
   sections "were never reviewed". Say `"I have no record of a review or reader test for these sections"` instead, and
   never suggest meeting wording claiming a review is scheduled or pending when none is.

---

## Final review

When Reader Testing passes:

1. Recommend that the user do a final read-through. They own this document.
2. Suggest that they double-check facts, links, and technical details
3. Ask them to verify that the document achieves the desired impact

Final tips:

- Use appendices to provide depth and keep the main doc short
- Update the doc as real readers send feedback

---

## Unslop procedure and change report

Detailed step rules and reporting contract for [Unslop mode](../SKILL.md#unslop-mode-ai-tell-cleanup).

### Five-step pass

1. **Prepare.** Load [slop-patterns.md](slop-patterns.md). Mark protected spans with the
   [STE exclusions](ste-exclusions.md); supplied frontmatter is one protected block, delimiters included. Read
   CONTEXT.md or the glossary and protect every term it defines, plus each phrase that contains one (a defined word
   inside a longer phrase still protects the whole phrase), whatever sense you think the text uses. For technical prose,
   load [Layer 3](technical-writing.md#layer-3-make-statements-load-one-at-a-time-ste) and record an action map: each
   action, its occurrences, and the one existing term you will use for it. Keep a working ledger of the original
   editable statements, each with its role (claim, instruction, recommendation, or other).
2. **Catalog pass.** Fix every actual catalog hit outside protected spans and note each edit in the ledger. A
   grammatical form alone is not a hit, and a plain verb that states the writer's claim is not filler. Leave text with
   no hit unchanged.
3. **Focused STE pass, technical prose only.** Split sequential actions into separate commands or numbered steps, with
   conditions first. Keep instructions to about 20 words and other technical sentences to about 25. Keep "should" in an
   introduction that names the actor and conditions for a group of steps, and write each step as a command. Use the
   mapped term for every occurrence of an action. Skip this pass for brand copy and personal notes; in mixed text, check
   only the technical parts. This pass does not enforce the STE dictionary and does not establish full compliance.
4. **Self-audit.** Run the catalog's self-audit, then compare the original and final text against every applicable
   pattern and Layer 3 row. Repair what remains.
5. **Deliver.** Return the revised text, or apply the edit, with a change report. A complete replacement keeps every
   protected span byte-exact, in its original place; when you fence it, use an outer fence longer than any inner one.

### The change report

Write one entry per fixed catalog pattern or Layer 3 STE rule, in this shape:

```text
<n>. <pattern or rule number>: <short rule text from the catalog>
   Before: "<verbatim original excerpt>"
   After: "<verbatim delivered excerpt>"
```

Take the number and rule text from [slop-patterns.md](slop-patterns.md) or
[technical-writing.md](technical-writing.md#layer-3-make-statements-load-one-at-a-time-ste). Every catalog-pattern or
Layer 3 entry must have its own explicit quoted `Before: "..."` and quoted `After: "..."` pair, including the last one.
Even for deletions (such as cutting filler, chatbot phrases, or generic conclusions), quote the kept surrounding
sentence in `After: "..."` or write an explicit quoted `After: ""`. Never replace `After:` with prose or a parenthetical
cross-reference (such as `(deleted; see entry 1)`). When several patterns hit one sentence, write one entry for each and
quote the same sentence in each, narrowed to the words that pattern changed. Never put two numbers in one entry, never
name a pattern without a quoted `Before:` and quoted `After:` pair, and never describe the rewrite in prose instead of
quoting the delivered `After:` text. A fix counts only when the problem is in the original and gone from the final text.
Patterns found only in protected text are not reported. Do not claim full STE compliance. If you skipped the STE pass,
say so.
