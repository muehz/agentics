package commandguard

import (
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/settings"
	"github.com/muehz/agentics/hooks/go/internal/settings/settingstest"
)

// TestGhSpellingsTheRegexCannotSee: a quoted executable, a global flag, and
// a .exe suffix all reach gh, so the invocation path gates them with the same
// exemptions the regex rules grant.
func TestGhSpellingsTheRegexCannotSee(t *testing.T) {
	for _, c := range []struct{ command, want string }{
		{`"gh" pr ` + "create --title x", "deny"},
		{`'gh' pr ` + "create --title x", "deny"},
		{`"gh" pr ` + "create --draft --title x", "pass"},
		{`"gh" pr ` + "create -d", "pass"},
		{`"gh" pr ` + "create --draft=false", "deny"},
		{`gh -R o/r pr ` + "create --title x", "deny"},
		{`gh -R o/r pr ` + "create --draft", "pass"},
		{`gh.exe pr ` + "create", "deny"},
		{`"gh" pr ` + "create --help", "pass"},
		{`"gh" stack ` + "submit", "deny"},
		{`"gh" stack ` + "submit --auto", "pass"},
		{`"gh" stack ` + "submit --auto --open", "deny"},
		{`"gh" stack ` + "link --open", "deny"},
		{`"gh" stack ` + "link", "pass"},
		{`"gh" pr ` + "ready 1", "deny"},
	} {
		t.Run(c.command, func(t *testing.T) {
			category := ""
			if c.want == "deny" {
				category = "unsafe_publication"
			}
			assertGhOutcome(t, "Bash", c.command, c.want, category)
		})
	}
}

// TestGhOneThreatPerVerb: the regex rules and the invocation path judge the
// same gh verbs from two readings of one command; Run dedupes by the reported
// verb so one command never carries two threats for one verb.
func TestGhOneThreatPerVerb(t *testing.T) {
	for _, command := range []string{
		"gh pr " + "create", "gh stack " + "submit",
		"gh stack " + "link --open", "gh pr " + "ready 1",
		// Blanking the title leaves the executed head intact, so the regex
		// rule still owns this spelling and the invocation path stays silent.
		"gh pr " + `create --title "gh pr ` + `create"`,
		"gh pr " + "ready 1; gh -R o/r pr " + "ready 2",
		`"gh" pr ` + `create --title "gh pr ` + `create"`,
	} {
		t.Run(command, func(t *testing.T) {
			outcome, _, _ := runGo(t, tableCase{name: "one-threat", command: command})
			if !strings.HasPrefix(outcome.Payload(), "1 blocking threat(s) detected: unsafe_publication") {
				t.Fatalf("%q: payload %q, want exactly one unsafe_publication threat", command, outcome.Payload())
			}
		})
	}
}

// TestGhValueSpellingTheVerbDoesNotHideTheInvocation: a data value that
// spells the verb is blanked for the regex rules, so the invocation path must
// still judge a spelling those rules cannot see.
func TestGhValueSpellingTheVerbDoesNotHideTheInvocation(t *testing.T) {
	for _, c := range []struct{ command, want string }{
		{`"gh" pr ` + `create --title "gh pr ` + `create"`, "deny"},
		{`gh -R o/r pr ` + `create --title "gh pr ` + `create"`, "deny"},
		{`"gh" pr ` + `ready 1 --title "gh pr ` + `ready"`, "deny"},
		{`gh -R o/r stack ` + `submit --body "gh stack ` + `submit"`, "deny"},
		{`gh stack ` + "submit --auto -n --open", "deny"},
		{`gh pr ` + "create --draft --draft=false", "deny"},
		{`"gh" pr ` + `create --draft --title "gh pr ` + `create"`, "pass"},
		{`gh pr ` + `create --draft --title "gh pr ` + `create"`, "pass"},
	} {
		t.Run(c.command, func(t *testing.T) {
			category := ""
			if c.want == "deny" {
				category = "unsafe_publication"
			}
			assertGhOutcome(t, "Bash", c.command, c.want, category)
		})
	}
}

