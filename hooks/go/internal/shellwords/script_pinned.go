package shellwords

import (
	"regexp"
	"strings"

	"github.com/muehz/agentics/hooks/go/internal/argv"
)

// pinnedNames are the variables a script may not assign: they change which program, library, startup file or
// directory every later command uses, so a proof about one command no longer holds for the next. BASH_CMDS and
// BASH_ALIASES rebind a command name to another program or text. Names are matched case-sensitively, as POSIX shells
// do.
var pinnedNames = map[string]bool{"PATH": true, "BASH_ENV": true, "ENV": true, "SHELLOPTS": true, "BASHOPTS": true, "PS4": true,
	"PSModulePath": true, "TMPDIR": true, "HOME": true, "CDPATH": true, "SHELL": true, "NODE_OPTIONS": true, "PYTHONPATH": true,
	"BASH_CMDS": true, "BASH_ALIASES": true}

var pinnedPrefixes = []string{"GIT_", "LD_", "DYLD_", "BASH_FUNC_", "XDG_"}

func isPinned(name string) bool {
	if pinnedNames[name] {
		return true
	}
	for _, p := range pinnedPrefixes {
		if strings.HasPrefix(name, p) {
			return true
		}
	}
	return false
}

// variableName returns the variable a word names, without a trailing + or an array subscript: NAME for NAME=value,
// NAME+=value and NAME[i]=value, and the whole word when it has no =.
func variableName(text string) string {
	if i := strings.IndexByte(text, '='); i > 0 {
		text = strings.TrimSuffix(text[:i], "+")
	}
	if i := strings.IndexByte(text, '['); i > 0 {
		text = text[:i]
	}
	return text
}

// assignmentName returns NAME for NAME=value and NAME+=value, "" otherwise.
func assignmentName(w Word) string {
	if strings.IndexByte(w.Text, '=') <= 0 {
		return ""
	}
	return variableName(w.Text)
}

// hiddenName reports whether the name a word assigns is built at run time. `read "$n"` and `export "$n=v"` assign
// whichever variable $n holds, and a subscript such as a[$(cmd)] runs its substitution when the name is evaluated.
func hiddenName(w Word) bool {
	text := w.Text
	if i := strings.IndexByte(text, '='); i > 0 {
		text = text[:i]
	}
	return strings.ContainsAny(text, "$`")
}

// stripBuiltin drops each leading builtin, and a -- after it: builtin runs the builtin its next word names.
func stripBuiltin(words []Word) []Word {
	for len(words) > 1 && words[0].Literal && strings.ToLower(ExecutableName(words[0].Text)) == "builtin" {
		words = words[1:]
		if len(words) > 1 && words[0].Literal && words[0].Text == "--" {
			words = words[1:]
		}
	}
	return words
}

// optionScan is the result of reading the words after a builtin's name the way getopts does.
type optionScan struct {
	operands []Word // the words that are not options or option values
	targets  []Word // the values of options that name a variable
	seen     string // the option letters, in order
}

// scanOptionsArgv splits args into options and operands the way a builtin reads them, through the shared option walk:
// each letter of values is a value option that takes the rest of its word as its value, or the next word when nothing
// is left, and any other letter after a dash is a flag. That is why `read -pt x` has the prompt "t" and operand x, and
// `read -aPATH` has the array PATH. The letters in targets are those whose value names a variable. The walk reads a
// cluster letter by letter, a `--` word that is no option as a cluster of its own, and nothing as an option after
// `--`. A dash word that is not literal, and a lone dash, are operands, as are the words after `--`; `--` itself is
// neither.
//
// Every word is readable and nothing is unreadable: the walk's Problem is ignored, because a builtin treats a word
// it cannot place as an operand or a flag, and an option that ends the line has an empty value. A guard that reads
// this result therefore gets no "unreadable" outcome to refuse on.
func makeBuiltinOptSpec(values string) argv.Spec {
	rows := make([]argv.Option, 0, len(values))
	for i := 0; i < len(values); i++ {
		rows = append(rows, argv.Option{Name: "-" + string(values[i]), Arity: argv.ArityValue})
	}
	return argv.NewSpec(rows...).With(argv.Clusters, argv.AnyLetter)
}

var (
	readOptSpec    = makeBuiltinOptSpec(readValues)
	mapfileOptSpec = makeBuiltinOptSpec(mapfileValues)
	waitOptSpec    = makeBuiltinOptSpec("p")
	hashOptSpec    = makeBuiltinOptSpec("p")
)

