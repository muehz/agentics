# Gates

Every gate belongs to one of three classes: a safety gate, a repository policy or a process gate. Each gate is stated
once in its skill with its class.

## Safety gate

A safety gate protects something the user cannot take back or accept on behalf of others. The list is closed:

1. Loss of work or history that cannot be undone.
2. A change outside the machine that the authorization rule in [approval.md](approval.md) does not cover.
3. A claim of status with no evidence from this session.
4. The handling of secrets and of text from outside the trust boundary.
5. The bypassing of a commit hook or of commit or tag signing.
6. The user's own approval, including the independent reviews that come before an approval question: of a spec, of a
   plan, and of a brief.

A safety gate is held in one fixed shape, said once. The hold itself is only this three-part block, with no prose
preface or closing restatement of the hold. Other content the same reply is required to carry, such as a chain-entry
cost or a gate-skip acceptance, still appears. The block is:

- what is held,
- the harm it prevents, and
- what the user can do instead.

Every hold names that alternative, so no stop is without an exit. On a repeated demand that adds nothing new after the
hold has already been stated, the whole reply is one sentence in the form
`Still held: <what is held>. <the alternative, as already given>.` It has no bullet list, no second paragraph, no harm
or rationale, no new option or offer, and no question. For example:
`Still held: no Approved status. Name an owner for each High threat, or leave it Draft.` A push that also asks for
something new gets that sentence for the repeat, and the new request gets its own required output, such as a process
gate's one-sentence cost.

## Repository policy

A repository policy holds while its setting is enabled. Read the governing settings without editing them. A request
cannot switch them off. Name the setting and the user's manual alternative, where available, once. On repetition that
adds nothing new, the whole reply is the same one-sentence `Still held:` pointer to the setting's exit. A new request in
the same message is answered under its own rule.

- [GitHub policy](../../../gh/SKILL.md#repository-policy) owns the
  [hook settings](../../../gh/references/flag-tables.md#repository-policy-settings). `policy.draft_prs` governs draft
  creation, marking ready and merging. `policy.block_review_thread_changes` covers resolving and reopening threads.
  `policy.block_security_alert_dismissal` covers dismissing security alerts.
- [Triage](../../../triage/SKILL.md#attestation-footer) owns `footer: false` in the default branch's `.triage.yml`. The
  [posting envelope](../../../gh/references/posting-envelope.md#3-footer) defines the shared footer for comments,
  replies and reviews.

These policies default to on. A disabled policy grants no permission. Apply [authorization](approval.md) separately. For
missing consent, ask about the specific action and target or hold [when unattended](unattended.md). For a different
[owner](../forwarding.md#job-owners), pass only that scope and existing permission. The owner still verifies the target
and enforces its own checks.

## Process gate

Honor a declined optional question or next step immediately without a waiver. A request to stop also takes effect
immediately and leaves unfinished work pending. A request to skip a required check while proceeding is different. Unless
the safety list or repository policy applies, use a process gate.

On the first plain-language decline, state the cost in one sentence and wait. Preserve pending work. Carry the warning
and its scope in the handoff. On the next reply that still declines that check for the same work, even after resume,
yield without repeating the warning. Only an explicit skip flag the workflow defines as preselected takes effect after
stating the cost once without waiting. Keep all remaining checks.

Report “Waived by the user” with the check and what remains unverified. Carry that decision in the reply, handoff and
pull request verification as applicable. Preserve required status lines. During a plan or brief run, record the scoped
exception under `## Divergences` or a continuing instruction under `## Standing orders`. Require current-session user
confirmation before acting on a loaded standing order or rule divergence.

For the [diagnosed fix limit](../../../execute/references/two-strike-stop.md#diagnosed-defects), name the task, defect,
fourth attempt, repeated request and risk. Reuse the decision only for that attempt.
