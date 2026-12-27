package commandguard

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/guardmode"
	"github.com/muehz/agentics/hooks/go/internal/settings"
	"github.com/muehz/agentics/hooks/go/internal/settings/settingstest"
)

// Compile against the real rule declaration without modifying the package on disk.
func TestRulePolicyAssignment(t *testing.T) {
	dir := t.TempDir()
	source := filepath.Join(dir, "fixture.go")
	overlay := filepath.Join(dir, "overlay.json")
	data, err := json.Marshal(map[string]map[string]string{
		"Replace": {"policy_fixture.go": source},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(overlay, data, 0o600); err != nil {
		t.Fatal(err)
	}
	build := func(value string) (string, error) {
		t.Helper()
		fixture := fmt.Sprintf(`package commandguard
import "github.com/muehz/agentics/hooks/go/internal/settings"
var _ settings.Key = settings.DraftPRs
var _ = rule{policy: %s}
`, value)
		if err := os.WriteFile(source, []byte(fixture), 0o600); err != nil {
			t.Fatal(err)
		}
		output, err := exec.Command("go", "build", "-overlay", overlay, ".").CombinedOutput()
		return string(output), err
	}
	if output, err := build("policyDraftPRs"); err != nil {
		t.Fatalf("valid command policy failed to compile: %v\n%s", err, output)
	}
	for _, value := range []string{"settings.DraftPRs", "settings.RequireDeployRecord"} {
		t.Run(value, func(t *testing.T) {
			output, err := build(value)
			if err == nil {
				t.Fatalf("rule accepted %s as a command policy", value)
			}
			if !strings.Contains(output, "cannot use "+value+" ") ||
				!strings.Contains(output, "as commandPolicy value in struct literal") {
				t.Fatalf("expected a policy assignment type error, got:\n%s", output)
			}
		})
	}
}

func TestDraftPolicyCannotBecomeFixed(t *testing.T) {
	report := newThreatReport(io.Discard, guardmode.Block, "", &normalizedFields{}, nil, nil, settingstest.Policy(settings.DraftPRs).Source())
	report.report(ruleGhPrCreate, "sample", "stop")
	if len(report.fixedBlocking) != 0 || len(report.threats) != 0 {
		t.Fatalf("disabled DraftPRs recorded a threat: %+v", report.threats)
	}
	report.report(ruleGitClean, "sample", "stop")
	if len(report.fixedBlocking) != 1 || report.fixedBlocking[0].rule != ruleGitClean {
		t.Fatalf("fixed blockers = %+v, want git-clean only", report.fixedBlocking)
	}
}

func TestInvalidCommandPolicy(t *testing.T) {
	for _, tc := range []struct {
		name   string
		policy commandPolicy
		mode   guardmode.Mode
		want   string
	}{
		{"omitted", 0, guardmode.Block, "deny"},
		{"unknown", 255, guardmode.Block, "deny"},
		{"warn", 255, guardmode.Warn, "error"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("COMMAND_GUARD_LOG_DIR", dir)
			stub := settingstest.Policy(settings.Keys...)
			report := newThreatReport(io.Discard, tc.mode, "", &normalizedFields{}, nil, nil, stub.Source())
			r := ruleGhPrCreate
			r.policy = tc.policy
			if tc.mode.Blocks() {
				report.report(r, "sample", "stop")
			} else {
				report.reportLabeled(r, "script", "stop")
			}
			if len(report.threats) == 0 || len(report.fixedBlocking) != 0 || stub.Calls() != 0 {
				t.Fatalf("invalid policy lost or classified: threats=%d fixed=%d reads=%d", len(report.threats), len(report.fixedBlocking), stub.Calls())
			}
			out := report.outcome(nil)
			if out.Kind() != tc.want || out.Payload() != "invalid command policy" {
				t.Fatalf("invalid policy produced %s %q", out.Kind(), out.Payload())
			}
			if _, err := os.Stat(filepath.Join(dir, "guard.log")); !os.IsNotExist(err) {
				t.Fatalf("invalid policy reached guard.log: %v", err)
			}
		})
	}
}

// ruleCategories is the closed set of threat categories the package reports
// today. A rule outside it is a new category, which hooks/REFERENCE.md must
// document before a rule may carry it.
var ruleCategories = map[string]bool{
	"destructive_file_ops":    true,
	"database_destruction":    true,
	"permission_abuse":        true,
	"network_exfiltration":    true,
	"system_danger":           true,
	"destructive_git_ops":     true,
	"git_hook_bypass":         true,
	"unsafe_publication":      true,
	"unsafe_finding_disposal": true,
	"command_reformulation":   true,
	"command_parse_limit":     true,
	"hook_settings_edit":      true,
	"registry_destruction":    true,
	"service_disruption":      true,
}

// The parsed rules are every declared rule no bank row carries.
const parsedRuleCount = 38

func TestRuleTableIsClosed(t *testing.T) {
	if len(declaredRules) != 84 {
		t.Fatalf("declared %d rules, want 84", len(declaredRules))
	}
	governable := map[settings.Key]bool{}
	for _, key := range settings.Keys {
		governable[key] = key != settings.RequireDeployRecord
	}

	declared := map[ruleID]rule{}
	for _, r := range declaredRules {
		if r.id == "" {
			t.Errorf("rule %+v has no id", r)
		}
		if _, dup := declared[r.id]; dup {
			t.Errorf("rule id %q is declared twice", r.id)
		}
		declared[r.id] = r
		if !ruleCategories[r.category] {
			t.Errorf("rule %q has category %q outside the closed list", r.id, r.category)
		}
		if !r.severity.valid() {
			t.Errorf("rule %q has severity %q that severityRank does not name", r.id, r.severity)
		}
		key, valid := r.policy.setting()
		if !valid || (key == "") != (r.policy == policyFixed) {
			t.Errorf("rule %q: invalid policy %d with key %q", r.id, r.policy, key)
		}
		if key != "" && !governable[key] {
			t.Errorf("rule %q is governed by %q, which is not a command-guardian setting", r.id, key)
		}
		if r.category == "command_reformulation" && key != settings.CommandReformulation {
			t.Errorf("rule %q is advice but is governed by %q, want %q", r.id, key, settings.CommandReformulation)
		}
	}

	rows := threatPatternBank()
	carried := map[ruleID]int{}
	for i, row := range rows {
		r := row.rule
		if prev, dup := carried[r.id]; dup {
			t.Errorf("rows %d and %d share rule %q", prev, i, r.id)
		}
		carried[r.id] = i
		if d, ok := declared[r.id]; !ok || d != r {
			t.Errorf("row %d (%s) carries rule %+v, which declaredRules does not hold", i, row.re, r)
		}
		if row.category != r.category || row.severity != r.severity {
			t.Errorf("row %d (%s) is %s/%s, its rule %q is %s/%s", i, row.re, row.category, row.severity, r.id, r.category, r.severity)
		}
	}
	if parsed := len(declaredRules) - len(carried); parsed != parsedRuleCount {
		t.Errorf("%d declared rules are carried by no bank row, want the %d parsed rules", parsed, parsedRuleCount)
	}

	// The MCP rules are declared by tool; each must match its gate's columns.
	mcpDeclared := map[string]rule{
		"create_pull_request":             ruleMCPCreatePullRequest,
		"update_pull_request":             ruleMCPUpdatePullRequest,
		"update_pull_request_draft_state": ruleMCPDraftState,
		"delete_repository":               ruleMCPDeleteRepository,
		"resolve_review_thread":           ruleMCPResolveReviewThread,
		"unresolve_review_thread":         ruleMCPUnresolveReviewThread,
	}
	if len(mcpDeclared) != len(mcpRules) {
		t.Errorf("%d MCP rules are declared, mcpRules has %d", len(mcpDeclared), len(mcpRules))
	}
	for _, gate := range mcpRules {
		r, ok := mcpDeclared[gate.tool]
		if !ok {
			t.Errorf("MCP tool %q has no declared rule", gate.tool)
			continue
		}
		if gate.rule != r {
			t.Errorf("MCP tool %q carries rule %q, want %q", gate.tool, gate.rule.id, r.id)
		}
	}
}

// TestGovernedRulesAreExactlyTheseRules pins which rules a setting governs, by
// literal id. The other governance tests derive their expectation from the
// declaration they check, so only this one fails when a fixed safety rule gains
// a setting or a governed rule changes its key.
func TestGovernedRulesAreExactlyTheseRules(t *testing.T) {
	want := map[ruleID]settings.Key{
		"targeted-rm-advice":                  settings.CommandReformulation,
		"find-delete-advice":                  settings.CommandReformulation,
		"gh-pr-create":                        settings.DraftPRs,
		"gh-pr-ready":                         settings.DraftPRs,
		"gh-stack-submit":                     settings.DraftPRs,
		"gh-stack-link":                       settings.DraftPRs,
		"npm-publish":                         settings.BlockPackagePublish,
		"nuget-publish":                       settings.BlockPackagePublish,
		"mcp-create-pull-request":             settings.DraftPRs,
		"mcp-update-pull-request":             settings.DraftPRs,
		"mcp-update-pull-request-draft-state": settings.DraftPRs,
		"mcp-resolve-review-thread":           settings.BlockReviewThreadChanges,
		"mcp-unresolve-review-thread":         settings.BlockReviewThreadChanges,
		"bank-npm-publish":                    settings.BlockPackagePublish,
		"bank-resolve-review-thread":          settings.BlockReviewThreadChanges,
		"bank-alert-dismissed-state":          settings.BlockSecurityAlertDismissal,
		"bank-alert-dismissed-reason":         settings.BlockSecurityAlertDismissal,
		"bank-find-exec-grep":                 settings.CommandReformulation,
		"bank-find-exec-cat":                  settings.CommandReformulation,
		"bank-find-exec-wc":                   settings.CommandReformulation,
		"bank-find-exec-head":                 settings.CommandReformulation,
		"bank-find-exec-sed":                  settings.CommandReformulation,
		"bank-find-delete":                    settings.CommandReformulation,
		"bank-recursive-force-rm":             settings.CommandReformulation,
	}
	seen := map[ruleID]bool{}
	for _, r := range declaredRules {
		key := want[r.id]
		seen[r.id] = true
		got, valid := r.policy.setting()
		if !valid || got != key {
			t.Errorf("rule %q: policy %d maps to %q, want %q", r.id, r.policy, got, key)
		}
	}
	for id := range want {
		if !seen[id] {
			t.Errorf("rule %q is pinned as governed but no longer declared", id)
		}
	}
}
