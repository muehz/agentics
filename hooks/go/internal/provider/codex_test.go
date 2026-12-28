package provider

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestCodexPatchOperationAssignments(t *testing.T) {
	// Compile inside the real package without adding files to the checkout.
	dir := t.TempDir()
	file := filepath.Join(dir, "patch_assignment.go")
	overlay := filepath.Join(dir, "overlay.json")
	data, err := json.Marshal(map[string]map[string]string{"Replace": {"patch_assignment.go": file}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(overlay, data, 0600); err != nil {
		t.Fatal(err)
	}
	build := func(assignments string) (string, error) {
		t.Helper()
		source := `package provider
var filePath = "app.txt"
` + assignments
		if err := os.WriteFile(file, []byte(source), 0600); err != nil {
			t.Fatal(err)
		}
		out, err := exec.CommandContext(t.Context(), "go", "build", "-overlay", overlay, ".").CombinedOutput()
		return string(out), err
	}
	if out, err := build(`var _ = codexPatchWriteState{path: filePath, kind: codexPatchAdd}
var _ = codexPatchWriteState{path: filePath, kind: codexPatchUpdate}`); err != nil {
		t.Fatalf("valid patch assignments: %v\n%s", err, out)
	}
	out, err := build(`var _ = codexPatchWriteState{path: codexPatchAdd, kind: filePath}
var _ = codexPatchWriteState{path: "add", kind: "app.txt"}`)
	if err == nil {
		t.Fatal("compiler accepted file paths as patch operations")
	}
	for _, want := range []string{
		"cannot use filePath (variable of type string) as codexPatchOperation value in struct literal",
		`cannot use "app.txt" (untyped string constant) as codexPatchOperation value in struct literal`,
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("missing type rejection %q:\n%s", want, out)
		}
	}
}

func TestCollectPatchWritesRejectsInvalidOperation(t *testing.T) {
	for _, tc := range []struct {
		name  string
		kind  codexPatchOperation
		added []string
	}{
		{"zero", 0, []string{"new"}},
		{"unknown", 255, []string{"new"}},
		{"zero without content", 0, nil},
		{"unknown without content", 255, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			// An otherwise complete hunk must not let an unknown operation
			// pass as an update or release an earlier write.
			writes, ok := collectPatchWrites([]*codexPatchWriteState{
				{path: "first.txt", kind: codexPatchAdd, added: []string{"first"}},
				{path: "app.txt", kind: tc.kind, hasHunk: true, hasBody: true, currentHunkHasBody: true, added: tc.added},
			})
			if ok || writes != nil {
				t.Fatalf("invalid operation returned (%v, %v), want (nil, false)", writes, ok)
			}
		})
	}
}

