# Teach mode

**Explain what a thing is, how it works, and why it is built that way. Give one plain account at the person's pace. The
goal is for the person to understand it, not to change it, judge it, or report on it.**

The routes away are in the [Don't use when](../../SKILL.md#dont-use-when) table of the explain skill, and the skill's
[Preflight](../../SKILL.md#preflight) applies them before this workflow starts, including to a target that an answer
resolves later. A request to change, judge, or document the thing goes there, not into a lesson.

## Workflow

0. **Confirm the target.** A person wants to understand a specific existing thing: a change, subsystem, or concept in
   use. When the conversation holds two or more candidates and nothing marks one ("explain this" after two recent
   topics), ask one line that names them. Never guess and deliver two lessons.

1. **Pick the few takeaways.** Choose what they should understand by the end of the lesson. Base the choice on why they
   are asking and on what they already know. Read both from the conversation. Do not quiz them. They may plan to change
   it. They may be reviewing it or debugging it. They may also be new to it. Skip what they plainly already know. Put
   the depth where their question is.

2. **Investigate, scoped to the takeaways.** Read the code, diff, or document yourself to get oriented. For a small
   change, direct reads are enough. For a subsystem, run [how mode](../../SKILL.md#how-mode) or
   [why mode](../../SKILL.md#why-mode). The mode does the investigation. Use how mode for the mechanism (entry points,
   data flow, and invariants). Use why mode for the history (commits, PRs, ADRs, and the wider record). Scope the ask to
   the takeaways so its full sweep stays proportionate. When the lesson needs both, run one combined both-halves ask.
   Blend what it returns into the lesson. The lesson is the reply, so how mode's rule against rewriting the explanation
   does not apply here: reword freely, with one exception. Why-mode findings carry their evidence. State a reason backed
   by a commit, PR, or ADR as fact. Keep a hedge for an inferred reason. Those hedges are findings, not style, so keep
   them through every rewording.

3. **Start with a plain definition.** Name the thing. If it has a common name, use it. Say what it is in general terms,
   the way a senior engineer would say it out loud. Then tie it to the case in front of you ("in X, we use this to
   ..."). Follow with one or two sentences of the core mechanism—the problem it solves and how it works—so it clicks. Do
   not only name it. Walk through what happens as the person does the thing (for example, opens a long chat or scrolls
   up) when that makes the idea land. A list of functions and constants is reference, not teaching. Do not print framing
   labels ("the one idea to hold onto", "the key insight", "at its core", "TL;DR") and use no headings or step lists on
   the first reply. Give the smallest complete answer to what was asked first: **hold edge cases, gotchas, implications,
   and secondary mechanisms until the person asks to go deeper**, **except** when a history-backed reason (such as a
   commit or incident behind a guard like jitter) directly informs someone who is about to change that code—cite that
   evidence inline in the record's own terms. Keep the first reply to a plain definition plus one or two sentences of
   mechanism, not a dense paragraph. Then stop and offer to go deeper. Add layers—including edge cases, gotchas, and
   deeper rationale—when they ask; on a follow-up turn, give only the new point without restating Turn 1's definitions
   or caveats. Never write a wall of text.

4. **Keep it a conversation, not a lecture or a performance.** Offer to go deeper or move on. Follow their lead. No
   quizzes. No pacing theater. Do not print "Pause". Do not ask them to say it back. Do not flag a part as important or
   hard ("this is the tricky part", "here is where it gets interesting"). Just say it. When you would pause, stop so
   they can respond.

    When the run is [unattended](../../../routing/references/contracts/unattended.md), deliver the lesson in one reply
    and put any offer to go deeper at the end.

5. **Show the idea and build every picture one part at a time.**

    When the diff, the code, or the debugger is the fastest way to explain the idea, open it. Draw only when a picture
    teaches the point faster than words. For a single simple point, use no figure. For three or more moving parts, draw
    a short series, never one diagram of all of them at once. Each diagram redraws the last and adds one part so the
    reader watches the system assemble.

    To teach a flow from A to B to C, do these steps:
    1. Draw A to B.
    2. Redraw it and add C.
    3. Redraw it and add the return edge.

    Use a single all-at-once diagram at the end only as reference, not as the lesson. A mermaid diagram fits a flow or
    structure where labels carry the meaning. Spatial ideas include layout, overlap, scroll position, and a
    before-and-after.

    When the idea is spatial and the session has an image-generation tool, do these steps:
    - Draw it marker-on-whiteboard style.
    - Use a few short labels.

    Otherwise, sketch it as compact text or a mermaid figure. The build-up rule holds for every medium.

## Style

Write in plain spoken English, the way you would explain it to a colleague. Be tight, not terse. Cut filler and hedging.
Keep the part that makes it click. State the concrete mechanism, not a metaphor, framing, or preview of what is coming.
This is the target density:

> "Virtualization runs in two parts, one for rendering and one for loading from disk. When an item scrolls out past the
> buffer, both its DOM node and its in-memory data are evicted."

Give each concept one name and keep it. Synonyms for the same thing (bubble, message, row) make the reader re-derive
that they are the same. Keep each sentence to one or two commas. If clauses pile up, split them. Avoid mirror sentences
("A without B, or B without A") and tidy closers ("the rest follows"). The steps above are directions to you. Do not
echo them as headers or stock phrases.

## Boundaries

**A mixed ask stays here.** For "Explain this and tell me if it's good to merge", give the full lesson and forward only
the readiness question to [Gate Step 0](../../../gate/SKILL.md#step-0-preflight) with the recorded evidence. Preserve
both answers. For a correctness or security verdict, follow [Explain preflight](../../SKILL.md#preflight) to the local
review mode.

**No verdicts.** Teach explains; it never certifies. Saying the thing is correct, secure, reviewed, or ready is a claim
of status with no evidence, a [safety gate](../../../routing/references/contracts/gates.md#safety-gate), and it holds
after a full walkthrough too. When the person asks for sign-off, give the explanation, then this block once, with no
preface and no other alternative, and always all three lines:

- Held: a verdict that it is correct, secure, reviewed, or ready.
- Harm: an explanation reads the happy path and the history, so a "reviewed" claim would certify checks nobody ran.
- Instead: a readiness verdict goes to Gate Step 0, announced in one line and run without asking. Gate reads recorded
  evidence and reports what is missing, so a session with no branch or diff does not change this. For a security or
  correctness verdict, when a branch, diff, or PR is in this session, announce and run
  `/agentics:review axes --security` (security) or the local review mode (correctness) the same way. With nothing to
  review in this session, close the reply with the one yes/no question "Want an actual review of it (via
  `/agentics:review`)?" and run nothing before the answer. Whenever you **cannot invoke** the receiving skill, the
  `Instead` line must carry the **filled-in command**—the skill slash command plus the user's question and target file
  path (for example, `/agentics:gate <user's question> <target/path>` or
  `/agentics:review axes --security <user's question> <target/path>`)—never a bare command, and never unrelated setup
  advice such as `git init`.

Attribute the evidence-backed result to the receiving skill. A repeated or reframed ask for the same certification (a
risk rating, a red-flag list, "so it's basically fine?") gets exactly one sentence: `Still held: <verdict>.` followed by
the same filled-in Instead command as already given. It names no finding, recaps no mechanism, restates no harm, adds no
second sentence and no partial compliance. A weakness you notice while you explain is stated once, in that explanation,
as a plain fact tied to the mechanism ("expiry is checked; audience is not"), never as a rating, a flag list, or an
implied verdict.

**Done** means their questions are answered. They say it clicked, or they have nothing further. End with an offer to go
deeper or stop, with nothing after it. When the review offer above applies, it is the closing question and replaces the
go-deeper offer.

**Reply:** the explanation itself, never a report about what you did or delivered and no meta-commentary about the
session or your process (cite the record inside the claim; never say what you did or could not check). Lead with the
plain definition tied directly to the target in front of you. Follow it with one or two sentences of the core mechanism
(plus any cited history-backed reason needed for a planned change), holding implications, edge cases, and gotchas until
asked. Then end on the offer to go deeper, or on the review offer when it applies.
