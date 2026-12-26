# Intent: Keep Command Guardian policy and parsing consistent across routes

- **Change:** Command Guardian, Release Guardian, Secrets Guardian, and the Codex hook adapter enforce one consistent policy and parsing contract across GitHub MCP, local script, option, destination, commit-message, here-document, and Codex event paths.
- **Why now:** Separate parsers and policy checks across the guardians disagree on identical inputs, leaving active policy bypasses alongside false positives on ordinary developer commands.
- **Out of scope:** Pull request merges, forced pushes to default branches, GitHub release publishing, non-shell interpreter script files, and unrelated workflow skills remain unchanged.
- **Risk:** Tightening ambiguous syntax or moving adapter validation can reject legitimate developer commands, while leaving parser drift unaddressed leaves active policy bypasses open.
- **Source:** The conversation requests issue #47 and all eight sub-issues (#26, #32, #36, #37, #38, #39, #40, and #41) in this session.

## Problem

The three Go guardians and the Codex hook adapter make inconsistent policy and parsing decisions on closely related
inputs. Command Guardian gates six GitHub MCP tools while leaving `gh repo delete` ungated on the CLI, misses
hyphenated host prefixes such as Copilot CLI's `github-mcp-server-*`, fails open on malformed `draft` arguments on
update tools, leaves `.agentics/hooks.json` and C11 Git-hook file checks off GitHub MCP write tools, and lets
recognized GitHub MCP payloads fall through to shell and SQL text scans where search queries or draft PR bodies can
false-positive.

Local script inspection already covers most POSIX shell and PowerShell calls, yet specific shell-family paths still
pass uninspected: missing extensionless local scripts inside scripts, local `.exe` files on non-Windows hosts,
unrecognized shell interpreters such as `ash`, `mksh`, `rbash`, and `busybox sh`, and typed-mode constructs such as
`coproc`, `trap`, `Set-Alias`, `.NET` process launches, and `cmd /c` without a batch extension.

Separate option, destination, commit-message, and here-document parsers drift across packages. Release Guardian and
Secrets Guardian keep divergent `kubectl` and `helm` option tables missing `-v`, `--burst-limit`, `--output`, and
global boolean flags, and Release Guardian models `--dry-run` as consuming the next word, which allows invalid
space-separated `--dry-run client` while letting `--dry-run -f --help` bypass the deploy gate. File-protection
destination readers disagree on `--`, `curl` output flags, `-t` directory clustering, reordered GNU options,
unresolved operands, and PowerShell switches. Commit-message blanking accepts joined `--config-env=k=v` while denying
separated `--config-env k=v`, and here-document readers disagree on delimiters, `<<\EOF`, `<<-`, carriage returns, and
unterminated bodies. Finally, Codex defers `permission_mode` NUL validation to event reading, producing five divergent
outcomes across grouped `pre-tool` and single-check guard invocations.

## Outcome

