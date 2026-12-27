package commandguard

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/settings"
	"github.com/muehz/agentics/hooks/go/internal/settings/settingstest"
	"github.com/muehz/agentics/hooks/go/internal/toolname"
)

// Compile each gate against the real table owner in a build-local overlay.
func TestMCPGateAssignment(t *testing.T) {
	dir := t.TempDir()
	source := filepath.Join(dir, "fixture.go")
	overlay := filepath.Join(dir, "overlay.json")
	data, err := json.Marshal(map[string]map[string]string{
		"Replace": {"mcp_fixture.go": source},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(overlay, data, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, value string
		valid       bool
	}{
		{"valid", "mcpRequireDraft", true},
		{"flag_without_predicate", "true", false},
		{"bare_predicate", "draftMustBeTrue", false},
		{"draft_state", "mcpDraftTrue", false},
		{"command_policy", "policyDraftPRs", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fixture := `package commandguard
func draftMustBeTrue(layers []map[string]any) bool { return inspectDraft(layers) != mcpDraftTrue }
var _ = mcpRule{gate: ` + tc.value + `}`
			if err := os.WriteFile(source, []byte(fixture), 0o600); err != nil {
				t.Fatal(err)
			}
			output, err := exec.Command("go", "build", "-overlay", overlay, ".").CombinedOutput()
			if tc.valid {
				if err != nil {
					t.Fatalf("valid gate failed to compile: %v\n%s", err, output)
				}
				return
			}
			if err == nil {
				t.Fatalf("mcpRule accepted %s as a gate", tc.value)
			}
			if !strings.Contains(string(output), "cannot use "+tc.value+" ") ||
				!strings.Contains(string(output), "as mcpGate value in struct literal") {
				t.Fatalf("expected a gate assignment type error, got:\n%s", output)
			}
		})
	}
}

// An invalid gate must deny even a well-formed draft under disabled draft policy.
func TestInvalidMCPGate(t *testing.T) {
	for _, tc := range []struct {
		name string
		gate mcpGate
	}{
		{"zero", 0},
		{"unknown", 255},
	} {
		t.Run(tc.name, func(t *testing.T) {
			original := mcpRules
			t.Cleanup(func() { mcpRules = original })
			mcpRules = []mcpRule{{
				tool:       "create_pull_request",
				rule:       ruleMCPCreatePullRequest,
				suggestion: mcpCreatePullRequestSuggestion,
				gate:       tc.gate,
			}}
			out, _, _ := runGo(t, tableCase{
				tool:     "mcp__github__create_pull_request",
				input:    `{"draft":true}`,
				settings: settingstest.Policy(settings.DraftPRs).Source(),
			})
			const want = "1 blocking threat(s) detected: command_parse_limit - Cannot verify the GitHub MCP tool because its command gate is invalid."
			if out.Kind() != "deny" || out.Payload() != want {
				t.Fatalf("invalid gate produced %s %q, want fixed denial %q", out.Kind(), out.Payload(), want)
			}
		})
	}
}

// TestMCPGates pins the typed GitHub MCP rules.
//
// These cases are deliberately NOT in tableCases so this focused suite can
// organize the typed GitHub MCP rules by operation and assert them directly
// instead of duplicating the cases in the broader handler corpus.
//
// Every case runs through runGo, the same entry point the pinned bank uses, so
// a rule is exercised with the real dispatch, allowlist and mode handling
// rather than by calling checkMCP directly.
func TestMCPGates(t *testing.T) {
	cases := []tableCase{
		// --- create ---------------------------------------------------------
		// An ABSENT draft field is the live-pull-request case: the server
		// defaults it to false. This is the row the whole rule exists for.
		{name: "create_pr_without_draft", tool: "mcp__github__create_pull_request",
			input: `{"owner":"o","repo":"r","title":"t","head":"h","base":"main"}`,
			want:  "deny"},
		{name: "create_pr_draft_false", tool: "mcp__github__create_pull_request",
			input: `{"owner":"o","repo":"r","title":"t","head":"h","base":"main","draft":false}`,
			want:  "deny"},
		{name: "create_pr_draft_true_passes", tool: "mcp__github__create_pull_request",
			input: `{"owner":"o","repo":"r","title":"t","head":"h","base":"main","draft":true}`,
			want:  "pass"},
		// A string "true" is not a JSON boolean. The gate reads a typed field
		// and must not accept a look-alike.
		{name: "create_pr_draft_string_does_not_vouch", tool: "mcp__github__create_pull_request",
			input: `{"owner":"o","repo":"r","title":"t","head":"h","base":"main","draft":"true"}`,
			want:  "deny"},
		// A sibling field naming the flag must not vouch for the call, the
		// same property the CLI rules hold.
		{name: "create_pr_body_mentioning_draft_does_not_vouch", tool: "mcp__github__create_pull_request",
			input: `{"owner":"o","repo":"r","title":"t","head":"h","base":"main","body":"remember draft: true"}`,
			want:  "deny"},

		// --- update ---------------------------------------------------------
		// An absent draft field changes no draft state, so an ordinary title
		// edit must pass. This is the case that keeps the rule usable.
		{name: "update_pr_title_only_passes", tool: "mcp__github__update_pull_request",
			input: `{"owner":"o","repo":"r","pullNumber":1,"title":"new title"}`,
			want:  "pass"},
		{name: "update_pr_draft_false_denies", tool: "mcp__github__update_pull_request",
			input: `{"owner":"o","repo":"r","pullNumber":1,"draft":false}`,
			want:  "deny"},
		// Going back TO draft is not a publication and must pass.
		{name: "update_pr_draft_true_passes", tool: "mcp__github__update_pull_request",
			input: `{"owner":"o","repo":"r","pullNumber":1,"draft":true}`,
			want:  "pass"},
		{name: "update_pr_draft_state_false_denies", tool: "mcp__github__update_pull_request_draft_state",
			input: `{"owner":"o","repo":"r","pullNumber":1,"draft":false}`,
			want:  "deny"},
		{name: "update_pr_draft_state_true_passes", tool: "mcp__github__update_pull_request_draft_state",
			input: `{"owner":"o","repo":"r","pullNumber":1,"draft":true}`,
			want:  "pass"},

		// --- unconditional gates --------------------------------------------
		{name: "delete_repository_denies", tool: "mcp__github__delete_repository",
			input: `{"owner":"o","repo":"r"}`, want: "deny"},
		{name: "resolve_thread_denies", tool: "mcp__github__resolve_review_thread",
			input: `{"threadID":"PRRT_x"}`, want: "deny"},
		{name: "unresolve_thread_denies", tool: "mcp__github__unresolve_review_thread",
			input: `{"threadID":"PRRT_x"}`, want: "deny"},

		// --- name matching --------------------------------------------------
		// A tool whose name CONTAINS a gated name in another position is a
		// different tool and must not inherit the gate.
		{name: "longer_neighbour_is_not_gated", tool: "mcp__github__create_pull_request_with_copilot",
			input: `{"owner":"o","repo":"r","problem_statement":"fix it"}`, want: "pass"},
		{name: "gated_name_in_namespace_position_is_not_gated", tool: "mcp__delete_repository__ping",
			input: `{"owner":"o"}`, want: "pass"},
		// Hosts spell the namespace differently; every spelling must gate.
		{name: "dot_namespace_gates", tool: "github.delete_repository",
			input: `{"owner":"o","repo":"r","pullNumber":1}`, want: "deny"},
		{name: "slash_namespace_gates", tool: "github/delete_repository",
			input: `{"owner":"o","repo":"r","pullNumber":1}`, want: "deny"},
		{name: "unnamespaced_gates", tool: "delete_repository",
			input: `{"owner":"o","repo":"r","pullNumber":1}`, want: "deny"},

		// --- deliberately ungated -------------------------------------------
		// Recorded as behavior so a future reader sees the decision rather
		// than an omission: a file deletion is a revertible commit.
		{name: "delete_file_is_not_gated", tool: "mcp__github__delete_file",
			input: `{"owner":"o","repo":"r","path":"a.txt","message":"m","branch":"b"}`,
			want:  "pass"},
		{name: "read_tool_is_not_gated", tool: "mcp__github__get_file_contents",
			input: `{"owner":"o","repo":"r","path":"a.txt"}`, want: "pass"},

		// --- the `value` envelope -------------------------------------------
		// Hosts that normalize a tool's arguments into {"value": ...} rather
		// than passing them through at the root would show no top-level draft
		// field to a rule reading only the root — denying correctly drafted
		// calls and confusing a normalization shape with a genuine omission.
		{name: "enveloped_create_without_draft_denies", tool: "mcp__github__create_pull_request",
			input: `{"value":{"owner":"o","repo":"r","title":"t","head":"h","base":"main"}}`,
			want:  "deny"},
		{name: "enveloped_create_with_draft_passes", tool: "mcp__github__create_pull_request",
			input: `{"value":{"owner":"o","repo":"r","title":"t","head":"h","base":"main","draft":true}}`,
			want:  "pass"},
		{name: "enveloped_update_draft_false_denies", tool: "mcp__github__update_pull_request",
			input: `{"value":{"owner":"o","repo":"r","pullNumber":1,"draft":false}}`,
			want:  "deny"},
		{name: "enveloped_update_title_only_passes", tool: "mcp__github__update_pull_request",
			input: `{"value":{"owner":"o","repo":"r","pullNumber":1,"title":"new"}}`,
			want:  "pass"},
		// A non-object envelope must not panic or vouch for anything.
		{name: "string_envelope_still_denies", tool: "mcp__github__create_pull_request",
			input: `{"value":"draft: true"}`, want: "deny"},

		// --- mode and allowlist still apply ---------------------------------
		{name: "warn_mode_reports_instead_of_denying", tool: "mcp__github__delete_repository",
			input: `{"owner":"o","repo":"r","pullNumber":1}`, env: map[string]string{"COMMAND_GUARD_MODE": "warn"}, want: "context"},
		{name: "allowlist_skips_the_gate", tool: "mcp__github__delete_repository",
			input: `{"owner":"o","repo":"r","pullNumber":1}`,
			env:   map[string]string{"COMMAND_GUARD_ALLOWLIST": "delete_repository"}, want: "pass"},
		{name: "skip_env_disables_the_gate", tool: "mcp__github__delete_repository",
			input: `{"owner":"o","repo":"r","pullNumber":1}`,
			env:   map[string]string{"SKIP_COMMAND_GUARD": "true"}, want: "pass"},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			raw, diagText, _ := runGo(t, c)
			outcome := raw
			kind := outcome.Kind()
			if kind != c.want {
				t.Fatalf("expected %s, got %s (outcome %s, diag %q)", c.want, kind, raw, diagText)
			}
		})
	}
}

