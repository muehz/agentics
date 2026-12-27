package main

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hosttest"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

// proofGitHubToolName spells a GitHub MCP tool the way each surface names it.
func proofGitHubToolName(surface surface.ID, tool string) string {
	switch surface {
	case "copilot":
		return "github." + tool
	case "codex":
		return "mcp__github/" + tool
	default:
		return "mcp__github__" + tool
	}
}

// TestPreToolOutcomeProof proves, through the real entry point on every
// surface, what the grouped pre-tool event now does: it names itself in a
// denial, the retired rules no longer gate, the kept rules still do, and no
// command-rule switch lifts the deploy gate. It also proves the retired
// post-tool event is an unknown hook.
func TestPreToolOutcomeProof(t *testing.T) {
	for _, surface := range surface.All() {
		t.Run(string(surface), func(t *testing.T) {
			hosttest.ScrubGuardEnv(t)
			root := t.TempDir()
			t.Setenv("COMMAND_GUARD_LOG_DIR", t.TempDir())
			t.Setenv("RELEASE_GUARD_LOG_DIR", t.TempDir())
			outcome := func(payload, want string) string {
				t.Helper()
				code, out, diagnostic := invokeWithLegalArgs(t, payload, surface, "pre-tool")
				requireOutcome(t, surface, want, "", code, out, diagnostic)
				return out + diagnostic
			}
			shell := func(command, want string) string {
				t.Helper()
				return outcome(secretsShellStdin(surface, root, "Bash", command), want)
			}
			mcp := func(tool string, input map[string]any, want string) string {
				t.Helper()
				return outcome(string(hosttest.Stdin(surface, hosttest.Call{Tool: proofGitHubToolName(surface, tool), Input: input, Cwd: root, Native: true})), want)
			}
			repo := map[string]any{"owner": "o", "repo": "r"}

			// The grouped check names itself, and the deploy rule is part of it.
			for _, command := range []string{"rm -rf /", "kubectl apply -f x.yaml"} {
				if text := shell(command, "deny"); !strings.Contains(text, "[commands]") {
					t.Fatalf("%q: the denial does not carry the commands label: %q", command, text)
				}
			}
			if text := mcp("delete_repository", repo, "deny"); !strings.Contains(text, "[commands]") {
				t.Fatalf("delete_repository: the denial does not carry the commands label: %q", text)
			}

			// Removed rules no longer gate.
			for _, command := range []string{
				"git push --force origin main", "git push origin +main", "gh pr merge 1", "gh stack merge",
				"gh release create v1", "gh release edit v1 --draft=false",
			} {
				shell(command, "pass")
			}
			mcp("merge_pull_request", map[string]any{"owner": "o", "repo": "r", "pullNumber": 1}, "pass")

			// Kept rules still gate.
			for _, command := range []string{
				"rm -rf /", "git reset --hard origin/main", "git clean -fdx", "gh pr create --title x", "gh pr ready 1",
				"npm publish", "git commit --no-verify -m x", "cat .env",
			} {
				shell(command, "deny")
			}

			// The command rules' switches never lift the deploy gate.
			t.Setenv("SKIP_COMMAND_GUARD", "true")
			t.Setenv("COMMAND_GUARD_ALLOWLIST", "kubectl")
			shell("kubectl apply -f x.yaml", "deny")
			shell("rm -rf /", "pass")
		})
	}

	// The retired event is an unknown hook, a non-blocking usage error.
	code, _, stderr := invoke(t, "{}", "claude-code", "post-tool")
	if code != 1 || !strings.Contains(stderr, `unknown hook "post-tool"`) {
		t.Fatalf("post-tool: exit=%d stderr=%q, want exit 1 and the unknown-hook message", code, stderr)
	}
}

