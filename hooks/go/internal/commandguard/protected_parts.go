package commandguard

import (
	"regexp"
	"slices"
	"strings"

	"github.com/muehz/agentics/hooks/go/internal/argv"
	"github.com/muehz/agentics/hooks/go/internal/shellwords"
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
	// container running one cannot change a mounted path.
	containerReaders = []string{"ls", "cat", "grep", "rg"}
)

// disregardedProtectedRows returns a bit mask of the .env and .git deletion
// rows that match the typed command only through names in understood parts. The
// role of every word of such a part is known, and none is a protected path
// being deleted, a program to run or text to execute.
//
// It parses the typed text itself, because the run's own parse expands scripts
// and its invocations then no longer follow that text.
func disregardedProtectedRows(fields normalizedFields) uint64 {
	command := fields.command
	if !hasFoldedEnvOrGit(command) || !bashDataDialect(fields.call) || !plainProtectedChain(command) {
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
	for n, inv := range invocations {
		understood := understoodPart(inv)
		before := partPrefix
		if understood {
			before = partSeparators
		}
		at := strings.Index(rest, inv.Raw)
		if at < 0 || !before.MatchString(rest[:at]) {
			return 0
		}
		start := len(command) - len(rest) + at
		rest = rest[at+len(inv.Raw):]

		allUnderstood = allUnderstood && understood
		harmless := understood && !writesOrEntersProtectedPath(inv)
		holdsName := hasFoldedEnvOrGit(inv.Raw)
		for i := range bodies {
			body := &bodies[i]
			if start < body.lineEnd && start+len(inv.Raw) > body.lineStart {
				body.refused = body.refused || !harmless
				body.read = body.read || readsHereDocument(inv)
				holdsName = holdsName || hasFoldedEnvOrGit(command[body.start:body.end])
			}
		}
		// A line ending in a pipe may leave the edge to the part after the bodies.
		piped := n+1 < len(invocations) && invocations[n+1].Before == shellwords.Pipe
		nameGoesOnward = nameGoesOnward || holdsName && (piped || passesOnward(inv))
		if harmless && !maskProtectedNames(masked, start, inv) {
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
	// An unknown part may run what it reads, so a name that reaches a pipe or a
	// file is only harmless when every part is understood.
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

// understoodPart reports whether the guard knows the role of every word of a
// plain chain's part.
func understoodPart(inv shellwords.Invocation) bool {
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
	if inv.Words[0].Text == "docker" {
		child := containerCommand(inv.Words)
		return len(child) > 0 && slices.Contains(containerReaders, child[0].Text) && understoodCommand(child)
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
	case "rm", "unlink", "del", "erase":
		edit := bindFileEdit(head, words[1:], shellwords.POSIX)
		return !edit.unknown && len(edit.targets) > 0 && (head != "unlink" || len(edit.targets) == 1) &&
			!slices.ContainsFunc(edit.targets, protectedPathWord)
	}
	// Without a pager reading, git grep needs its own --no-pager: an earlier
	// part can export a pager that the tool call does not show.
	ok, _ := inertDataInvocationWithCache(shellwords.Invocation{Words: words}, 0, nil, nil, false)
	return ok
}

// containerCommand returns the command after the image of a `docker run` that
// uses only --rm and --mount, or nil. Other options can replace the program
// that runs, and an image alone runs its own.
func containerCommand(words []shellwords.Word) []shellwords.Word {
	if len(words) < 2 || words[1].Text != "run" {
		return nil
	}
	for i := 2; i < len(words); i++ {
		switch text := words[i].Text; {
		case text == "--rm":
		case text == "--mount":
			i++
		case strings.HasPrefix(text, "-"):
			return nil
		default:
			return words[i+1:]
		}
	}
	return nil
}

// passesOnward reports whether another command can read what inv prints.
func passesOnward(inv shellwords.Invocation) bool {
	return inv.PipelineOutputEdge != 0 || normalizedExeName(inv.Words[0].Text) == "tee" ||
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
