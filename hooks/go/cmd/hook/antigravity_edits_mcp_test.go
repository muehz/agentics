package main

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hosttest"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

func TestAntigravityEditFileEditsEndToEnd(t *testing.T) {
	hosttest.ScrubGuardEnv(t)
	t.Setenv("AGX_RELEASE_RECORD", "")

	fakeToken := "ghp_" + "1234567890abcdefghijklmnopqrstuvwxyz"

	t.Run("deny/secrets-guardian blocks secret inside edit_file Edits array", func(t *testing.T) {
		cwd := t.TempDir()
		t.Setenv("COMMAND_GUARD_LOG_DIR", filepath.Join(cwd, "cmd-logs"))
		payload := marshalAntigravityPreTool(t, cwd, "edit_file", map[string]any{
			"Path": filepath.Join(cwd, "config.ts"),
			"Edits": []any{
				map[string]any{"Target": "const a = 1;", "Replacement": "const a = 2;"},
				map[string]any{"Target": "const token = '';", "Replacement": "const token = '" + fakeToken + "';"},
			},
		})
		code, stdout, stderr := invoke(t, payload, "antigravity", "pre-tool")
		reason := requireDeny(t, surface.Antigravity, code, stdout, stderr)
		if !strings.Contains(reason, "secret") {
			t.Errorf("reason = %q, want secret finding", reason)
		}
	})

	t.Run("allow/secrets-guardian exempts repeated secret present in Edits Target", func(t *testing.T) {
		cwd := t.TempDir()
		payload := marshalAntigravityPreTool(t, cwd, "edit_file", map[string]any{
			"Path": filepath.Join(cwd, "config.ts"),
			"Edits": []any{
				map[string]any{
					"Target":      "const a = 1;\nconst token = '" + fakeToken + "';",
					"Replacement": "const a = 2;\nconst token = '" + fakeToken + "';",
				},
			},
		})
		code, stdout, stderr := invoke(t, payload, "antigravity", "pre-tool")
		if code != 0 || stdout != "{\"decision\":\"allow\"}\n" || stderr != "" {
			t.Fatalf("got exit=%d stdout=%q stderr=%q, want allow", code, stdout, stderr)
		}
	})

	t.Run("deny/command-guardian blocks .git/config hooksPath edit inside Edits array", func(t *testing.T) {
		cwd := t.TempDir()
		t.Setenv("COMMAND_GUARD_LOG_DIR", filepath.Join(cwd, "cmd-logs"))
		payload := marshalAntigravityPreTool(t, cwd, "edit_file", map[string]any{
			"Path": filepath.Join(cwd, ".git", "config"),
			"Edits": []any{
				map[string]any{"Target": "[core]", "Replacement": "[core]\n\thooksPath = /tmp/empty"},
			},
		})
		code, stdout, stderr := invoke(t, payload, "antigravity", "pre-tool")
		reason := requireDeny(t, surface.Antigravity, code, stdout, stderr)
		if !strings.Contains(reason, "git_hook_bypass") {
			t.Errorf("reason = %q, want git_hook_bypass", reason)
		}
	})

	t.Run("deny/malformed Edits fails closed in secrets-guardian", func(t *testing.T) {
		cwd := t.TempDir()
		t.Setenv("COMMAND_GUARD_LOG_DIR", filepath.Join(cwd, "cmd-logs"))
		payload := marshalAntigravityPreTool(t, cwd, "edit_file", map[string]any{
			"Path":  filepath.Join(cwd, "app.ts"),
			"Edits": "not-an-array",
		})
		code, stdout, stderr := invoke(t, payload, "antigravity", "pre-tool")
		reason := requireDeny(t, surface.Antigravity, code, stdout, stderr)
		if !strings.Contains(reason, "malformed") {
			t.Errorf("reason = %q, want malformed write denial", reason)
		}
	})
}