func scanOptionsArgv(args []Word, values, targets string) optionScan {
	return scanOptionsWithSpec(args, makeBuiltinOptSpec(values), targets)
}

func scanOptionsWithSpec(args []Word, spec argv.Spec, targets string) optionScan {
	scan := spec.Scan(args)
	var out optionScan
	var seenBuf []byte
	for _, arg := range scan.Args {
		switch arg.Role {
		case argv.RoleOperand, argv.RoleUnknown:
			out.operands = append(out.operands, arg.Word)
		case argv.RoleOption:
			// A word that is one whole row carries no cluster letters; its letter is the row's own.
			letters := arg.Letters
			if letters == "" {
				letters = arg.Name[1:]
			}
			seenBuf = append(seenBuf, letters...)
			// A cluster that ends on a value letter is the only option arg that names a row.
			if arg.Name == "" || strings.IndexByte(targets, arg.Name[1]) < 0 {
				continue
			}
			value := Word{Text: "", Literal: true}
			switch {
			case arg.HasValue && arg.Joined:
				value = Word{Text: arg.Value.Text, Literal: true}
			case arg.HasValue:
				value = arg.Value
			}
			out.targets = append(out.targets, value)
		}
	}
	if len(seenBuf) > 0 {
		out.seen = string(seenBuf)
	}
	return out
}

// namedVariable maps a variable name to the construct that assigning it is: IFS persists into every later split, a
// pinned name moves the environment. constructNone means the assignment is harmless.
func namedVariable(name string) construct {
	switch {
	case name == "IFS":
		return constructPersistentIFS
	case isPinned(name):
		return constructPinnedAssignment
	}
	return constructNone
}

// variableConstruct judges the variable a word names: a name built at run time is as bad as a pinned one.
func variableConstruct(w Word) construct {
	if hiddenName(w) {
		return constructPinnedAssignment
	}
	return namedVariable(variableName(w.Text))
}

// prefixConstruct names the construct that a command's prefix assignments and environment resets make, or constructNone. A
// prefix assignment to an unpinned name, and an IFS prefix on read, stay allowed: they last for one command and are
// how scripts split lines. env -i clears PATH and HOME for the command it runs.
func prefixConstruct(assignments []Word, resets []EnvironmentReset, exe string) construct {
	for _, a := range assignments {
		switch name := assignmentName(a); {
		case hiddenName(a):
			return constructPinnedAssignment
		case name == "IFS" && exe != "read":
			return constructIFSPrefix
		case isPinned(name):
			return constructPinnedAssignment
		}
	}
	for _, r := range resets {
		if r.All || isPinned(r.Name.Text) {
			return constructPinnedAssignment
		}
	}
	return constructNone
}

// Options of read and mapfile whose next word is a value. read -a names an array, so its value is a target; mapfile
// -C names a command that runs as the file is read.
const (
	readValues    = "pdnNtuia"
	readTargets   = "a"
	mapfileValues = "dnOsuCc"
)

// dynamicBuiltin recognizes the builtins that run other commands or change command
// lookup. An expand_aliases operand is opaque even on a query or unset operation.
func dynamicBuiltin(exe string, args []Word) construct {
	switch exe {
	case "alias":
		return constructAlias
	case "shopt":
		for _, w := range args {
			if w.Text == "expand_aliases" {
				return constructAlias
			}
		}
	case "coproc":
		return constructCoproc
	case "mapfile", "readarray":
		if scan := scanOptionsWithSpec(args, mapfileOptSpec, ""); strings.ContainsRune(scan.seen, 'C') {
			return constructEval
		}
	}
	return constructNone
}

