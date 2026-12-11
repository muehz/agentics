# Skill files are capped in bytes, and the files already over the cap may only shrink

This record supersedes the size limit in [0019](0019-output-and-skill-structure.md): its 500-line cap per `SKILL.md`,
checked by `skill-line-limit`, is retired, and every file under `skills/` is capped in bytes instead. The rest of 0019
stands.

A line count does not track size when prose wraps at 120 columns: `skills/execute/SKILL.md` passed the 500-line cap at
422 lines and 64 KB. Size matters because a host reads a file in one tool call. Codex estimates a tool output's tokens
as `ceil(UTF-8 bytes / 4)` and cuts any single output over 10,000 tokens, dropping its middle (muehz/evals#29). That
truncation dropped the waiver guidance in a gate reference at about 53,600 bytes.

## Rules

### Every file under skills/ is capped in bytes (`SKILL_MD_BYTE_LIMIT` = 24,000; `SKILL_FILE_BYTE_LIMIT` = 30,000)

_Amended 2026-11-23:_ Lowered `SKILL_MD_BYTE_LIMIT` from 40,000 to **24,000 bytes** (matching Antigravity's 24,000-byte
`SKILL.md` body load cap so local conformance catches breaches before CI; all 26 `SKILL.md` files already pass) and
lowered `SKILL_FILE_BYTE_LIMIT` from 40,000 to **30,000 bytes** (matching Codex's 30,000-byte eval reader page and
leaving framing/line-number headroom below Codex's 40,000-byte rendered-output cut; the 8 reference files between 30,000
and 38,788 bytes were allowlisted shrink-only in `.github/tools/src/conformance/skill-size-allowlist.json` and have all
since been split under 30,000 bytes, leaving the allowlist empty `[]`).

- **Original Rule:** The conformance rule `skill-file-size` caps every git-tracked file under `skills/` at 40,000 bytes:
  each `SKILL.md`, each reference, each script and any other file. The limit lives in two named constants,
  `SKILL_MD_BYTE_LIMIT` for `SKILL.md` and `SKILL_FILE_BYTE_LIMIT` for every other file, and both are 40,000 today. A
  file of at most 40,000 bytes is at most 10,000 tokens by Codex's estimate, so read whole it is never cut. The byte
  rule is forge's single size limit, and `skill-line-limit` is retired. When a step's body moves to a reference file to
  fit, the step keeps its heading and a one-line pointer to where the text went.
- **Default / Rejected:** One byte limit for every file under `skills/`; rejected: keeping the line limit, because lines
  do not track bytes at a 120-column prose wrap. Rejected: a limit on `SKILL.md` alone, because a reference is read in
  one tool call too, as the gate example shows.
- **Later work changes:** follow-up issues plan to lower `SKILL_MD_BYTE_LIMIT` to 30,000 and then 20,000 bytes, toward
  Anthropic's guidance of about 5,000 tokens for a skill body. Neither step is part of this record.

### The files already over the cap are allowlisted at their current size, and the list only shrinks

- **Rule:** `.github/tools/src/conformance/skill-size-allowlist.json` lists each file that was over the limit when the
  rule landed, with a byte ceiling equal to its size then. A listed file may shrink but not grow past its ceiling
  (`skill-file-size`). An entry whose file is missing or within the limit fails as stale (`skill-file-size-stale`), so
  an entry leaves the list once its file fits. No pull request adds an entry or raises a ceiling. The rule and the
  allowlist run outside the skill baseline, so no `skill-baseline/` entry can silence them. Over-size files are split
  along their existing sections, one skill per pull request, with eval evidence for that skill.
- **Default / Rejected:** A dedicated shrink-only JSON allowlist with per-file ceilings; rejected: a constant map in
  rule code, because every split would then edit rule source. Rejected: extending `skill-baseline/`, because its entries
  match exact keys, hold no ceiling, and are rewritten whole when the baseline is regenerated.
- **Later work changes:** one pull request per over-size skill, each removing that skill's entries from the allowlist. A
  split moves whole sections, so links from outside `skills/` to a moved anchor must follow it; the companion rule
  `skill-inbound-anchor` checks those links.

## Verified host read boundaries (2026-12-10)

Every supported host was verified against its current CLI or published documentation so the 24,000-byte `SKILL.md` and
30,000-byte reference ceilings stay grounded in measured behavior:

| Host                            | `SKILL.md` load boundary                                         | File-read tool boundary                                                                                   | Behavior when exceeded                                                              |
| ------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **Antigravity** (`agy 1.5.28`)  | **24,000 bytes** trimmed body (verified via `validate --json`)   | `read_file`: **800 lines or 46,080 bytes** (45 KiB) per call                                              | Tail truncated past 24,000 B (`SKILL.md`); partial read with continuation offset    |
| **Codex** (`codex-cli 0.176.0`) | No hard cap observed; all 26 ≤ 24,000 B                          | Shell output cut at **10,000 tokens** (`ceil(UTF-8 bytes / 4)` = **40,000 B**); eval reader page 30,000 B | Drops the **middle** silently while keeping head and tail                           |
| **Claude Code** (`2.1.341`)     | No hard cap observed; all 26 ≤ 24,000 B                          | `Read`: **25,000-token** output cap (~68 KB Markdown prose; 2,500 short lines / 47.5 KB read in full)     | Tail truncated (`truncatedByTokenCap: true`); model asked to paginate with `offset` |
| **Copilot CLI** (`1.0.124`)     | `skill` loaded largest `SKILL.md` (23,995 B) in full             | Default `view` refuses **> 20,480 B (20 KiB)** (`20,480 B` passes, `20,481 B` refuses)                    | Refuses with explicit retry guidance (`view_range` or `forceReadLargeFiles: true`)  |
| **VS Code** (`1.150.0`)         | Default Copilot harness shares Copilot SDK; Local has no doc cap | Inherits Copilot SDK on default harness; Local-harness UI read boundary unverified                        | See [docs/surfaces/vscode.md](../surfaces/vscode.md#known-limits)                   |

`SKILL_MD_BYTE_LIMIT = 24,000` is set by Antigravity's hard `SKILL.md` truncation boundary, and
`SKILL_FILE_BYTE_LIMIT = 30,000` is set by Codex's silent middle-drop cutoff (leaving framing/line-number headroom below
40,000 bytes and fitting one eval reader page) while also staying well under Antigravity's 46,080 B / 800-line page and
Claude Code's 25,000-token `Read` cap. Copilot CLI's 20,480 B default `view` gate is an explicit, retryable refusal
rather than silent loss; splitting oversized references below 20,480 B where natural task boundaries allow also avoids
that extra round-trip on Copilot CLI.

## Existing records

- 0019: superseded in part — its size sentence, its "One line limit that conformance enforces" default, and its cost
  note that the line limit fails for several skills each carry a note pointing here; the rest of the record stands.

## What this costs

**Some files stay over the limit for a while.** Until each allowlisted file is split, a Codex agent that reads it whole
still loses its middle. The allowlist stops those files from growing; it does not make them readable.

**Every split is a skill change.** Moving a step's body into a reference adds a file read, and each split needs its own
evals, so retiring the allowlist takes one pull request per skill.

**A byte limit is coarser than a token count.** Codex's `ceil(bytes / 4)` estimate is the cut that matters today; other
hosts count tokens differently, and the limit does not track them.
