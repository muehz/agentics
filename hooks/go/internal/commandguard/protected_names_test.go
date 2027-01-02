package commandguard

import (
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/shellwords"
)

// The refused rows use remover as a program the guard knows nothing about, so
// it may delete any path it is given.
func TestProtectedNameDisregard(t *testing.T) {
	for _, tc := range []tableCase{
		{name: "search exclusion", command: `rm alpha.tmp; grep -n version --exclude-dir=.git catalog/alpha.go`, want: "pass"},
		{name: "search exclusion before an unrelated command", command: `rm alpha.tmp; grep -n version --exclude-dir=.git catalog/alpha.go; npm test`, want: "pass"},
		{name: "search inclusion with discarded errors", command: `rm alpha.tmp; grep -rn x --include='*.env' catalog 2>/dev/null`, want: "pass"},
		{name: "search exclusion after a wrapped command", command: `rm alpha.tmp; timeout 60 npm test; grep -n x --exclude-dir=.git catalog/alpha.go`, want: "pass"},
		{name: "readable deletion of an unprotected name", command: `rm alpha.env; npm test`, want: "pass"},
		{name: "container listing", command: `rm alpha.tmp; npm test; docker run --rm --mount type=bind,source=/srv/.git,target=/x alpine ls /x`, want: "pass"},
		{name: "name beside a comment and a here-document", command: "# clean up\nls; rm alpha.tmp; cat <<END # text\nplain\nEND\nnpm test; ls .env", want: "pass"},
		{name: "quoted here-document into a source file", command: "rm alpha.tmp && cat >> catalog/alpha.go <<'END'\nconst label = process.env.NAME;\nEND", want: "pass"},
		{name: "tab-stripping here-document into a source file", command: "rm alpha.tmp && cat >> catalog/alpha.go <<-'END'\n\tconst label = process.env.NAME;\n\tEND", want: "pass"},
		{name: "unquoted here-document into a source file", command: "rm alpha.tmp && cat >> catalog/alpha.go <<END\nconst label = process.env.NAME;\nEND", want: "pass"},
		{name: "search pattern naming protected text", command: `rg -n 'unlink|mkdir|process\.env' catalog -g '*.go'`, want: "pass"},
		{name: "head of a protected file", command: `rm alpha.tmp; head -n 1 .git/HEAD`, want: "pass"},
		{name: "tail of a protected file with a count", command: `rm alpha.tmp; tail -5 .git/HEAD`, want: "pass"},
		{name: "word count of a protected file", command: `rm alpha.tmp; wc -lc .git/HEAD`, want: "pass"},
		{name: "status of a protected file", command: `rm alpha.tmp; stat -c %s .env`, want: "pass"},
		{name: "search pipeline into head", command: `rm alpha.tmp; rg 'process\.env' catalog | head -5`, want: "pass"},
		{name: "search exclusion glob", command: `rm alpha.tmp; rg label catalog -g '!.git'`, want: "pass"},
		{name: "git log with attached formats beside a short status", command: `rm alpha.tmp; git log --format=%H --pretty=oneline -- .env; git status -sb .env`, want: "pass"},
		{name: "search joined glob", command: `rm alpha.tmp; rg --glob=.env x catalog`, want: "pass"},
		{name: "git log of a protected file", command: `rm alpha.tmp; git log -1 -- .env`, want: "pass"},
		{name: "git log and status with their pager off", command: `rm alpha.tmp; git -P log -1 -- .env; git --no-pager status .env`, want: "pass"},
		{name: "git log with an empty pager on the tool call", command: `rm alpha.tmp; git log -1 -- .env`, input: `{"command":"rm alpha.tmp; git log -1 -- .env","env":{"GIT_PAGER":""}}`, want: "pass"},
		{name: "container status on a read-only mount", command: `docker run --rm -v /workspace/.git:/meta:ro image git status`, want: "pass"},
		{name: "container head on a read-only volume", command: `rm alpha.tmp; docker run --rm --volume /srv/.git:/meta:ro image head -n 1 /meta/HEAD`, want: "pass"},
		{name: "container git log on a mount", command: `rm alpha.tmp; docker run --rm --mount type=bind,source=/srv/.git,target=/x image git log -1`, want: "pass"},
		{name: "container cat on a read-only volume", command: `rm alpha.tmp; docker run --rm -v /srv/.git:/meta:ro image cat /meta/.env`, want: "pass"},
		{name: "container search on a read-only volume", command: `rm alpha.tmp; docker run --rm -v /srv/.git:/meta:ro image grep -n x /meta/HEAD`, want: "pass"},
		{name: "container rg on a read-only volume", command: `rm alpha.tmp; docker run --rm -v /srv/.git:/meta:ro image rg --no-config x /meta`, want: "pass"},
		{name: "container tail on a read-only volume", command: `rm alpha.tmp; docker run --rm -v /srv/.git:/meta:ro image tail -n 1 /meta/HEAD`, want: "pass"},
		{name: "container word count on a read-only volume", command: `rm alpha.tmp; docker run --rm -v /srv/.git:/meta:ro image wc -l /meta/HEAD`, want: "pass"},
		{name: "container stat on a read-only volume", command: `rm alpha.tmp; docker run --rm -v /srv/.git:/meta:ro image stat /meta/HEAD`, want: "pass"},
		{name: "container git log beside a written file", command: `rm alpha.tmp; echo x > notes.txt; docker run --rm -v /srv/.git:/meta:ro image git log -1`, want: "pass"},
		{name: "printed name beside an unknown command", command: `rm alpha.tmp; printf '%s\n' .env; npm test`, want: "pass"},
		{name: "error handling options", command: `set -euo pipefail; rm alpha.tmp; grep -n version --exclude-dir=.git catalog/alpha.go; npm test`, want: "pass"},
		{name: "error handling options by name", command: `set +x -o errexit -o nounset -o xtrace; rm alpha.tmp; grep -n version --exclude-dir=.git catalog/alpha.go; npm test`, want: "pass"},
		{name: "exported values", command: `export NAME=value OTHER="two words" THIRD;rm alpha.tmp; grep -n version --exclude-dir=.git catalog/alpha.go; npm test`, want: "pass"},
		{name: "unset names", command: `unset NAME other_1; rm alpha.tmp; grep -n version --exclude-dir=.git catalog/alpha.go; npm test`, want: "pass"},
		{name: "file test in brackets", command: `rm alpha.tmp; [ -f x ] && npm test; grep -n version --exclude-dir=.git catalog/alpha.go`, want: "pass"},
		{name: "string test", command: `rm alpha.tmp; test -n "$label" && npm test; grep -n version --exclude-dir=.git catalog/alpha.go`, want: "pass"},
		{name: "printed variable", command: `rm alpha.tmp; printf; printf '%s\n' "$label"; grep -n version --exclude-dir=.git catalog/alpha.go; npm test`, want: "pass"},
	} {
		t.Run(tc.name, func(t *testing.T) { assertCaseSemantics(t, tc, recordCase(t, tc)) })
	}

	const (
		envReason = "destructive_file_ops - Move the .env file"
		gitReason = "destructive_file_ops - Do not delete the .git directory."
	)
	for _, tc := range []struct{ name, tool, command, reason string }{
		{"deletion beside a search exclusion", "", `rm catalog/.env; grep -n version --exclude-dir=.git catalog/alpha.go`, envReason},
		{"deletion alone", "", `rm catalog/.env`, envReason},
		{"deletion after a listing", "", `ls; rm catalog/.env`, envReason},
		{"loop piped onward", "", `rm alpha.tmp; for i in 1; do echo .env; done | remover`, envReason},
		{"loop with a later echo piped onward", "", `rm alpha.tmp; for i in 1; do true; echo .env; done | remover`, envReason},
		{"alias changes the search command", "", `rm alpha.tmp; alias grep=remover; grep -n x --exclude-dir=.git catalog/alpha.go`, gitReason},
		{"last argument reused", "", `rm alpha.tmp; ls .env; remover "$_"`, envReason},
		{"name piped to an unknown command", "", `rm alpha.tmp; ls .env | remover`, envReason},
		{"directory change into a protected path", "", `rm alpha.tmp; cd .git && remover config`, gitReason},
		{"redirect over a protected path", "", `rm alpha.tmp; echo x > .env`, envReason},
		{"tee over a protected path", "", `rm alpha.tmp; echo x | tee .git/config 2>/dev/null`, gitReason},
		{"unknown command holds the name", "", `rm alpha.tmp; remover .env`, envReason},
		{"name written to a file an unknown command reads", "", `rm alpha.tmp; ls .env > list.txt; remover list.txt`, envReason},
		{"name in a comment", "", `rm alpha.tmp; npm test; grep -n x catalog # keep .env`, envReason},
		{"brace expansion in a tee operand", "", `rm alpha.tmp; echo x | tee ./{.env,y}`, envReason},
		{"variable in a tee operand", "", `rm alpha.tmp; echo x | tee "${D}.env"`, envReason},
		{"variable in a redirect target", "", `rm alpha.tmp; echo x > "${D}.env"`, envReason},
		{"brace expansion in a redirect target", "", `rm alpha.tmp; echo x > ./{.env,y}`, envReason},
		{"capitalized keyword is a command", "", `rm alpha.tmp; npm test; Then cat .env`, envReason},
		{"deletion word inside a listed name", "", `ls rm.git; remover .env`, envReason},
		{"container child writes", "", `rm alpha.tmp; npm test; docker run --rm --mount type=bind,source=/srv/.git,target=/x alpine mkdir out`, gitReason},
		{"unknown listing option", "", `rm alpha.tmp; ls --bogus .env`, envReason},
		{"assignment before the command", "", `rm alpha.tmp; X=1 ls .env`, envReason},
		{"wrapper before the command", "", `rm alpha.tmp; nice ls .env`, envReason},
		{"shell script before the command", "", `rm alpha.tmp; bash -c 'ls .env; x=$_; remover $x'`, envReason},
		{"name in a here-document piped onward", "", "cat <<END | remover\n.env\nEND\nls; rm alpha.tmp; ls .env", envReason},
		{"device as a redirect target", "", `rm alpha.tmp; ls .env > /dev/stdout`, envReason},
		{"container option that replaces the program", "", `rm alpha.tmp; npm test; docker run --entrypoint=remover alpine ls .env`, envReason},
		{"text outside every command", "", `rm alpha.tmp; npm test; ls .env | -x`, envReason},
		{"command left out after the last part", "", `rm alpha.tmp; npm test; ls .env; command -v remover > list.txt`, envReason},
		{"name copied by tee", "", `rm alpha.tmp; npm test; tee list.txt < .env`, envReason},
		{"command the parser leaves out", "", `rm alpha.tmp; npm test; command -v remover > list.txt; ls .env`, envReason},
		{"PowerShell tool call", "PowerShell", `rm alpha.tmp; ls .env`, envReason},
		{"here-document written over a protected path", "", "rm alpha.tmp && cat >> catalog/.env <<'END'\nconst label = process.env.NAME;\nEND", envReason},
		{"here-document over a protected path ahead of the deletion", "", "cat > catalog/.env <<'END' && rm alpha.tmp\nx\n.env\nEND", envReason},
		{"here-document fed to an unknown command", "", "rm alpha.tmp; remover <<'END'\n.env\nEND", envReason},
		{"here-document piped to an unknown command", "", "rm alpha.tmp; cat <<'END' | remover\n.env\nEND", envReason},
		{"here-document written to a file an unknown command reads", "", "rm alpha.tmp; cat > run.sh <<'END'\n.env\nEND\nremover run.sh", envReason},
		{"here-document piped to an unknown command after the body", "", "rm alpha.tmp; cat <<'END' |\n.env\nEND\nremover", envReason},
		{"head piped to an unknown command", "", `rm alpha.tmp; head -n 1 .git/HEAD | remover`, gitReason},
		{"del switches beside head", "", `del /q alpha.tmp; head -n 1 .git/HEAD`, gitReason},
		{"search preprocessor", "", `rg --pre="rm .git/config" pattern source.txt`, gitReason},
		{"search of a protected path", "", `rm alpha.tmp; rg pattern .env`, envReason},
		{"unknown head option", "", `rm alpha.tmp; head --bytes-unknown .git/HEAD`, gitReason},
		{"unlisted tail option", "", `rm alpha.tmp; tail -f .git/HEAD`, gitReason},
		{"word count reading a file list", "", `rm alpha.tmp; wc --files0-from=.env`, envReason},
		{"head named by path", "", `rm alpha.tmp; ./head .git/HEAD`, gitReason},
		{"search with a dash pattern", "", `rm alpha.tmp; rg - .env`, envReason},
		{"search path after a pattern option", "", `rm alpha.tmp; rg -e x .env`, envReason},
		{"search path before a pattern option", "", `rm alpha.tmp; rg .env -e x`, envReason},
		{"search pattern file", "", `rm alpha.tmp; rg -f .env catalog`, envReason},
		{"git without a verb", "", `rm alpha.tmp; git; git log -1 -- .env`, envReason},
		{"searched path after a pattern file", "", `rm alpha.tmp; rg -f patterns.txt .env`, envReason},
		{"searched path after a long pattern file", "", `rm alpha.tmp; rg --file patterns.txt .env`, envReason},
		{"searched path after a joined pattern", "", `rm alpha.tmp; rg --regexp=x .env`, envReason},
		{"joined pattern file", "", `rm alpha.tmp; rg --file=.env catalog`, envReason},
		{"search input redirected from a protected path", "", `rm alpha.tmp; rg x < .env`, envReason},
		{"search after a written script", "", "rm alpha.tmp; cat > run.sh <<'END'\n.env\nEND\nrg label catalog", envReason},
		{"search reading a here-document", "", "rm alpha.tmp; rg label <<'END'\n.env\nEND", envReason},
		{"search after a file written by tee", "", `rm alpha.tmp; npm test | tee notes.txt; rg '\.env' catalog`, envReason},
		{"unlisted search option beside a protected pattern", "", `rm alpha.tmp; rg --pre=remover '\.env' catalog`, envReason},
		{"redirect target spelled as the search pattern", "", `rm alpha.tmp; rg < .env .env catalog`, envReason},
		{"container search without --no-config", "", `rm alpha.tmp; npm test; docker run --rm alpine rg .env catalog`, envReason},
		{"text attached to a count option", "", `rm alpha.tmp; head -n.env catalog`, envReason},
		{"count option without its value", "", `rm alpha.tmp; stat .env --format`, envReason},
		{"unlisted stat option", "", `rm alpha.tmp; stat -f .env`, envReason},
		{"count form on word count", "", `rm alpha.tmp; wc -5 .git/HEAD`, gitReason},
		{"search named by path", "", `rm alpha.tmp; ./rg '\.env' catalog`, envReason},
		{"assignment before the search", "", `rm alpha.tmp; LC_ALL=C rg '\.env' catalog`, envReason},
		{"container volume without read-only", "", `docker run --rm -v /workspace/.git:/meta image git status`, gitReason},
		{"container child is a shell script", "", `docker run --rm -v /workspace/.git:/meta:ro image sh -c "git status"`, gitReason},
		{"container child writes beside head", "", `rm alpha.tmp; docker run --rm -v /workspace/.env:/meta:ro image tee /meta/copy; head -n 1 .git/HEAD`, envReason},
		{"container output redirected over a protected path", "", `rm alpha.tmp; docker run --rm -v /workspace/.git:/meta:ro image git status > .git/config`, gitReason},
		{"container volume option without its value", "", `rm alpha.tmp; docker run --mount .env -v`, envReason},
		{"container child with an unlisted option", "", `rm alpha.tmp; docker run --rm -v /workspace/.git:/meta:ro image tail -f /meta/HEAD`, gitReason},
		{"container git log with an unlisted option", "", `rm alpha.tmp; docker run --rm -v /workspace/.env:/meta:ro image git log -p`, envReason},
		{"container git search", "", `rm alpha.tmp; docker run --rm -v /workspace/.env:/meta:ro image git --no-pager grep x`, envReason},
		{"name stored by printf", "", `printf -v F %s .env; rm alpha.tmp; ls .env; remover "$F"`, envReason},
		{"name stored by an assigning builtin", "", `export F=.env; rm alpha.tmp; ls .env; remover "$F"`, envReason},
		{"name stored through a wrapper", "", `command export F=.env; rm alpha.tmp; ls .env; remover "$F"`, envReason},
		{"name stored as a positional parameter", "", `set -- .env; rm alpha.tmp; ls .env; remover "$1"`, envReason},
		{"name stored by a completion listing", "", `compgen -V F -W .env; rm alpha.tmp; ls .env; remover "$F"`, envReason},
		{"name in an assignment word", "", `F=.env :; rm alpha.tmp; ls .env; remover "$F"`, envReason},
		{"name assigned ahead of a wrapper", "", `F=.env command export F; rm alpha.tmp; ls .env; remover "$F"`, envReason},
		{"name assigned by a wrapper and piped onward", "", `env F=.env printenv F | remover; rm alpha.tmp; ls .env`, envReason},
		{"working directory in a protected path", "", `cd .git; rm alpha.tmp; ls .env; remover config`, envReason},
		{"directory stack entering a protected path", "", `pushd .git; rm alpha.tmp; ls .env; remover config`, envReason},
		{"subscript evaluated by test", "", `rm alpha.tmp; ls .env; test -v 'a[$(remover $_)]'`, envReason},
		{"subscript evaluated by brackets", "", `rm alpha.tmp; ls .env; [ -v 'a[$(remover $_)]' ]`, envReason},
		{"variable tested by name", "", `rm alpha.tmp; ls .env; test -v "$label"`, envReason},
		{"name reference tested", "", `rm alpha.tmp; ls .env; [ -R label ]`, envReason},
		{"test operator held in a variable", "", `rm alpha.tmp; ls .env; test $op 'a[$(remover $_)]'`, envReason},
		{"subscript assigned by printf", "", `rm alpha.tmp; ls .env; printf -v 'a[$(remover $_)]' x`, envReason},
		{"subscript evaluated by let", "", `rm alpha.tmp; ls .env; let 'a[$(remover $_)]=1'`, envReason},
		{"subscript assigned by read", "", `rm alpha.tmp; ls .env; read 'a[$(remover $_)]'`, envReason},
		{"subscript removed by unset", "", `rm alpha.tmp; ls .env; unset 'a[$(remover $_)]'`, envReason},
		{"subscript in an exported value", "", `rm alpha.tmp; ls .env; export RANDOM='a[$(remover $_)]'`, envReason},
		{"exports listed", "", `rm alpha.tmp; ls .env; export | remover`, envReason},
		{"exports listed by option", "", `rm alpha.tmp; ls .env; export -p | remover`, envReason},
		{"last argument declared", "", `rm alpha.tmp; ls .env; declare -p _ | remover`, envReason},
		{"last argument declared through a wrapper", "", `rm alpha.tmp; ls .env; command declare -p _ | remover`, envReason},
		{"last argument written by typeset", "", `rm alpha.tmp; ls .env; typeset -p _ > list; remover list`, envReason},
		{"variables listed by set", "", `rm alpha.tmp; ls .env; set | remover`, envReason},
		{"history switched on", "", `set -o history; rm alpha.tmp; ls .env; remover`, envReason},
		{"last argument expanded by compgen", "", `rm alpha.tmp; ls .env; compgen -W '$_' | remover`, envReason},
		{"completions listed", "", `rm alpha.tmp; ls .env; complete -p | remover`, envReason},
		{"completion options listed", "", `rm alpha.tmp; ls .env; compopt | remover`, envReason},
		{"history listed", "", `rm alpha.tmp; ls .env; history | remover`, envReason},
		{"history listed by fc", "", `rm alpha.tmp; ls .env; fc -ln | remover`, envReason},
		{"history expansion switched on by shopt", "", "rm alpha.tmp\nshopt -so history\nshopt -so histexpand\nls .env\n^ls^rm", envReason},
		{"command text expanded", "", `rm alpha.tmp; ls .env; remover "$BASH_EXECUTION_STRING"`, envReason},
		{"command text printed onward", "", `rm alpha.tmp; ls .env; echo "${BASH_EXECUTION_STRING}" | remover`, envReason},
		{"command run while tracing", "", `export PS4='$(remover $_)'; rm alpha.tmp; set -x; ls .env; true`, envReason},
		{"command run while tracing one part", "", `set -x; rm alpha.tmp; ls .env; PS4='$(remover $_)' true`, envReason},
		{"trace prompt name split by quotes", "", `rm alpha.tmp; export P''S4='$(remover "$_")'; set -x; ls .env; true`, envReason},
		{"trace prompt name quoted in part", "", `rm alpha.tmp; export "PS"4='$(remover "$_")'; set -x; ls .env; true`, envReason},
		{"trace prompt name spelled by an escape", "", `rm alpha.tmp; export $'PS\x34'='$(remover "$_")'; set -x; ls .env; true`, envReason},
		{"removal after entering a protected directory", "", `cd .git; rm config; grep -n x --exclude-dir=.git objects`, gitReason},
		{"removal after entering by a pattern", "", `cd .g*; rm config; grep -n x --exclude-dir=.git objects`, gitReason},
		{"removal after entering a directory held in a variable", "", `cd "$label"; rm config; grep -n x --exclude-dir=.git objects`, gitReason},
		{"directory name split by quotes", "", `cd .g''it; rm config; grep -n x --exclude-dir=.git objects`, gitReason},
		{"directory stack held in a variable", "", `pushd "$label"; rm config; grep -n x --exclude-dir=.git objects`, gitReason},
		{"unknown command given the name ahead of the removal", "", `remover .git; rm alpha.tmp; grep -n x --exclude-dir=.git objects`, gitReason},
		{"unknown command given a split name", "", `remover .g''it; rm alpha.tmp; grep -n x --exclude-dir=.git objects`, gitReason},
		{"redirect over a split name", "", `rm alpha.tmp; echo x > .e''nv; grep -n x --exclude-dir=.git objects`, gitReason},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := tableCase{name: tc.name, tool: tc.tool, command: tc.command, want: "deny"}
			got := recordCase(t, c)
			assertCaseSemantics(t, c, got)
			if !strings.Contains(got.Outcome.Payload(), tc.reason) {
				t.Fatalf("reason = %q, want %q", got.Outcome.Payload(), tc.reason)
			}
		})
	}

	const gitLog = `rm alpha.tmp; git log -1 -- .env`
	for _, tc := range []struct{ name, command, reason, env string }{
		{"git log beside an unknown command", `rm alpha.tmp; git log -1 -- .env; remover`, envReason, ""},
		{"git log beside a written file", `rm alpha.tmp; echo x > notes.txt; git log -1 -- .env`, envReason, ""},
		{"git log writing its output", `rm alpha.tmp; git log --output=.git/config -1 -- .env`, envReason, ""},
		{"git named by path", `rm alpha.tmp; ./git log -1 -- .env`, envReason, ""},
		{"output option after a bare pretty", `rm alpha.tmp; git log --pretty --output=.git/config -1 -- .env`, envReason, ""},
		{"pager configured before the verb", `rm alpha.tmp; git -c core.pager=remover log -1 -- .env`, envReason, ""},
		{"pager assigned before git log", `rm alpha.tmp; PAGER=remover; git log -1 -- .env`, envReason, ""},
		{"git pager assigned before git log", `rm alpha.tmp; GIT_PAGER=remover; git log -1 -- .env`, envReason, ""},
		{"git pager set on the tool call", gitLog, envReason, `{"GIT_PAGER":"remover"}`},
		{"pager set on the tool call", gitLog, envReason, `{"PAGER":"remover"}`},
		{"unreadable git pager on the tool call", gitLog, envReason, `{"GIT_PAGER":1}`},
		{"unreadable pager on the tool call", gitLog, envReason, `{"PAGER":1}`},
		{"git pager spelled in another case", gitLog, envReason, `{"git_pager":""}`},
		{"pager spelled in another case", gitLog, envReason, `{"pager":""}`},
		{"two environment overrides on the tool call", gitLog, envReason, `{},"environment":{}`},
		{"option before the verb that forces a pager", `rm alpha.tmp; git --paginate log -1 -- .env`, envReason, ""},
		{"unlisted log option", `rm alpha.tmp; git log -p -- .env`, envReason, ""},
		{"unlisted status option", `rm alpha.tmp; git status --ignored .env`, envReason, ""},
		{"log count that is not digits", `rm alpha.tmp; git log -n .env`, envReason, ""},
		{"format without its value", `rm alpha.tmp; git log --format -1 -- .env`, envReason, ""},
		{"value on a plain log flag", `rm alpha.tmp; git log --stat=9 -- .env`, envReason, ""},
		{"value on a plain status flag", `rm alpha.tmp; git status --porcelain=v2 .env`, envReason, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := tableCase{name: tc.name, command: tc.command, want: "deny"}
			if tc.env != "" {
				c.input = `{"command":"` + tc.command + `","env":` + tc.env + `}`
			}
			got := recordCase(t, c)
			assertCaseSemantics(t, c, got)
			if !strings.Contains(got.Outcome.Payload(), tc.reason) {
				t.Fatalf("reason = %q, want %q", got.Outcome.Payload(), tc.reason)
			}
		})
	}
}

// A word after a redirection can be located inside the redirect target. The
// real word then stays unmasked and refuses the command anyway, so only a
// direct call shows that the target is left alone.
func TestMaskWordsRefusesRedirectionBetweenWords(t *testing.T) {
	const command = `rg < .env .env catalog`
	inv := shellwords.Parse(command, shellwords.POSIX).Invocations[0]
	masked := []byte(command)
	if maskWords(masked, 0, inv, []int{1}) || string(masked) != command {
		t.Errorf("masked = %q, want the command left unmasked", masked)
	}
}

func TestDisregardedRowsStillMatchScripts(t *testing.T) {
	const disregarded = 1<<bankEnvDeletion | 1<<bankGitDirDeletion
	texts := []string{"rm catalog/.env", "rm -r catalog/.git"}
	count := func(texts, scripts []string) int {
		found := 0
		scanThreatPatternBankTexts(texts, scripts, true, false, disregarded, func(rule, string, string) { found++ })
		return found
	}
	if got := count(texts, nil); got != 0 {
		t.Errorf("typed text matched %d disregarded rows, want 0", got)
	}
	if got := count(nil, texts); got != 2 {
		t.Errorf("script text matched %d rows, want 2", got)
	}
}
