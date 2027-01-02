package commandguard

import (
	"regexp"
	"slices"
	"strings"

	"github.com/muehz/agentics/hooks/go/internal/shellwords"
)

var (
	// plainParameter is the one braced form that only reads a variable. `_` is
	// left out because it holds the last argument of the command before it.
	plainParameter = regexp.MustCompile(`^\$\{(?:[A-Za-z][A-Za-z0-9_]*|_[A-Za-z0-9_]+)\}`)
	// searchStateWord matches a word of any command that names the variables
	// deciding which program a later command name runs. Unknown commands can
	// set a variable they are given by name.
	searchStateWord = regexp.MustCompile(`^(?:PATH(?:\+?=|\[|$)|-[A-Za-z]*PATH$|BASH_ALIASES|BASH_CMDS)|[=\[]PATH\b`)
	// searchStateValue matches those names anywhere in an assigned value or in
	// a word of an assigning builtin, because arithmetic evaluation can assign
	// a name held inside either one.
	searchStateValue = regexp.MustCompile(`^-[A-Za-z]*PATH|(?:^|[^$A-Za-z0-9_{])PATH\b|BASH_ALIASES|BASH_CMDS`)

	shellReservedWords = []string{
		"for", "while", "until", "if", "then", "elif", "else", "fi", "do", "done", "case", "esac",
		"select", "function", "coproc", "time", "!",
	}
	// nameChangingCommands run text in this shell or change what a later
	// command name runs.
	nameChangingCommands = []string{"builtin", "exec", "eval", "source", ".", "alias", "trap", "hash", "enable"}
	assigningCommands    = []string{"export", "declare", "typeset", "local", "readonly", "read", "mapfile", "readarray", "getopts", "unset", "let", "wait"}
)

// plainProtectedChain reports whether command is a plain POSIX chain: simple
// commands joined by `;`, `&&`, `||`, a newline or `|`, in which no part can
// change what a later command name runs. Only then does the parsed role of each
// word describe what the shell does with it.
//
// It parses the typed text itself. A parse that expands scripts replaces a
// readable `source` with the commands of its file and so hides the `source`.
// Whether a part passes its output onward is left to the caller, which knows
// the parts. Any construct it cannot place makes it report false.
func plainProtectedChain(command string) bool {
	return plainChainText(command) && plainChainInvocations(shellwords.Parse(command, shellwords.POSIX))
}

// plainChainText checks the syntax that the parser splits on or drops, which
// its invocations therefore no longer show.
func plainChainText(command string) bool {
	scan := shellwords.ScanHeredocs(command)
	if !scan.Complete || !scan.Reliable {
		return false
	}
	text := []byte(command)
	for _, body := range scan.Extents {
		content := command[body.BodyStart:body.BodyEnd]
		// The shell joins continued lines of an unquoted body before it
		// expands them, so a split `$(` is still a substitution.
		if !body.Quoted && (continuesLine(content) || expandsInBody(content)) {
			return false
		}
		for i := body.BodyStart; i < body.BodyEnd; i++ {
			if text[i] != '\n' {
				text[i] = ' '
			}
		}
	}
	chain := string(text)
	// Inside a line the shell keeps a carriage return as part of a word or a
	// comment, where the parser ends both.
	if strings.Contains(strings.ReplaceAll(chain, "\r\n", "\n"), "\r") {
		return false
	}
	return !continuesLine(chain) && plainChainSyntax(chain, len(scan.Extents))
}

func continuesLine(text string) bool {
	return strings.Contains(text, "\\\n") || strings.Contains(text, "\\\r\n")
}

// expandsInBody ignores escapes, so an escaped expansion also counts.
func expandsInBody(text string) bool {
	for i := range len(text) {
		if refusedExpansion(text[i:]) {
			return true
		}
	}
	return false
}

// refusedExpansion reports whether text starts with an expansion other than
// `$name` and `${name}`: one that can run a command, assign a variable,
// repeat the last argument of another command or stand for the process ID.
func refusedExpansion(text string) bool {
	if text[0] == '`' {
		return true
	}
	if text[0] != '$' || len(text) == 1 {
		return false
	}
	switch text[1] {
	case '(', '[', '$':
		return true
	case '{':
		return !plainParameter.MatchString(text)
	case '_':
		return len(text) == 2 || !isNameByte(text[2])
	}
	return false
}

func isNameByte(c byte) bool {
	return c == '_' || c >= '0' && c <= '9' || c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z'
}

// plainChainSyntax walks text, whose here-document bodies are blanked, token
// by token. heredocs is the number of bodies found: an operator without a body
// means the body is still in text, where its quotes could hide later commands.
func plainChainSyntax(text string, heredocs int) bool {
	beforeHead, target := true, false
	for i := 0; i < len(text); {
		switch c := text[i]; c {
		case ' ', '\t', '\r':
			i++
		case '\n', ';', '|':
			beforeHead, target = true, false
			i++
		case '&':
			switch {
			case strings.HasPrefix(text[i:], "&&"):
				beforeHead, target = true, false
				i += 2
			case strings.HasPrefix(text[i:], "&>"):
				i++
			default:
				return false
			}
		case '<', '>':
			start := i
			for i < len(text) && (text[i] == '<' || text[i] == '>') {
				i++
			}
			operator := text[start:i]
			if strings.Contains(operator, "<<<") {
				return false
			}
			if operator == "<<" {
				heredocs--
			}
			if i < len(text) && (text[i] == '&' || text[i] == '|' && operator == ">") {
				i++
			}
			target = true
		case '(', ')', '{', '}':
			return false
		case '#':
			end := strings.IndexByte(text[i:], '\n')
			if end < 0 {
				end = len(text) - i
			}
			i += end
		default:
			end, ok := plainWordEnd(text, i)
			if !ok {
				return false
			}
			word := text[i:end]
			i = end
			descriptor := end < len(text) && (text[end] == '<' || text[end] == '>') && strings.Trim(word, "0123456789") == ""
			switch {
			case target:
				target = false
			case !beforeHead || descriptor || shellwords.IsAssignment(word):
			case !plainHead(word):
				return false
			default:
				beforeHead = false
			}
		}
	}
	return heredocs == 0
}

