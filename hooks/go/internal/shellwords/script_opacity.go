package shellwords

import (
	"regexp"
	"strings"

	"github.com/muehz/agentics/hooks/go/internal/argv"
)

// isShellExe reports whether exe is a POSIX shell or a shell no parser here models. A PowerShell host is neither: its
// text is read by the PowerShell parser.
func isShellExe(exe string) bool {
	shell := argv.Lookup(exe).Shell
	return shell == argv.PosixShell || shell == argv.OtherShell
}

func busyboxShell(applet string) bool {
	switch asciiLower(applet) {
	case "sh", "ash", "bash", "dash", "ksh", "zsh":
		return true
	}
	return false
}

func unsupportedShell(exe string, args []Word) bool {
	return argv.Lookup(exe).Shell == argv.OtherShell || exe == "busybox" && len(args) > 0 && busyboxShell(args[0].Text)
}

func cmdRunsCommand(args []Word) bool {
	for _, w := range args {
		if strings.HasPrefix(w.Text, "/c") || strings.HasPrefix(w.Text, "/C") {
			return true
		}
	}
	return false
}

// Mark typed builtins after parsing the whole command: an EXIT handler observes
// assignments made after its registration, including writes by other builtins.
func (p *parser) markTypedOpacity(command string) {
	checkedTrap := false
	for i := range p.result.Invocations {
		inv := &p.result.Invocations[i]
		if inv.Script != nil || inv.Dialect != POSIX || !inv.Inspectable {
			continue
		}
		// Shell builtins require exact names. A local program named builtin.exe
		// does not dispatch its arguments as builtins in the caller's shell.
		words := inv.Words
		for len(words) > 1 && words[0].Literal && words[0].Text == "builtin" {
			words = words[1:]
			if words[0].Literal && words[0].Text == "--" {
				words = words[1:]
			}
		}
		if len(words) == 0 || !words[0].Literal {
			continue
		}
		exe := words[0].Text
		rule := dynamicBuiltin(exe, words[1:])
		if exe == "trap" {
			if checkedTrap || !p.tempFileCleanup(command, i) {
				rule = constructTrap
			}
			checkedTrap = true
		}
		if rule != constructNone {
			inv.Inspectable = false
			inv.Reason = opaqueRefusal(rule, nil)
		}
	}
}

var cleanupTrap = regexp.MustCompile(`^trap 'rm -f -- "\$([A-Za-z_]\w*)"' EXIT$`)

// Argument validation can precede cleanup in a typed command. Admit only a
// complete initial guard and optional closed array-building loop. Neither can
// make the next line conditional. Keep the original text for write tracking.
var cleanupPrologue = regexp.MustCompile(`^\[ "\$#" -(?:eq|ge) [0-9]+ \] && \[ -n "\$1" \] \|\| exit [0-9]+\n` +
	`(?:\w+=\$1\nshift\n\w+=\(\)\nfor \w+ in "\$@"; do\n` +
	`[ \t]*\[ -n "\$\w+" \] \|\| exit [0-9]+\n[ \t]*\w+\+=\("[():,\w-]*\$\w+"\)\ndone\n)?`)

// tempFileCleanup admits only a top-level trap for the single bare assignment
// NAME=$(mktemp), with an optional exit on failure. The raw spelling preserves
// the two levels of quoting needed to expand the path once, at exit.
func (p *parser) tempFileCleanup(command string, index int) bool {
	inv := p.result.Invocations[index]
	if p.dialect != POSIX || p.typedFunction || len(inv.Wrappers) != 0 || inv.Parent >= 0 || inv.PipelineInput || inv.PipelineOutput {
		return false
	}
	raw := strings.TrimSpace(inv.Raw)
	match := cleanupTrap.FindStringSubmatch(raw)
	if match == nil || dynamicName(match[1]) {
		return false
	}
	name := match[1]
	assignment := name + "=$(mktemp)"
	found := false
	for i, b := range p.result.BareAssignments {
		if assignmentName(b) != name {
			continue
		}
		if found || p.isBareClaimed(i) || p.bareAt[i] >= index || !b.Substituted || b.Raw != assignment {
			return false
		}
		found = true
	}
	if !found {
		return false
	}
	// Quoted bodies can neither assign the variable nor prove the assignment's
	// spelling. Unquoted bodies still expand parameters when the shell reads them.
	view := QuotedHeredocView(command)
	if !view.Complete || !view.Reliable || p.indirectBuiltinWrite() {
		return false
	}
	prologue := cleanupPrologue.FindString(view.Text)
	facts := p.gatherOperandFacts(0, view.Text[len(prologue):])
	return !facts.written[name] && (facts.flatTop(assignment) || facts.flatTop(assignment+" || exit 1") || facts.flatTop(assignment+"; "+raw))
}

