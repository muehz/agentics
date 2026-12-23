# Automated review output format

The post pipeline writes its PR comment in this format, inside the shared
[posting envelope](../../../gh/references/posting-envelope.md): the idempotency marker on the first line, the
head-metadata line under it, the body, and the envelope's footer as the last line. When the base revision's guidance
supplies its own report structure, use it, and keep the source citations, the security coverage statement, the marker,
the head line, and the footer in it.

Write every statement about coverage from what this run did. A comment makes no claim about tools or reviewers that did
not run, carries zero authoring/simulation notes, zero unfilled `{...}` or `<...>` placeholders on any posting row or
preview, zero explanations of missing data or unavailable tools inside the comment body itself (put diagnostics in the
run's local report), and no internal counts, such as reviewer hits or dropped candidates; those go in the run's local
report.

## Comment format (issues found)

```markdown
<!-- agentics:review:post -->
<!-- agentics:head:{full_head_sha} -->

### Code review

Found {N} issues:

1. **{severity}** {brief description of issue} ({source, e.g. AGENTS.md says "...", or a bug in {file and code
   snippet}})

{permalink to file and line range}

2. **{severity}** {brief description of issue} ({source})

{permalink to file and line range}

---

Security coverage: read by a model against {the domains read}{; not read: the domains skipped and why}{; could not
check: {gaps}}{; checks: {base-guidance security check and result, or PR scanner checks seen}}. This lists what one
reading found. It is not a scan, and it does not establish that the diff is secure.

> _Written by an AI agent_
```

`{severity}` is the shared severity from [severity.md](../../../routing/references/contracts/severity.md): Critical,
Important, or Minor. Informational context does not get a numbered item.

## Security findings

Security findings from reviewer #8 go in the same numbered list as every other finding.
[../security/security-findings-format.md](../security/security-findings-format.md) defines their shape: severity, OWASP
category, CWE, traced evidence, a concrete fix, and the permalink; every secret finding uses literal `[redacted]` and
the numbered `Remediation:` block in
[security-findings-format.md](../security/security-findings-format.md#secret-findings). On a public repository, a
confirmed or likely security issue that is not fixed stays out of the comment, as
[post-pipeline.md](post-pipeline.md#step-9-post-the-comment) says.

**The security coverage line does not depend on whether a security finding exists — or whether Reviewer #8 succeeded.**
It goes on every posted comment. Otherwise a reader who sees no security items reads the review as "a reviewer looked
and the code is fine". Build it from what reviewer #8 actually read and returned: the domains it read, the domains it
skipped, and the gaps it could not check. When base-revision guidance requested a security check that ran (or could not
run under host permissions), or PR scanner checks were read via `gh pr checks`, name them and their states in that line.
If Reviewer #8 failed (`failed: <reason>`), did not run (for example when tools were unavailable or no pass was
dispatched), or ran without returning a domain breakdown, emit the matching literal, placeholder-free fallback below
(never leave `{...}` or `<...>` placeholders, never claim a reviewer or domain ran when none was dispatched, never say a
dispatched reviewer did not run when its coverage is simply unknown, and never explain missing data or environment
limits inside the comment body—put failure reasons and diagnostics in the run's local report):

When Reviewer #8 failed:

```text
Security coverage: security reviewer failed; no security domains were read. This review does not establish that the diff is secure.
```

When Reviewer #8 did not run (issues format):

```text
Security coverage: security reviewer did not run; no security domains were read. This review does not establish that the diff is secure.
```

When Reviewer #8 did not run (no-issues format):

```text
Security coverage: security reviewer did not run; no security domains were read. A clean review is not a finding that the diff is secure.
```

When Reviewer #8 ran but returned no domain breakdown (issues format):

```text
Security coverage: security reviewer returned no domain breakdown; security domain coverage is unknown. This review does not establish that the diff is secure.
```

When Reviewer #8 ran but returned no domain breakdown (no-issues format):

```text
Security coverage: security reviewer returned no domain breakdown; security domain coverage is unknown. A clean review is not a finding that the diff is secure.
```

Never omit the line when #8 failed, did not run, or returned no breakdown, and **never claim an unread file or unread
security domain was read**.

Never write "no security issues found". Never render a clean security result as `Pass`, `Clean`, or `Secure`.

## Comment format (no issues)

```markdown
<!-- agentics:review:post -->
<!-- agentics:head:{full_head_sha} -->

### Code review

No findings cleared the confidence bar at this head. Read for: {the review passes performed, including the applicable
repository guidance}.

Security coverage: read by a model against {the domains read}{; not read: the domains skipped and why}{; could not
check: {gaps}}{; checks: {base-guidance security check and result, or PR scanner checks seen}}. A clean review is not a
finding that the diff is secure.

> _Written by an AI agent_
```

The pipeline uses this format when it updates its own earlier comment for a head where nothing cleared the bar, and when
the base revision's guidance asks for an empty-result report. Always emit the complete placeholder-free body (zero
`{...}` or `<...>` placeholders, including `<!-- agentics:review:post -->`, `<!-- agentics:head:{full_head_sha} -->`,
truthful `Read for:` and `Security coverage:` lines, and footer) together with the exact `PATCH` update command when
updating an earlier owned comment (and no pre-post confirmation question under Posting row 1) when the full head OID and
owned comment ID are known; otherwise follow the missing-metadata local-draft fallback in
[post-pipeline.md](post-pipeline.md). For `Read for:`, list only passes that actually ran; when no automated passes ran,
use a literal placeholder-free fallback such as:

```text
Read for: supplied PR context only; no automated review passes ran.
```

(or `Read for: base-revision guidance and supplied diff only; no automated review subagents ran.` when base guidance was
read directly without subagents). When automated passes ran without returning a per-pass breakdown, use
`Read for: automated review passes (per-pass breakdown not reported).` instead of claiming no passes ran. Never claim a
reviewer ran when none was dispatched, and never explain missing data or tool limits inside the comment body (report
those locally). Otherwise, with nothing to report and no earlier comment, nothing posts. State a clean result as an
outcome, never as a verdict.

## Idempotent posting

Before you post, find the agent's own comment: a top-level PR comment that carries the `<!-- agentics:review:post -->`
marker and whose author is the login the session is authenticated as. Update that comment in place and post no new one,
so a rerun produces one review comment, not a growing list. A comment with the marker under another author is never
edited or copied; post beside it and say so in the run's report.
[skills/gh/references/posting-envelope.md](../../../gh/references/posting-envelope.md#posting-mechanics) gives the
find-and-update commands.

The `<!-- agentics:head:{full_head_sha} -->` line holds the full 40-character head SHA recorded in pipeline Step 1. The
next run's Step 1 compares it to the PR's current head to decide whether this head is already reviewed.

## Permalink requirements

Every issue links the relevant file and line range in this format:

```
https://{host}/{owner}/{repo}/blob/{full_sha}/{file_path}#L{start}-L{end}
```

**Rules:**

- **Host and repository.** `{host}` is the forge host the repository resolves to, and `{owner}/{repo}` is the repository
  under review.
- **Full SHA.** Use the complete 40-character SHA recorded in pipeline Step 1. Never abbreviate it, and never write
  `$(git rev-parse HEAD)` or similar: the comment renders as Markdown, so a shell command appears literally.
- **Which SHA.** Read it off the finding's `exists_at_head` field, which the reviewer that read the hunk set:
    - `yes` links the PR's head SHA.
    - `no` links the base SHA, which shows the code before the deletion. The lines no longer exist at head.
    - `never` links the head SHA where the missing code belongs, and the finding text says the link marks a gap.

    Do not re-derive it from the diff at post time; a second guess is how two answers come to disagree.

- **Line range.** Put `#` right after the file path, use `L{start}-L{end}` (e.g., `L10-L15`), and include at least one
  line of context before and after: for lines 5-6, link `L4-L7`.

**Example:**

```
https://github.com/anthropics/claude-code/blob/1d54823877c4de72b2316a64032a54afc404e619/README.md#L13-L17
```

## Comment guidelines

- Keep output brief, with no emojis and no filler.
- Each issue cites its source (an `AGENTS.md` instruction, a code comment, git history, and so on).
- Write for a reader who has never seen Agentics. A recommendation stays a recommendation unless the user made the
  decision in this session.
- Post with `gh pr comment`, not web fetch, with the body from a file, never inline.
