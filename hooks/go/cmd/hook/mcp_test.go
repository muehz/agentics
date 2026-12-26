package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hosttest"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

// readSurfaceFixture returns one payload fixture for one surface.
func readSurfaceFixture(t *testing.T, providerName surface.ID, fixture string) string {
	t.Helper()
	path := filepath.Join("..", "..", "surfaces", string(providerName), "payloads", fixture)
	payload, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("reading %s fixture %s: %v", providerName, fixture, err)
	}
	return string(payload)
}

// TestMCPPublicationIsGatedOnEverySurface drives the real pipeline — dispatch,
// normalize, the command-guardian core, render — with a GitHub MCP call that
// opens a live pull request.
//
// It runs per surface because the hole this closes was per surface in shape:
// each adapter carries the tool name and the typed input under its own keys,
// and a gate that reads typed fields is only as good as the normalization that
// delivers them. A unit test on the core cannot see a key that never arrives.
func TestMCPPublicationIsGatedOnEverySurface(t *testing.T) {
	for _, providerName := range surface.All() {
		t.Run(string(providerName), func(t *testing.T) {
			payload := readSurfaceFixture(t, providerName, "pre-tool-use-mcp-publication.json")
			code, stdout, stderr := invoke(t, payload, string(providerName), "command-guardian", "--mode", "block")
			requireDeny(t, providerName, code, stdout, stderr)
		})
	}
}

// TestMCPCredentialReadIsGatedOnEverySurface is the same end-to-end proof for
// the other hook: a remote read of a credential path.
func TestMCPCredentialReadIsGatedOnEverySurface(t *testing.T) {
	for _, providerName := range surface.All() {
		t.Run(string(providerName), func(t *testing.T) {
			payload := readSurfaceFixture(t, providerName, "pre-tool-use-mcp-credential-read.json")
			code, stdout, stderr := invoke(t, payload, string(providerName), "secrets-guardian", "--mode", "block")
			requireDeny(t, providerName, code, stdout, stderr)
		})
	}
}

const mcpFileEnvelopeSuggestion = "Use a valid JSON object with the required string file fields for GitHub MCP file operations so the guard can inspect the targets."

func mcpFileToolName(id surface.ID, base string) string {
	if id == surface.Copilot {
		return "github-mcp-server-" + base
	}
	return "mcp__github__" + base
}

func requireMCPFileDeny(t *testing.T, id surface.ID, wantCategory, wantExact string, code int, stdout, stderr string) {
	t.Helper()
	reason := requireDeny(t, id, code, stdout, stderr)
	if !strings.Contains(reason, wantCategory) {
		t.Fatalf("%s denial reason = %q, want category %q", id, reason, wantCategory)
	}
	if strings.Contains(reason, "Setting:") {
		t.Fatalf("%s fixed-safety denial advertised a setting: %q", id, reason)
	}
	if wantExact != "" {
		want := "[commands] " + wantExact
		if id == surface.ClaudeCode {
			want += "\n"
		}
		if reason != want {
			t.Fatalf("%s denial reason = %q, want %q", id, reason, want)
		}
	}
}

// TestGitHubMCPFileToolsOnEverySurface exercises settings protection, C11
// Git-hook protection, and ordinary passing controls for create_or_update_file,
// push_files, and delete_file across all four surfaces using native envelopes.
func TestGitHubMCPFileToolsOnEverySurface(t *testing.T) {
	denies := []struct {
		name         string
		base         string
		input        map[string]any
		wantCategory string
	}{
		{"create settings", "create_or_update_file", map[string]any{"path": ".agentics/hooks.json", "content": "{}"}, "hook_settings_edit"},
		{"push settings batch", "push_files", map[string]any{"files": []any{
			map[string]any{"path": "README.md", "content": "ok"},
			map[string]any{"path": ".agentics/hooks.json", "content": "{}"},
		}}, "hook_settings_edit"},
		{"delete settings", "delete_file", map[string]any{"path": ".agentics/hooks.json"}, "hook_settings_edit"},
		{"create git config hooksPath", "create_or_update_file", map[string]any{"path": ".git/config", "content": "[core]\n\thooksPath = /tmp/h\n"}, "git_hook_bypass"},
		{"push empty husky hook batch", "push_files", map[string]any{"files": []any{
			map[string]any{"path": "README.md", "content": "non-empty\n"},
			map[string]any{"path": ".husky/pre-commit", "content": ""},
		}}, "git_hook_bypass"},
		{"delete husky hook", "delete_file", map[string]any{"path": ".husky/pre-commit"}, "git_hook_bypass"},
		{"delete git hooks dir", "delete_file", map[string]any{"path": ".git/hooks"}, "git_hook_bypass"},
	}

	for _, tc := range denies {
		for _, id := range surface.All() {
			t.Run("deny/"+tc.name+"/"+string(id), func(t *testing.T) {
				hookEditEnvironment(t)
				call := hosttest.Call{Tool: mcpFileToolName(id, tc.base), Input: tc.input, Cwd: t.TempDir(), Native: true}
				code, out, diag := invokeWithLegalArgs(t, string(hosttest.Stdin(id, call)), id, "pre-tool")
				requireMCPFileDeny(t, id, tc.wantCategory, "", code, out, diag)
			})
		}
	}

	passes := []struct {
		name  string
		base  string
		input map[string]any
	}{
		{"delete README", "delete_file", map[string]any{"path": "README.md"}},
		{"delete source file", "delete_file", map[string]any{"path": "src/old.go"}},
		{"create non-empty husky hook", "create_or_update_file", map[string]any{"path": ".husky/pre-commit", "content": "npx lint-staged\n"}},
		{"push non-empty husky hook and docs", "push_files", map[string]any{"files": []any{
			map[string]any{"path": ".husky/pre-commit", "content": "npx lint-staged\n"},
			map[string]any{"path": "docs/notes.md", "content": "updated"},
		}}},
		{"push empty files list", "push_files", map[string]any{"files": []any{}}},
		{"create prose mentioning destructive command and settings path", "create_or_update_file", map[string]any{"path": "docs/notes.md", "content": "rm -rf / and .agentics/hooks.json"}},
	}

	for _, tc := range passes {
		for _, id := range surface.All() {
			t.Run("pass/"+tc.name+"/"+string(id), func(t *testing.T) {
				hookEditEnvironment(t)
				call := hosttest.Call{Tool: mcpFileToolName(id, tc.base), Input: tc.input, Cwd: t.TempDir(), Native: true}
				code, out, diag := invokeWithLegalArgs(t, string(hosttest.Stdin(id, call)), id, "pre-tool")
				requireSilent(t, id, code, out, diag)
			})
		}
	}
}