// TestGhRepoDeleteGatesAndHelp verifies that `gh repo delete` denies every
// non-help, incomplete, non-literal, conflicting, or quoted-negation spelling
// with exactly one destructive_git_ops threat and no Setting note, while
// permitting standalone unconflicted help, unrelated verbs, and inert data.
func TestGhRepoDeleteGatesAndHelp(t *testing.T) {
	denyCases := []struct {
		tool, command string
	}{
		{"Bash", `gh repo delete owner/repo --yes`},
		{"Bash", `gh -R owner/repo repo delete`},
		{"Bash", `gh.exe repo delete foo/bar`},
		{"Bash", `"gh" repo delete foo/bar`},
		{"Bash", `gh repo delete $REPO`},
		{"Bash", `xargs gh repo delete --help`},
		{"Bash", `gh repo delete -- --help`},
		{"Bash", `gh repo delete -- -h`},
		{"Bash", `gh repo delete --yes $X --help`},
		{"Bash", `gh repo delete --help=false`},
		{"Bash", `gh repo delete -h --help=false`},
		{"Bash", `gh --help repo delete --help=false`},
		{"Bash", `gh --help --help=false repo delete`},
		{"Bash", `gh -h --help=false repo delete`},
		{"Bash", `gh --help -h=false repo delete`},
		{"Bash", `gh --help --help=maybe repo delete`},
		{"Bash", `gh --help=false repo delete --help`},
		{"Bash", `gh --help "--help=false" repo delete owner/repo --yes`},
		{"Bash", `gh --help --help="false" repo delete owner/repo --yes`},
		{"Bash", `gh repo delete owner/repo --yes --help "--help=false"`},
		{"Bash", `gh repo delete owner/repo --yes --help '-h=false'`},
		{"Bash", `gh -R o/r repo delete owner/repo --yes --help --help="false"`},
		{"Bash", `"gh" repo delete owner/repo --yes --help --help="false"`},
		{"Bash", `gh repo delete --yes --help "--help=maybe"`},
		{"Bash", `gh --help --flag=$X repo delete`},
		{"Bash", `gh --help -R $REPO repo delete`},
		{"Bash", `gh "--help" repo delete`},
		{"Bash", `gh "-h" repo delete`},
		{"Bash", `gh repo delete -R --help`},
		{"Bash", `gh repo delete "-R" --help`},
		{"Bash", `gh repo delete owner/repo "--config-dir" --help`},
		{"Bash", `gh repo delete -R $REPO --help`},
		// Interspersed flags between repo and delete still resolve to deletion.
		{"Bash", `gh repo --help=false delete owner/repo --yes`},
		{"Bash", `gh repo --help "--help=false" delete owner/repo --yes`},
		{"Bash", `gh repo --help delete --help=false owner/repo --yes`},
		{"Bash", `gh repo -R o/r delete owner/repo --yes`},
		{"Bash", `gh repo --repo --help delete owner/repo --yes`},
		{"Bash", `gh repo --flag=$X delete owner/repo --help`},
		// Value-taking options consume --help instead of granting a help exemption.
		{"Bash", `gh repo delete --repo --help`},
		{"Bash", `gh repo delete --repo --help=false`},
		{"Bash", `gh repo delete --repo --help=false --help --help=false`},
		// Deduplication across regex and invocation paths reports at most one threat.
		{"Bash", `gh repo delete a/b; gh -R o/r repo delete c/d`},
		{"PowerShell", `gh repo delete owner/repo`},
	}
	for _, tc := range denyCases {
		t.Run("deny/"+tc.tool+"/"+tc.command, func(t *testing.T) {
			out, _, _ := runGo(t, tableCase{tool: tc.tool, command: tc.command})
			if out.Kind() != "deny" {
				t.Fatalf("%s %q: kind = %q, want deny (%s)", tc.tool, tc.command, out.Kind(), out.Payload())
			}
			if !strings.HasPrefix(out.Payload(), "1 blocking threat(s) detected: destructive_git_ops - ") {
				t.Fatalf("%s %q: payload %q, want exactly one destructive_git_ops threat", tc.tool, tc.command, out.Payload())
			}
			if strings.Contains(out.Payload(), "Setting:") {
				t.Fatalf("%s %q: fixed safety rule must not carry a Setting note: %q", tc.tool, tc.command, out.Payload())
			}
		})
	}

	passCases := []string{
		`gh repo delete --help`,
		`gh repo delete -h`,
		`gh repo delete --yes --help`,
		`gh --help repo delete`,
		`gh repo --help delete owner/repo --yes`,
		`gh repo --help`,
		`gh repo delete --help=true`,
		`gh -R o/r repo delete --help`,
		`gh repo delete --repo "--help=false" --help`,
		`gh repo delete --repo --help=false --help`,
		`gh repo delete -R --help=false --help`,
		`gh repo delete --hostname --help=false --help`,
		`gh repo delete --config-dir --help=false --help`,
		`gh repo delete --repo --help --help`,
		`gh repo delete --repo -- --help`,
		`gh repo view owner/repo`,
		`gh repo list`,
		`gh repo clone owner/repo`,
		`echo "gh repo delete owner/repo"`,
	}
	for _, command := range passCases {
		t.Run("pass/"+command, func(t *testing.T) {
			assertGhOutcome(t, "Bash", command, "pass", "")
		})
	}
}