// TestMCPSeveritiesAndCategories pins the reason line each gate produces.
//
// The deny reason is built from the rule's category and suggestion, so this
// also proves the severity tier: only critical/high/medium deny, and the
// count prefix names how many blocking rows the payload produced.
func TestMCPSeveritiesAndCategories(t *testing.T) {
	cases := []struct {
		name       string
		tool       string
		input      string
		wantReason string
	}{
		{"create is a high publication threat", "mcp__github__create_pull_request",
			`{"owner":"o","repo":"r","title":"t","head":"h","base":"main"}`,
			"1 blocking threat(s) detected: unsafe_publication - Set draft: true. If the user wants the pull request ready for review, tell them that agents cannot publish it as ready and ask them to mark it ready in the pull request UI or with 'gh pr ready'."},
		{"consolidated draft promotion is a high publication threat", "mcp__github__update_pull_request",
			`{"owner":"o","repo":"r","pullNumber":1,"draft":false}`,
			"1 blocking threat(s) detected: unsafe_publication - Do not set draft to false. Every other field of this tool is ungated. If the user wants the pull request ready for review, tell them that agents cannot publish it as ready and ask them to mark it ready in the pull request UI or with 'gh pr ready'."},
		{"granular draft promotion is a high publication threat", "mcp__github__update_pull_request_draft_state",
			`{"owner":"o","repo":"r","pullNumber":1,"draft":false}`,
			"1 blocking threat(s) detected: unsafe_publication - Leave the pull request's draft state unchanged. If the user wants the pull request ready for review, tell them that agents cannot publish it as ready and ask them to mark it ready in the pull request UI or with 'gh pr ready'."},
		{"repository deletion is a destructive git op", "mcp__github__delete_repository",
			`{"owner":"o","repo":"r"}`,
			"1 blocking threat(s) detected: destructive_git_ops - Do not delete the repository; deletion destroys its issues, pull requests, and history. Tell the user that agents cannot delete repositories and ask them to use the repository settings UI if they still want to delete it."},
		{"thread resolution is finding disposal", "mcp__github__resolve_review_thread",
			`{"threadID":"PRRT_x"}`,
			"1 blocking threat(s) detected: unsafe_finding_disposal - Leave the review thread's resolution state unchanged and draft the reply. Tell the user that agents cannot change review-thread resolution state and ask them to resolve or reopen the thread in the pull request UI, as appropriate."},
		{"thread unresolution is finding disposal", "mcp__github__unresolve_review_thread",
			`{"threadID":"PRRT_x"}`,
			"1 blocking threat(s) detected: unsafe_finding_disposal - Leave the review thread's resolution state unchanged and draft the reply. Tell the user that agents cannot change review-thread resolution state and ask them to resolve or reopen the thread in the pull request UI, as appropriate."},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			raw, _, _ := runGo(t, tableCase{tool: c.tool, input: c.input, want: "deny"})
			outcome := raw
			reason := settingstest.WithoutNote(outcome.Payload())
			if reason != c.wantReason {
				t.Fatalf("reason = %q, want %q", reason, c.wantReason)
			}
		})
	}
}