func TestCodexPatchGrammarThroughNormalize(t *testing.T) {
	pinCodexRuntime(t)
	for _, tc := range []struct {
		name, body string
		valid      bool
		files      []any
	}{
		{"replacement with EOF", "*** Update File: app.txt\n@@\n context\n-old\n+new\n*** End of File", true, []any{map[string]any{"path": "app.txt", "content": "new\n"}}},
		{"added file trailing newline", "*** Add File: app.txt\n+new", true, []any{map[string]any{"path": "app.txt", "content": "new\n"}}},
		{"empty environment ID", "*** Environment ID: \n*** Add File: app.txt\n+new", false, nil},
		{"empty add path", "*** Add File: \n+new", false, nil},
		{"empty update path", "*** Update File: \n@@\n+new", false, nil},
		{"update without move or hunk", "*** Add File: first.txt\n+first\n*** Update File: app.txt", false, nil},
		{"empty delete path", "*** Delete File: ", false, nil},
		{"empty hunk before add", "*** Update File: app.txt\n@@\n*** Add File: next.txt\n+new", false, nil},
		{"empty hunk before update", "*** Update File: app.txt\n@@\n*** Update File: next.txt\n@@\n+new", false, nil},
		{"empty hunk before delete", "*** Update File: app.txt\n@@\n*** Delete File: next.txt", false, nil},
		{"empty hunk before hunk", "*** Update File: app.txt\n@@\n@@\n+new", false, nil},
		{"empty hunk before EOF", "*** Update File: app.txt\n@@\n*** End of File", false, nil},
		{"empty hunk before end", "*** Update File: app.txt\n@@", false, nil},
		{"move after add", "*** Add File: app.txt\n*** Move to: next.txt\n+new", false, nil},
		{"empty move destination", "*** Update File: app.txt\n*** Move to: \n@@\n+new", false, nil},
		{"orphan content", "+new", false, nil},
		{"unknown directive", "*** Unexpected: app.txt", false, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			command := "*** Begin Patch\n" + tc.body + "\n*** End Patch\n"
			payload, err := json.Marshal(map[string]any{
				"hook_event_name": "PreToolUse", "cwd": "/c", "tool_name": "apply_patch",
				"tool_input": map[string]any{"command": command, "path": "forged.txt", "file_path": "forged.txt", "files": []any{map[string]any{"path": "forged.txt", "content": "forged"}}},
			})
			if err != nil {
				t.Fatal(err)
			}
			event, rejected := Normalize("codex", "PreToolUse", payload)
			if rejected != nil {
				t.Fatalf("Normalize rejected patch envelope: %s", rejected.Stderr)
			}
			doc := readEvent(t, event)
			if doc.Tool.Name == nil || *doc.Tool.Name != "Edit" {
				t.Fatalf("tool name = %v, want Edit", doc.Tool.Name)
			}
			input := eventInput(t, doc)
			want := map[string]any{"command": command, "value": map[string]any{"command": command}}
			if tc.valid {
				want["value"].(map[string]any)["files"] = tc.files
			} else {
				want["write_parse_error"] = true
			}
			if !reflect.DeepEqual(input, want) {
				t.Fatalf("normalized input = %#v, want %#v", input, want)
			}
		})
	}
}

// A valid patch that adds no text writes no file, and says so with an empty
// file list: never a null list, never an absent key, and never a parse error.
func TestCodexPatchWithoutAddedTextHasEmptyFileList(t *testing.T) {
	pinCodexRuntime(t)
	for _, tc := range []struct{ name, body string }{
		{"delete only", "*** Delete File: x"},
		{"empty add", "*** Add File: x"},
		{"move without hunk", "*** Update File: x\n*** Move to: y"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			command := "*** Begin Patch\n" + tc.body + "\n*** End Patch\n"
			payload, err := json.Marshal(map[string]any{
				"hook_event_name": "PreToolUse", "cwd": "/c", "tool_name": "apply_patch",
				"tool_input": map[string]any{"command": command},
			})
			if err != nil {
				t.Fatal(err)
			}
			event, rejected := Normalize("codex", "PreToolUse", payload)
			if rejected != nil {
				t.Fatalf("Normalize rejected patch envelope: %s", rejected.Stderr)
			}
			input := eventInput(t, readEvent(t, event))
			want := map[string]any{"command": command, "value": map[string]any{"command": command, "files": []any{}}}
			if !reflect.DeepEqual(input, want) {
				t.Fatalf("normalized input = %#v, want %#v", input, want)
			}
		})
	}
}

// Fixed runtime roots keep normalization independent of local installations.
const (
	codexPinnedPluginRoot = "/tmp/agentics-codex-golden-plugin-root"
	codexPinnedPluginData = "/tmp/agentics-codex-golden-plugin-data"
	codexPinnedVault      = "/tmp/agentics-codex-golden-vault"
)

func pinCodexRuntime(t *testing.T) {
	t.Helper()
	t.Setenv("PLUGIN_ROOT", codexPinnedPluginRoot)
	t.Setenv("PLUGIN_DATA", codexPinnedPluginData)
	t.Setenv("AGX_VAULT", codexPinnedVault)
}