Across Claude Code, Copilot CLI, Codex, and Antigravity, synthetic provider payloads and inert parser fixtures
demonstrate one consistent, documented policy across all eight sub-issues of
[#47](https://github.com/muehz/agentics/issues/47):

- **GitHub MCP parity ([#26](https://github.com/muehz/agentics/issues/26)).** Shell/local rules and GitHub MCP rules
  reach the same allow and deny decisions for overlapping operations, including gating `gh repo delete` on CLI to match
  MCP `delete_repository` and enforcing `.agentics/hooks.json` and C11 Git-hook file protections on GitHub MCP file
  writes. Host namespace prefixes including hyphenated prefixes match reliably, malformed `draft` inputs fail closed,
  read-only and draft GitHub MCP payloads do not false-positive against shell or SQL text scans, and covered routes are
  documented.
- **Inspectable local scripts ([#32](https://github.com/muehz/agentics/issues/32)).** Documented local script execution
  paths across both POSIX shell and PowerShell families resolve and inspect supported scripts and fail closed by
  default when a script or its effective content cannot be verified, closing the remaining shell-family blind spots and
  README drift on extensionless `source`. Existing per-guard escape hatches (`COMMAND_GUARD_MODE=warn`,
  `COMMAND_GUARD_ALLOWLIST`, `AGX_RELEASE_RECORD` for deploy parse limits, and `secrets-guardian` denying uninspectable
  scripts in both modes) stay intact, and ordinary command and script argument handling remains stable.
- **Aligned Helm and kubectl option parsing ([#36](https://github.com/muehz/agentics/issues/36)).** `release-guardian`
  and `secrets-guardian` share matching `kubectl` and `helm` option metadata against supported command versions, close
  the missing-flag and unknown-flag safety-scan gaps (`-v`, `--burst-limit`, `--output`, global booleans, case-folding,
  and `--` boundaries), preserve each guard's documented failure posture, and document deliberate differences.
- **Release Guardian dry-run semantics ([#37](https://github.com/muehz/agentics/issues/37)).** Release Guardian parses
  `--dry-run` as optional-value so bare `--dry-run` never swallows a following flag (eliminating `--dry-run -f --help`
  bypasses), permits only explicit attached `--dry-run=client` on `kubectl apply` and on `helm install`/`upgrade`
  paired with effective `--hide-secret`, denies bare `--dry-run`, space-separated `--dry-run client`, server/none/other
  values, and all other deploy verbs, and updates policy documentation to match.
- **Consistent destination parsing ([#38](https://github.com/muehz/agentics/issues/38)).** Script proof, settings
  protection (`.agentics/hooks.json`), C11 Git-hook file edits, and deletion checks honor `--`, cover `curl` write
  destinations (`--output-dir`, `-J`, `-K`, and secondary write flags), handle destination-directory forms (`-tDIR`,
  clustered `-vt`, PowerShell `-Destination`) and reordered GNU value flags (`-S`, `-m`), and bind PowerShell switches
  and aliases consistently. Destructive deletion and unbindable script writes remain fail-closed on unresolved
  operands, while settings and Git-hook protections preserve positional slots so unrelated dynamic commands stay
  allowed and protected targets or ambiguous bindings still deny.
- **Commit-message data around Git configuration flags ([#39](https://github.com/muehz/agentics/issues/39)).**
  `git commit -m`/`--message` spans are treated as inert data consistently across joined and separated forms of `-c`
  and `--config-env` (alongside ordinary Git globals via `argv.ReadGit`), while configuration option values themselves
  remain inspectable so executable text in `-c` or `core.hooksPath` overrides still denies and unknown or unsupported
  forms are documented and fail closed.
- **Consistent here-document parsing ([#40](https://github.com/muehz/agentics/issues/40)).** The executable-text view
  and script parameter scan share one POSIX here-document delimiter and `<<-` tab-stripping contract (covering
  `<<\EOF`, quoted and unusual delimiters, and `$((a<<b))` arithmetic exclusion), fail closed on carriage returns
  (including CRLF) and on malformed or unterminated here-documents so unprovable bodies stay visible to guard checks,
  and preserve literal LF-terminated body handling.
- **Aligned Codex `permission_mode` validation ([#41](https://github.com/muehz/agentics/issues/41)).** Invalid-character
  (NUL) validation on Codex `permission_mode` runs during Codex event construction alongside JSON type validation,
  giving grouped `pre-tool` (fail-closed deny) and single-check invocations (uniform malformed-payload diagnostic
  before guard execution) one documented, test-pinned contract with synthetic provider payloads.

## Affected users and systems

Developers and coding agents running Agentics hooks on Claude Code, Copilot CLI, Codex, and Antigravity depend on
predictable allow and deny behavior without spurious blocks or silent bypasses. Maintainers updating hook rules depend
on shared parser contracts and accurate policy documentation. The affected systems are the Go hook module under
`hooks/go/` (`internal/commandguard`, `internal/releaseguard`, `internal/secretsguard`, `internal/shellwords`,
`internal/argv`, `internal/toolname`, `internal/toolcall`, `internal/provider`, `internal/checkrun`, and `cmd/hook`),
the packaged runtime manifest (`hooks/SHA256SUMS`), and the policy and surface documentation (`hooks/README.md` and
`docs/surfaces/codex.md`).

## Constraints

- **Go module boundary.** All hook code lives in `hooks/go` using only the Go standard library (`CGO_ENABLED=0`, no
  external module `require` or `replace` entries) and must rebuild all six platform binaries and the Windows launcher
  byte-for-byte against `hooks/SHA256SUMS`.
- **Cross-surface parity.** Behavior must hold across Claude Code, Copilot CLI, Codex, and Antigravity using synthetic
  provider payloads and inert parser fixtures; fixture commands are never executed.
- **Documented non-gates preserved.** Pull request merges (`gh pr merge` and `merge_pull_request`), forced pushes to
  `main`/`master`, GitHub release publishing, ordinary MCP `delete_file` outside protected settings/hook paths, and
  non-shell interpreters (`python`, `node`, `make`) stay outside new blocking gates.
- **Consequence-matched posture.** Safety checks fail closed on ambiguity; ordinary developer commands and documented
  per-guard escape hatches remain usable without forcing users to disable hooks globally.
- **Public repository hygiene.** Keep private paths, credentials, and raw session transcripts out of fixtures, docs,
  and tests.

## Decisions

- **Scope requested by the user.** Handle [#47](https://github.com/muehz/agentics/issues/47) and all eight open
  sub-issues ([#26](https://github.com/muehz/agentics/issues/26), [#32](https://github.com/muehz/agentics/issues/32),
  [#36](https://github.com/muehz/agentics/issues/36), [#37](https://github.com/muehz/agentics/issues/37),
  [#38](https://github.com/muehz/agentics/issues/38), [#39](https://github.com/muehz/agentics/issues/39),
  [#40](https://github.com/muehz/agentics/issues/40), and [#41](https://github.com/muehz/agentics/issues/41)) together
  as one intent on branch `feat/issue-47-child-issues`.
- **Q1. GitHub CLI vs. MCP parity (#26) (user accepted recommendation).** Enforce bidirectional parity across
  shell/local and GitHub MCP routes, including gating `gh repo delete` on CLI to match MCP `delete_repository`,
  applying `.agentics/hooks.json` and C11 Git-hook file protections to GitHub MCP file writes, supporting hyphenated
  host prefixes, failing closed on malformed `draft` fields, and isolating recognized GitHub MCP payloads from generic
  shell and SQL text scans while keeping read-only tools and documented non-gates intact.
- **Q2. Escape-hatch posture for uninspectable local scripts (#32) (user accepted recommendation).** Keep existing
  documented per-guard escape hatches (`COMMAND_GUARD_MODE=warn`, `COMMAND_GUARD_ALLOWLIST`, `AGX_RELEASE_RECORD` for
  release parse limits, and `secrets-guardian` failing closed on uninspectable scripts in both modes) while failing
  closed by default on every uninspectable local script path across the POSIX shell and PowerShell families.
- **Q3. Release Guardian dry-run preview forms (#37) (user accepted recommendation).** Allow explicit attached
  `--dry-run=client` only (for `kubectl apply`, and for `helm install`/`upgrade` paired with effective
  `--hide-secret`); parse `--dry-run` as optional-value so bare `--dry-run` never consumes the next flag, and deny bare
  `--dry-run`, space-separated `--dry-run client`, server/none/ambiguous values, and all other deploy verbs.
- **Q4. Unresolved operands in settings and Git-hook protections (#38) (user accepted recommendation).** Keep strict
  fail-closed behavior on destructive deletion and unbindable script writes, while `.agentics/hooks.json` and C11
  Git-hook protections preserve positional slots for dynamic operands so ordinary unrelated commands remain allowed and
  protected targets or ambiguous bindings still deny.
- **Q5. Commit-message data around Git configuration flags (#39) (user accepted recommendation).** Treat
  `git commit -m`/`--message` spans as inert data around valid `-c` and `--config-env` flags (both joined and separated
  via `argv.ReadGit`), while keeping configuration option values themselves inspectable and failing closed on unknown
  or ambiguous globals and C10 `core.hooksPath` overrides.
- **Q6. Carriage returns in POSIX here-document scans (#40) (user accepted recommendation).** Fail closed on carriage
  returns (including CRLF `\r\n`) in POSIX here-document delimiters and closing lines across both readers so bodies
  with unprovable boundaries remain visible to guard checks.
- **Q7. Codex `permission_mode` invalid-character validation (#41) (user accepted recommendation).** Move
  invalid-character (NUL) validation of `permission_mode` into Codex event construction (`provider.Normalize`) alongside
  JSON type validation, giving grouped `pre-tool` and all single-check entry points one uniform malformed-payload
  contract and retiring the single-check `SKIP_*` carve-out for NUL in `permission_mode`.
- **Challenge record:**
    1. Target `intent.md`, scope the shared direction, policy posture, and boundaries for issue #47 and its eight
       sub-issues (#26, #32, #36, #37, #38, #39, #40, and #41).
    2. Executed 2026-12-25, 1 round asked and answered, Q1 to Q7.
    3. Resolutions: the user explicitly accepted the recommended answer for each of Q1 to Q7 in this session, recorded
       in Q1 to Q7 above.
    4. Remaining questions: none for direction; the solution-design questions under `## Open questions` are downstream
       for `spec draft`.
    5. Concerns weighed and set aside: resolved by Q1–Q7 — bidirectional parity closes transport gaps without gating
       deliberate non-gates (merges, releases, ordinary `delete_file`), keeping per-guard escape hatches avoids pushing
       users to disable hooks globally, shell-family scoping avoids breaking `python`/`node` workflows, strict
       `--dry-run=client` avoids older Helm cluster-contact ambiguity and `--dry-run -f --help` bypasses, slot
       preservation avoids false-blocking ordinary dynamic `cp`/`Set-Content` calls, fail-closed CR handling matches
       POSIX `bash` delimiter rules, and moving Codex NUL validation to event construction eliminates the five-way
       entry-point divergence.
- **Next owner (assistant routing judgment):** spec — define the exact policy tables, shared parser contracts,
  fail-closed edge cases, diagnostic wording, and synthetic fixture coverage across all four surfaces.

## Open questions

- **downstream (spec draft)** — Which exact GitHub MCP toolset roster, host namespace prefixes (including Copilot CLI
  hyphenated prefixes), and argument-envelope checks satisfy bidirectional parity across Claude Code, Copilot CLI,
  Codex, and Antigravity?
- **downstream (spec draft)** — Which exact `kubectl` and `helm` CLI versions govern the shared option arity tables
  between `release-guardian` and `secrets-guardian`, and how should deliberate per-guard differences be documented?
- **downstream (spec draft)** — Which shared helper boundaries and operand-binding contracts should unify destination
  parsing across script proof, `.agentics/hooks.json`, C11 Git-hook edits, and deletion checks without blurring each
  rule's distinct failure posture?
- **downstream (spec draft)** — Should commit-heredoc stripping (`git commit -F - <<'EOF'`) admit the same valid Git
  global options as `git commit -m`, or remain scoped to safe non-config globals (`-C`, `--no-pager`)?
- **downstream (spec draft)** — Should moving `permission_mode` NUL validation to event construction stay scoped
  strictly to Codex `permission_mode`, or also document how Antigravity's `transcriptPath` and `modelName` NUL checks
  relate?