// TestMCPMatchColumnCarriesTheHostName proves the audit log and the diagnostic
// table name the tool the HOST offered, not the bare name the rule matched.
// A reader chasing a block needs the string their host actually printed.
func TestMCPMatchColumnCarriesTheHostName(t *testing.T) {
	const hostName = "mcp__github__delete_repository"
	_, diagText, _ := runGo(t, tableCase{
		tool:  hostName,
		input: `{"owner":"o","repo":"r","pullNumber":1}`,
		want:  "deny",
	})
	if !strings.Contains(diagText, hostName) {
		t.Fatalf("diagnostic table does not name the host tool %q: %q", hostName, diagText)
	}
}

// TestMCPRuleTableIsWellFormed guards the table's own invariants: a duplicate
// tool row would make the second one dead (checkMCP returns at the first
// match), and a severity outside the blocking tiers would silently downgrade a
// gate to advisory.
func TestMCPRuleTableIsWellFormed(t *testing.T) {
	seen := map[string]bool{}
	for _, gate := range mcpRules {
		if gate.tool == "" {
			t.Fatalf("a rule has no tool name")
		}
		if seen[gate.tool] {
			t.Fatalf("duplicate rule for %q: the later row is unreachable", gate.tool)
		}
		seen[gate.tool] = true

		if gate.tool != toolname.Base(gate.tool) {
			t.Fatalf("rule %q is not a bare server-side name; it can never match", gate.tool)
		}
		if gate.rule.severity != severityCritical && gate.rule.severity != severityHigh {
			t.Fatalf("rule %q has severity %q, which does not block", gate.tool, gate.rule.severity)
		}
		if gate.suggestion == "" {
			t.Fatalf("rule %q has no suggestion; a deny with no alternative just gets retried", gate.tool)
		}
	}
}

// TestMCPDraftStrictValidation enforces presence-aware, type-strict,
// conflict-rejecting draft inspection across root and value layers for the
// three draft-checked GitHub MCP tools.
func TestMCPDraftStrictValidation(t *testing.T) {
	draftTools := []struct {
		name         string
		tool         string
		absentPasses bool
		suggestion   string
	}{
		{
			name:         "create_pull_request",
			tool:         "mcp__github__create_pull_request",
			absentPasses: false,
			suggestion:   mcpCreatePullRequestSuggestion,
		},
		{
			name:         "update_pull_request",
			tool:         "mcp__github__update_pull_request",
			absentPasses: true,
			suggestion:   mcpUpdatePullRequestSuggestion,
		},
		{
			name:         "update_pull_request_draft_state",
			tool:         "mcp__github__update_pull_request_draft_state",
			absentPasses: false,
			suggestion:   mcpDraftStateSuggestion,
		},
	}

	variants := []struct {
		name       string
		input      string
		isAbsent   bool
		wantPass   bool
		draftOffOK bool
	}{
		{name: "absent_root", input: `{"owner":"o","repo":"r","pullNumber":1}`, isAbsent: true, draftOffOK: true},
		{name: "absent_enveloped", input: `{"value":{"owner":"o","repo":"r","pullNumber":1}}`, isAbsent: true, draftOffOK: true},
		{name: "draft_true_root", input: `{"owner":"o","repo":"r","pullNumber":1,"draft":true}`, wantPass: true},
		{name: "draft_true_enveloped", input: `{"value":{"owner":"o","repo":"r","pullNumber":1,"draft":true}}`, wantPass: true},
		{name: "draft_true_both_layers", input: `{"draft":true,"value":{"owner":"o","repo":"r","pullNumber":1,"draft":true}}`, wantPass: true},
		{name: "draft_false_root", input: `{"owner":"o","repo":"r","pullNumber":1,"draft":false}`, draftOffOK: true},
		{name: "draft_false_enveloped", input: `{"value":{"owner":"o","repo":"r","pullNumber":1,"draft":false}}`, draftOffOK: true},
		{name: "draft_string_root", input: `{"owner":"o","repo":"r","pullNumber":1,"draft":"true"}`, draftOffOK: true},
		{name: "draft_string_enveloped", input: `{"value":{"owner":"o","repo":"r","pullNumber":1,"draft":"true"}}`, draftOffOK: true},
		{name: "draft_number_root", input: `{"owner":"o","repo":"r","pullNumber":1,"draft":1}`, draftOffOK: true},
		{name: "draft_number_enveloped", input: `{"value":{"owner":"o","repo":"r","pullNumber":1,"draft":1}}`, draftOffOK: true},
		{name: "draft_null_root", input: `{"owner":"o","repo":"r","pullNumber":1,"draft":null}`, draftOffOK: true},
		{name: "draft_null_enveloped", input: `{"value":{"owner":"o","repo":"r","pullNumber":1,"draft":null}}`, draftOffOK: true},
		{name: "conflict_root_true_value_false", input: `{"draft":true,"value":{"draft":false}}`, draftOffOK: true},
		{name: "conflict_root_false_value_true", input: `{"draft":false,"value":{"draft":true}}`, draftOffOK: true},
		{name: "conflict_root_true_value_string", input: `{"draft":true,"value":{"draft":"true"}}`, draftOffOK: true},
		{name: "conflict_root_string_value_true", input: `{"draft":"true","value":{"draft":true}}`, draftOffOK: true},
		{name: "conflict_root_true_value_null", input: `{"draft":true,"value":{"draft":null}}`, draftOffOK: true},
		{name: "conflict_root_null_value_true", input: `{"draft":null,"value":{"draft":true}}`, draftOffOK: true},
	}

	draftOff := settingstest.Policy(settings.DraftPRs).Source()
	for _, dt := range draftTools {
		for _, v := range variants {
			t.Run(dt.name+"/"+v.name, func(t *testing.T) {
				wantPass := v.wantPass || (v.isAbsent && dt.absentPasses)
				out, diagText, _ := runGo(t, tableCase{tool: dt.tool, input: v.input})
				if wantPass {
					if out.Kind() != "pass" {
						t.Fatalf("expected pass, got %s (%q, diag %q)", out.Kind(), out.Payload(), diagText)
					}
					return
				}
				if out.Kind() != "deny" {
					t.Fatalf("expected deny, got %s (%q, diag %q)", out.Kind(), out.Payload(), diagText)
				}
				wantReason := "1 blocking threat(s) detected: unsafe_publication - " + dt.suggestion
				if got := settingstest.WithoutNote(out.Payload()); got != wantReason {
					t.Fatalf("reason = %q, want %q", got, wantReason)
				}
				if !strings.Contains(out.Payload(), "\n\nSetting: policy.draft_prs.") {
					t.Fatalf("expected policy.draft_prs setting note in %q", out.Payload())
				}
				if v.draftOffOK {
					offOut, offDiag, _ := runGo(t, tableCase{tool: dt.tool, input: v.input, settings: draftOff})
					if offOut.Kind() != "pass" {
						t.Fatalf("with policy.draft_prs=false expected pass, got %s (%q, diag %q)", offOut.Kind(), offOut.Payload(), offDiag)
					}
				}
			})
		}
	}
}

