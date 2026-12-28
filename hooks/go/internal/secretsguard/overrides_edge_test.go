package secretsguard

import (
	"slices"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/guardmode"
	"github.com/muehz/agentics/hooks/go/internal/shellwords"
)

func TestOverridePrecedenceAndTemplates(t *testing.T) {
	// Command override matching a normal dotenv path keeps "dotenv" precedence.
	t.Run("command override on dotenv keeps dotenv category", func(t *testing.T) {
		f, ok := classifyWithOverrideSets(".env", nil, normalizedOverridePaths([]string{".env"}))
		if !ok || f.category != "dotenv" {
			t.Fatalf("got (%+v, %v), want dotenv", f, ok)
		}
	})
	// Host override matching a normal dotenv path takes precedence as credential_path_override.
	t.Run("host override on dotenv takes precedence", func(t *testing.T) {
		f, ok := classifyWithOverrideSets(".env", normalizedOverridePaths([]string{".env"}), nil)
		if !ok || f.category != "credential_path_override" {
			t.Fatalf("got (%+v, %v), want credential_path_override", f, ok)
		}
	})
	// Command override matching a template path still denies as credential_path_override.
	t.Run("command override on template path denies", func(t *testing.T) {
		f, ok := classifyWithOverrideSets(".env.example", nil, normalizedOverridePaths([]string{".env.example"}))
		if !ok || f.category != "credential_path_override" {
			t.Fatalf("got (%+v, %v), want credential_path_override", f, ok)
		}
	})
	// Command override matching a custom path denies as credential_path_override.
	t.Run("command override on custom path denies", func(t *testing.T) {
		f, ok := classifyWithOverrideSets("custom.txt", nil, normalizedOverridePaths([]string{"custom.txt"}))
		if !ok || f.category != "credential_path_override" {
			t.Fatalf("got (%+v, %v), want credential_path_override", f, ok)
		}
	})
}

func TestGitShowObjectPathsFastPathAndUnicodeFold(t *testing.T) {
	if got := gitShowObjectPaths(shellwords.Parse("git status --short", shellwords.POSIX).Invocations[0].Words[1:]); len(got) != 0 {
		t.Fatalf("git status yielded %v, want nil", got)
	}
	if got := gitShowObjectPaths(shellwords.Parse("git show HEAD:.env", shellwords.POSIX).Invocations[0].Words[1:]); len(got) != 1 || got[0] != ".env" {
		t.Fatalf("git show HEAD:.env yielded %v, want [.env]", got)
	}
	if got := gitShowObjectPaths(shellwords.Parse("git \u017Fhow HEAD:.env", shellwords.POSIX).Invocations[0].Words[1:]); len(got) != 1 || got[0] != ".env" {
		t.Fatalf("git ſhow HEAD:.env yielded %v, want [.env]", got)
	}
}

func TestWriteScanAssignments(t *testing.T) {
	build := assignmentBuilder(t, "write_scan.go", "package secretsguard\nvar _ writeScan = ")
	if out, err := build(`writeScan{}
var _ = writeScan{state: writeBlocking, message: "finding"}
var _ = writeScan{state: writeAdvisory, message: "advice"}`); err != nil {
		t.Fatalf("valid scans: %v\n%s", err, out)
	}
	// Assign the entire conflicting shape so removed field names cannot cause the rejection.
	out, err := build(`struct{message string; found, blocking bool}{blocking: true}
var _ = writeScan{state: patternHigh, message: "finding"}`)
	if err == nil {
		t.Fatal("blocking scan without a finding compiled")
	}
	for location, want := range map[string]string{
		"write_scan.go:2:": "as writeScan value in variable declaration",
		"write_scan.go:3:": "as writeScanState value in struct literal",
	} {
		if !slices.ContainsFunc(strings.Split(out, "\n"), func(line string) bool {
			return strings.Contains(line, location) && strings.Contains(line, "cannot use") && strings.Contains(line, want)
		}) {
			t.Fatalf("missing type rejection at %s\n%s", location, out)
		}
	}
}

func TestWriteScanBoundary(t *testing.T) {
	const rejection = "secrets-guardian rejected an invalid write scan"
	for _, tc := range []struct {
		name          string
		scan          writeScan
		kind, message string
	}{
		{"zero miss", writeScan{}, "pass", ""},
		{"miss with payload", writeScan{message: "private"}, "deny", rejection},
		{"blocking without finding", writeScan{state: writeBlocking}, "deny", rejection},
		{"advisory without finding", writeScan{state: writeAdvisory}, "deny", rejection},
		{"unknown empty", writeScan{state: 255}, "deny", rejection},
		{"unknown with payload", writeScan{state: 255, message: "private"}, "deny", rejection},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, mode := range []guardmode.Mode{guardmode.Block, guardmode.Warn} {
				var diag strings.Builder
				got := tc.scan.outcome(&diag, &diag, mode, "")
				if !got.Valid() || got.Kind() != tc.kind || got.Payload() != tc.message || diag.Len() != 0 {
					t.Errorf("%s: got %q, want %q with fixed payload and no diagnostics", mode, got.Kind(), tc.kind)
				}
			}
		})
	}
}

func TestLazyCarriedSecretsOnEdit(t *testing.T) {
	secret := "ghp_" + strings.Repeat("Ab3d", 9)
	// Clean edit with no secrets
	if res := scanTexts([]writeText{{path: "a.go", text: "package a\n", old: "package b\n"}}, "a.go"); res != (writeScan{}) {
		t.Fatalf("clean edit reported hit: %+v", res)
	}
	// Carried secret repeated unchanged from old -> pass
	if res := scanTexts([]writeText{{path: "a.go", text: "x := \"" + secret + "\"\n", old: "y := \"" + secret + "\"\n"}}, "a.go"); res != (writeScan{}) {
		t.Fatalf("carried secret reported hit: %+v", res)
	}
	// Newly introduced second copy of the same secret -> deny
	if res := scanTexts([]writeText{{path: "a.go", text: secret + "\n" + secret + "\n", old: secret + "\n"}}, "a.go"); res.state != writeBlocking {
		t.Fatalf("added duplicate secret did not block: %+v", res)
	}
	// Marker-only PEM header is never carried even if old has it
	pem := "-----BEGIN RSA " + "PRIVATE KEY-----"
	if res := scanTexts([]writeText{{path: "a.pem", text: pem + "\nnew", old: pem + "\nold"}}, "a.pem"); res.state != writeBlocking {
		t.Fatalf("marker-only header was wrongly carried: %+v", res)
	}
}