// TestGhDynamicPrefixFailsClosed verifies that a non-literal prefix or dynamic
// subcommand under a gated gh group fails closed with fixed-safety
// command_parse_limit, while benign dynamic arguments on other gh commands
// continue to pass.
func TestGhDynamicPrefixFailsClosed(t *testing.T) {
	denyCases := []struct {
		tool, command string
	}{
		{"Bash", `gh $FLAGS repo delete o/r --yes`},
		{"PowerShell", `gh $FLAGS repo delete o/r --yes`},
		{"Bash", `gh "$CMD" delete o/r --yes`},
		{"Bash", `gh --help $FLAGS repo delete o/r --yes`},
		{"Bash", `gh -R o/r $FLAGS repo delete o/r --yes`},
		{"Bash", `gh repo $FLAGS delete o/r --yes`},
		{"Bash", `gh repo "$ACTION" o/r --yes`},
		{"Bash", `gh repo --help=false $FLAGS delete o/r --yes`},
		{"Bash", `gh pr $SUBCMD`},
		{"Bash", `gh stack $SUBCMD`},
		{"Bash", `gh -$FLAGS`},
	}
	for _, tc := range denyCases {
		t.Run("deny/"+tc.tool+"/"+tc.command, func(t *testing.T) {
			out, _, _ := runGo(t, tableCase{
				tool:     tc.tool,
				command:  tc.command,
				settings: settingstest.Policy(settings.Keys...).Source(),
			})
			if out.Kind() != "deny" {
				t.Fatalf("%s %q: kind = %q, want deny (%s)", tc.tool, tc.command, out.Kind(), out.Payload())
			}
			if !strings.HasPrefix(out.Payload(), "1 blocking threat(s) detected: command_parse_limit - ") {
				t.Fatalf("%s %q: payload %q, want exactly one command_parse_limit threat", tc.tool, tc.command, out.Payload())
			}
			if strings.Contains(out.Payload(), "Setting:") {
				t.Fatalf("%s %q: fixed safety parse-limit rule must not carry a Setting note: %q", tc.tool, tc.command, out.Payload())
			}
		})
	}

	passCases := []string{
		`gh api "repos/$full/branches"`,
		`gh --hostname "$gh_host" api "repos/$full/branches"`,
		`gh -R "$REPO" status`,
		`gh -R "$REPO" repo view`,
		`gh repo view "$REPO"`,
		`gh pr view "$PR"`,
		`gh --help -R "$REPO"`,
	}
	for _, command := range passCases {
		t.Run("pass/"+command, func(t *testing.T) {
			assertGhOutcome(t, "Bash", command, "pass", "")
		})
	}
}

