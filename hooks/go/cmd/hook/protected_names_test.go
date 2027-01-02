package main

import (
	"path/filepath"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hosttest"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

// Each surface shapes the payload differently, so the decision is proven through
// every adapter and not only through the command guard. The refused rows use
// remover as a program the guard knows nothing about, so it may delete any path
// it is given.
func TestProtectedNameProviderRegression(t *testing.T) {
	for _, surface := range surface.All() {
		for _, tc := range []struct{ name, command, want string }{
			{"search exclusion", `rm alpha.tmp; grep -n version --exclude-dir=.git catalog/alpha.go`, "pass"},
			{"search pattern naming protected text", `rg -n 'unlink|mkdir|process\.env' catalog -g '*.go'`, "pass"},
			{"here-document into a source file", "rm alpha.tmp && cat >> catalog/alpha.go <<'END'\nconst label = process.env.NAME;\nEND", "pass"},
			{"container status on a read-only mount", `docker run --rm -v /workspace/.git:/meta:ro image git status`, "pass"},
			{"head of a protected file", `rm alpha.tmp; head -n 1 .git/HEAD`, "pass"},
			{"git log of a protected file", `rm alpha.tmp; git log -1 -- .env`, "pass"},
			{"search exclusion before an unrelated command", `rm alpha.tmp; grep -n version --exclude-dir=.git catalog/alpha.go; npm test`, "pass"},

			{"deletion beside a search exclusion", `rm catalog/.env; grep -n version --exclude-dir=.git catalog/alpha.go`, "deny"},
			{"search preprocessor", `rg --pre="rm .git/config" pattern source.txt`, "deny"},
			{"here-document over a protected path", "rm alpha.tmp && cat >> catalog/.env <<'END'\nconst label = process.env.NAME;\nEND", "deny"},
			{"container volume without read-only", `docker run --rm -v /workspace/.git:/meta image git status`, "deny"},
			{"container child is a shell script", `docker run --rm -v /workspace/.git:/meta:ro image sh -c "git status"`, "deny"},
			{"head piped to an unknown command", `rm alpha.tmp; head -n 1 .git/HEAD | remover`, "deny"},
			{"git log writing its output", `rm alpha.tmp; git log --output=.git/config -1 -- .env`, "deny"},

			{"loop piped onward", `rm alpha.tmp; for i in 1; do echo .env; done | remover`, "deny"},
			{"alias changes the search command", `rm alpha.tmp; alias grep=remover; grep -n x --exclude-dir=.git catalog/alpha.go`, "deny"},
			{"last argument reused", `rm alpha.tmp; ls .env; remover "$_"`, "deny"},
			{"name piped to an unknown command", `rm alpha.tmp; ls .env | remover`, "deny"},
			{"directory change into a protected path", `rm alpha.tmp; cd .git && remover config`, "deny"},
			{"git log beside an unknown command", `rm alpha.tmp; git log -1 -- .env; remover`, "deny"},
			{"git log beside a written file", `rm alpha.tmp; echo x > notes.txt; git log -1 -- .env`, "deny"},
			{"del switches beside head", `del /q alpha.tmp; head -n 1 .git/HEAD`, "deny"},
			{"container child writes beside head", `rm alpha.tmp; docker run --rm -v /workspace/.env:/meta:ro image tee /meta/copy; head -n 1 .git/HEAD`, "deny"},
			{"redirect over a protected path", `rm alpha.tmp; echo x > .env`, "deny"},
			{"unknown command holds the name", `rm alpha.tmp; remover .env`, "deny"},
			{"name stored in the shell", `printf -v F %s .env; rm alpha.tmp; ls .env; remover "$F"`, "deny"},
			{"last argument declared", `rm alpha.tmp; ls .env; declare -p _ | remover`, "deny"},
			{"protected search beside a written file", `rm alpha.tmp; echo x > notes.txt; rg -n 'process\.env' catalog`, "deny"},
			{"command text read from a variable", `rm alpha.tmp; ls .env; remover "$BASH_EXECUTION_STRING"`, "deny"},
			{"history expansion switched on by shopt", "rm alpha.tmp\nshopt -so history\nshopt -so histexpand\nls .env\n^ls^rm", "deny"},

			{"deletion alone", `rm catalog/.env`, "deny"},
			{"deletion after a listing", `ls; rm catalog/.env`, "deny"},
		} {
			t.Run(string(surface)+"/"+tc.name, func(t *testing.T) {
				t.Setenv("COMMAND_GUARD_MODE", "block")
				t.Setenv("COMMAND_GUARD_ALLOWLIST", "")
				t.Setenv("COMMAND_GUARD_LOG_DIR", filepath.Join(t.TempDir(), "guard-logs"))
				payload := string(hosttest.Stdin(surface, hosttest.Call{Tool: "Bash", Input: map[string]any{"command": tc.command}, Cwd: t.TempDir()}))
				category := ""
				if tc.want == "deny" {
					category = "destructive_file_ops"
				}
				code, out, diagnostic := invokeWithLegalArgs(t, payload, surface, "command-guardian")
				requireOutcome(t, surface, tc.want, category, code, out, diagnostic)
			})
		}
	}
}