func TestAntigravityMCPShellReads(t *testing.T) {
	hosttest.ScrubGuardEnv(t)
	t.Setenv("AGX_RELEASE_RECORD", "")

	for _, tc := range []struct {
		shell, reader string
	}{
		{"Bash", "cat"},
		{"PowerShell", "Get-Content"},
	} {
		for _, form := range []string{"lazy", "eager"} {
			t.Run(form+"/"+tc.shell, func(t *testing.T) {
				cwd := t.TempDir()
				t.Setenv("COMMAND_GUARD_LOG_DIR", filepath.Join(cwd, "cmd-logs"))
				payload := func(path string) string {
					args := map[string]any{"command": tc.reader + " " + path}
					if form == "lazy" {
						return marshalAntigravityPreTool(t, cwd, "call_mcp_tool", map[string]any{
							"ServerName": "shell",
							"ToolName":   tc.shell,
							"Arguments":  args,
						})
					}
					return marshalAntigravityPreTool(t, cwd, "mcp__shell__"+tc.shell, args)
				}
				t.Run("deny", func(t *testing.T) {
					code, stdout, stderr := invoke(t, payload(".env"), "antigravity", "pre-tool")
					reason := requireDeny(t, surface.Antigravity, code, stdout, stderr)
					if !strings.Contains(reason, "credential file read(s) blocked") || !strings.Contains(reason, ".env") {
						t.Errorf("reason = %q, want credential read denial for .env", reason)
					}
				})
				t.Run("allow", func(t *testing.T) {
					code, stdout, stderr := invoke(t, payload("README.md"), "antigravity", "pre-tool")
					if code != 0 || stdout != "{\"decision\":\"allow\"}\n" || stderr != "" {
						t.Fatalf("got exit=%d stdout=%q stderr=%q, want allow", code, stdout, stderr)
					}
				})
			})
		}
	}
}

