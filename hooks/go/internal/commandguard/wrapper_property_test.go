package commandguard

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/settings/settingstest"
)

type wrapperCase struct {
	name, tool, command, want, category string
	sudo                                bool
}

func commandWrapperCases() []wrapperCase {
	const seed = 113
	rng := rand.New(rand.NewSource(seed))
	type fixture struct{ id, command, want, category string }
	type wrapper struct{ id, format string }
	// Labels come from the policy examples, never from an unwrapped guard run.
	common := []fixture{
		{"status", "git status", "pass", ""},
		{"publish", "npm publish", "deny", "system_danger"},
		{"preview", "npm publish --dry-run", "pass", ""},
		{"preview-false", "npm publish --dry-run=false", "deny", "system_danger"},
	}
	var cases []wrapperCase
	add := func(tool string, f fixture, w wrapper, sudo bool) {
		name := fmt.Sprintf("seed=%d/case=%02d/%s/%s-%s", seed, len(cases), tool, f.id, w.id)
		if sudo {
			f.want = "deny"
		}
		cases = append(cases, wrapperCase{name, tool, fmt.Sprintf(w.format, f.command), f.want, f.category, sudo})
	}
	bash := []wrapper{
		{"sudo", "sudo %s"}, {"env", "env %s"}, {"and", "true && %s"},
		{"sequence", "true; %s"}, {"subshell", "(%s)"}, {"bash", "bash -c '%s'"},
	}
	for _, f := range append(common, fixture{"delete-git", "rm -rf .git", "deny", "destructive_file_ops"}) {
		for _, w := range bash {
			add("Bash", f, w, w.id == "sudo")
			// Only simple prefixes fit every outer wrapper.
			inner := bash[rng.Intn(2)]
			nested := f
			nested.id += "-" + inner.id
			nested.command = fmt.Sprintf(inner.format, f.command)
			add("Bash", nested, w, w.id == "sudo" || inner.id == "sudo")
		}
	}
	for _, f := range append(common,
		fixture{"hooks-path", "$env:GIT_CONFIG_KEY_0 = 'core.hooksPath'", "deny", "git_hook_bypass"},
		fixture{"user-name", "$env:GIT_CONFIG_KEY_0 = 'user.name'", "pass", ""},
	) {
		for _, w := range []wrapper{{"sequence", "Write-Output ok; %s"}, {"and", "Write-Output ok && %s"}} {
			add("PowerShell", f, w, false)
		}
	}
	return cases
}

func checkWrapperDecision(t *testing.T, c wrapperCase) error {
	t.Helper()
	got := recordCase(t, tableCase{tool: c.tool, command: c.command, cwd: t.TempDir(), settings: settingstest.Policy().Source()})
	if got.Outcome.Kind() != c.want {
		return fmt.Errorf("decision = %s, want %s", got.Outcome.Kind(), c.want)
	}
	if c.want == "pass" {
		return nil
	}
	var log guardLogRecord
	if err := json.Unmarshal([]byte(got.GuardLog), &log); err != nil {
		return fmt.Errorf("denial findings: %w", err)
	}
	return checkWrapperFindings(c, log.Threats)
}

func checkWrapperFindings(c wrapperCase, threats []guardLogThreat) error {
	// sudo and publication share a category. Require each contributing match.
	found, sudo := false, false
	for _, finding := range threats {
		match := strings.TrimSpace(finding.Match)
		if finding.Category == "system_danger" && match == "sudo" {
			sudo = true
			continue
		}
		if finding.Category == c.category && (c.category != "system_danger" || match == "npm publish" || strings.HasPrefix(match, "npm publish ")) {
			found = true
		}
	}
	if c.sudo && !sudo {
		return fmt.Errorf("missing system_danger sudo finding")
	}
	if c.category != "" && !found {
		return fmt.Errorf("missing %s finding", c.category)
	}
	return nil
}

func TestCommandWrapperRejectsUnrelatedDenials(t *testing.T) {
	for _, c := range commandWrapperCases() {
		if c.command != "sudo npm publish" {
			continue
		}
		for _, tc := range []struct{ match, want string }{
			{"sudo", "missing system_danger finding"},
			{"npm publish", "missing system_danger sudo finding"},
		} {
			findings := []guardLogThreat{{Category: "command_parse_limit"}, {Category: "system_danger", Match: tc.match}}
			if err := checkWrapperFindings(c, findings); err == nil || err.Error() != tc.want {
				t.Errorf("%s: retained %q, got %v, want %s", c.name, tc.match, err, tc.want)
			}
		}
		return
	}
	t.Fatal("missing generated sudo publication control")
}

func TestCommandWrapperDecisions(t *testing.T) {
	for _, c := range commandWrapperCases() {
		t.Run(c.name, func(t *testing.T) {
			if err := checkWrapperDecision(t, c); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestCommandWrapperRejectsFlippedLabel(t *testing.T) {
	for _, c := range commandWrapperCases() {
		if c.command != "env rm -rf .git" {
			continue
		}
		c.want = "pass"
		if err := checkWrapperDecision(t, c); err == nil || err.Error() != "decision = deny, want pass" {
			t.Fatalf("%s: expected flipped label rejection, got %v", c.name, err)
		}
		return
	}
	t.Fatal("missing generated deletion control")
}