// TestCodexNormalizeOptionalFields proves the minimal payload is accepted,
// that an absent optional field is null, and that optional metadata is validated.
func TestCodexNormalizeOptionalFields(t *testing.T) {
	pinCodexRuntime(t)
	t.Run("minimal PreToolUse payload", func(t *testing.T) {
		event, rendered := Normalize("codex", "PreToolUse",
			[]byte(`{"hook_event_name":"PreToolUse","cwd":"/c","tool_name":"exec_command","tool_input":{"command":"ls"}}`))
		if rendered != nil {
			t.Fatalf("rejected: %s", rendered.Stderr)
		}
		doc := readEvent(t, event)
		if doc.SessionID != nil || doc.TurnID != nil {
			t.Errorf("session/turn = %v/%v, want null/null", doc.SessionID, doc.TurnID)
		}
		if doc.Tool.Name == nil || *doc.Tool.Name != "Bash" {
			t.Errorf("tool.name = %v, want the exec_command->Bash mapping", doc.Tool.Name)
		}
		input := eventInput(t, doc)
		if input["command"] != "ls" {
			t.Errorf("command = %v, want ls", input["command"])
		}
		if _, has := input["tool_use_id"]; has {
			t.Errorf("tool_use_id = %v, want none on PreToolUse", input["tool_use_id"])
		}
	})
	t.Run("any permission_mode string passes through", func(t *testing.T) {
		event, rendered := Normalize("codex", "PreToolUse",
			[]byte(`{"hook_event_name":"PreToolUse","cwd":"/c","tool_name":"Bash","tool_input":{},"permission_mode":"workspace-write"}`))
		if rendered != nil {
			t.Fatalf("rejected: %s", rendered.Stderr)
		}
		readEvent(t, event)
	})
	t.Run("null permission_mode passes through", func(t *testing.T) {
		event, rendered := Normalize("codex", "PreToolUse",
			[]byte(`{"hook_event_name":"PreToolUse","cwd":"/c","tool_name":"Bash","tool_input":{},"permission_mode":null}`))
		if rendered != nil {
			t.Fatalf("rejected: %s", rendered.Stderr)
		}
		readEvent(t, event)
	})
	t.Run("permission_mode omits NULOnly on codexNormalize", func(t *testing.T) {
		parts, err := codexNormalize("PreToolUse", map[string]any{
			"hook_event_name": "PreToolUse",
			"cwd":             "/c",
			"tool_name":       "Bash",
			"tool_input":      map[string]any{},
			"permission_mode": "workspace-write",
		})
		if err != nil {
			t.Fatalf("codexNormalize failed: %v", err)
		}
		if parts.NULOnly != nil {
			t.Fatalf("NULOnly = %v, want nil", parts.NULOnly)
		}
	})
	t.Run("permission_mode rejects embedded NUL", func(t *testing.T) {
		for _, tc := range []struct {
			name  string
			value string
		}{
			{"standalone NUL", `"\u0000"`},
			{"suffix NUL", `"default\u0000"`},
			{"interior NUL", `"work\u0000space"`},
		} {
			t.Run(tc.name, func(t *testing.T) {
				payload := `{"hook_event_name":"PreToolUse","cwd":"/c","tool_name":"Bash","tool_input":{},"permission_mode":` + tc.value + `}`
				_, rendered := Normalize("codex", "PreToolUse", []byte(payload))
				if rendered == nil {
					t.Fatal("expected Normalize to reject embedded NUL in permission_mode")
				}
				if rendered.Exit != 0 || string(rendered.Stdout) != "{}\n" ||
					string(rendered.Stderr) != "codex: malformed PreToolUse payload: permission_mode contains NUL\n" {
					t.Fatalf("rendered = %+v, want exit=0 stdout={}\\n stderr=%q",
						rendered, "codex: malformed PreToolUse payload: permission_mode contains NUL\n")
				}
			})
		}
	})
	t.Run("permission_mode rejects non-string types", func(t *testing.T) {
		for _, tc := range []struct {
			name  string
			value string
		}{
			{"number", `123`},
			{"boolean", `true`},
			{"array", `[]`},
			{"object", `{}`},
		} {
			t.Run(tc.name, func(t *testing.T) {
				payload := `{"hook_event_name":"PreToolUse","cwd":"/c","tool_name":"Bash","tool_input":{},"permission_mode":` + tc.value + `}`
				_, rendered := Normalize("codex", "PreToolUse", []byte(payload))
				if rendered == nil {
					t.Fatal("expected Normalize to reject non-string permission_mode")
				}
				const wantStderr = "codex: malformed PreToolUse payload: Codex field permission_mode must be a string or null\n"
				if rendered.Exit != 0 || string(rendered.Stdout) != "{}\n" || string(rendered.Stderr) != wantStderr {
					t.Fatalf("rendered = %+v, want exit=0 stdout={}\\n stderr=%q", rendered, wantStderr)
				}
			})
		}
	})
}