// pinnedConstruct names the construct on inv that assigns a pinned name or IFS, rebinds a command name, defines an
// alias, or runs a string as a command, or constructNone when there is none. resets are the environment resets that belong to
// the invocation's own script.
func pinnedConstruct(inv *Invocation, resets []EnvironmentReset) construct {
	words := stripBuiltin(inv.Words)
	exe := ""
	if len(words) > 0 {
		exe = strings.ToLower(ExecutableName(words[0].Text))
	}
	if rule := prefixConstruct(inv.Assignments, resets, exe); rule != constructNone {
		return rule
	}
	if len(words) == 0 {
		return constructNone
	}
	args := words[1:]
	// NAME+=value and NAME[i]=value are not assignment words to the lexer, so they arrive as the command word.
	if strings.IndexByte(words[0].Text, '=') > 0 {
		if rule := variableConstruct(words[0]); rule != constructNone {
			return rule
		}
	}
	switch exe {
	case "export", "declare", "typeset", "readonly", "local":
		for _, w := range args {
			if strings.HasPrefix(w.Text, "-") && !strings.Contains(w.Text, "=") {
				continue
			}
			if rule := variableConstruct(w); rule != constructNone {
				return rule
			}
		}
		if exe == "declare" || exe == "typeset" || exe == "local" {
			for _, w := range args {
				if strings.HasPrefix(w.Text, "-") && strings.ContainsRune(w.Text, 'n') {
					return constructNameref
				}
			}
		}
	case "read", "mapfile", "readarray", "unset", "wait":
		var scan optionScan
		switch exe {
		case "read":
			scan = scanOptionsWithSpec(args, readOptSpec, readTargets)
		case "mapfile", "readarray":
			scan = scanOptionsWithSpec(args, mapfileOptSpec, "")
			if strings.ContainsRune(scan.seen, 'C') {
				return constructEval
			}
		case "wait":
			scan = scanOptionsWithSpec(args, waitOptSpec, "p")
			scan.operands = nil // wait's operands are job and process ids
		default:
			scan = optionScan{operands: args}
		}
		for _, w := range append(scan.operands, scan.targets...) {
			if rule := variableConstruct(w); rule != constructNone {
				return rule
			}
		}
	case "for", "select":
		if len(args) > 0 {
			return variableConstruct(args[0])
		}
	case "getopts":
		if len(args) > 1 {
			return variableConstruct(args[1])
		}
	case "let":
		for _, w := range args {
			if hiddenName(w) {
				return constructPinnedAssignment
			}
			for _, name := range arithmeticAssignments(w.Text) {
				if rule := namedVariable(name); rule != constructNone {
					return rule
				}
			}
		}
	case "hash":
		if scan := scanOptionsWithSpec(args, hashOptSpec, ""); strings.ContainsRune(scan.seen, 'p') { // hash NAME only caches the PATH lookup
			return constructPinnedAssignment
		}
	case "enable":
		return constructPinnedAssignment
	case "alias", "shopt", "coproc":
		return dynamicBuiltin(exe, args)
	case "printf":
		if len(args) > 0 && strings.HasPrefix(args[0].Text, "-v") {
			target := Word{Text: args[0].Text[2:], Literal: args[0].Literal}
			if target.Text == "" && len(args) > 1 {
				target = args[1]
			}
			name := variableName(target.Text)
			if !target.Literal || hiddenName(target) || isPinned(name) || name == "IFS" {
				return constructPrintfV
			}
		}
	}
	return constructNone
}

// arithmeticAssign finds a name assigned inside an arithmetic expression: NAME=, NAME[i]= and the compound forms
// such as += and <<=. The comparisons ==, !=, <= and >= are not assignments.
var arithmeticAssign = regexp.MustCompile(`(?:^|[^\w$])([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*(?:\*\*|<<|>>|[-+*/%&|^])?=(?:[^=]|$)`)

func arithmeticAssignments(expression string) []string {
	return arithmeticAssignmentsWithWork(expression, nil)
}

func arithmeticAssignmentsWithWork(expression string, w *scannerWork) []string {
	if w.indexByte(expression, '=') < 0 {
		return nil
	}
	var names []string
	for _, m := range arithmeticAssign.FindAllStringSubmatch(w.submit(expression), -1) {
		w.visit()
		names = append(names, m[1])
	}
	return names
}

// bareAssignmentConstruct names the construct a segment-less assignment makes, or constructNone. A bare assignment lasts for the
// rest of the script, so IFS and pinned names are marked here where the prefix form allows them for one command.
func bareAssignmentConstruct(w Word) construct {
	if hiddenName(w) {
		return constructPinnedAssignment
	}
	return namedVariable(assignmentName(w))
}