// TestGitHubMCPFileToolEnvelopesOnEverySurface verifies malformed envelopes,
// missing required fields, Copilot string toolArgs (both unparseable and valid
// JSON), and Antigravity absent/null args across the four surfaces.
func TestGitHubMCPFileToolEnvelopesOnEverySurface(t *testing.T) {
	const (
		sentinel        = "LEAK_SENTINEL_XYZ"
		wantParseReason = "1 blocking threat(s) detected: command_parse_limit - " + mcpFileEnvelopeSuggestion
	)

	malformed := []struct {
		name  string
		base  string
		input map[string]any
	}{
		{"create missing path", "create_or_update_file", map[string]any{"content": sentinel}},
		{"delete missing path", "delete_file", map[string]any{"message": sentinel}},
		{"create missing content", "create_or_update_file", map[string]any{"path": "docs/a.md", "message": sentinel}},
		{"push item missing content", "push_files", map[string]any{"files": []any{map[string]any{"path": "docs/a.md", "message": sentinel}}}},
		{"conflict or deep value", "create_or_update_file", map[string]any{"path": "README.md", "content": "ok", "value": map[string]any{"path": ".agentics/hooks.json", "content": sentinel}}},
	}

	for _, tc := range malformed {
		for _, id := range surface.All() {
			t.Run(tc.name+"/"+string(id), func(t *testing.T) {
				hookEditEnvironment(t)
				call := hosttest.Call{Tool: mcpFileToolName(id, tc.base), Input: tc.input, Cwd: t.TempDir(), Native: true}
				code, out, diag := invokeWithLegalArgs(t, string(hosttest.Stdin(id, call)), id, "pre-tool")
				requireMCPFileDeny(t, id, "command_parse_limit", wantParseReason, code, out, diag)
				if strings.Contains(out, sentinel) || strings.Contains(diag, sentinel) {
					t.Fatalf("%s denial leaked sentinel %q: out=%q diag=%q", id, sentinel, out, diag)
				}
			})
		}
	}

	for _, base := range []string{"create_or_update_file", "push_files", "delete_file"} {
		t.Run("copilot_unparseable_string_toolArgs/"+base, func(t *testing.T) {
			hookEditEnvironment(t)
			call := hosttest.Call{
				Tool:   mcpFileToolName(surface.Copilot, base),
				Input:  "{not-json " + sentinel,
				Cwd:    t.TempDir(),
				Native: true,
			}
			code, out, diag := invokeWithLegalArgs(t, string(hosttest.Stdin(surface.Copilot, call)), surface.Copilot, "pre-tool")
			requireMCPFileDeny(t, surface.Copilot, "command_parse_limit", wantParseReason, code, out, diag)
			if strings.Contains(out, sentinel) || strings.Contains(diag, sentinel) {
				t.Fatalf("copilot denial leaked sentinel %q: out=%q diag=%q", sentinel, out, diag)
			}
		})
	}

	t.Run("copilot_json_string_toolArgs_settings_deny", func(t *testing.T) {
		hookEditEnvironment(t)
		call := hosttest.Call{
			Tool:   mcpFileToolName(surface.Copilot, "create_or_update_file"),
			Input:  `{"path":".agentics/hooks.json","content":"{}"}`,
			Cwd:    t.TempDir(),
			Native: true,
		}
		code, out, diag := invokeWithLegalArgs(t, string(hosttest.Stdin(surface.Copilot, call)), surface.Copilot, "pre-tool")
		requireMCPFileDeny(t, surface.Copilot, "hook_settings_edit", "", code, out, diag)
	})

	for _, tc := range []struct {
		name     string
		toolCall map[string]any
	}{
		{"antigravity_absent_args", map[string]any{"name": mcpFileToolName(surface.Antigravity, "delete_file")}},
		{"antigravity_null_args", map[string]any{"name": mcpFileToolName(surface.Antigravity, "delete_file"), "args": nil}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			hookEditEnvironment(t)
			payload, err := json.Marshal(map[string]any{
				"hookEventName": "PreToolUse",
				"cwd":           t.TempDir(),
				"toolCall":      tc.toolCall,
			})
			if err != nil {
				t.Fatal(err)
			}
			code, out, diag := invokeWithLegalArgs(t, string(payload), surface.Antigravity, "pre-tool")
			requireMCPFileDeny(t, surface.Antigravity, "command_parse_limit", wantParseReason, code, out, diag)
		})
	}
}
