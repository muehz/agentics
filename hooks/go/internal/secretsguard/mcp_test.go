package secretsguard

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/toolcall"
	"github.com/muehz/agentics/hooks/go/internal/toolname"
)

func TestMCPReadShapeAssignments(t *testing.T) {
	// Use an anonymous pair so a missing field on the owner cannot satisfy the test.
	dir := t.TempDir()
	file := filepath.Join(dir, "read_shape.go")
	overlay := filepath.Join(dir, "overlay.json")
	data, err := json.Marshal(map[string]map[string]string{"Replace": {"read_shape.go": file}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(overlay, data, 0600); err != nil {
		t.Fatal(err)
	}
	build := func(shape string) (string, error) {
		t.Helper()
		source := "package secretsguard\nvar _, _ = typedMCPReadPaths(nil, " + shape + ")\n"
		if err := os.WriteFile(file, []byte(source), 0600); err != nil {
			t.Fatal(err)
		}
		out, err := exec.CommandContext(t.Context(), "go", "build", "-overlay", overlay, ".").CombinedOutput()
		return string(out), err
	}
	if out, err := build(`filesystemMCPReads["read_multiple_files"]`); err != nil {
		t.Fatalf("valid list shape: %v\n%s", err, out)
	}
	out, err := build(`struct{field string; multiple bool}{"path", true}`)
	if err == nil {
		t.Fatal("singular path with list cardinality compiled")
	}
	if !strings.Contains(out, "read_shape.go:2:") || !strings.Contains(out, "cannot use") ||
		!strings.Contains(out, "as mcpReadShape value in argument to typedMCPReadPaths") {
		t.Fatalf("expected mixed read shape rejection at the argument: %s", out)
	}
}

func TestMCPReadShapeBoundary(t *testing.T) {
	const wantError = "secrets-guardian could not inspect a recognized filesystem MCP read because its required path field is missing or has the wrong type"
	for _, tc := range []struct {
		name, tool string
		input      map[string]any
		want       string
	}{
		{"single", "read_file", map[string]any{"path": "README.md"}, "pass"},
		{"nested list", "read_multiple_files", map[string]any{"value": map[string]any{"paths": []any{"a", "b"}}}, "pass"},
		{"outer wins", "read_media_file", map[string]any{"path": "README.md", "value": map[string]any{"path": ".env"}}, "pass"},
		{"list under path", "read_text_file", map[string]any{"path": []any{"private-marker"}, "value": map[string]any{"path": "a"}}, "deny"},
		{"scalar under paths", "read_multiple_files", map[string]any{"paths": "private-marker", "value": map[string]any{"paths": []any{"a"}}}, "deny"},
		{"null outer path", "read_file", map[string]any{"path": nil, "value": map[string]any{"path": "a"}}, "deny"},
		{"empty list", "read_multiple_files", map[string]any{"paths": []any{}}, "deny"},
		{"mixed list", "read_multiple_files", map[string]any{"paths": []any{"private-marker", false}}, "deny"},
		{"missing", "read_file", map[string]any{"paths": []any{"a"}}, "deny"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			kind, message := run(t, buildEvent(t, "mcp__filesystem__"+tc.tool, tc.input), nil)
			if kind != tc.want || (kind == "deny" && message != wantError) || (kind == "pass" && message != "") {
				t.Fatalf("want %s with unchanged payload, got %s %q", tc.want, kind, message)
			}
		})
	}

	original := filesystemMCPReads["read_file"]
	t.Cleanup(func() { filesystemMCPReads["read_file"] = original })
	for _, shape := range []mcpReadShape{0, 255} {
		filesystemMCPReads["read_file"] = shape
		input := map[string]any{"path": "private-marker", "paths": []any{"a"}, "": "a"}
		kind, message := run(t, buildEvent(t, "mcp__filesystem__read_file", input), nil)
		if kind != "deny" || message != wantError {
			t.Errorf("shape %d: want fixed denial, got %s %q", shape, kind, message)
		}
	}
}

// TestMCPReadDirection pins the remote half of the read direction.
//
// A `.env` committed to a repository is the same credential whether it is read
// from the working tree or fetched over the API, so the remote path is
// classified by the same table and denies the same way.
func TestMCPReadDirection(t *testing.T) {
	cases := []struct {
		name  string
		tool  string
		input map[string]any
		want  string
	}{
		{"filesystem single read is inspected", "mcp__filesystem__read_file",
			map[string]any{"path": ".env"}, "deny"},
		{"filesystem list inspects later entries", "mcp__filesystem__read_multiple_files",
			map[string]any{"paths": []any{"README.md", ".env"}}, "deny"},
		{"remote dotenv read is blocked", "mcp__github__get_file_contents",
			map[string]any{"owner": "o", "repo": "r", "path": ".env"}, "deny"},
		{"remote ssh key read is blocked", "mcp__github__get_file_contents",
			map[string]any{"owner": "o", "repo": "r", "path": "deploy/id_rsa"}, "deny"},
		{"remote ordinary file passes", "mcp__github__get_file_contents",
			map[string]any{"owner": "o", "repo": "r", "path": "README.md"}, "pass"},
		// The template exemption is a property of the classifier, so it
		// reaches the remote path for free. Pinning it here keeps a future
		// refactor from re-implementing classification per transport.
		{"remote dotenv template passes", "mcp__github__get_file_contents",
			map[string]any{"owner": "o", "repo": "r", "path": ".env.example"}, "pass"},
		// A directory listing with no path names no file.
		{"remote read with no path passes", "mcp__github__get_file_contents",
			map[string]any{"owner": "o", "repo": "r"}, "pass"},
		// Host namespace spellings.
		{"dot namespace is inspected", "github.get_file_contents",
			map[string]any{"owner": "o", "repo": "r", "path": ".env"}, "deny"},
		{"unnamespaced is inspected", "get_file_contents",
			map[string]any{"owner": "o", "repo": "r", "path": ".env"}, "deny"},
		// A different tool whose name merely contains the gated one.
		{"longer neighbour is not inspected", "mcp__github__get_file_contents_batch",
			map[string]any{"owner": "o", "repo": "r", "path": ".env"}, "pass"},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			kind, _ := run(t, buildEvent(t, c.tool, c.input), nil)
			if kind != c.want {
				t.Fatalf("expected %s, got %s", c.want, kind)
			}
		})
	}
}