var (
	functionName   = `[^\s()<>;&|'"` + "`" + `$\\{}]+`
	funcDefParens  = regexp.MustCompile(`(?:^|[\s;&|(){])(` + functionName + `)\s*\(\s*\)`)
	funcDefKeyword = regexp.MustCompile(`(?:^|[\s;&|(){])function\s+(` + functionName + `)`)
	promptCommand  = regexp.MustCompile(`(?:^|[\s;&|(){])PROMPT_COMMAND\+?=`)
	// A subscript attached to a name, holding a substitution: bash evaluates it as arithmetic and so runs it.
	subscriptSubstitution = regexp.MustCompile("[A-Za-z_][A-Za-z0-9_]*\\[[^\\]\\n]*(?:\\$\\(|`)")
	// (( )) and [[ ]] spans; they may cross lines, which only the whole-text pass sees.
	arithmeticSpan = regexp.MustCompile(`(?s)\(\((.*?)\)\)`)
	conditionSpan  = regexp.MustCompile(`(?s)\[\[(.*?)\]\]`)
	letArguments   = regexp.MustCompile(`\blet\b(.*)`)
	// ${NAME:=value} and ${NAME=value} assign NAME; {NAME}> opens a descriptor and stores its number in NAME.
	defaultAssign = regexp.MustCompile(`\$\{([A-Za-z_]\w*)(?:\[[^\]]*\])?:?=`)
	descriptorVar = regexp.MustCompile(`(?:^|[^$\w])\{([A-Za-z_]\w*)\}[<>]`)
)

// textHit is a construct that the lexer does not surface as an invocation: a function definition lexes to the
// single word of its name, an arithmetic subscript lexes to one non-literal word, and a `((` command, a ${NAME:=v}
// expansion and a {NAME}> redirection leave no assignment word, so the script text is scanned line by line instead.
type textHit struct {
	rule construct
	line int
}

// scannerWork belongs to one scan. Line submissions include repeated and joined
// lines, even when they produce no new hits. Searches charge the entire input
// submitted, but visits only cover the logical prefix through a match or EOF
// and explicit byte probes. Opaque library calls (such as regex matches) charge
// their input without guessing how many bytes the library inspected. Pass work
// separately from hitCollector so returning hits does not make work escape.
type scannerWork struct {
	physicalLines, physicalBytes         int
	continuationLines, continuationBytes int
	joinedScans, joinedBytes             int
	searches, submittedBytes             int
	lineScans, lineBytes                 int
	innerVisits, visitedBytes            int
}

func (w *scannerWork) submit(s string) string {
	if w != nil {
		w.searches++
		w.submittedBytes += len(s)
	}
	return s
}

func (w *scannerWork) searchEnd(index, width, size int) int {
	if w != nil {
		if index >= 0 {
			size = index + width
		}
		w.visitedBytes += size
	}
	return index
}

func (w *scannerWork) indexByte(s string, b byte) int {
	return w.searchEnd(strings.IndexByte(w.submit(s), b), 1, len(s))
}

func (w *scannerWork) index(s, token string) int {
	return w.searchEnd(strings.Index(w.submit(s), token), len(token), len(s))
}

func (w *scannerWork) contains(s, token string) bool {
	return w.index(s, token) >= 0
}

func (w *scannerWork) visit() {
	if w != nil {
		w.innerVisits++
	}
}

func (w *scannerWork) visitByte(b byte) byte {
	if w != nil {
		w.innerVisits++
		w.visitedBytes++
	}
	return b
}

// lineEnd counts each newline with its preceding line. The final fragment
// participates even when empty, but only nonempty physical lines are scanned.
func (w *scannerWork) lineEnd(text string, continuation bool) int {
	nl := w.indexByte(text, '\n')
	if w != nil {
		n := len(text)
		if nl >= 0 {
			n = nl + 1
		}
		if continuation {
			w.continuationLines++
			w.continuationBytes += n
		} else {
			w.physicalLines++
			w.physicalBytes += n
		}
	}
	return nl
}

type hitCollector struct {
	hits []textHit
	seen map[textHit]bool
}

// scanTextConstructs scans the scan text of scriptLines line by line. When the heredoc view and the comment tracker
// are sure of the script it has comments and the bodies of quoted heredocs blanked, so a note that mentions a shadow
// form and a usage example held in a quoted heredoc are not marked. When they are not, it is the script as written and
// no line is skipped, not even one that starts with #: such a line can sit inside a string that closes on it, with code
// after the quote. The scan runs over text rather than lexed words, so it errs toward blocking: a shadow form inside
// a quoted string is marked.
//
// A backslash-newline joins two lines into one, so a line ending in a backslash is also scanned joined with the lines
// it continues into, and its hits go to the line it starts on; the lines are still scanned apart as well, because the
// joining can glue a word onto the one a definition needs to start at. An arithmetic command or expansion and a [[ ]]
// test may also span lines, so those spans are matched across the whole text too. A construct found more than once on
// a line is reported once.
func scanTextConstructs(text string) []textHit {
	return scanTextConstructsWithWork(text, nil)
}

