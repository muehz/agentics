---
derived-from: none
---

# Improve hook recovery guidance

**Goal:** Give a blocked agent a useful next action while preserving each guard's decision.

## Standing orders

## Tasks

### Task 1: Explain refusals and verify the suggested retries

**Files:**

- Modify: `hooks/go/internal/shellwords/refusal.go`, `hooks/go/internal/shellwords/ps_script.go`
- Modify: `hooks/go/internal/secretsguard/globs.go`, `hooks/go/internal/secretsguard/secretsguard.go`
- Modify: `hooks/go/internal/commandguard/destructive.go`
- Modify: `hooks/REFERENCE.md`, `hooks/README.md`, `hooks/BUILD-SHA256SUMS`
- Test: `hooks/go/cmd/hook/recovery_test.go` and the affected guard and shell parser tests

**Acceptance criteria:**

- Explain unsafe environment overrides on calls and assignments inside scripts without advising a prohibited retry.
- Distinguish unresolved directories, wildcards, deletion targets, executable choices, earlier writes, path lists and inspection limits. Keep script content and sensitive values out of guidance.
- Test the grouped provider responses for the original refusal, a benign retry and a protected control. Keep independent findings visible. Preserve decisions, severity and reason identifiers.

**Verification:** Run `go test -C hooks/go ./internal/shellwords ./internal/commandguard ./internal/secretsguard ./cmd/hook`, `npm run test:hooks`, the hook build and verification targets, `npm run plugin:validate` and `npm run format:check` from the repository root.

## Divergences

- **2027-01-01, execute wave 1, task-1 files** — The plan grouped the affected test files. The following existing tests pin the exact provider messages, check the reference and cover mixed search and file arguments.
  - `hooks/go/cmd/hook/hardening_test.go`
  - `hooks/go/cmd/hook/script_canary_test.go`
  - `hooks/go/cmd/hook/secrets_sweep_test.go`
  - `hooks/go/internal/commandguard/destructive_test.go`
  - `hooks/go/internal/commandguard/powershell_env_test.go`
  - `hooks/go/internal/commandguard/rule_inputs_test.go`
  - `hooks/go/internal/secretsguard/globs_test.go`
  - `hooks/go/internal/secretsguard/script_redaction_test.go`
  - `hooks/go/internal/secretsguard/search_args_test.go`
  - `hooks/go/internal/secretsguard/secretsguard_test.go`
  - `hooks/go/internal/shellwords/refusal_test.go`
- **2027-01-01, execute wave 1, task-1 files** — The contract tests require `hooks/go/domain-inventory.md` to list the search reporting field and the fixed glob diagnostics. They do not change the provider protocol.
- **2027-01-01, execute wave 1, task-1 files** — Review showed that the preceding word alone cannot identify a file argument. `hooks/go/internal/secretsguard/search_args.go` now retains decoded file roles for messages without changing which arguments are inspected.
- **2027-01-01, execute wave 1, task-1 files** — `hooks/go/cmd/hook/search_recovery_test.go` and `hooks/go/internal/secretsguard/search_recovery_test.go` check whether an unknown option appears before or after a file argument.
- **2027-01-01, execute wave 1, task-1 files** — `hooks/go/cmd/hook/search_filter_test.go` covers filter and file options together, including a redacted location for search data from a script.