// TestMCPWriteDirection pins the remote half of the write direction.
//
// This half matters more than its local counterpart. A file pushed straight to
// a branch never touches the working tree, so no check of local files
// sees it. For these tools the guardian is the only check.
func TestMCPWriteDirection(t *testing.T) {
	t.Run("single file write with a secret is blocked", func(t *testing.T) {
		kind, message := run(t, buildEvent(t, "mcp__github__create_or_update_file", map[string]any{
			"owner": "o", "repo": "r", "branch": "b", "message": "m",
			"path":    "src/config.ts",
			"content": "export const key = \"" + fakeAWSKey + "\";\n",
		}), nil)
		if kind != "deny" {
			t.Fatalf("expected deny, got %s (%s)", kind, message)
		}
		if !strings.Contains(message, "src/config.ts") {
			t.Fatalf("message does not name the target path: %q", message)
		}
		// The matched value must never be reproduced in full: a deny reason is
		// replayed to the model.
		if strings.Contains(message, fakeAWSKey) {
			t.Fatalf("message reproduced the secret: %q", message)
		}
	})

	t.Run("single file write without a secret passes", func(t *testing.T) {
		kind, _ := run(t, buildEvent(t, "mcp__github__create_or_update_file", map[string]any{
			"owner": "o", "repo": "r", "branch": "b", "message": "m",
			"path": "README.md", "content": "# hello\n",
		}), nil)
		if kind != "pass" {
			t.Fatalf("expected pass, got %s", kind)
		}
	})

	t.Run("multi file push is scanned per file", func(t *testing.T) {
		kind, message := run(t, buildEvent(t, "mcp__github__push_files", map[string]any{
			"owner": "o", "repo": "r", "branch": "b", "message": "m",
			"files": []any{
				map[string]any{"path": "README.md", "content": "# hello\n"},
				map[string]any{"path": "deploy/env.sh", "content": "AWS_ACCESS_KEY_ID=" + fakeAWSKey + "\n"},
			},
		}), nil)
		if kind != "deny" {
			t.Fatalf("expected deny, got %s (%s)", kind, message)
		}
		// The offending file is named even though the call carries no
		// top-level path, so a reader knows which entry to fix.
		if !strings.Contains(message, "deploy/env.sh") {
			t.Fatalf("message does not name the offending file: %q", message)
		}
	})

	t.Run("multi file push of clean files passes", func(t *testing.T) {
		kind, _ := run(t, buildEvent(t, "mcp__github__push_files", map[string]any{
			"owner": "o", "repo": "r", "branch": "b", "message": "m",
			"files": []any{
				map[string]any{"path": "a.md", "content": "one\n"},
				map[string]any{"path": "b.md", "content": "two\n"},
			},
		}), nil)
		if kind != "pass" {
			t.Fatalf("expected pass, got %s", kind)
		}
	})

	// The placeholder filter skips example values, so documentation
	// showing an example key must not block a push.
	t.Run("placeholder in a pushed file passes", func(t *testing.T) {
		kind, _ := run(t, buildEvent(t, "mcp__github__push_files", map[string]any{
			"owner": "o", "repo": "r", "branch": "b", "message": "m",
			"files": []any{
				map[string]any{"path": "docs/setup.md", "content": "Set it like this: " + fakePlaceholderKey + "\n"},
			},
		}), nil)
		if kind != "pass" {
			t.Fatalf("expected pass, got %s", kind)
		}
	})

	// The write direction never classifies the PATH. Pushing a `.env` is
	// ordinary setup work; only its content is examined.
	t.Run("pushing a credential path with clean content passes", func(t *testing.T) {
		kind, _ := run(t, buildEvent(t, "mcp__github__create_or_update_file", map[string]any{
			"owner": "o", "repo": "r", "branch": "b", "message": "m",
			"path": ".env.example", "content": "AWS_ACCESS_KEY_ID=replace-me\n",
		}), nil)
		if kind != "pass" {
			t.Fatalf("expected pass, got %s", kind)
		}
	})

	// A per-file allowlist entry must exempt that file alone, not the call.
	t.Run("allowlist exempts one pushed file", func(t *testing.T) {
		env := map[string]string{"SECRETS_GUARD_ALLOWLIST": "testdata/"}
		kind, _ := run(t, buildEvent(t, "mcp__github__push_files", map[string]any{
			"owner": "o", "repo": "r", "branch": "b", "message": "m",
			"files": []any{
				map[string]any{"path": "testdata/fixture.env", "content": "AWS_ACCESS_KEY_ID=" + fakeAWSKey + "\n"},
			},
		}), env)
		if kind != "pass" {
			t.Fatalf("expected pass, got %s", kind)
		}

		kind, _ = run(t, buildEvent(t, "mcp__github__push_files", map[string]any{
			"owner": "o", "repo": "r", "branch": "b", "message": "m",
			"files": []any{
				map[string]any{"path": "testdata/fixture.env", "content": "AWS_ACCESS_KEY_ID=" + fakeAWSKey + "\n"},
				map[string]any{"path": "src/live.ts", "content": "const k = \"" + fakeGitHubPAT + "\";\n"},
			},
		}), env)
		if kind != "deny" {
			t.Fatalf("an allowlisted sibling must not exempt the whole call, got %s", kind)
		}
	})

	t.Run("warn mode reports instead of denying", func(t *testing.T) {
		kind, _ := run(t, buildEvent(t, "mcp__github__create_or_update_file", map[string]any{
			"owner": "o", "repo": "r", "branch": "b", "message": "m",
			"path": "src/config.ts", "content": "const k = \"" + fakeAWSKey + "\";\n",
		}), map[string]string{"SECRETS_GUARD_MODE": "warn"})
		if kind != "context" {
			t.Fatalf("expected context, got %s", kind)
		}
	})
}