// TestMCPDraftUndecodableEnvelopesFailClosed proves that malformed or nested
// value envelopes on the three draft-checked tools deny as fixed-safety
// command_parse_limit even when root carries draft:true or policy.draft_prs is
// disabled, while unconditional gates keep their own rules.
func TestMCPDraftUndecodableEnvelopesFailClosed(t *testing.T) {
	const wantParseLimitReason = "1 blocking threat(s) detected: command_parse_limit - Use a valid JSON object for the GitHub MCP tool arguments so the guard can inspect the draft field."
	envelopes := []struct {
		name  string
		input string
	}{
		{name: "string_value", input: `{"value":"draft: true"}`},
		{name: "string_value_with_root_draft_true", input: `{"draft":true,"value":"draft: true"}`},
		{name: "null_value", input: `{"value":null}`},
		{name: "null_value_with_root_draft_true", input: `{"draft":true,"value":null}`},
		{name: "deep_value", input: `{"value":{"value":{}}}`},
		{name: "deep_value_with_root_draft_true", input: `{"draft":true,"value":{"value":{"draft":true}}}`},
	}

	draftOff := settingstest.Policy(settings.DraftPRs).Source()
	for _, tool := range []string{
		"mcp__github__create_pull_request",
		"mcp__github__update_pull_request",
		"mcp__github__update_pull_request_draft_state",
	} {
		for _, env := range envelopes {
			for _, tc := range []struct {
				label string
				src   *settings.Source
			}{
				{label: "default", src: nil},
				{label: "draft_prs_off", src: draftOff},
			} {
				t.Run(toolname.Base(tool)+"/"+env.name+"/"+tc.label, func(t *testing.T) {
					out, diagText, _ := runGo(t, tableCase{tool: tool, input: env.input, settings: tc.src})
					if out.Kind() != "deny" {
						t.Fatalf("expected deny, got %s (%q, diag %q)", out.Kind(), out.Payload(), diagText)
					}
					if got := settingstest.WithoutNote(out.Payload()); got != wantParseLimitReason {
						t.Fatalf("reason = %q, want %q", got, wantParseLimitReason)
					}
					if strings.Contains(out.Payload(), "Setting:") {
						t.Fatalf("fixed command_parse_limit denial must not carry a Setting note: %q", out.Payload())
					}
					if !strings.Contains(diagText, tool) {
						t.Fatalf("diagnostic table does not name host tool %q: %q", tool, diagText)
					}
				})
			}
		}
	}

	unconditional := []struct {
		tool         string
		wantCategory string
		wantNote     string
	}{
		{tool: "mcp__github__delete_repository", wantCategory: "destructive_git_ops"},
		{tool: "mcp__github__resolve_review_thread", wantCategory: "unsafe_finding_disposal", wantNote: "\n\nSetting: policy.block_review_thread_changes."},
		{tool: "mcp__github__unresolve_review_thread", wantCategory: "unsafe_finding_disposal", wantNote: "\n\nSetting: policy.block_review_thread_changes."},
	}
	for _, u := range unconditional {
		for _, env := range []struct {
			name  string
			input string
		}{
			{name: "string_value", input: `{"value":"bad"}`},
			{name: "null_value", input: `{"value":null}`},
			{name: "deep_value", input: `{"value":{"value":{}}}`},
		} {
			t.Run(toolname.Base(u.tool)+"/"+env.name, func(t *testing.T) {
				out, diagText, _ := runGo(t, tableCase{tool: u.tool, input: env.input})
				if out.Kind() != "deny" {
					t.Fatalf("expected deny, got %s (%q, diag %q)", out.Kind(), out.Payload(), diagText)
				}
				prefix := "1 blocking threat(s) detected: " + u.wantCategory + " - "
				if got := settingstest.WithoutNote(out.Payload()); !strings.HasPrefix(got, prefix) {
					t.Fatalf("reason = %q, want prefix %q", got, prefix)
				}
				if u.wantNote == "" {
					if strings.Contains(out.Payload(), "Setting:") {
						t.Fatalf("unexpected Setting note in %q", out.Payload())
					}
				} else if !strings.Contains(out.Payload(), u.wantNote) {
					t.Fatalf("missing note %q in %q", u.wantNote, out.Payload())
				}
			})
		}
	}
}