func (c *hitCollector) add(line int, rule construct) {
	h := textHit{rule: rule, line: line}
	if len(c.hits) == 0 {
		c.hits = append(c.hits, h)
		return
	}
	if c.seen == nil {
		if len(c.hits) == 1 {
			if c.hits[0] == h {
				return
			}
			c.hits = append(c.hits, h)
			return
		}
		c.seen = make(map[textHit]bool, len(c.hits)+2)
		for _, existing := range c.hits {
			c.seen[existing] = true
		}
	}
	if !c.seen[h] {
		c.seen[h] = true
		c.hits = append(c.hits, h)
	}
}

func scanTextConstructsWithWork(text string, work *scannerWork) []textHit {
	return (*parserWork)(nil).scanTextConstructs(text, work)
}

// Count each submission on the current parser fork, independently of the
// optional line and search counts collected by direct scanner measurements.
func (parse *parserWork) scanTextConstructs(text string, work *scannerWork) []textHit {
	if parse != nil {
		parse.scannerCalls++
		parse.scannerBytes += int64(len(text))
	}
	var c hitCollector
	hasContinuation := false
	lineNo := 1
	for pos := 0; ; {
		nl := work.lineEnd(text[pos:], false)
		var line string
		if nl < 0 {
			line = text[pos:]
		} else {
			line = text[pos : pos+nl]
		}
		if len(line) > 0 {
			if work.visitByte(line[len(line)-1]) == '\\' {
				hasContinuation = true
			}
			scanLineInto(line, lineNo, &c, work)
		}
		if nl < 0 {
			break
		}
		pos += nl + 1
		lineNo++
	}
	if hasContinuation {
		var joined strings.Builder
		lineNo = 1
		for pos := 0; ; {
			nl := work.lineEnd(text[pos:], true)
			var line string
			if nl < 0 {
				line = text[pos:]
			} else {
				line = text[pos : pos+nl]
			}
			if len(line) > 0 && work.visitByte(line[len(line)-1]) == '\\' {
				firstLine := lineNo
				joined.Reset()
				for {
					if len(line) > 0 && work.visitByte(line[len(line)-1]) == '\\' {
						joined.WriteString(line[:len(line)-1])
						if nl < 0 {
							break
						}
						pos += nl + 1
						lineNo++
						nl = work.lineEnd(text[pos:], true)
						if nl < 0 {
							line = text[pos:]
						} else {
							line = text[pos : pos+nl]
						}
						continue
					}
					joined.WriteString(line)
					break
				}
				if work != nil {
					work.joinedScans++
					work.joinedBytes += joined.Len()
				}
				scanLineInto(joined.String(), firstLine, &c, work)
			}
			if nl < 0 {
				break
			}
			pos += nl + 1
			lineNo++
		}
	}
	hasArithSubCandidate := work.indexByte(text, '[') >= 0 &&
		(work.contains(text, "$(") || work.indexByte(text, '`') >= 0 ||
			(hasContinuation && work.indexByte(text, '$') >= 0 && work.indexByte(text, '(') >= 0))
	if work.contains(text, "((") && work.contains(text, "))") &&
		(work.indexByte(text, '=') >= 0 || hasArithSubCandidate) {
		scanMultiLineSpan(text, "((", "))", true, &c, work)
	}
	if hasArithSubCandidate && work.contains(text, "[[") && work.contains(text, "]]") {
		scanMultiLineSpan(text, "[[", "]]", false, &c, work)
	}
	return c.hits
}

// scanMultiLineSpan matches non-greedy (?s)<open>(.*?)<close> directly via
// strings.Index, inspecting only spans that cross a newline.
func scanMultiLineSpan(text, openTok, closeTok string, checkAssign bool, c *hitCollector, work *scannerWork) {
	lineNum := 1
	countedTo := 0
	for pos := 0; pos < len(text); {
		work.visit()
		rel := work.index(text[pos:], openTok)
		if rel < 0 {
			return
		}
		openPos := pos + rel
		innerStart := openPos + len(openTok)
		closeRel := work.index(text[innerStart:], closeTok)
		if closeRel < 0 {
			return
		}
		innerEnd := innerStart + closeRel
		span := text[innerStart:innerEnd]
		pos = innerEnd + len(closeTok)
		if work.indexByte(span, '\n') < 0 {
			continue
		}
		lineNum += strings.Count(work.submit(text[countedTo:openPos]), "\n")
		countedTo = openPos
		span = strings.ReplaceAll(work.submit(span), "\\\n", "")
		span = strings.ReplaceAll(work.submit(span), "\n", " ")
		if checkAssign {
			for _, name := range arithmeticAssignmentsWithWork(span, work) {
				work.visit()
				if rule := namedVariable(name); rule != constructNone {
					c.add(lineNum, rule)
				}
			}
		}
		if subscriptSubstitution.MatchString(work.submit(span)) {
			c.add(lineNum, constructArithmeticSubstitution)
		}
	}
}