// TestMCPValueEnvelope pins reads through the envelope Copilot and Codex wrap
// a tool's arguments in.
//
// Without it this hook finds no path and no content for an MCP call on two of
// the three surfaces, and a guardrail that finds nothing passes.
func TestMCPValueEnvelope(t *testing.T) {
	t.Run("enveloped credential path is blocked", func(t *testing.T) {
		kind, _ := run(t, buildEvent(t, "mcp__github__get_file_contents", map[string]any{
			"value": map[string]any{"owner": "o", "repo": "r", "path": ".env"},
		}), nil)
		if kind != "deny" {
			t.Fatalf("expected deny, got %s", kind)
		}
	})

	t.Run("enveloped ordinary path passes", func(t *testing.T) {
		kind, _ := run(t, buildEvent(t, "mcp__github__get_file_contents", map[string]any{
			"value": map[string]any{"owner": "o", "repo": "r", "path": "README.md"},
		}), nil)
		if kind != "pass" {
			t.Fatalf("expected pass, got %s", kind)
		}
	})

	t.Run("enveloped multi file push is scanned", func(t *testing.T) {
		kind, message := run(t, buildEvent(t, "mcp__github__push_files", map[string]any{
			"value": map[string]any{
				"owner": "o", "repo": "r", "branch": "b", "message": "m",
				"files": []any{
					map[string]any{"path": "deploy/env.sh", "content": "AWS_ACCESS_KEY_ID=" + fakeAWSKey + "\n"},
				},
			},
		}), nil)
		if kind != "deny" {
			t.Fatalf("expected deny, got %s (%s)", kind, message)
		}
	})

	// A non-object envelope must not panic or match.
	t.Run("string envelope passes", func(t *testing.T) {
		kind, _ := run(t, buildEvent(t, "mcp__github__get_file_contents", map[string]any{
			"value": ".env",
		}), nil)
		if kind != "pass" {
			t.Fatalf("expected pass, got %s", kind)
		}
	})
}

// TestMCPToolsAreNotCrossWired guards the one hazard of normalizing tool
// names: a local tool must never be pulled into a gate it was not in, and a
// remote tool must land in exactly one direction.
func TestMCPToolsAreNotCrossWired(t *testing.T) {
	for name := range mcpReadTools {
		if mcpWriteTools[name] {
			t.Fatalf("%q is in both directions; the write branch would shadow the read", name)
		}
		if inspectedTools[name] || toolname.IsShell(name) || toolcall.IsFileWrite(name) {
			t.Fatalf("%q duplicates a local tool name", name)
		}
	}
	for name := range mcpWriteTools {
		if inspectedTools[name] || toolname.IsShell(name) || toolcall.IsFileWrite(name) {
			t.Fatalf("%q duplicates a local tool name", name)
		}
	}
}