// A computed destination can name the cleanup variable even when its spelling
// is absent from writtenNames. A literal printf format ends option parsing.
func (p *parser) indirectBuiltinWrite() bool {
	for _, inv := range p.result.Invocations {
		words := stripBuiltin(inv.Words)
		if len(words) < 2 || !nameWriters[words[0].Text] {
			continue
		}
		args := words[1:]
		switch words[0].Text {
		case "printf":
			if args[0].Literal && args[0].Text != "-v" {
				continue
			}
			if len(args) > 2 {
				args = args[:2]
			}
		case "for", "select":
			args = args[:1]
		}
		for _, arg := range args {
			if !arg.Literal {
				return true
			}
		}
	}
	return false
}

// isScriptCallExe reports whether exe starts a script-call form, whose refusals carry a named script- reason.
func isScriptCallExe(exe string) bool {
	return posixShellName(exe) || exe == "pwsh" || exe == "powershell" || exe == "source" || exe == "."
}

// refusedScriptCall reports whether inv is a refused script call under a named rule, such as script-unreadable. Only
// those keep their reason; any other refusal on a script child is relabeled, because its text may quote file content.
func refusedScriptCall(inv *Invocation) bool {
	return !inv.Inspectable && inv.Reason.Rule() != RuleNone && len(inv.Words) > 0 &&
		(isScriptCallExe(strings.ToLower(ExecutableName(inv.Words[0].Text))) || localPathHead(inv.Words[0].Text) || scriptSuffix(inv.Words[0].Text))
}

// shellReadsStdin reports whether a shell invocation may take its commands from standard input: the segment follows
// a pipe in its list, the parser marked it as reading a pipeline, or its raw text holds a <, <>, << or <<<
// redirection. InputRedirects records only < and <>, so the raw segment is lexed again for heredocs and here-strings.
func shellReadsStdin(inv *Invocation) bool {
	if inv.Before == Pipe || inv.PipelineInput || len(inv.InputRedirects) > 0 {
		return true
	}
	return invRedirectsStdin(inv)
}

// scriptConstruct names the construct on an inspectable child that hides the commands it runs, or constructNone when there is
// none. A literal source of a .sh file never reaches here: it was expanded, or refused with a named reason.
//
// builtin runs the builtin its next word names, and `builtin -- x` and `builtin builtin x` run x as well, so each
// leading builtin, and a -- after it, is stripped before the command word is judged, as the cwd replay does.
func scriptConstruct(inv *Invocation) construct {
	words := stripBuiltin(inv.Words)
	if len(words) == 0 {
		return constructNone
	}
	first := words[0]
	if !first.Literal {
		return constructCommandPositionExpansion
	}
	switch exe := strings.ToLower(ExecutableName(first.Text)); {
	case exe == "eval":
		return constructEval
	case exe == "trap":
		return constructTrap
	case exe == "source" || exe == ".":
		return constructSource
	case unsupportedShell(exe, words[1:]):
		return constructOtherShell
	}
	return constructNone
}

// formConstruct maps a refusal written for typed commands to a content-free construct name. Those refusals may quote
// the command, which in a script is file content, so the refusal itself is never kept.
func formConstruct(inv *Invocation) construct {
	exe := ""
	if len(inv.Words) > 0 {
		exe = strings.ToLower(ExecutableName(inv.Words[0].Text))
	}
	switch {
	case inv.Reason.form == formCommandString:
		return constructDynamicC
	case inv.Reason.form == formChildNotLiteral:
		return constructCommandPositionExpansion
	case inv.Reason.form == formWrapperDepth:
		return constructNestingDepth
	case isShellExe(exe) && shellReadsStdin(inv):
		return constructStdinToShell
	case argv.Lookup(exe).Shell == argv.OtherShell:
		return constructOtherShell
	}
	return constructUnsupportedSyntax
}

// markScriptOpacity labels the children from index start on, each with the location of its own origin. Children of a
// nested script were labeled when that script was expanded and already carry their location, so a child that does
// is left alone: that is what keeps the enclosing pass from relabeling them, and the pass idempotent. A refused
// script call keeps its named reason with the location appended; every other refusal, and every construct that
// hides commands, becomes script-opaque:<construct> with the location and never the script text.
func (p *parser) markScriptOpacity(start int) {
	for i := start; i < len(p.result.Invocations); i++ {
		inv := &p.result.Invocations[i]
		if inv.Script == nil || inv.Reason.Origin() != nil {
			continue
		}
		switch {
		case refusedScriptCall(inv) || inv.Reason.Rule() == RuleOpaque:
			inv.Reason = inv.Reason.locatedAt(inv.Script)
		case !inv.Inspectable:
			inv.Reason = opaqueRefusal(formConstruct(inv), inv.Script)
		default:
			rule := constructNone
			if inv.Dialect == POSIX {
				rule = scriptConstruct(inv)
			}
			if inv.Dialect == POSIX && rule == constructNone && !inv.judged {
				rule = pinnedConstruct(inv, p.ownResets(inv))
			}
			inv.judged = true
			if rule != constructNone {
				inv.Inspectable = false
				inv.Reason = opaqueRefusal(rule, inv.Script)
			}
		}
	}
}