func isRE2Space(c byte) bool {
	return c == ' ' || c == '\t' || c == '\n' || c == '\f' || c == '\r'
}

func isFuncDefBoundary(c byte) bool {
	return isRE2Space(c) || c == ';' || c == '&' || c == '|' || c == '(' || c == ')' || c == '{'
}

func isFuncNameStop(c byte) bool {
	return isRE2Space(c) || c == '(' || c == ')' || c == '<' || c == '>' || c == ';' || c == '&' ||
		c == '|' || c == '\'' || c == '"' || c == '`' || c == '$' || c == '\\' || c == '{' || c == '}'
}

func checkFuncName(raw string, lineNo int, c *hitCollector) {
	switch name := strings.ToLower(ExecutableName(raw)); {
	case argv.Lookup(name).Shadow:
		c.add(lineNo, constructFunctionShadow)
	case name == "command_not_found_handle":
		c.add(lineNo, constructCommandNotFoundHandle)
	}
}

// scanFuncDefParens matches funcDefParens (`(?:^|[\s;&|(){])(functionName)\s*\(\s*\)`)
// with exact leftmost-first non-overlapping semantics and zero allocations.
func scanFuncDefParens(line string, lineNo int, c *hitCollector) {
	scanFuncDefParensWithWork(line, lineNo, c, nil)
}

func scanFuncDefParensWithWork(line string, lineNo int, c *hitCollector, work *scannerWork) {
	matchEnd := 0
	for searchFrom := 0; searchFrom < len(line); {
		work.visit()
		rel := work.indexByte(line[searchFrom:], '(')
		if rel < 0 {
			return
		}
		lp := searchFrom + rel
		j := lp + 1
		for j < len(line) && isRE2Space(work.visitByte(line[j])) {
			j++
		}
		if j >= len(line) || work.visitByte(line[j]) != ')' {
			searchFrom = lp + 1
			continue
		}
		rp := j + 1
		nameEnd := lp
		for nameEnd > matchEnd && isRE2Space(work.visitByte(line[nameEnd-1])) {
			nameEnd--
		}
		nameStart := nameEnd
		for nameStart > matchEnd && !isFuncNameStop(work.visitByte(line[nameStart-1])) {
			nameStart--
		}
		if nameStart < nameEnd && (nameStart == 0 || (nameStart > matchEnd && isFuncDefBoundary(work.visitByte(line[nameStart-1])))) {
			checkFuncName(line[nameStart:nameEnd], lineNo, c)
			matchEnd = rp
			searchFrom = rp
			continue
		}
		searchFrom = lp + 1
	}
}

