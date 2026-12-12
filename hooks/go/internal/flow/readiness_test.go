package flow

import (
	"bytes"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestPlanSourceEvidenceAtWrite(t *testing.T) {
	t.Parallel()
	const intent = "# Intent\n"
	for _, tc := range []struct {
		name                string
		when                string
		interrupted, linked bool
	}{
		{name: "guarded bytes with preceding tied sources", when: "2026-11-01T10:00:00Z", linked: true},
		{name: "source approvals later in trail", when: "2026-11-01T10:00:01Z"},
		{name: "interrupted ledger line swallows approval", when: "2026-11-01T10:00:00Z", interrupted: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fx := withFiles(map[string]string{"plan.md": linkedPlan, "spec.md": linkedSpec, "intent.md": intent})(t)
			specHash := firstRuleHash(fx.repo, fx.folder, "spec.md")
			if specHash == "" {
				t.Fatal("missing spec blob")
			}
			writeState(t, fx.repo, fx.folder,
				row(tc.when, "intent", "approve", "intent.md", "ok", "approved", "text="+sha256Hex(intent), contractNext),
				row(tc.when, "spec", "approve", "spec.md", "ok", "approved", "blob="+specHash, contractNext))
			ledger := tc.when + "\tapprove\t" + fx.folder + "\tintent.md\t" + sha256Hex(intent) + "\n" +
				tc.when + "\tapprove\t" + fx.folder + "\tspec.md\t" + specHash + "\n"
			if tc.interrupted {
				ledger += "partial\t"
			}
			writeFile(t, fx.repo, ".git/agentics/flow/ledger.tsv", ledger)
			// The clock is first sampled when appending state, after the guard.
			at := time.Date(2026, 11, 1, 10, 0, 0, 0, time.UTC)
			now := func() time.Time {
				writeFile(t, fx.repo, fx.folder+"/plan.md", "# Replacement\n")
				sampled := at
				at = at.Add(time.Second)
				return sampled
			}
			hash := sha256Hex(linkedPlan)
			var out bytes.Buffer
			if code := Run(expectBlobArgs("plan.md", "auto", hash, fx.folder), fx.repo, os.Getenv, now, &out, &out); code != 0 {
				t.Fatalf("exit %d: %s", code, out.String())
			}
			rows := stateRowsIn(t, fx.statePath())
			if len(rows) != 3 || rows[2][7] != "text="+hash {
				t.Fatalf("approval lost or changed: %v", rows)
			}
			entries := readLedger(filepath.Join(fx.repo, ".git"))
			if got := entries[ledgerEntry{"approve", fx.folder, "plan.md", hash}]; (got != "") == tc.interrupted {
				t.Fatalf("unexpected plan attestation %q, interrupted=%v", got, tc.interrupted)
			}
			want := ""
			if tc.linked {
				want = entries[ledgerEntry{"approve", fx.folder, "plan.md", hash}]
			}
			if got := entries[ledgerEntry{"plan-source", fx.folder, "plan.md", hash}]; got != want {
				t.Fatalf("plan-source timestamp %q, want %q", got, want)
			}
		})
	}
}

const (
	linkedPlan = "---\nderived-from: [spec.md]\n---\n\n# Plan\n"
	linkedSpec = "---\nderived-from: [intent.md]\n---\n\n# Spec\n"
)