func TestGitHubPolicyRoutes(t *testing.T) {
	pinScriptGuardEnv(t)
	root := t.TempDir()
	for _, tc := range []struct {
		name, tool string
		input      map[string]any
		reason     string
	}{
		{"draft prose", "create_pull_request", map[string]any{"draft": true, "body": "gh repo delete owner/repo"}, ""},
		{"draft string", "create_pull_request", map[string]any{"draft": "true"}, "unsafe_publication"},
		{"draft conflict", "update_pull_request", map[string]any{"draft": true, "value": map[string]any{"draft": false}}, "unsafe_publication"},
		{"missing draft", "update_pull_request_draft_state", map[string]any{"pullNumber": 1}, "unsafe_publication"},
		{"remote search", "github_support_docs_search", map[string]any{"query": "DROP TABLE example"}, ""},
		{"code search", "search_code", map[string]any{"query": "DROP TABLE example"}, ""},
		{"settings", "create_or_update_file", map[string]any{"path": ".agentics/hooks.json", "content": "{}"}, "hook_settings_edit"},
		{"missing content", "push_files", map[string]any{"files": []any{map[string]any{"path": "README.md"}}}, "command_parse_limit"},
		{"hook", "delete_file", map[string]any{"path": ".husky/pre-commit"}, "git_hook_bypass"},
		{"ordinary file", "delete_file", map[string]any{"path": "README.md"}, ""},
	} {
		for _, id := range surface.All() {
			t.Run(string(id)+"/"+tc.name, func(t *testing.T) {
				tool := proofGitHubToolName(id, tc.tool)
				if id == surface.Copilot {
					tool = mcpFileToolName(id, tc.tool)
				}
				payload := hosttest.Stdin(id, hosttest.Call{Tool: tool, Native: true, Cwd: root, Input: tc.input})
				reason := tc.reason
				// Only Claude presents arguments at the root. The other adapters
				// wrap them in value, so a further value is a malformed envelope.
				if _, nested := tc.input["value"]; nested && id != surface.ClaudeCode {
					reason = "command_parse_limit"
				}
				requirePolicyRoutes(t, id, string(payload), "command-guardian", reason)
			})
		}
	}
}

func TestScriptPolicyControls(t *testing.T) {
	pinScriptGuardEnv(t)
	root := t.TempDir()
	writeScript(t, root, "outer.sh", "./missing-helper\n")
	record := filepath.Join(root, "record.md")
	writeHardeningFile(t, record, "# Change Record: synthetic verification\n")
	for _, id := range surface.All() {
		t.Run(string(id), func(t *testing.T) {
			payload := scriptStdin(id, root, "bash ./outer.sh")
			check := func(guard, reason string) {
				t.Helper()
				code, out, diagnostic := invokeWithLegalArgs(t, payload, id, guard)
				if reason == "" {
					requireSilent(t, id, code, out, diagnostic)
					return
				}
				requireOutcome(t, id, "deny", reason, code, out, diagnostic)
			}
			check("command-guardian", "script-unreadable")
			check("release-guardian", "script-unreadable")
			check("secrets-guardian", "script-unreadable")
			t.Setenv("COMMAND_GUARD_MODE", "warn")
			code, out, diagnostic := invokeWithLegalArgs(t, payload, id, "command-guardian")
			assertCommandWarn(t, id, code, out, diagnostic, "script-unreadable")
			t.Setenv("COMMAND_GUARD_MODE", "block")
			t.Setenv("COMMAND_GUARD_ALLOWLIST", "outer.sh")
			check("command-guardian", "")
			check("release-guardian", "script-unreadable")
			t.Setenv("AGX_RELEASE_RECORD", record)
			check("release-guardian", "")
			t.Setenv("SECRETS_GUARD_MODE", "warn")
			check("secrets-guardian", "script-unreadable")
			check("pre-tool", "script-unreadable")

			// Authorize the release so the secrets decision is observable alone.
			t.Setenv("SECRETS_GUARD_MODE", "block")
			requirePolicyRoutes(t, id, scriptStdin(id, root, "helm upgrade app ./chart --dry-run=false"), "secrets-guardian", "")
			requirePolicyRoutes(t, id, scriptStdin(id, root, "helm upgrade app ./chart --dry-run false"), "secrets-guardian", "helm upgrade dry-run")
		})
	}
}

func TestCodexPermissionModeRoutes(t *testing.T) {
	pinScriptGuardEnv(t)
	t.Setenv("SKIP_COMMAND_GUARD", "true")
	t.Setenv("SKIP_SECRETS_GUARD", "true")
	for _, tc := range []struct {
		name       string
		value      any
		diagnostic string
	}{
		{"null", nil, ""}, {"ordinary", "default", ""},
		{"embedded NUL", "de\x00fault", "permission_mode contains NUL"},
		{"object", map[string]any{}, "Codex field permission_mode must be a string or null"},
	} {
		payload := payloadWithField(t, surface.Codex, "permission_mode", tc.value)
		for _, route := range []string{"pre-tool", "command-guardian", "release-guardian", "secrets-guardian"} {
			t.Run(tc.name+"/"+route, func(t *testing.T) {
				code, out, diagnostic := invokeWithLegalArgs(t, payload, surface.Codex, route)
				switch {
				case tc.diagnostic == "":
					requireSilent(t, surface.Codex, code, out, diagnostic)
				case route == "pre-tool":
					requireOutcome(t, surface.Codex, "deny", "malformed or mismatched event payload", code, out, diagnostic)
				case code != 0 || out != "{}\n" || diagnostic != "codex: malformed PreToolUse payload: "+tc.diagnostic+"\n":
					t.Fatalf("exit %d, stdout %q, stderr %q", code, out, diagnostic)
				}
			})
		}
	}
}