// scanLineInto reports through c each construct found on one line of script text. Every expression below needs a
// literal that a line of ordinary commands rarely holds, so a cheap substring test runs first and the expression,
// which backtracks, only runs on a line that can match it. The tests are necessary conditions of the expressions,
// never stricter, so the verdicts do not change.
func scanLineInto(line string, lineNo int, c *hitCollector, work *scannerWork) {
	if work != nil {
		work.lineScans++
		work.lineBytes += len(line)
	}
	if strings.TrimSpace(work.submit(line)) == "" {
		return
	}
	// `rm() {`, `rm()` with the brace on the next line, `function rm`, and several definitions on one line.
	if work.indexByte(line, '(') >= 0 && work.indexByte(line, ')') >= 0 {
		scanFuncDefParensWithWork(line, lineNo, c, work)
	}
	if work.contains(line, "function") {
		for _, m := range funcDefKeyword.FindAllStringSubmatch(work.submit(line), -1) {
			work.visit()
			checkFuncName(m[1], lineNo, c)
		}
	}
	if work.contains(line, "PROMPT_COMMAND") && promptCommand.MatchString(work.submit(line)) {
		c.add(lineNo, constructPromptCommand)
	}
	if idx := work.index(line, "${"); idx >= 0 && work.indexByte(line[idx+2:], '=') >= 0 {
		for _, m := range defaultAssign.FindAllStringSubmatch(work.submit(line), -1) {
			work.visit()
			if rule := namedVariable(m[1]); rule != constructNone {
				c.add(lineNo, rule)
			}
		}
	}
	if work.indexByte(line, '{') >= 0 && (work.contains(line, "}<") || work.contains(line, "}>")) {
		for _, m := range descriptorVar.FindAllStringSubmatch(work.submit(line), -1) {
			work.visit()
			if rule := namedVariable(m[1]); rule != constructNone {
				c.add(lineNo, rule)
			}
		}
	}
	if work.indexByte(line, '=') >= 0 && work.contains(line, "((") {
		for pos := 0; pos < len(line); {
			work.visit()
			rel := work.index(line[pos:], "((")
			if rel < 0 {
				break
			}
			innerStart := pos + rel + 2
			closeRel := work.index(line[innerStart:], "))")
			if closeRel < 0 {
				break
			}
			span := line[innerStart : innerStart+closeRel]
			pos = innerStart + closeRel + 2
			if work.indexByte(span, '=') < 0 {
				continue
			}
			for _, name := range arithmeticAssignmentsWithWork(span, work) {
				work.visit()
				if rule := namedVariable(name); rule != constructNone {
					c.add(lineNo, rule)
				}
			}
		}
	}
	if arithmeticSubstitution(line, work) {
		c.add(lineNo, constructArithmeticSubstitution)
	}
}

// arithmeticSubstitution reports whether line evaluates a subscript that holds a substitution as arithmetic: inside
// (( )), in an argument of let, or in a [[ ]] test. A single-bracket test never evaluates its operands that way.
func arithmeticSubstitution(line string, work *scannerWork) bool {
	if work.indexByte(line, '[') < 0 || (!work.contains(line, "$(") && work.indexByte(line, '`') < 0) {
		return false
	}
	if work.contains(line, "((") {
		for pos := 0; pos < len(line); {
			work.visit()
			rel := work.index(line[pos:], "((")
			if rel < 0 {
				break
			}
			innerStart := pos + rel + 2
			closeRel := work.index(line[innerStart:], "))")
			if closeRel < 0 {
				break
			}
			if subscriptSubstitution.MatchString(work.submit(line[innerStart : innerStart+closeRel])) {
				return true
			}
			pos = innerStart + closeRel + 2
		}
	}
	if work.contains(line, "[[") {
		for pos := 0; pos < len(line); {
			work.visit()
			rel := work.index(line[pos:], "[[")
			if rel < 0 {
				break
			}
			innerStart := pos + rel + 2
			closeRel := work.index(line[innerStart:], "]]")
			if closeRel < 0 {
				break
			}
			if subscriptSubstitution.MatchString(work.submit(line[innerStart : innerStart+closeRel])) {
				return true
			}
			pos = innerStart + closeRel + 2
		}
	}
	if work.contains(line, "let") {
		for _, m := range letArguments.FindAllStringSubmatch(work.submit(line), -1) {
			work.visit()
			if subscriptSubstitution.MatchString(work.submit(m[1])) {
				return true
			}
		}
	}
	return false
}

// syntheticOpaque builds a refused child for a construct that is not an invocation of its own. Raw stays empty and
// the only word is a fixed label, so a guard that prints either prints nothing of the script.
func (p *parser) syntheticOpaque(rule construct, origin *ScriptOrigin, line int, wrappers []Word, parent int, complete bool) Invocation {
	var o *ScriptOrigin
	if origin != nil {
		o = &ScriptOrigin{Path: origin.Path, Chain: origin.Chain, Line: line}
	}
	return Invocation{Dialect: POSIX, Words: []Word{{Text: "script-construct", Raw: "script-construct", Literal: true}},
		Wrappers: append([]Word(nil), wrappers...), WrapperIDs: append([]int(nil), p.wrapperIDs...),
		Before: Sequence, Parent: parent, Complete: complete, Inspectable: false, Script: o,
		Reason: opaqueRefusal(rule, o)}
}

