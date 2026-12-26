package commandguard

import "github.com/muehz/agentics/hooks/go/internal/shellwords"

// The gh rule suggestions, shared by the regex rules in ghScanner.check and
// their invocation-path counterparts, so both paths name the same remedy.
const (
	ghPrCreateSuggestion             = "Add --draft (or -d). If the user wants the pull request ready for review, tell them that agents cannot publish it as ready and ask them to mark it ready in the pull request UI or with 'gh pr ready'."
	ghPrReadySuggestion              = "Do not mark the pull request ready for review. Tell the user that agents cannot publish it as ready and ask them to mark it ready in the pull request UI or with 'gh pr ready'."
	ghStackSubmitSuggestion          = "Add --auto without --open to create draft pull requests. If the user wants the pull requests ready for review, tell them that agents cannot publish them as ready and ask them to mark each one ready in the pull request UI or with 'gh pr ready'."
	ghStackLinkSuggestion            = "Drop --open so the linked pull requests remain drafts. If the user wants them ready for review, tell them that agents cannot publish them as ready and ask them to mark each one ready in the pull request UI or with 'gh pr ready'."
	ghRepoDeleteSuggestion           = "Do not delete the repository; deletion destroys its issues, pull requests, and history. Tell the user that agents cannot delete repositories and ask them to run 'gh repo delete' or use the repository settings UI if they still want to delete it."
	ghUnreadableSubcommandSuggestion = "Use literal gh subcommand names without dynamic prefixes so the guard can inspect the invocation."
)

// checkGhVerbInvocation gates the parsed gh verbs (pr create, stack submit,
// stack link, and repo delete). The regex rules and this path both run on
// every gh invocation, reading two different spellings of the same command:
// the regex rules read the blanked command line, this path walks the parsed
// words, and Run dedupes the two readings by the reported rule. This path
// covers what the regex rules cannot see: a quoted executable, a global flag
// before or between the subcommand words, a .exe suffix, and non-literal
// arguments. Help is observed with observeGhHelpWord before skipping quoted
// words on every gated verb so quoted or dynamic --help=/-h= negations still
// defeat an earlier global --help; for repo delete, consumed global-value
// flags and non-literal arguments are also tracked so consumed flags or
// dynamic tokens cannot grant a false help exemption.
func checkGhVerbInvocation(parsed ghParsedSubcommand, words []shellwords.Word, complete bool, report reportFunc) {
	switch parsed.command {
	case "pr create", "stack submit", "stack link", "repo delete":
	default:
		return
	}
	match := joinInvocation(words)
	help := parsed.globalHelp
	if parsed.command == "repo delete" {
		nonLiteral := parsed.globalNonLiteral
		for i := 0; i < len(parsed.args); i++ {
			arg := parsed.args[i]
			token := arg.Text
			if isPosixCommentWord(arg) || token == "--" {
				break
			}
			if !arg.Literal {
				nonLiteral = true
				continue
			}
			if recognized, consumesNext := consumesGhGlobalValue(token); recognized {
				if consumesNext && i+1 < len(parsed.args) {
					i++
					if !parsed.args[i].Literal {
						nonLiteral = true
					}
				}
				continue
			}
			observeGhHelpWord(&help, arg)
		}
		if complete && !nonLiteral && help.effectiveTrue() {
			return
		}
		report(ruleGhRepoDelete, match, ghRepoDeleteSuggestion)
		return
	}

	draft, auto, open := booleanFlagState{}, booleanFlagState{}, booleanFlagState{}
	for _, arg := range parsed.args {
		token := arg.Text
		if isPosixCommentWord(arg) || token == "--" {
			break
		}
		if observeGhHelpWord(&help, arg) {
			continue
		}
		if arg.Quoted {
			continue
		}
		switch {
		case observeGhBooleanFlag(&draft, token, "--draft"):
		case parsed.command == "pr create" && observeGhBooleanFlag(&draft, token, "-d"):
		case observeGhBooleanFlag(&auto, token, "--auto"):
		case observeGhBooleanFlag(&open, token, "--open"):
		}
	}
	if complete && help.effectiveTrue() {
		return
	}
	openSeen := open.trueSeen || open.invalidSeen
	switch parsed.command {
	case "pr create":
		if complete && draft.effectiveTrue() {
			return
		}
		report(ruleGhPrCreate, match, ghPrCreateSuggestion)
	case "stack submit":
		if complete && auto.effectiveTrue() && !openSeen {
			return
		}
		report(ruleGhStackSubmit, match, ghStackSubmitSuggestion)
	case "stack link":
		// Stricter than the regex rule, which reads --open anywhere: an
		// incomplete invocation denies here, and only the spellings the
		// regex cannot see reach this path.
		if openSeen || !complete {
			report(ruleGhStackLink, match, ghStackLinkSuggestion)
		}
	}
}