func TestPlanSourceEvidence(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, plan, spec, intent string
		linked                   bool
	}{
		{name: "linked", linked: true},
		{name: "legacy intent", intent: "---\r\nderived-from: none\r\n---\r\n\r\n# Intent\r\n", linked: true},
		{name: "typed plan"},
		{name: "failed plan"},
		{name: "changed offer"},
		{name: "typed spec"},
		{name: "stale intent"},
		{name: "missing intent"},
		{name: "foreign ledger"},
		{name: "missing ledger"},
		{name: "same-second revoke"},
		{name: "revoked spec"},
		{name: "no source", plan: "---\nderived-from: none\n---\n\n# Plan\n"},
		{name: "direct intent", plan: "---\nderived-from: [intent.md]\n---\n\n# Plan\n"},
		{name: "multiple fields", plan: "---\nderived-from: [spec.md]\nextra: yes\n---\n\n# Plan\n"},
		{name: "multiple sources", spec: "---\nderived-from: [intent.md, design.md]\n---\n\n# Spec\n"},
		{name: "non-sibling", plan: "---\nderived-from: [../spec.md]\n---\n\n# Plan\n"},
		{name: "malformed intent", intent: "---\nderived-from: [spec.md]\n---\n\n# Intent\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			plan, spec, intent := linkedPlan, linkedSpec, "# Intent\n"
			if tc.plan != "" {
				plan = tc.plan
			}
			if tc.spec != "" {
				spec = tc.spec
			}
			if tc.intent != "" {
				intent = tc.intent
			}
			fx := withFiles(map[string]string{"plan.md": plan, "spec.md": spec, "intent.md": intent})(t)
			ledger := ledgerPathOf(fx.repo)
			for _, target := range []string{"intent.md", "spec.md"} {
				hash, ok := fileTextHash(filepath.Dir(fx.statePath()), target)
				if !ok {
					t.Fatal(target)
				}
				args := expectBlobArgs(target, "auto", hash, fx.folder)
				if tc.name == "typed spec" && target == "spec.md" {
					args = contractLog("spec", "approve", target, "ok", "typed", "text="+hash, contractNext)
				}
				mustExit(t, runFlow(t, fx.repo, nil, args...), 0, "approve "+target)
			}
			hash := sha256Hex(plan)
			args := contractLog("decompose", "approve", "plan.md", "ok", contractWhy, "auto", contractNext, "--expect-blob", hash)
			step := contractStep{args: args, check: quiet}
			switch tc.name {
			case "typed plan":
				step.args = contractLog("decompose", "approve", "plan.md", "ok", contractWhy, "text="+hash, contractNext)
			case "failed plan":
				args[4] = "failed"
			case "changed offer":
				writeFile(t, fx.repo, fx.folder+"/plan.md", plan+"changed\n")
				step.code = 2
				step.check = func(t *testing.T, _ *contractFixture, r result) {
					if !strings.Contains(r.stderr, "does not match --expect-blob") {
						t.Fatal(r.stderr)
					}
				}
			case "stale intent":
				writeFile(t, fx.repo, fx.folder+"/intent.md", intent+"changed\n")
			case "missing intent":
				if err := os.Remove(filepath.Join(fx.repo, fx.folder, "intent.md")); err != nil {
					t.Fatal(err)
				}
			case "foreign ledger":
				body, err := os.ReadFile(ledger)
				if err != nil {
					t.Fatal(err)
				}
				writeFile(t, fx.repo, ".git/agentics/flow/ledger.tsv", strings.ReplaceAll(string(body), fx.folder, "other"))
			case "missing ledger":
				if err := os.Remove(ledger); err != nil {
					t.Fatal(err)
				}
			case "same-second revoke":
				ts := cells(readLines(t, ledger)[1])[0]
				writeState(t, fx.repo, fx.folder,
					row(ts, "intent", "approve", "intent.md", "ok", "approved", "text="+sha256Hex(intent), contractNext),
					row(ts, "spec", "revoke", "spec.md", "ok", "withdrawn", "none", contractNext),
					row(ts, "spec", "approve", "spec.md", "ok", "replay", "text="+sha256Hex(spec), contractNext))
			case "revoked spec":
				logOK(t, fx.repo, fx.folder, "spec", "revoke", "spec.md", "ok", "withdrawn", "none", contractNext)
			}
			before := readLines(t, fx.statePath())
			agreeStep(t, fx, step, 0, tc.linked)
			if step.code == 0 {
				row := cellsRow("decompose", "approve", "plan.md", args[4], contractWhy, "text="+hash, contractNext)
				after := readLines(t, fx.statePath())
				if len(after) != len(before)+1 || !slices.Equal(after[:len(before)], before) || !strings.HasSuffix(after[len(before)], "\t"+row) {
					t.Fatalf("want one ordinary approval row ending in %q, got %q", row, after)
				}
			} else if !slices.Equal(before, readLines(t, fx.statePath())) {
				t.Fatal("rejected approval changed state")
			}
		})
	}
}