// plainWordEnd returns the end of the word that starts at start. It reports
// false for an unterminated quote or an expansion that is not a plain variable.
func plainWordEnd(text string, start int) (int, bool) {
	var quote byte
	ansi := false
	for i := start; i < len(text); i++ {
		c := text[i]
		if quote == '\'' {
			if ansi && c == '\\' {
				i++
			} else if c == '\'' {
				quote = 0
			}
			continue
		}
		if c == '\\' {
			i++
			continue
		}
		if refusedExpansion(text[i:]) {
			return 0, false
		}
		if quote == '"' {
			if c == '"' {
				quote = 0
			}
			continue
		}
		if strings.HasPrefix(text[i:], "$'") {
			quote, ansi = '\'', true
			i++
			continue
		}
		switch c {
		case '\'', '"':
			quote, ansi = c, false
		case ' ', '\t', '\r', '\n', ';', '|', '&', '<', '>', '(', ')':
			return i, true
		}
	}
	return len(text), quote == 0
}

// plainHead reports whether the parser and the shell both take word as the
// command name. The parser drops a leading reserved word or dash word in any
// case and quoting, and then names the word after it as the command, while the
// shell obeys the reserved word or runs the dropped word.
func plainHead(word string) bool {
	name := strings.ToLower(strings.NewReplacer(`'`, "", `"`, "", `\`, "").Replace(word))
	return !strings.Contains(name, "$") && !strings.HasPrefix(name, "-") && !slices.Contains(shellReservedWords, name)
}

func plainChainInvocations(parsed shellwords.Result) bool {
	if len(parsed.Invocations) == 0 {
		return false
	}
	for _, inv := range parsed.Invocations {
		if inv.Dialect != shellwords.POSIX || !inv.Inspectable || !inv.Complete || len(inv.Words) == 0 || inv.FuncDef ||
			inv.Before == shellwords.Group || inv.Before == shellwords.Substitution || inv.Before == shellwords.Background {
			return false
		}
		// A `-c` script is one quoted word of the typed text, so its syntax is
		// checked here, on each command unwrapped from it.
		if len(inv.Wrappers) > 0 && !plainChainText(inv.Raw) {
			return false
		}
		// `[` is an ordinary command although it reads as the start of a pattern.
		if inv.Words[0].Raw != "[" && unreadableWord(inv.Words[0]) || namesSearchState(inv.Words, searchStateWord) || namesSearchState(inv.Assignments, searchStateValue) {
			return false
		}
		if slices.Contains(nameChangingCommands, inv.Words[0].Text) ||
			slices.ContainsFunc(inv.Wrappers, func(w shellwords.Word) bool { return slices.Contains(nameChangingCommands, w.Text) }) {
			return false
		}
		if !plainAssigningCommand(inv.Words) || !plainDeleteCommand(inv.Words) {
			return false
		}
	}
	return !namesSearchState(parsed.BareAssignments, searchStateValue)
}

// unreadableWord reports whether the shell can turn word into other text. As a
// command name that includes `[[`, whose brackets look like a pattern.
func unreadableWord(word shellwords.Word) bool {
	return !word.Literal || hasActiveDataExpansion(word.Raw)
}

func namesSearchState(words []shellwords.Word, pattern *regexp.Regexp) bool {
	return slices.ContainsFunc(words, func(w shellwords.Word) bool { return pattern.MatchString(w.Text) })
}

// plainAssigningCommand reports whether words either set no variable by name or
// set only names that can be read here and leave command lookup alone.
func plainAssigningCommand(words []shellwords.Word) bool {
	head, args := words[0].Text, words[1:]
	if head == "printf" {
		// Only the first word can be -v, and an unreadable one may become it.
		if len(args) == 0 || !unreadableWord(args[0]) && !strings.HasPrefix(args[0].Text, "-v") {
			return true
		}
	} else if !slices.Contains(assigningCommands, head) {
		return true
	}
	if slices.ContainsFunc(args, unreadableWord) || namesSearchState(args, searchStateValue) {
		return false
	}
	switch head {
	case "declare", "typeset", "local":
		// A name reference to `_` reads the last argument under another name.
		return !hasShortOption(args, "n")
	case "mapfile", "readarray":
		// -C evaluates its value in this shell.
		return !hasShortOption(args, "C")
	}
	return true
}

func hasShortOption(args []shellwords.Word, letter string) bool {
	return slices.ContainsFunc(args, func(w shellwords.Word) bool {
		return strings.HasPrefix(w.Text, "-") && strings.Contains(w.Text, letter)
	})
}

// plainDeleteCommand reports false for a del or erase with a switch or an
// operand that is not a plain path, which the parsed deletion check does not
// read.
func plainDeleteCommand(words []shellwords.Word) bool {
	head := strings.ToLower(shellwords.ExecutableName(words[0].Text))
	if head != "del" && head != "erase" {
		return true
	}
	return len(words) > 1 && !slices.ContainsFunc(words[1:], func(w shellwords.Word) bool {
		return w.Text == "" || unreadableWord(w) || strings.HasPrefix(w.Text, "/") || strings.HasPrefix(w.Text, "-")
	})
}
