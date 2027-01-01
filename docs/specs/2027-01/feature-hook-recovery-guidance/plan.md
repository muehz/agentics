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