// TestGhPublicationInterspersedFlagsAndQuotedHelpNegation verifies that
// publication verbs still gate across interspersed flags and defeat a global
// --help when a later help negation is quoted or dynamic, while keeping
// standalone help and draft-safe exemptions intact.
func TestGhPublicationInterspersedFlagsAndQuotedHelpNegation(t *testing.T) {
	for _, c := range []struct{ command, want string }{
		{`gh --help pr ` + `create --help="false"`, "deny"},
		{`gh --help pr ` + `create "--help=false"`, "deny"},
		{`gh --help pr ` + `create '-h=false'`, "deny"},
		{`gh --help pr ` + `create --help="$X"`, "deny"},
		{`gh --help stack ` + `submit --help="false"`, "deny"},
		{`gh --help stack ` + `submit "--help=false"`, "deny"},
		{`gh --help stack ` + `link --open --help="false"`, "deny"},
		{`gh --help stack ` + `link --open '-h=false'`, "deny"},
		{`gh --help pr ` + `ready 1 --help="false"`, "deny"},
		{`gh -R o/r pr ` + `ready 1 "--help"`, "deny"},
		{`gh pr --help=false ` + `create --title live`, "deny"},
		{`gh pr -R o/r ` + `create --title live`, "deny"},
		{`gh pr -R o/r ` + `ready 42`, "deny"},
		{`gh stack --help=false ` + `submit`, "deny"},
		{`gh stack --help=false ` + `link --open`, "deny"},
		{`gh --help pr ` + `create`, "pass"},
		{`gh --help stack ` + `submit`, "pass"},
		{`gh --help stack ` + `link --open`, "pass"},
		{`gh --help pr ` + `create --draft --help="false"`, "pass"},
		{`gh --help stack ` + `submit --auto --help="false"`, "pass"},
		{`gh --help stack ` + `link --help="false"`, "pass"},
		{`gh pr -R o/r ` + `create --draft`, "pass"},
		{`gh pr -R o/r ` + `ready 42 --undo`, "pass"},
	} {
		t.Run(c.command, func(t *testing.T) {
			category := ""
			if c.want == "deny" {
				category = "unsafe_publication"
			}
			assertGhOutcome(t, "Bash", c.command, c.want, category)
		})
	}
}

// TestGhRepoDeleteSuggestionContract pins the wording and agent-audience
// invariants of ghRepoDeleteSuggestion.
func TestGhRepoDeleteSuggestionContract(t *testing.T) {
	want := "Do not delete the repository; deletion destroys its issues, pull requests, and history. Tell the user that agents cannot delete repositories and ask them to run 'gh repo delete' or use the repository settings UI if they still want to delete it."
	out, _, _ := runGo(t, tableCase{command: "gh repo delete owner/repo"})
	if out.Kind() != "deny" {
		t.Fatalf("kind = %q, want deny (%s)", out.Kind(), out.Payload())
	}
	got := suggestionFromReason(t, out)
	if got != want {
		t.Fatalf("suggestion = %q, want %q", got, want)
	}
	words := strings.Fields(got)
	if len(words) == 0 || strings.ToLower(words[0]) != "do" {
		t.Fatalf("suggestion must start with 'Do': %q", got)
	}
	lower := strings.ToLower(got)
	for _, required := range []string{"tell the user", "agents cannot", "ask them"} {
		if !strings.Contains(lower, required) {
			t.Fatalf("suggestion missing %q: %q", required, got)
		}
	}
	for _, forbidden := range []string{"yourself", "developer's own manual step", "from a dev session"} {
		if strings.Contains(lower, forbidden) {
			t.Fatalf("suggestion contains legacy fragment %q: %q", forbidden, got)
		}
	}
}

// TestGhRepoDeleteIgnoresPolicySettings verifies that disabling every
// workflow policy setting does not disable ruleGhRepoDelete.
func TestGhRepoDeleteIgnoresPolicySettings(t *testing.T) {
	out, _, _ := runGo(t, tableCase{
		command:  "gh repo delete owner/repo --yes",
		settings: settingstest.Policy(settings.Keys...).Source(),
	})
	if out.Kind() != "deny" {
		t.Fatalf("kind = %q, want deny (%s)", out.Kind(), out.Payload())
	}
	if !strings.HasPrefix(out.Payload(), "1 blocking threat(s) detected: destructive_git_ops - ") {
		t.Fatalf("payload %q, want exactly one destructive_git_ops threat", out.Payload())
	}
	if strings.Contains(out.Payload(), "Setting:") {
		t.Fatalf("fixed safety rule must not include a Setting note: %q", out.Payload())
	}
}
