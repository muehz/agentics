package secretsguard

import (
	"strings"
	"testing"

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

func TestLazyCarriedSecretsOnEdit(t *testing.T) {
	secret := "ghp_" + strings.Repeat("Ab3d", 9)
	// Clean edit with no secrets
	if res := scanTexts([]writeText{{path: "a.go", text: "package a\n", old: "package b\n"}}, "a.go"); res.found {
		t.Fatalf("clean edit reported hit: %+v", res)
	}
	// Carried secret repeated unchanged from old -> pass
	if res := scanTexts([]writeText{{path: "a.go", text: "x := \"" + secret + "\"\n", old: "y := \"" + secret + "\"\n"}}, "a.go"); res.found {
		t.Fatalf("carried secret reported hit: %+v", res)
	}
	// Newly introduced second copy of the same secret -> deny
	if res := scanTexts([]writeText{{path: "a.go", text: secret + "\n" + secret + "\n", old: secret + "\n"}}, "a.go"); !res.found || !res.blocking {
		t.Fatalf("added duplicate secret did not block: %+v", res)
	}
	// Marker-only PEM header is never carried even if old has it
	pem := "-----BEGIN RSA " + "PRIVATE KEY-----"
	if res := scanTexts([]writeText{{path: "a.pem", text: pem + "\nnew", old: pem + "\nold"}}, "a.pem"); !res.found || !res.blocking {
		t.Fatalf("marker-only header was wrongly carried: %+v", res)
	}
}