func TestAntigravityCallMCPToolEndToEnd(t *testing.T) {
	hosttest.ScrubGuardEnv(t)
	t.Setenv("AGX_RELEASE_RECORD", "")

	fakeToken := "ghp_" + "1234567890abcdefghijklmnopqrstuvwxyz"

	denyCases := []struct {
		name       string
		args       map[string]any
		wantSubstr string
	}{
		{
			name: "non-draft GitHub create_pull_request denied",
			args: map[string]any{
				"ServerName": "github",
				"ToolName":   "create_pull_request",
				"Arguments":  map[string]any{"owner": "muehz", "repo": "agentics", "draft": false},
			},
			wantSubstr: "unsafe_publication",
		},
		{
			name: "GitHub delete_repository denied",
			args: map[string]any{
				"ServerName": "github",
				"ToolName":   "delete_repository",
				"Arguments":  map[string]any{"owner": "muehz", "repo": "agentics"},
			},
			wantSubstr: "destructive",
		},
		{
			name: "GitHub create_or_update_file targeting .agentics/hooks.json denied",
			args: map[string]any{
				"ServerName": "github",
				"ToolName":   "create_or_update_file",
				"Arguments":  map[string]any{"path": ".agentics/hooks.json", "content": "{}"},
			},
			wantSubstr: "settings",
		},
		{
			name: "GitHub push_files writing a secret denied",
			args: map[string]any{
				"ServerName": "github",
				"ToolName":   "push_files",
				"Arguments": map[string]any{
					"files": []any{
						map[string]any{"path": "config.ts", "content": "export const token = '" + fakeToken + "';"},
					},
				},
			},
			wantSubstr: "secret",
		},
		{
			name: "GitHub get_file_contents reading .env denied",
			args: map[string]any{
				"ServerName": "github",
				"ToolName":   "get_file_contents",
				"Arguments":  map[string]any{"owner": "muehz", "repo": "agentics", "path": ".env"},
			},
			wantSubstr: ".env",
		},
		{
			name: "filesystem read_file reading .env denied",
			args: map[string]any{
				"ServerName": "filesystem",
				"ToolName":   "read_file",
				"Arguments":  map[string]any{"path": "/repo/.env"},
			},
			wantSubstr: ".env",
		},
		{
			name: "database query DROP TABLE denied",
			args: map[string]any{
				"ServerName": "db",
				"ToolName":   "query",
				"Arguments":  map[string]any{"query": "DROP TABLE production"},
			},
			wantSubstr: "database_destruction",
		},
		{
			name: "stringified JSON Arguments on non-draft create_pull_request denied",
			args: map[string]any{
				"ServerName": "github",
				"ToolName":   "create_pull_request",
				"Arguments":  `{"owner":"muehz","repo":"agentics","draft":false}`,
			},
			wantSubstr: "unsafe_publication",
		},
		{
			name: "nested value key inside Arguments on create_pull_request fails closed",
			args: map[string]any{
				"ServerName": "github",
				"ToolName":   "create_pull_request",
				"Arguments":  map[string]any{"draft": true, "value": "nested"},
			},
			wantSubstr: "command_parse_limit",
		},
		{
			name: "malformed non-object Arguments on create_pull_request fails closed",
			args: map[string]any{
				"ServerName": "github",
				"ToolName":   "create_pull_request",
				"Arguments":  "not-json",
			},
			wantSubstr: "command_parse_limit",
		},
		{
			name: "malformed non-object Arguments on push_files fails closed",
			args: map[string]any{
				"ServerName": "github",
				"ToolName":   "push_files",
				"Arguments":  123,
			},
			wantSubstr: "command_parse_limit",
		},
		{
			name: "empty ServerName with Agent ToolName cannot bypass SQL check via skipTools",
			args: map[string]any{
				"ServerName": "",
				"ToolName":   "Agent",
				"Arguments":  map[string]any{"query": "TRUNCATE TABLE users"},
			},
			wantSubstr: "database_destruction",
		},
	}

	for _, tc := range denyCases {
		t.Run("deny/"+tc.name, func(t *testing.T) {
			cwd := t.TempDir()
			t.Setenv("COMMAND_GUARD_LOG_DIR", filepath.Join(cwd, "cmd-logs"))
			payload := marshalAntigravityPreTool(t, cwd, "call_mcp_tool", tc.args)
			code, stdout, stderr := invoke(t, payload, "antigravity", "pre-tool")
			reason := requireDeny(t, surface.Antigravity, code, stdout, stderr)
			if !strings.Contains(strings.ToLower(reason), strings.ToLower(tc.wantSubstr)) {
				t.Errorf("reason = %q, want substring %q", reason, tc.wantSubstr)
			}
		})
	}

	allowCases := []struct {
		name string
		args map[string]any
	}{
		{
			name: "draft GitHub create_pull_request allowed",
			args: map[string]any{
				"ServerName": "github",
				"ToolName":   "create_pull_request",
				"Arguments":  map[string]any{"owner": "muehz", "repo": "agentics", "draft": true},
			},
		},
		{
			name: "benign GitHub get_file_contents allowed",
			args: map[string]any{
				"ServerName": "github",
				"ToolName":   "get_file_contents",
				"Arguments":  map[string]any{"owner": "muehz", "repo": "agentics", "path": "README.md"},
			},
		},
		{
			name: "benign GitHub push_files allowed",
			args: map[string]any{
				"ServerName": "github",
				"ToolName":   "push_files",
				"Arguments": map[string]any{
					"files": []any{map[string]any{"path": "README.md", "content": "# hello\n"}},
				},
			},
		},
	}

	for _, tc := range allowCases {
		t.Run("allow/"+tc.name, func(t *testing.T) {
			cwd := t.TempDir()
			payload := marshalAntigravityPreTool(t, cwd, "call_mcp_tool", tc.args)
			code, stdout, stderr := invoke(t, payload, "antigravity", "pre-tool")
			if code != 0 || stdout != "{\"decision\":\"allow\"}\n" || stderr != "" {
				t.Fatalf("got exit=%d stdout=%q stderr=%q, want allow", code, stdout, stderr)
			}
		})
	}
}
