package commandguard

import (
	"regexp"
	"slices"
	"strings"

	"github.com/muehz/agentics/hooks/go/internal/argv"
	"github.com/muehz/agentics/hooks/go/internal/shellwords"
	"github.com/muehz/agentics/hooks/go/internal/toolcall"
)

var (
	// partSeparators matches text that runs nothing: separators and comments.
	partSeparators = regexp.MustCompile(`^(?:[ \t\r\n;|&]|#.*)*$`)
	// partPrefix also admits words directly before the next part, such as the
	// wrapper that runs it.
	partPrefix = regexp.MustCompile(`^(?:[ \t\r\n;|&]|#.*)*[^\n;|&]*$`)

	// filteredGrepGrammar adds the file filters and joined flags such as -rn
	// for this check alone, because inertGrepGrammar also exempts text from
	// other rules.
	filteredGrepGrammar = func() dataGrammar {
		g := newDataGrammar(append(slices.Clone(inertGrepOptions),
			dataOptions(nil, []string{"--include", "--exclude", "--exclude-dir"})...))
		g.spec = g.spec.With(argv.Clusters)
		return g
	}()

	// containerReaders are the understood commands that only read, so a
	// container running one cannot change a mounted path. git is not listed
	// because only its reading verbs qualify.
	containerReaders = []string{"ls", "cat", "grep", "rg", "head", "tail", "wc", "stat"}

	// readerGrammars are the closed option lists of the commands that only read
	// and print. No option on them runs a program or writes a file.
	readerGrammars = map[string]readerGrammar{
		"head": newReaderGrammar([]string{"-q", "-v"}, []string{"-n", "-c"}, true),
		"tail": newReaderGrammar([]string{"-q", "-v"}, []string{"-n", "-c"}, true),
		"wc":   newReaderGrammar([]string{"-l", "-w", "-c", "-m"}, nil, false),
		"stat": newReaderGrammar([]string{"-L"}, []string{"-c", "--format"}, false),
	}
	// gitReaderGrammars are the options of the git verbs that only read and
	// print. None of them writes a file or names a program.
	gitReaderGrammars = map[string]readerGrammar{
		"log":    gitLogGrammar(),
		"status": newReaderGrammar([]string{"-s", "--short", "--porcelain", "-b", "--branch"}, nil, false),
	}
	countOption    = regexp.MustCompile(`^-[0-9]+$`)
	attachedNumber = regexp.MustCompile(`^[0-9]+$`)

	// commandTextSource matches what hands a later step the command's own words:
	// a BASH variable holds them, and bash runs a command held in PS4 when it
	// traces.
	commandTextSource = regexp.MustCompile(`\$\{?BASH|\bPS4\+?=`)
	// stateCommands can list what the shell holds, or evaluate it again. shopt
	// counts because it can switch on history, which reuses earlier words.
	stateCommands = append([]string{"compgen", "complete", "compopt", "history", "fc", "shopt"}, assigningCommands...)
	// errorHandlingWord is a word of a set that only changes error handling and
	// tracing.
	errorHandlingWord = regexp.MustCompile(`^(?:[-+][euxo]+|pipefail|errexit|nounset|xtrace)$`)
	// declaredWord is a name, alone or with a value that holds no array
	// subscript. Bash runs a command written in a subscript when it evaluates it.
	declaredWord = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*(?:$|=[^\[]*$)`)
)

type readerGrammar struct {
	dataGrammar
	// counts admits the -<count> form.
	counts bool
	// digits limits every value to digits, attached or not.
	digits bool
	// attachable names the flags that also take =<value>, and attachedOnly
	// those that take nothing else. Neither consumes the next word.
	attachable, attachedOnly map[string]bool
}

// gitLogGrammar lists --pretty and --format as flags, so that the word after
// either is judged on its own, as git reads it.
func gitLogGrammar() readerGrammar {
	g := newReaderGrammar([]string{"--oneline", "--stat", "--name-only", "--name-status", "--pretty", "--format"}, []string{"-n"}, true)
	g.digits = true
	g.attachable = map[string]bool{"--pretty": true, "--format": true}
	g.attachedOnly = map[string]bool{"--format": true}
	return g
}

func newReaderGrammar(flags, values []string, counts bool) readerGrammar {
	g := newDataGrammar(dataOptions(flags, values))
	g.spec = g.spec.With(argv.Clusters)
	return readerGrammar{dataGrammar: g, counts: counts}
}

// disregardedProtectedRows returns a bit mask of the .env and .git deletion
// rows that match the typed command only through names in understood parts. The
// role of every word of such a part is known, and none is a protected path
// being deleted, a program to run or text to execute.
//
// It parses the typed text itself, because the run's own parse expands scripts
// and its invocations then no longer follow that text.
func disregardedProtectedRows(fields normalizedFields) uint64 {
	command := fields.command
	if !hasFoldedEnvOrGit(command) || !bashDataDialect(fields.call) || commandTextSource.MatchString(command) || !plainProtectedChain(command) {
		return 0
	}
	// Invocations carry no here-document bodies, so the parts are located in a
	// copy of the same length with the bodies blanked.
	bodies := hereBodies(command)
	text := []byte(command)
	for _, body := range bodies {
		for i := body.start; i < body.end; i++ {
			text[i] = ' '
		}
	}
	rest := string(text)
	masked := []byte(command)
	allUnderstood, nameGoesOnward := true, false
	invocations := shellwords.Parse(command, shellwords.POSIX).Invocations
	parts := classifyParts(fields, invocations)
	for n, inv := range invocations {
		understood, search, searchData := parts[n].understood, parts[n].search, parts[n].searchData
		before := partPrefix
		if understood {
			before = partSeparators
		}
		at := strings.Index(rest, inv.Raw)
		// A name can also reach a part from the shell instead of from a word.
		if at < 0 || !before.MatchString(rest[:at]) || readsShellState(inv) {
			return 0
		}
		start := len(command) - len(rest) + at
		// The shell joins quoted fragments, so the words are also read decoded.
		words := decodedWords(inv)
		if slices.ContainsFunc(words, commandTextSource.MatchString) ||
			movesOutOfSight(inv) || writesOrEntersProtectedPath(inv) {
			return 0
		}
		// The parser leaves wrappers and their assignments out of a part's text,
		// so the words before a part that is not understood count as its own.
		holdsName := hasFoldedEnvOrGit(inv.Raw) || slices.ContainsFunc(words, hasFoldedEnvOrGit) ||
			!understood && hasFoldedEnvOrGit(rest[:at])
		rest = rest[at+len(inv.Raw):]

		allUnderstood = allUnderstood && understood
		for i := range bodies {
			body := &bodies[i]
			if start < body.lineEnd && start+len(inv.Raw) > body.lineStart {
				// An inherited configuration can run a program, which may be
				// handed any body on the search's line.
				body.refused = body.refused || !understood || search
				body.read = body.read || readsHereDocument(inv)
				holdsName = holdsName || hasFoldedEnvOrGit(command[body.start:body.end])
			}
		}
		// A removal elsewhere in the chain may be what such a name was refused
		// for, so nothing is disregarded.
		if holdsName && !understood {
			return 0
		}
		// The pipe edge and the next separator are two readings of one pipe.
		piped := n+1 < len(invocations) && invocations[n+1].Before == shellwords.Pipe
		nameGoesOnward = nameGoesOnward || holdsName && (piped || inv.PipelineOutputEdge != 0 || writesFile(inv))
		switch {
		case !understood:
		case search:
			if !maskWords(masked, start, inv, searchData) {
				return 0
			}
		case !maskProtectedNames(masked, start, inv):
			return 0
		}
	}
	// A body is data only when a part reads it and every part on its line is
	// understood, because any of them may be handed the text.
	for _, body := range bodies {
		if body.terminated && body.read && !body.refused {
			maskSpan(masked, body.start, body.end)
		}
	}
	// An unknown part may run what it reads, so a name that is passed onward is
	// only harmless when every part is understood.
	if !partSeparators.MatchString(rest) || nameGoesOnward && !allUnderstood {
		return 0
	}

	scanText := fields.toolName + " " + encodeCompactCommand(string(masked))
	joined := joinScanContinuations(scanText)
	var rows uint64
	for _, row := range []int{bankEnvDeletion, bankGitDirDeletion} {
		if pattern := threatPatternBank()[row].re; !pattern.MatchString(scanText) && !pattern.MatchString(joined) {
			rows |= 1 << row
		}
	}
	return rows
}

// protectedPart is what classifyParts reads of one part.
type protectedPart struct {
	understood bool
	// search marks an rg that may inherit a configuration, of which only the
	// words at searchData are disregarded.
	search     bool
	searchData []int
}

// classifyParts judges every part before any is masked, because whether a git
// reading counts depends on all the others.
func classifyParts(fields normalizedFields, invocations []shellwords.Invocation) []protectedPart {
	// A written file may be the configuration that a later rg or git inherits.
	anyWrite := slices.ContainsFunc(invocations, writesFile)
	parts := make([]protectedPart, len(invocations))
	allUnderstood := true
	for n, inv := range invocations {
		part := &parts[n]
		part.understood = understoodPart(inv)
		if !part.understood && !anyWrite {
			part.searchData, part.search = inheritingSearchData(inv)
			part.understood = part.search
		}
		allUnderstood = allUnderstood && part.understood
	}
	// Git can hand its output to a pager, a program that another part or the
	// tool call can choose.
	if !allUnderstood || anyWrite || !noPagerOverride(fields.call) {
		for n, inv := range invocations {
			if parts[n].understood && gitReading(inv.Words) {
				parts[n].understood = false
			}
		}
	}
	return parts
}

// noPagerOverride reports whether the tool call's environment override is
// readable and names no pager. Git reads PAGER when GIT_PAGER is unset.
func noPagerOverride(call toolcall.Call) bool {
	overrides := call.Environment()
	if !overrides.Canonical() {
		return false
	}
	for _, name := range []string{"GIT_PAGER", "PAGER"} {
		values, uncertain := overrides.Values(name)
		if uncertain || slices.ContainsFunc(values, func(v string) bool { return v != "" }) {
			return false
		}
	}
	return true
}

// gitReading reports whether words are a git log or status with accepted
// options. Only the two spellings that turn the pager off may precede the verb,
// since other global options can name a program.
func gitReading(words []shellwords.Word) bool {
	if words[0].Text != "git" {
		return false
	}
	verb := 1
	for verb < len(words) && (words[verb].Text == "--no-pager" || words[verb].Text == "-P") {
		verb++
	}
	if verb == len(words) {
		return false
	}
	grammar, ok := gitReaderGrammars[words[verb].Text]
	return ok && readerArguments(words[verb+1:], grammar)
}

// hereBody is a here-document body, with the line that introduces it and what
// the parts on that line allow.
type hereBody struct {
	lineStart, lineEnd int
	start, end         int
	terminated         bool
	read, refused      bool
}

func hereBodies(command string) []hereBody {
	extents := shellwords.ScanHeredocs(command).Extents
	lines := strings.SplitAfter(command, "\n")
	offsets := make([]int, len(lines)+1)
	for i, line := range lines {
		offsets[i+1] = offsets[i] + len(line)
	}
	bodies := make([]hereBody, len(extents))
	for i, e := range extents {
		bodies[i] = hereBody{
			lineStart: offsets[e.IntroLine], lineEnd: offsets[e.IntroLine+1],
			start: e.BodyStart, end: e.BodyEnd, terminated: e.Terminated,
		}
	}
	return bodies
}

func readsHereDocument(inv shellwords.Invocation) bool {
	redirects, _ := inv.OwnRedirects()
	return slices.ContainsFunc(redirects, func(r shellwords.Redirection) bool {
		return r.Operator == "<<" || r.Operator == "<<-"
	})
}

// maskSpan replaces the letter after the dot of each protected name in
// masked[start:end]. The replacement is a word character, so no pattern gains a
// word boundary.
func maskSpan(masked []byte, start, end int) {
	for i := start; i+4 <= end; i++ {
		if masked[i] == '.' && hasFoldedEnvOrGit(string(masked[i:i+4])) {
			masked[i+1] = '_'
		}
	}
}

// maskProtectedNames masks the protected names in the words and redirect targets
// of inv, whose text starts at start.
func maskProtectedNames(masked []byte, start int, inv shellwords.Invocation) bool {
	redirects, _ := inv.OwnRedirects()
	targets := make([]shellwords.Word, len(redirects))
	for i, redirect := range redirects {
		targets[i] = redirect.Target
	}
	for _, words := range [][]shellwords.Word{inv.Words, targets} {
		spans, ok := wordSpans(inv.Raw, start, words)
		if !ok {
			return false
		}
		for _, span := range spans {
			maskSpan(masked, span[0], span[1])
		}
	}
	return true
}

// maskWords masks the protected names in the words of inv at the given indices.
// It reports false when anything but space separates two words, because a word
// after a redirection could be located inside the redirect target.
func maskWords(masked []byte, start int, inv shellwords.Invocation, indices []int) bool {
	spans, ok := wordSpans(inv.Raw, start, inv.Words)
	if !ok {
		return false
	}
	for i := 1; i < len(spans); i++ {
		if strings.TrimSpace(inv.Raw[spans[i-1][1]-start:spans[i][0]-start]) != "" {
			return false
		}
	}
	for _, i := range indices {
		maskSpan(masked, spans[i][0], spans[i][1])
	}
	return true
}

// inheritingSearchData reads an rg that may inherit a configuration, which can
// run a preprocessor on the searched files. It returns the indices of the words
// that are only matched against text: the patterns and the glob filters.
func inheritingSearchData(inv shellwords.Invocation) ([]int, bool) {
	if !plainPart(inv) || inv.Words[0].Text != "rg" {
		return nil, false
	}
	if ok, _ := decodeDataScan(inv.Words, 1, inertRGGrammar, nil, false, false, false); !ok {
		return nil, false
	}
	var data, operands []int
	patternOption := false
	for _, arg := range inertRGGrammar.spec.Scan(inv.Words[1:]).Args {
		at := 1 + arg.At
		text := slices.Contains([]string{"-e", "--regexp", "-g", "--glob"}, arg.Name)
		switch arg.Role {
		// A lone `-` is the only unknown word the decoding above accepts.
		case argv.RoleOperand, argv.RoleUnknown:
			operands = append(operands, at)
		case argv.RoleOption:
			patternOption = patternOption || slices.Contains([]string{"-e", "--regexp", "-f", "--file"}, arg.Name)
			if arg.Joined && text {
				data = append(data, at)
			}
		case argv.RoleValue:
			if text {
				data = append(data, at)
			}
		}
	}
	if !patternOption && len(operands) > 0 {
		data = append(data, operands[0])
	}
	return data, true
}

// plainPart reports whether the words of inv are what the shell runs and none of
// its redirections reaches a device.
func plainPart(inv shellwords.Invocation) bool {
	if len(inv.Wrappers) != 0 || len(inv.Assignments) != 0 || inv.Parent >= 0 || slices.ContainsFunc(inv.Words, unreadableWord) {
		return false
	}
	// The parser drops some leading words, which the shell would run instead.
	after, ok := strings.CutPrefix(strings.TrimLeft(inv.Raw, " \t\r\n"), inv.Words[0].Raw)
	if !ok || after != "" && !strings.ContainsAny(after[:1], " \t\r\n<>") {
		return false
	}
	redirects, ok := inv.OwnRedirects()
	if !ok {
		return false
	}
	for _, redirect := range redirects {
		target := strings.ToLower(redirect.Target.Text)
		if unreadableWord(redirect.Target) ||
			target != "/dev/null" && (strings.Contains(target, "/dev/") || strings.Contains(target, "/proc/")) {
			return false
		}
	}
	return true
}

// understoodPart reports whether the guard knows the role of every word of a
// plain chain's part.
func understoodPart(inv shellwords.Invocation) bool {
	if !plainPart(inv) {
		return false
	}
	if inv.Words[0].Text == "docker" {
		child := containerCommand(inv.Words)
		if len(child) == 0 {
			return false
		}
		// The pager condition on git does not apply inside the container, where
		// neither another part nor the tool call chooses the pager.
		if child[0].Text == "git" {
			return gitReading(child)
		}
		return slices.Contains(containerReaders, child[0].Text) && understoodCommand(child)
	}
	return understoodCommand(inv.Words)
}

// understoodCommand judges literal words by closed option lists.
func understoodCommand(words []shellwords.Word) bool {
	switch head := words[0].Text; head {
	case "ls":
		return isInertLsArgs(words)
	case "grep":
		ok, _ := decodeDataScan(words, 1, filteredGrepGrammar, nil, true, false, false)
		return ok
	case "head", "tail", "wc", "stat":
		return readerArguments(words[1:], readerGrammars[head])
	case "rm", "unlink", "del", "erase":
		edit := bindFileEdit(head, words[1:], shellwords.POSIX)
		return !edit.unknown && len(edit.targets) > 0 && (head != "unlink" || len(edit.targets) == 1) &&
			!slices.ContainsFunc(edit.targets, protectedPathWord)
	}
	if gitReading(words) {
		return true
	}
	// Without a pager reading, git grep needs its own --no-pager: an earlier
	// part can export a pager that the tool call does not show.
	ok, _ := inertDataInvocationWithCache(shellwords.Invocation{Words: words}, 0, nil, nil, false)
	return ok
}

// readerArguments reports whether every option in args is on g's list, with a
// value only where g takes one. A short option takes an attached value only as
// digits.
func readerArguments(args []shellwords.Word, g readerGrammar) bool {
	for _, arg := range g.spec.Scan(args).Args {
		switch arg.Role {
		case argv.RoleOption:
			if !g.valueNames[arg.Name] {
				if arg.HasValue && !g.attachable[arg.Name] || !arg.HasValue && g.attachedOnly[arg.Name] {
					return false
				}
				continue
			}
			numeric := g.digits || arg.Joined && !strings.HasPrefix(arg.Name, "--")
			if !arg.HasValue || numeric && !attachedNumber.MatchString(arg.Value.Text) {
				return false
			}
		case argv.RoleUnknown:
			// A lone `-` names standard input, an operand.
			if arg.Word.Text != "-" && (!g.counts || !countOption.MatchString(arg.Word.Text)) {
				return false
			}
		}
	}
	return true
}

// containerCommand returns the command after the image of a `docker run` that
// uses only --rm, --mount and read-only -v or --volume, or nil. Other options
// can replace the program that runs, and an image alone runs its own.
func containerCommand(words []shellwords.Word) []shellwords.Word {
	if len(words) < 2 || words[1].Text != "run" {
		return nil
	}
	for i := 2; i < len(words); i++ {
		switch text := words[i].Text; {
		case text == "--rm":
		case text == "--mount":
			i++
		case text == "-v" || text == "--volume":
			i++
			if i == len(words) || !strings.HasSuffix(words[i].Text, ":ro") {
				return nil
			}
		case strings.HasPrefix(text, "-"):
			return nil
		default:
			return words[i+1:]
		}
	}
	return nil
}

// readsShellState reports whether inv can list or evaluate again what the shell
// holds. The forms that ordinary chains use are let through.
func readsShellState(inv shellwords.Invocation) bool {
	switch head, args := inv.Words[0].Text, inv.Words[1:]; head {
	case "set", "export", "unset":
		allowed := declaredWord
		if head == "set" {
			allowed = errorHandlingWord
		}
		// With no word these list the shell's state.
		return len(args) == 0 || slices.ContainsFunc(args, func(w shellwords.Word) bool { return !allowed.MatchString(w.Text) })
	case "test", "[":
		// A subscript counts because a variable can supply the -v before it.
		return slices.ContainsFunc(args, func(w shellwords.Word) bool {
			return w.Text == "-v" || w.Text == "-R" || strings.Contains(w.Text, "[")
		})
	case "printf":
		// The chain check already refuses an unreadable first word.
		return len(args) > 0 && strings.HasPrefix(args[0].Text, "-v")
	default:
		return slices.Contains(stateCommands, head)
	}
}

// decodedWords returns every word of inv as the shell reads it, with its
// wrappers, assignments and redirect targets.
func decodedWords(inv shellwords.Invocation) []string {
	var texts []string
	for _, words := range [][]shellwords.Word{inv.Wrappers, inv.Assignments, inv.Words} {
		for _, word := range words {
			texts = append(texts, word.Text)
		}
	}
	redirects, _ := inv.OwnRedirects()
	for _, redirect := range redirects {
		texts = append(texts, redirect.Target.Text)
	}
	return texts
}

// movesOutOfSight reports whether inv moves to a directory the text does not
// name, where a later command can reach protected files by plain names.
func movesOutOfSight(inv shellwords.Invocation) bool {
	head := inv.Words[0].Text
	return (head == "cd" || head == "pushd") && slices.ContainsFunc(inv.Words[1:], unreadableWord)
}

// writesFile reports whether inv writes a file. Descriptor duplications are not
// among the output redirects.
func writesFile(inv shellwords.Invocation) bool {
	return len(inv.Words) > 0 && normalizedExeName(inv.Words[0].Text) == "tee" ||
		slices.ContainsFunc(inv.OutputRedirects, func(r shellwords.Redirection) bool { return r.Target.Text != "/dev/null" })
}

// writesOrEntersProtectedPath reports whether inv writes over a protected path
// or moves into one, where a later command reaches its files by plain names.
func writesOrEntersProtectedPath(inv shellwords.Invocation) bool {
	if slices.ContainsFunc(inv.OutputRedirects, func(r shellwords.Redirection) bool { return protectedPathWord(r.Target) }) {
		return true
	}
	head := inv.Words[0].Text
	return (head == "tee" || head == "cd") && slices.ContainsFunc(inv.Words[1:], protectedPathWord)
}

// protectedPathWord compares a path as the parsed deletion check does.
func protectedPathWord(word shellwords.Word) bool {
	protected := false
	reportProtectedDeletion("", word, func(rule, string, string) { protected = true })
	return protected
}