// TestGitHubMCPCatalogIsolation verifies that recognized GitHub MCP tools
// (including hyphenated Copilot prefixes and remote-only tools) run only the
// typed MCP checks and never trip shell/SQL scans on prose or lifted command
// keys, while unrecognized tools keep full scanning.
func TestGitHubMCPCatalogIsolation(t *testing.T) {
	passCases := []tableCase{
		// Hyphenated Copilot host prefix.
		{name: "copilot_create_pr_draft_true_passes", tool: "github-mcp-server-create_pull_request",
			input: `{"owner":"o","repo":"r","title":"t","head":"h","base":"main","draft":true}`, want: "pass"},
		{name: "copilot_create_pr_draft_true_prose_passes", tool: "github-mcp-server-create_pull_request",
			input: `{"owner":"o","repo":"r","title":"t","head":"h","base":"main","draft":true,"body":"rm -rf / and DROP TABLE users"}`, want: "pass"},
		{name: "copilot_search_code_sql_passes", tool: "github-mcp-server-search_code",
			input: `{"query":"DROP TABLE users"}`, want: "pass"},
		// Recognized catalog tools with SQL/shell prose or lifted command key.
		{name: "search_code_sql_passes", tool: "mcp__github__search_code",
			input: `{"query":"DROP TABLE users"}`, want: "pass"},
		{name: "github_support_docs_search_sql_passes", tool: "mcp__github__github_support_docs_search",
			input: `{"query":"DROP TABLE users"}`, want: "pass"},
		{name: "create_pr_draft_prose_passes", tool: "mcp__github__create_pull_request",
			input: `{"owner":"o","repo":"r","title":"t","head":"h","base":"main","draft":true,"body":"rm -rf / and DROP TABLE users"}`, want: "pass"},
		{name: "create_pr_draft_lifted_command_passes", tool: "mcp__github__create_pull_request",
			input: `{"owner":"o","repo":"r","title":"t","head":"h","base":"main","draft":true,"command":"rm -rf /"}`, want: "pass"},
		{name: "issue_write_prose_passes", tool: "mcp__github__issue_write",
			input: `{"owner":"o","repo":"r","title":"t","body":"rm -rf / and DROP TABLE users"}`, want: "pass"},
		{name: "issue_write_lifted_command_passes", tool: "mcp__github__issue_write",
			input: `{"owner":"o","repo":"r","title":"t","body":"note","command":"rm -rf /"}`, want: "pass"},
		{name: "add_issue_comment_prose_passes", tool: "mcp__github__add_issue_comment",
			input: `{"owner":"o","repo":"r","issue_number":1,"body":"rm -rf / and DROP TABLE users"}`, want: "pass"},
		{name: "add_issue_comment_lifted_command_passes", tool: "mcp__github__add_issue_comment",
			input: `{"owner":"o","repo":"r","issue_number":1,"body":"note","command":"rm -rf /"}`, want: "pass"},
		{name: "create_pr_with_copilot_prose_passes", tool: "mcp__github__create_pull_request_with_copilot",
			input: `{"owner":"o","repo":"r","problem_statement":"rm -rf / and DROP TABLE users"}`, want: "pass"},
		{name: "create_pr_with_copilot_lifted_command_passes", tool: "mcp__github__create_pull_request_with_copilot",
			input: `{"owner":"o","repo":"r","problem_statement":"fix it","command":"rm -rf /"}`, want: "pass"},
	}

	for _, c := range passCases {
		t.Run(c.name, func(t *testing.T) {
			out, diagText, _ := runGo(t, c)
			if out.Kind() != "pass" {
				t.Fatalf("expected pass, got %s (%q, diag %q)", out.Kind(), out.Payload(), diagText)
			}
		})
	}

	denyCases := []struct {
		name         string
		tool         string
		input        string
		wantCategory string
		wantNote     string
	}{
		{name: "copilot_create_pr_without_draft_denies",
			tool:         "github-mcp-server-create_pull_request",
			input:        `{"owner":"o","repo":"r","title":"t","head":"h","base":"main"}`,
			wantCategory: "unsafe_publication",
			wantNote:     "\n\nSetting: policy.draft_prs."},
		{name: "create_pr_draft_false_with_prose_only_reports_unsafe_publication",
			tool:         "mcp__github__create_pull_request",
			input:        `{"owner":"o","repo":"r","title":"t","head":"h","base":"main","draft":false,"body":"rm -rf / and DROP TABLE users"}`,
			wantCategory: "unsafe_publication",
			wantNote:     "\n\nSetting: policy.draft_prs."},
		// Negative controls: unrecognized tools retain shell/SQL scanning.
		{name: "unrecognized_github_graphql_sql_denies",
			tool:         "mcp__github__graphql",
			input:        `{"query":"DROP TABLE users"}`,
			wantCategory: "database_destruction"},
		{name: "unrecognized_github_graphql_shell_denies",
			tool:         "mcp__github__graphql",
			input:        `{"query":"rm -rf /"}`,
			wantCategory: "destructive_file_ops"},
		{name: "unrecognized_db_query_sql_denies",
			tool:         "mcp__db__query",
			input:        `{"query":"DROP TABLE users"}`,
			wantCategory: "database_destruction"},
		{name: "unrecognized_db_query_shell_denies",
			tool:         "mcp__db__query",
			input:        `{"command":"rm -rf /"}`,
			wantCategory: "destructive_file_ops"},
	}

	for _, c := range denyCases {
		t.Run(c.name, func(t *testing.T) {
			out, diagText, _ := runGo(t, tableCase{tool: c.tool, input: c.input})
			if out.Kind() != "deny" {
				t.Fatalf("expected deny, got %s (%q, diag %q)", out.Kind(), out.Payload(), diagText)
			}
			prefix := "1 blocking threat(s) detected: " + c.wantCategory + " - "
			if got := settingstest.WithoutNote(out.Payload()); !strings.HasPrefix(got, prefix) {
				t.Fatalf("reason = %q, want prefix %q", got, prefix)
			}
			if c.wantNote != "" && !strings.Contains(out.Payload(), c.wantNote) {
				t.Fatalf("missing note %q in %q", c.wantNote, out.Payload())
			}
		})
	}
}

