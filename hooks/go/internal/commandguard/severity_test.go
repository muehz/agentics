package commandguard

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/guardmode"
)

// Compile the real package with an extra source file visible only to this
// build. A valid assignment must work with the same overlay and dependencies.
func TestCommandSeverityRejectsOutcomeKind(t *testing.T) {
	dir := t.TempDir()
	source := filepath.Join(dir, "fixture.go")
	overlay := filepath.Join(dir, "overlay.json")
	data, err := json.Marshal(map[string]map[string]string{
		"Replace": {"severity_fixture.go": source},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(overlay, data, 0o600); err != nil {
		t.Fatal(err)
	}
	build := func(ruleValue, patternValue string) (string, error) {
		t.Helper()
		fixture := fmt.Sprintf(`package commandguard
import "github.com/muehz/agentics/hooks/go/internal/contract"
func checkSeverity(out contract.Outcome) {
    _ = rule{severity: %s}
    _ = threatPattern{severity: %s}
}
`, ruleValue, patternValue)
		if err := os.WriteFile(source, []byte(fixture), 0o600); err != nil {
			t.Fatal(err)
		}
		output, err := exec.Command("go", "build", "-overlay", overlay, ".").CombinedOutput()
		return string(output), err
	}
	if output, err := build("severityInfo", "severityInfo"); err != nil {
		t.Fatalf("valid command severity failed to compile: %v\n%s", err, output)
	}
	output, err := build("contract.KindDeny", "out.Kind()")
	if err == nil {
		t.Fatal("rule and threatPattern accepted outcome kinds as command severity")
	}
	if !strings.Contains(output, "cannot use contract.KindDeny") ||
		!strings.Contains(output, "cannot use out.Kind()") ||
		strings.Count(output, "as commandSeverity value in struct literal") != 2 {
		t.Fatalf("expected both severity assignments to fail type checking:\n%s", output)
	}
}

func TestGuardLogRejectsMissingSeverity(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("COMMAND_GUARD_LOG_DIR", dir)
	err := writeGuardLog("", "block", "Bash", []threat{{rule: rule{category: "system_danger"}}}, nil)
	if err == nil || err.Error() != "invalid command severity" {
		t.Fatalf("guard.log accepted missing severity or failed for another reason: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "guard.log")); !os.IsNotExist(err) {
		t.Fatalf("invalid record reached guard.log: %v", err)
	}
}

func TestCommandSeverityInvalidRuleStillDenies(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("COMMAND_GUARD_LOG_DIR", dir)
	var diag strings.Builder
	report := newThreatReport(&diag, guardmode.Block, "", &normalizedFields{toolName: "Bash"}, nil, nil, nil)
	report.record(rule{category: "first", severity: severityCritical}, "sample", "stop", "")
	report.record(rule{category: "unknown", severity: 255}, "sample", "inspect", "")
	out := report.outcome(nil)
	if out.Kind() != "deny" || !strings.Contains(out.Payload(), "unknown - inspect; guard.log was not written: invalid command severity") {
		t.Fatalf("invalid severity must lead the denial and prevent logging: %s %q", out.Kind(), out.Payload())
	}
	if _, err := os.Stat(filepath.Join(dir, "guard.log")); !os.IsNotExist(err) {
		t.Fatalf("partial record reached guard.log: %v", err)
	}
}

// Medium is supported even though the current registry has no medium rule.
func TestCommandSeverityMediumOrdering(t *testing.T) {
	t.Setenv("COMMAND_GUARD_LOG_DIR", t.TempDir())
	var diag strings.Builder
	report := newThreatReport(&diag, guardmode.Block, "", &normalizedFields{toolName: "Bash"}, nil, nil, nil)
	report.record(rule{category: "advice", severity: severityInfo}, "sample", "consider", "")
	report.record(rule{category: "middle", severity: severityMedium}, "sample", "stop", "")
	if out := report.outcome(nil); out.Kind() != "deny" || out.Payload() != "1 blocking threat(s) detected: middle - stop" {
		t.Fatalf("medium must block while info remains advisory: %s %q", out.Kind(), out.Payload())
	}
	report.record(rule{category: "higher", severity: severityHigh}, "sample", "inspect", "")
	if out := report.outcome(nil); out.Kind() != "deny" || out.Payload() != "2 blocking threat(s) detected: higher - inspect" {
		t.Fatalf("high must lead medium: %s %q", out.Kind(), out.Payload())
	}
}

func TestEverySeverityIsNamed(t *testing.T) {
	labels := map[commandSeverity]string{
		severityInfo: "info", severityMedium: "medium", severityHigh: "high", severityCritical: "critical",
	}
	for _, row := range threatPatternBank() {
		if _, ok := labels[row.severity]; !ok {
			t.Errorf("pattern row %s/%s carries unnamed severity %d", row.category, row.re, row.severity)
		}
	}
	for _, r := range declaredRules {
		if _, ok := labels[r.severity]; !ok {
			t.Errorf("rule %s carries unnamed severity %d", r.id, r.severity)
		}
	}
	for level, want := range labels {
		if got := level.String(); got != want {
			t.Errorf("severity %d renders as %q, want %q", level, got, want)
		}
	}
}
