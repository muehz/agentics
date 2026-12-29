package main

import (
	"errors"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/contract"
	"github.com/muehz/agentics/hooks/go/internal/hookspec"
	"github.com/muehz/agentics/hooks/go/internal/hosttest"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

const (
	groupedMarker    = "AGX_SYNTH_SECRET_MARKER_7F3A9C"
	groupedMalformed = "agx: malformed or mismatched event payload"
)

var (
	errGroupedStdoutMarker  = errors.New("marker in stdout")
	errGroupedStderrMarker  = errors.New("marker in stderr")
	errMissingGroupedDenial = errors.New("missing grouped denial")
	errUnknownSurface       = errors.New("unknown surface")
)

type groupedReply struct {
	exit            int
	out, diagnostic string
}

// Check each stream before interpreting the reply. A leak must never
// appear in a failure message, even if it also breaks the wire format.
func (r groupedReply) mismatch(id surface.ID, denyReason, singleError string) error {
	if strings.Contains(r.out, groupedMarker) {
		return errGroupedStdoutMarker
	}
	if strings.Contains(r.diagnostic, groupedMarker) {
		return errGroupedStderrMarker
	}
	if singleError != "" {
		want := groupedReply{}
		event := "PreToolUse"
		switch id {
		case surface.ClaudeCode:
			want.exit = 1
		case surface.Copilot:
			event = "preToolUse"
		case surface.Codex:
			want.out = "{}\n"
		case surface.Antigravity:
			want.out = "{\"decision\":\"allow\"}\n"
		default:
			return errUnknownSurface
		}
		want.diagnostic = string(id) + ": malformed " + event + " payload: " + singleError + "\n"
		if r != want {
			return errors.New("single-check error changed")
		}
		return nil
	}
	verdict := hosttest.Read(id, r.exit, []byte(r.out), []byte(r.diagnostic))
	if denyReason == "" {
		if !verdict.Silent() {
			return errors.New("expected silent pass")
		}
		return nil
	}
	if verdict.Decision != hosttest.Deny {
		return errMissingGroupedDenial
	}
	if id == surface.ClaudeCode {
		denyReason += "\n"
	} else if r.diagnostic != "" {
		return errors.New("unexpected grouped diagnostic")
	}
	if verdict.Reason != denyReason {
		return errors.New("wrong grouped denial reason")
	}
	return nil
}

// TestGroupedPreToolControls checks that unknown surfaces, lost denials and marker leaks fail distinctly.
func TestGroupedPreToolControls(t *testing.T) {
	t.Run("unknown surface", func(t *testing.T) {
		reply := groupedReply{diagnostic: "unknown: malformed PreToolUse payload: invalid field\n"}
		if err := reply.mismatch("unknown", "", "invalid field"); !errors.Is(err, errUnknownSurface) {
			t.Fatalf("got %v, want %v", err, errUnknownSurface)
		}
	})
	for _, tc := range []struct {
		name  string
		reply groupedReply
		want  error
	}{
		{"lost denial", groupedReply{out: "{}\n"}, errMissingGroupedDenial},
		{"stdout disclosure", groupedReply{out: groupedMarker}, errGroupedStdoutMarker},
		{"stderr disclosure", groupedReply{diagnostic: groupedMarker}, errGroupedStderrMarker},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := tc.reply.mismatch(surface.Codex, groupedMalformed, ""); !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
		})
	}
}

// FuzzGroupedPreTool checks that grouped decisions and single-check errors replay without leaking input markers.
func FuzzGroupedPreTool(f *testing.F) {
	hosttest.ScrubGuardEnv(f)
	hosttest.IsolateHome(f)
	root := f.TempDir()
	ids := surface.All()
	for i := range ids {
		f.Add(byte(i), "")
		f.Add(byte(i), `{"nested":[true,null]}`)
		f.Add(byte(i), "\xff\x00")
	}
	f.Fuzz(func(t *testing.T, index byte, data string) {
		t.Chdir(root)
		id := ids[int(index)%len(ids)]
		data = data[:min(len(data), 16<<10)]
		// Only check handlers are replaced. Normalization, selection,
		// grouped folding and provider rendering all run in the real entry.
		// No payload can reach a script reader, settings lookup or command.
		check := func(label, payload, route, denyReason, singleError string, block bool) {
			t.Helper()
			var first groupedReply
			for attempt := range 2 {
				deps := stubLookup(productionHookDependencies(), func(req hookspec.Request) hookspec.Outcome {
					if block && req.Hook == "commands" {
						return contract.Deny("fixture refused")
					}
					return contract.Pass()
				})
				args := []string{string(id), route}
				if route != "pre-tool" {
					args = append(args, "--mode", "block")
				}
				exit, out, diagnostic := invokeWithDependencies(t, deps, payload, args...)
				got := groupedReply{exit, out, diagnostic}
				if err := got.mismatch(id, denyReason, singleError); err != nil {
					t.Fatalf("%s/%s/%s: %v", id, label, route, err)
				}
				if attempt != 0 && got != first {
					t.Fatalf("%s/%s/%s: reply changed on replay", id, label, route)
				}
				first = got
			}
		}
		malformed := func(label, payload, detail string) {
			t.Helper()
			check(label, payload, "pre-tool", groupedMalformed, "", false)
			for _, route := range []string{"command-guardian", "release-guardian", "secrets-guardian"} {
				check(label, payload, route, "", detail, false)
			}
		}

		// Keep NUL separate from type errors. It invalidates the normalized
		// event when the grouped entry reads it after normalization.
		command := groupedMarker + strings.ReplaceAll(data, "\x00", "")
		valid := scriptStdin(id, root, command)
		check("allow", valid, "pre-tool", "", "", false)
		check("deny", valid, "pre-tool", "[commands] fixture refused", "", true)
		check("nul", scriptStdin(id, root, command+"\x00"), "pre-tool", "agx: normalized event fields are invalid", "", false)
		malformed("empty", "", "payload is not valid JSON: EOF")
		malformed("truncated", valid[:len(valid)-1], "payload is not valid JSON: unexpected EOF")
		field := map[surface.ID]string{
			surface.ClaudeCode: "session_id", surface.Codex: "permission_mode",
			surface.Copilot: "sessionId", surface.Antigravity: "conversationId",
		}[id]
		invalid := valid[:len(valid)-1] + `,"` + field + `":["` + groupedMarker + `"]}`
		malformed("invalid-field", invalid, id.Label()+" field "+field+" must be a string or null")

		// Exercise raw parser bytes too. A final unescaped NUL guarantees
		// malformed JSON even if a mutation closes the object.
		raw := `{"` + groupedMarker + `":` + data + "\x00"
		check("raw", raw, "pre-tool", groupedMalformed, "", false)
	})
}