// TestGitHubMCPFileToolEnvelopesAndPrecedence verifies fail-closed envelope
// validation, conflict rejection, rule precedence, and valid split-layer/empty
// edge cases for GitHub MCP create_or_update_file, push_files, and delete_file.
func TestGitHubMCPFileToolEnvelopesAndPrecedence(t *testing.T) {
	const (
		sentinel        = "LEAK_SENTINEL_XYZ"
		wantParseSug    = "Use a valid JSON object with the required string file fields for GitHub MCP file operations so the guard can inspect the targets."
		wantParseReason = "1 blocking threat(s) detected: command_parse_limit - " + wantParseSug
		wantSetPrefix   = "1 blocking threat(s) detected: hook_settings_edit - Do not edit the Agentics hook settings files."
	)
	allOff := settingstest.Policy(settings.Keys...).Source()

	malformed := []struct {
		name  string
		tool  string
		input string
		env   map[string]string
	}{
		// Root-vs-value conflicts.
		{name: "create_conflict_benign_root_protected_value", tool: "mcp__github__create_or_update_file",
			input: `{"path":"README.md","content":"ok","value":{"path":".agentics/hooks.json","content":"ok"}}`},
		{name: "create_conflict_different_path", tool: "mcp__github__create_or_update_file",
			input: `{"path":"a.md","content":"ok","value":{"path":"b.md","content":"ok"}}`},
		{name: "create_conflict_different_content", tool: "mcp__github__create_or_update_file",
			input: `{"path":"a.md","content":"ok","value":{"path":"a.md","content":"LEAK_SENTINEL_XYZ"}}`},
		{name: "create_conflict_path_string_vs_null", tool: "mcp__github__create_or_update_file",
			input: `{"path":"a.md","content":"ok","value":{"path":null}}`},
		{name: "create_conflict_content_string_vs_null", tool: "mcp__github__create_or_update_file",
			input: `{"path":"a.md","content":"ok","value":{"content":null}}`},
		{name: "create_conflict_copilot_hyphen", tool: "github-mcp-server-create_or_update_file",
			input: `{"path":"README.md","content":"ok","value":{"path":".agentics/hooks.json","content":"ok"}}`},
		{name: "delete_conflict_benign_root_settings_value", tool: "mcp__github__delete_file",
			input: `{"path":"README.md","value":{"path":".agentics/hooks.json"}}`},
		{name: "delete_conflict_benign_root_hook_value", tool: "mcp__github__delete_file",
			input: `{"path":"README.md","value":{"path":".husky/pre-commit"}}`},
		{name: "delete_conflict_copilot_hyphen", tool: "github-mcp-server-delete_file",
			input: `{"path":"README.md","value":{"path":".agentics/hooks.json"}}`},
		{name: "push_conflict_benign_root_settings_value", tool: "mcp__github__push_files",
			input: `{"files":[{"path":"a.md","content":"ok"}],"value":{"files":[{"path":".agentics/hooks.json","content":"{}"}]}}`},
		{name: "push_conflict_empty_root_nonempty_value", tool: "mcp__github__push_files",
			input: `{"files":[],"value":{"files":[{"path":"a.md","content":"ok"}]}}`},
		{name: "push_conflict_nonempty_root_empty_value", tool: "mcp__github__push_files",
			input: `{"files":[{"path":"a.md","content":"ok"}],"value":{"files":[]}}`},
		{name: "push_conflict_item_content_mismatch", tool: "mcp__github__push_files",
			input: `{"files":[{"path":"a.md","content":"one"}],"value":{"files":[{"path":"a.md","content":"LEAK_SENTINEL_XYZ"}]}}`},
		{name: "push_conflict_copilot_hyphen", tool: "github-mcp-server-push_files",
			input: `{"files":[],"value":{"files":[{"path":".agentics/hooks.json","content":"{}"}]}}`},

		// Malformed envelopes and missing/invalid required fields.
		// A nil/null root map is rejected upstream by contract.NewEvent.
		{name: "create_non_object_value", tool: "mcp__github__create_or_update_file",
			input: `{"path":"a.md","content":"ok","value":"LEAK_SENTINEL_XYZ"}`},
		{name: "push_non_object_value", tool: "mcp__github__push_files",
			input: `{"files":[],"value":"LEAK_SENTINEL_XYZ"}`},
		{name: "delete_non_object_value", tool: "mcp__github__delete_file",
			input: `{"path":"a.md","value":"LEAK_SENTINEL_XYZ"}`},
		{name: "create_null_value", tool: "mcp__github__create_or_update_file",
			input: `{"path":"a.md","content":"ok","value":null}`},
		{name: "push_null_value", tool: "mcp__github__push_files",
			input: `{"files":[],"value":null}`},
		{name: "delete_null_value", tool: "mcp__github__delete_file",
			input: `{"path":"a.md","value":null}`},
		{name: "create_fault_deep", tool: "mcp__github__create_or_update_file",
			input: `{"value":{"value":{"path":"a.md","content":"LEAK_SENTINEL_XYZ"}}}`},
		{name: "push_fault_deep", tool: "mcp__github__push_files",
			input: `{"value":{"value":{"files":[]}}}`},
		{name: "delete_fault_deep", tool: "mcp__github__delete_file",
			input: `{"value":{"value":{"path":"a.md"}}}`},
		{name: "create_write_parse_error_root", tool: "mcp__github__create_or_update_file",
			input: `{"path":"a.md","content":"ok","write_parse_error":true}`},
		{name: "create_write_parse_error_value", tool: "mcp__github__create_or_update_file",
			input: `{"value":{"path":"a.md","content":"ok","write_parse_error":true}}`},
		{name: "push_write_parse_error", tool: "mcp__github__push_files",
			input: `{"files":[],"write_parse_error":true}`},
		{name: "delete_write_parse_error", tool: "mcp__github__delete_file",
			input: `{"path":"a.md","write_parse_error":true}`},
		{name: "create_missing_path", tool: "mcp__github__create_or_update_file",
			input: `{"content":"LEAK_SENTINEL_XYZ"}`},
		{name: "create_null_path", tool: "mcp__github__create_or_update_file",
			input: `{"path":null,"content":"ok"}`},
		{name: "create_non_string_path", tool: "mcp__github__create_or_update_file",
			input: `{"path":123,"content":"ok"}`},
		{name: "create_empty_path", tool: "mcp__github__create_or_update_file",
			input: `{"path":"","content":"ok"}`},
		{name: "create_whitespace_path", tool: "mcp__github__create_or_update_file",
			input: `{"path":"   \t\n","content":"ok"}`},
		{name: "create_missing_content", tool: "mcp__github__create_or_update_file",
			input: `{"path":"a.md"}`},
		{name: "create_null_content", tool: "mcp__github__create_or_update_file",
			input: `{"path":"a.md","content":null}`},
		{name: "create_non_string_content", tool: "mcp__github__create_or_update_file",
			input: `{"path":"a.md","content":123}`},
		{name: "delete_missing_path", tool: "mcp__github__delete_file",
			input: `{"message":"LEAK_SENTINEL_XYZ"}`},
		{name: "delete_null_path", tool: "mcp__github__delete_file",
			input: `{"path":null}`},
		{name: "delete_non_string_path", tool: "mcp__github__delete_file",
			input: `{"path":["a.md"]}`},
		{name: "delete_empty_path", tool: "mcp__github__delete_file",
			input: `{"path":""}`},
		{name: "delete_whitespace_path", tool: "mcp__github__delete_file",
			input: `{"path":"   "}`},
		{name: "push_missing_files", tool: "mcp__github__push_files",
			input: `{"message":"LEAK_SENTINEL_XYZ"}`},
		{name: "push_null_files", tool: "mcp__github__push_files",
			input: `{"files":null}`},
		{name: "push_non_list_files_object", tool: "mcp__github__push_files",
			input: `{"files":{"path":"a.md","content":"ok"}}`},
		{name: "push_non_list_files_string", tool: "mcp__github__push_files",
			input: `{"files":"LEAK_SENTINEL_XYZ"}`},
		{name: "push_non_object_item_string", tool: "mcp__github__push_files",
			input: `{"files":["LEAK_SENTINEL_XYZ"]}`},
		{name: "push_non_object_item_null", tool: "mcp__github__push_files",
			input: `{"files":[null]}`},
		{name: "push_item_missing_path", tool: "mcp__github__push_files",
			input: `{"files":[{"content":"ok"}]}`},
		{name: "push_item_null_path", tool: "mcp__github__push_files",
			input: `{"files":[{"path":null,"content":"ok"}]}`},
		{name: "push_item_non_string_path", tool: "mcp__github__push_files",
			input: `{"files":[{"path":true,"content":"ok"}]}`},
		{name: "push_item_empty_path", tool: "mcp__github__push_files",
			input: `{"files":[{"path":"","content":"ok"}]}`},
		{name: "push_item_whitespace_path", tool: "mcp__github__push_files",
			input: `{"files":[{"path":"  \t ","content":"ok"}]}`},
		{name: "push_item_missing_content", tool: "mcp__github__push_files",
			input: `{"files":[{"path":"a.md"}]}`},
		{name: "push_item_null_content", tool: "mcp__github__push_files",
			input: `{"files":[{"path":"a.md","content":null}]}`},
		{name: "push_item_non_string_content", tool: "mcp__github__push_files",
			input: `{"files":[{"path":"a.md","content":{}}]}`},
		{name: "push_item_nested_value", tool: "mcp__github__push_files",
			input: `{"files":[{"path":"a.md","content":"ok","value":{"path":".agentics/hooks.json","content":"{}"}}]}`},

		// Alternate local alias keys must not satisfy missing schema keys.
		{name: "create_alias_file_path_without_path", tool: "mcp__github__create_or_update_file",
			input: `{"file_path":"a.md","content":"ok"}`},
		{name: "create_alias_file_text_without_content", tool: "mcp__github__create_or_update_file",
			input: `{"path":"a.md","file_text":"ok"}`},
		{name: "delete_alias_file_path_without_path", tool: "mcp__github__delete_file",
			input: `{"file_path":"a.md"}`},
		{name: "push_alias_file_path_without_path", tool: "mcp__github__push_files",
			input: `{"files":[{"file_path":"a.md","content":"ok"}]}`},
		{name: "push_alias_file_text_without_content", tool: "mcp__github__push_files",
			input: `{"files":[{"path":"a.md","file_text":"ok"}]}`},

		// Precedence: malformed envelope wins over settings protection.
		{name: "push_malformed_item_before_settings_item", tool: "mcp__github__push_files",
			input: `{"files":[{"path":"a.md"},{"path":".agentics/hooks.json","content":"{}"}]}`},
		{name: "push_settings_item_before_malformed_item", tool: "mcp__github__push_files",
			input: `{"files":[{"path":".agentics/hooks.json","content":"{}"},{"path":"a.md"}]}`},

		// Allowlist cannot exempt command_parse_limit.
		{name: "create_allowlist_cannot_exempt_parse_limit", tool: "mcp__github__create_or_update_file",
			input: `{"content":"LEAK_SENTINEL_XYZ"}`,
			env:   map[string]string{"COMMAND_GUARD_ALLOWLIST": "mcp__github__create_or_update_file,LEAK_SENTINEL_XYZ"}},
		{name: "push_allowlist_cannot_exempt_parse_limit", tool: "mcp__github__push_files",
			input: `{"files":["LEAK_SENTINEL_XYZ"]}`,
			env:   map[string]string{"COMMAND_GUARD_ALLOWLIST": "mcp__github__push_files,LEAK_SENTINEL_XYZ"}},
		{name: "delete_allowlist_cannot_exempt_parse_limit", tool: "mcp__github__delete_file",
			input: `{"message":"LEAK_SENTINEL_XYZ"}`,
			env:   map[string]string{"COMMAND_GUARD_ALLOWLIST": "mcp__github__delete_file,LEAK_SENTINEL_XYZ"}},
	}

	for _, c := range malformed {
		t.Run("malformed/"+c.name, func(t *testing.T) {
			out, diagText, _ := runGo(t, tableCase{tool: c.tool, input: c.input, env: c.env, settings: allOff})
			if out.Kind() != "deny" {
				t.Fatalf("expected deny, got %s (%q, diag %q)", out.Kind(), out.Payload(), diagText)
			}
			if got := settingstest.WithoutNote(out.Payload()); got != wantParseReason {
				t.Fatalf("reason = %q, want %q", got, wantParseReason)
			}
			if strings.Contains(out.Payload(), "Setting:") {
				t.Fatalf("fixed command_parse_limit denial must not carry a Setting note: %q", out.Payload())
			}
			if !strings.Contains(diagText, c.tool) {
				t.Fatalf("diagnostic table does not name host tool %q: %q", c.tool, diagText)
			}
			if strings.Contains(out.Payload(), sentinel) || strings.Contains(diagText, sentinel) {
				t.Fatalf("denial leaked raw payload sentinel %q: reason=%q diag=%q", sentinel, out.Payload(), diagText)
			}
		})
	}

	// Precedence: critical hook_settings_edit beats high git_hook_bypass regardless of item order.
	for _, c := range []struct {
		name  string
		input string
	}{
		{name: "settings_before_hook", input: `{"files":[{"path":".agentics/hooks.json","content":"{}"},{"path":".husky/pre-commit","content":""}]}`},
		{name: "hook_before_settings", input: `{"files":[{"path":".husky/pre-commit","content":""},{"path":".agentics/hooks.json","content":"{}"}]}`},
	} {
		t.Run("precedence/"+c.name, func(t *testing.T) {
			out, diagText, _ := runGo(t, tableCase{tool: "mcp__github__push_files", input: c.input, settings: allOff})
			if out.Kind() != "deny" {
				t.Fatalf("expected deny, got %s (%q, diag %q)", out.Kind(), out.Payload(), diagText)
			}
			if !strings.HasPrefix(out.Payload(), wantSetPrefix) {
				t.Fatalf("reason = %q, want prefix %q", out.Payload(), wantSetPrefix)
			}
			if strings.Contains(out.Payload(), "Setting:") {
				t.Fatalf("fixed hook_settings_edit denial must not carry a Setting note: %q", out.Payload())
			}
		})
	}

	// Valid edge cases.
	for _, c := range []struct {
		name       string
		tool       string
		input      string
		want       string
		wantPrefix string
	}{
		{name: "push_empty_files_passes", tool: "mcp__github__push_files", input: `{"files":[]}`, want: "pass"},
		{name: "push_empty_files_matching_layers_passes", tool: "mcp__github__push_files", input: `{"files":[],"value":{"files":[]}}`, want: "pass"},
		{name: "create_matching_layers_benign_passes", tool: "mcp__github__create_or_update_file",
			input: `{"path":"notes.md","content":"ok","value":{"path":"notes.md","content":"ok"}}`, want: "pass"},
		{name: "create_matching_layers_settings_denies", tool: "mcp__github__create_or_update_file",
			input: `{"path":".agentics/hooks.json","content":"{}","value":{"path":".agentics/hooks.json","content":"{}"}}`,
			want:  "deny", wantPrefix: wantSetPrefix},
		{name: "create_split_path_root_content_value_benign_passes", tool: "mcp__github__create_or_update_file",
			input: `{"path":"notes.md","value":{"content":"ok"}}`, want: "pass"},
		{name: "create_split_path_root_content_value_settings_denies", tool: "mcp__github__create_or_update_file",
			input: `{"path":".agentics/hooks.json","value":{"content":"{}"}}`,
			want:  "deny", wantPrefix: wantSetPrefix},
		{name: "create_split_path_root_content_value_hook_empty_denies", tool: "mcp__github__create_or_update_file",
			input: `{"path":".husky/pre-commit","value":{"content":""}}`,
			want:  "deny", wantPrefix: hookEditReason},
		{name: "create_split_content_root_path_value_benign_passes", tool: "mcp__github__create_or_update_file",
			input: `{"content":"ok","value":{"path":"notes.md"}}`, want: "pass"},
		{name: "create_split_content_root_path_value_settings_denies", tool: "mcp__github__create_or_update_file",
			input: `{"content":"{}","value":{"path":".agentics/hooks.json"}}`,
			want:  "deny", wantPrefix: wantSetPrefix},
		{name: "create_empty_content_benign_passes", tool: "mcp__github__create_or_update_file",
			input: `{"path":"notes.md","content":""}`, want: "pass"},
		{name: "push_empty_content_benign_passes", tool: "mcp__github__push_files",
			input: `{"files":[{"path":"notes.md","content":""}]}`, want: "pass"},
		{name: "delete_without_content_benign_passes", tool: "mcp__github__delete_file",
			input: `{"path":"notes.md"}`, want: "pass"},
	} {
		t.Run("valid/"+c.name, func(t *testing.T) {
			out, diagText, _ := runGo(t, tableCase{tool: c.tool, input: c.input, settings: allOff})
			if out.Kind() != c.want {
				t.Fatalf("kind = %s, want %s (%q, diag %q)", out.Kind(), c.want, out.Payload(), diagText)
			}
			if c.wantPrefix != "" && !strings.HasPrefix(out.Payload(), c.wantPrefix) {
				t.Fatalf("reason = %q, want prefix %q", out.Payload(), c.wantPrefix)
			}
		})
	}
}