// markScriptTextConstructs appends the refused children for the constructs of one expanded script that no invocation
// carries: a heredoc whose body the parser may end on another line than bash, the bare assignments recorded since
// bare, each with the line it was found on, and the text hits. Bare assignments already claimed by a script nested
// inside this one belong to that script and are skipped.
func (p *parser) markScriptTextConstructs(lines *scriptLines, bare int, origin *ScriptOrigin, wrappers []Word, parent int, complete bool) {
	if lines.oddHeredoc > 0 {
		p.result.Invocations = append(p.result.Invocations, p.syntheticOpaque(constructHeredocDelimiter, origin, lines.oddHeredoc, wrappers, parent, complete))
	}
	cursor := 0
	if n := len(p.result.BareAssignments); bare < n {
		p.ensureBareClaimed(n)
	}
	for i := bare; i < len(p.result.BareAssignments); i++ {
		if p.bareClaimed[i] {
			continue
		}
		p.bareClaimed[i] = true
		w := p.result.BareAssignments[i]
		raw := w.Raw
		if raw == "" {
			raw = w.Text
		}
		var line int
		line, cursor = lines.locate(cursor, raw)
		if rule := bareAssignmentConstruct(w); rule != constructNone {
			p.result.Invocations = append(p.result.Invocations, p.syntheticOpaque(rule, origin, line, wrappers, parent, complete))
		}
	}
	for _, hit := range p.observer().scanTextConstructs(lines.scan, nil) {
		p.result.Invocations = append(p.result.Invocations, p.syntheticOpaque(hit.rule, origin, hit.line, wrappers, parent, complete))
	}
}

// pendingCall is a refused stand-in for the prefix of a script call, waiting for the line of the call.
type pendingCall struct {
	index int
	rule  construct
	raw   string
}

// ownResets returns the environment resets of inv that belong to the script it came from, not to the call that
// started that script.
func (p *parser) ownResets(inv *Invocation) []EnvironmentReset {
	return inv.EnvironmentResets[min(p.resetBase, len(inv.EnvironmentResets)):]
}

// noteCallPrefix reports a pinned or IFS prefix on a call to a nested script once, at the call, instead of once for
// each command of the nested script. The commands from index start on belong to the call; the prefix reaches them
// only after they were judged, so it is judged here, and the stand-in takes the line of the call when the script that
// holds the call has been parsed. A call made from the typed command has no script to hold it, so its prefix is not
// judged by this layer; a later change to the typed checks owns it. wrappers and wrapperIDs are those of the call
// itself, aligned, not the shell wrapper the called script adds to its own commands.
func (p *parser) noteCallPrefix(start int, raw string, assignments []Word, resets []EnvironmentReset, wrappers []Word, wrapperIDs []int) {
	chain := p.script.chain
	if len(chain) == 0 || start >= len(p.result.Invocations) {
		return
	}
	rule := prefixConstruct(assignments, resets, "")
	if rule == constructNone {
		return
	}
	nested := false
	for i := start; i < len(p.result.Invocations); i++ {
		nested = nested || p.result.Invocations[i].Script != nil
	}
	if !nested {
		return
	}
	first := p.result.Invocations[start]
	origin := &ScriptOrigin{Path: chain[len(chain)-1], Chain: append([]string(nil), chain[:len(chain)-1]...)}
	p.result.Invocations = append(p.result.Invocations, Invocation{Dialect: POSIX,
		Words:    []Word{{Text: "script-construct", Raw: "script-construct", Literal: true}},
		Wrappers: append([]Word(nil), wrappers...), WrapperIDs: append([]int(nil), wrapperIDs...),
		Before: Sequence, Parent: first.Parent, Complete: first.Complete, Inspectable: false, Script: origin})
	p.pendingCalls = append(p.pendingCalls, pendingCall{len(p.result.Invocations) - 1, rule, raw})
}

// locatePendingCalls gives the stand-ins made from index start on the line of their call in lines.
func (p *parser) locatePendingCalls(start int, lines *scriptLines) {
	cursor := 0
	kept := p.pendingCalls[:0]
	for _, pc := range p.pendingCalls {
		if pc.index < start {
			kept = append(kept, pc)
			continue
		}
		inv := &p.result.Invocations[pc.index]
		var line int
		line, cursor = lines.locate(cursor, pc.raw)
		// A new origin, not a write through the old one: a forked parse abandoned at its deadline may still hold it.
		inv.Script = &ScriptOrigin{Path: inv.Script.Path, Chain: inv.Script.Chain, Line: line}
		inv.Reason = opaqueRefusal(pc.rule, inv.Script)
	}
	p.pendingCalls = kept
}
