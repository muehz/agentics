package shellwords

import "strings"

// heredoc is one heredoc operator: its delimiter word, whether <<- strips tabs from the closing line, and whether a
// quote or backslash in the word marks the body quoted.
type heredoc struct {
	delimiter string
	stripTabs bool
	quoted    bool
}

// closedBy reports whether line, a body line without its newline, is the closing line of d.
// Only leading tabs are stripped for <<-; a trailing \r never closes a delimiter.
func (d heredoc) closedBy(line string) bool {
	if d.stripTabs {
		line = strings.TrimLeft(line, "\t")
	}
	return line == d.delimiter
}

// heredoc returns the operator that e's body belongs to.
func (e heredocExtent) heredoc() heredoc {
	return heredoc{delimiter: e.delimiter, stripTabs: e.stripTabs, quoted: e.quoted}
}

// isPlainDelimiter matches the delimiter words whose end of body the lexer and bash agree on: a word of letters, digits
// and _ . -, bare, in single or double quotes, or after one backslash. Single-quoted delimiters also allow / because /
// has no special meaning inside POSIX single quotes. Inside double quotes bash keeps a backslash that the lexer drops,
// the $ before a quoted word starts a quote to bash and is a letter to the lexer, and other characters have meanings
// the lexer does not model.
func isPlainDelimiter(s string) bool {
	if len(s) == 0 {
		return false
	}
	allowSlash := false
	switch s[0] {
	case '\'', '"':
		if len(s) < 3 || s[len(s)-1] != s[0] {
			return false
		}
		allowSlash = s[0] == '\''
		s = s[1 : len(s)-1]
	case '\\':
		if len(s) < 2 {
			return false
		}
		s = s[1:]
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '.' || c == '-' || (allowSlash && c == '/')) {
			return false
		}
	}
	return true
}

// readHeredocOperator reads the heredoc operator that starts at line[i:] (<< or <<- and its delimiter word) and
// returns it with the offset after the word, or end 0 when it opens no body (a here-string or an empty delimiter).
// reliable reports well-formed delimiter quoting and escaping; odd reports a delimiter word that fails
// isPlainDelimiter (which also sets reliable false); cr reports any \r terminating the delimiter word or appearing
// later on the same raw line after <<.
func readHeredocOperator(line string, i int) (doc heredoc, end int, reliable, odd, cr bool) {
	return (*parserWork)(nil).readHeredocOperator(line, i)
}

func (work *parserWork) readHeredocOperator(line string, i int) (doc heredoc, end int, reliable, odd, cr bool) {
	if n := work.indexByte(line[i:], '\n'); n >= 0 {
		line = line[:i+n]
	}
	return work.readHeredocWord(line, i, work.indexByte(line[i:], '\r') >= 0)
}

func (work *parserWork) readHeredocWord(line string, i int, cr bool) (doc heredoc, end int, reliable, odd, crOut bool) {
	if work != nil {
		work.rescans.submit(len(line) - i)
	}
	j := i + 2
	if j < len(line) && line[j] == '<' {
		return heredoc{}, 0, false, false, cr
	}
	stripTabs := false
	if j < len(line) && line[j] == '-' {
		stripTabs = true
		j++
	}
	for j < len(line) && (line[j] == ' ' || line[j] == '\t') {
		if work != nil {
			work.rescans.visits++
		}
		j++
	}
	var delimBuf [32]byte
	delimSlice := delimBuf[:0]
	delimStart, delimEnd, delimDirty := -1, 0, false
	appendDelimSpan := func(a, b int) {
		if a >= b {
			return
		}
		if !delimDirty {
			if delimStart < 0 {
				delimStart, delimEnd = a, b
				return
			}
			if delimEnd == a {
				delimEnd = b
				return
			}
			delimSlice = append(delimSlice[:0], line[delimStart:delimEnd]...)
			delimDirty = true
		}
		delimSlice = append(delimSlice, line[a:b]...)
	}
	reliable = true
	quoted, escaped := false, false
	word := j
	for j < len(line) {
		if work != nil {
			work.rescans.visits++
		}
		c := line[j]
		if escaped {
			appendDelimSpan(j, j+1)
			escaped = false
			j++
			continue
		}
		if c == '\\' {
			escaped = true
			quoted = true
			j++
			continue
		}
		if c == '\'' || c == '"' {
			quote := c
			quoted = true
			j++
			for j < len(line) && line[j] != quote {
				if work != nil {
					work.rescans.visits++
				}
				if quote == '"' && line[j] == '\\' && j+1 < len(line) {
					j++
				}
				appendDelimSpan(j, j+1)
				j++
			}
			if j < len(line) {
				j++
			} else {
				reliable = false
			}
			continue
		}
		if c == '\r' || byteClass[c]&bcHeredocWS != 0 {
			if c == '\r' {
				cr = true
			}
			break
		}
		appendDelimSpan(j, j+1)
		j++
	}
	if !isPlainDelimiter(line[word:j]) {
		odd, reliable = true, false
	}
	if escaped {
		reliable = false
	}
	var delimStr string
	if delimDirty {
		delimStr = string(delimSlice)
	} else if delimStart >= 0 {
		delimStr = line[delimStart:delimEnd]
	}
	if len(delimStr) == 0 {
		return heredoc{}, 0, false, odd, cr
	}
	return heredoc{delimiter: delimStr, stripTabs: stripTabs, quoted: quoted}, j, reliable, odd, cr
}

// walkHeredocBody steps over one body starting at from and returns the offset after its closing line, the number of
// lines it read, whether it closed cleanly, and whether a line matched only after stripping a trailing \r. A line
// exists only before the end of the text, so the empty remainder after a final newline is never a closing line.
func (work *parserWork) walkHeredocBody(text string, from int, doc heredoc) (end, lines int, terminated, crClose bool) {
	if work != nil {
		work.bodies.submit(len(text) - from)
	}
	for from < len(text) {
		line, after := text[from:], len(text)
		if n := work.indexByte(line, '\n'); n >= 0 {
			line, after = line[:n], from+n+1
		}
		if work != nil {
			work.bodies.visits += int64(after - from)
		}
		from = after
		lines++
		if doc.closedBy(line) {
			return from, lines, true, crClose
		}
		if strings.HasSuffix(line, "\r") && doc.closedBy(strings.TrimSuffix(line, "\r")) {
			crClose = true
		}
	}
	return len(text), lines, false, crClose
}

// heredocExtent is one heredoc body as the parser reads it. introLine is the 0-based line of its operator, and the
// span [bodyStart, bodyEnd) includes the closing line and its newline.
type heredocExtent struct {
	introLine  int
	delimiter  string
	stripTabs  bool
	quoted     bool
	bodyStart  int
	bodyEnd    int
	terminated bool
}

// heredocExtents is the unified reading of every heredoc in a text: which lines start executable text, where each
// body lies, whether every body terminated, whether the reading is unambiguous (reliable), and whether body
// boundaries are provable for whole-text stripping.
type heredocExtents struct {
	starts           []bool
	extents          []heredocExtent
	odd              int
	isComplete       bool
	isReliable       bool
	boundaryProvable bool
	hasOperator      bool
}

// readHeredocExtents reads text with the unified POSIX heredoc grammar,
// including the per-line executable start mask required by LineStarts.
func readHeredocExtents(text string) heredocExtents {
	return (*parserWork)(nil).readHeredocExtentsMode(text, true)
}

// readHeredocExtentsMode reads text in a single pass with the unified POSIX
// heredoc grammar. When needStarts is false, the per-line start mask is skipped.
func (work *parserWork) readHeredocExtentsMode(text string, needStarts bool) heredocExtents {
	if work != nil {
		work.extents.submit(len(text))
	}
	h := heredocExtents{
		isComplete:       true,
		isReliable:       true,
		boundaryProvable: true,
		hasOperator:      work.contains(text, "<<"),
	}
	if !h.hasOperator {
		if !needStarts {
			return h
		}
		h.starts = make([]bool, work.count(text, "\n")+1)
		var st lineState
		work.walkIntroLines(text, func(index, _ int, raw string) ([]heredoc, bool) {
			h.starts[index] = st.clean()
			st.scan(strings.TrimSuffix(raw, "\r"), work)
			return nil, false
		}, nil)
		return h
	}
	textHasCR := work.indexByte(text, '\r') >= 0
	if needStarts {
		h.starts = make([]bool, work.count(text, "\n")+1)
	}
	var st lineState
	var docsBuf [4]heredoc
	var frames [8]heredocFrame
	lexer := heredocLexer{stack: frames[:0]}
	var awaitingOuterQuote bool
	work.walkIntroLines(text, func(index, lineStart int, raw string) ([]heredoc, bool) {
		clean := st.clean() && lexer.arithmetic == 0
		if needStarts {
			h.starts[index] = clean
		}
		var docs []heredoc
		var introCR bool
		// A fresh arithmetic span cannot start in a multiline quote.
		// Still check non-clean lines for ambiguous heredoc operators.
		if lexer.arithmetic > 0 || work.contains(raw, "<<") || clean && work.contains(raw, "((") {
			var reliable, odd, uncertain bool
			docs, reliable, odd, introCR, uncertain = lexer.inspect(raw, docsBuf[:0], textHasCR, text, lineStart, work)
			if !reliable {
				h.isReliable = false
			}
			if uncertain {
				h.isReliable = false
				h.boundaryProvable = false
			}
			if !clean {
				if len(docs) != 0 {
					h.isReliable = false
					h.boundaryProvable = false
				}
				docs = nil
			} else {
				if odd {
					h.boundaryProvable = false
					if h.odd == 0 {
						h.odd = index + 1
					}
				}
				if introCR {
					h.isReliable = false
					h.boundaryProvable = false
				}
				if len(docs) > 0 && work.containsAny(raw, "`()") {
					h.isReliable = false
				}
				if len(docs) > 0 && strings.HasSuffix(raw, "\\") {
					h.isReliable = false
					h.boundaryProvable = false
				}
			}
		}
		st.scan(strings.TrimSuffix(raw, "\r"), work)
		if len(docs) > 0 && st.backtick {
			h.isReliable = false
			h.boundaryProvable = false
		}
		// A double quote surrounding $(cat <<EOF ...) can only close after
		// the body. Do not authorize stripping until that quote closes.
		awaitingOuterQuote = st.double && (awaitingOuterQuote || len(docs) > 0)
		return docs, introCR
	}, func(e heredocExtent, crClose bool) {
		h.extents = append(h.extents, e)
		if !e.terminated {
			h.isComplete = false
			h.boundaryProvable = false
			if crClose {
				h.isReliable = false
			}
		}
	})
	if lexer.arithmetic > 0 || awaitingOuterQuote {
		h.isReliable = false
		h.boundaryProvable = false
	}
	return h
}

// walkIntroLines calls visit for every line outside a heredoc body with its 0-based index, byte start offset, and
// bytes without the newline, and steps over the bodies of the heredocs visit returns. When introCR is true, every body
// introduced on that line is marked unterminated through the end of text. The lines are those of strings.Split on \n,
// so a text ending in a newline has an empty last line; a body with no closing line takes every remaining line.
func (work *parserWork) walkIntroLines(text string, visit func(index, lineStart int, raw string) ([]heredoc, bool), body func(heredocExtent, bool)) {
	lines := work.count(text, "\n") + 1
	pos := 0
	for index := 0; index < lines; {
		end := len(text)
		if n := work.indexByte(text[pos:], '\n'); n >= 0 {
			end = pos + n
		}
		if work != nil {
			work.extents.visits += int64(min(end+1, len(text)) - pos)
		}
		docs, introCR := visit(index, pos, text[pos:end])
		introLine := index
		index++
		pos = min(end+1, len(text))
		for _, doc := range docs {
			var bodyEnd, read int
			var terminated, crClose bool
			if introCR {
				bodyEnd, terminated = len(text), false
			} else {
				bodyEnd, read, terminated, crClose = work.walkHeredocBody(text, pos, doc)
			}
			if body != nil {
				body(heredocExtent{
					introLine: introLine, delimiter: doc.delimiter, stripTabs: doc.stripTabs, quoted: doc.quoted,
					bodyStart: pos, bodyEnd: bodyEnd, terminated: terminated,
				}, crClose)
			}
			pos = bodyEnd
			if terminated {
				index += read
			} else {
				index = lines
			}
		}
	}
}

// lineStarts is LineStarts' answer.
func (h heredocExtents) lineStarts() []bool { return h.starts }

// oddLine is the script line view's odd heredoc line: the 1-based start line of the first introduction whose delimiter word is not
// plain, or 0.
func (h heredocExtents) oddLine() int {
	if !h.hasOperator {
		return 0
	}
	return h.odd
}

// complete reports that every body has a closing line.
func (h heredocExtents) complete() bool { return h.isComplete }

// reliable reports that every introduction is unambiguous and on a line that starts executable text.
func (h heredocExtents) reliable() bool { return h.isReliable }

// spans returns the byte span of every body, quoted or not, closing line included.
func (h heredocExtents) spans() [][2]int {
	if len(h.extents) == 0 {
		return nil
	}
	spans := make([][2]int, len(h.extents))
	for i, e := range h.extents {
		spans[i] = [2]int{e.bodyStart, e.bodyEnd}
	}
	return spans
}

// blankQuoted returns text, the text these extents were read from, with every byte of a quoted body other than a
// line ending replaced by a space, closing line excepted, so byte positions are preserved.
func (h heredocExtents) blankQuoted(text string) string {
	var out []byte
	for _, e := range h.extents {
		if !e.quoted {
			continue
		}
		end := e.contentEnd(text, nil)
		for j := e.bodyStart; j < end; j++ {
			if text[j] != '\n' && text[j] != '\r' && text[j] != ' ' {
				if out == nil {
					out = []byte(text)
				}
				out[j] = ' '
			}
		}
	}
	if out == nil {
		return text
	}
	return string(out)
}

// stripBodies returns text, the text these extents were read from, without its heredoc bodies. When boundaries are
// not provable or any body is unterminated, text is returned unchanged so callers fail closed. An unquoted body that
// holds a substitution is kept as masked data so its commands stay inspectable, with any closing line matched by
// closedBy dropped.
func (h heredocExtents) stripBodies(text string) string {
	return h.stripBodiesWithWork(text, nil)
}

func (h heredocExtents) stripBodiesWithWork(text string, work *parserWork) string {
	if !h.hasOperator || len(h.extents) == 0 || !h.boundaryProvable || !h.isComplete {
		return text
	}
	var out strings.Builder
	out.Grow(len(text))
	pos := 0
	for _, e := range h.extents {
		out.WriteString(text[pos:e.bodyStart])
		pos = e.bodyEnd
		body := text[e.bodyStart:e.bodyEnd]
		if e.quoted || !work.contains(body, "$(") && !work.contains(body, "`") {
			continue
		}
		doc := e.heredoc()
		var data strings.Builder
		if work != nil {
			work.rescans.submit(len(body))
		}
		for line := range strings.Lines(body) {
			if work != nil {
				work.rescans.visits += int64(len(line))
			}
			if !doc.closedBy(strings.TrimSuffix(line, "\n")) {
				data.WriteString(line)
			}
		}
		out.WriteString(work.maskHeredocData(data.String()))
	}
	out.WriteString(text[pos:])
	return out.String()
}

// contentEnd is where the closing line starts, or bodyEnd for a body with no closing line.
func (e heredocExtent) contentEnd(text string, work *parserWork) int {
	if !e.terminated {
		return e.bodyEnd
	}
	last := e.bodyEnd
	if last > e.bodyStart && text[last-1] == '\n' {
		last--
	}
	return e.bodyStart + work.lastIndexByte(text[e.bodyStart:last], '\n') + 1
}

// heredocFrame tracks the quotes and grouping parentheses local to a command
// substitution or arithmetic expression. An outer double quote is suspended
// while a nested command reads its own arguments and heredoc operators.
type heredocFrame struct {
	arith bool
	quote byte
	depth int
}

type heredocLexer struct {
	stack      []heredocFrame
	arithmetic int
	checked    int
}

// subshell reports the spaced close of $((cmd) ), where the first ( opens
// a command substitution and the second a subshell. A heredoc in cmd may
// start before either closes. Limit lookahead to disjoint spans, stopping at
// nested substitutions whose own commands need the ordinary lexer.
func (l *heredocLexer) subshell(text string, open int, work *parserWork) bool {
	if work != nil {
		work.rescans.submit(len(text) - open)
	}
	if open < l.checked {
		return false
	}
	depth := 0
	var quote byte
	for i := open; i < len(text); i++ {
		if work != nil {
			work.rescans.visits++
		}
		c := text[i]
		if quote == '\'' {
			if c == quote {
				quote = 0
			}
			continue
		}
		if c == '\\' {
			i++
			continue
		}
		if c == '`' || c == '$' && strings.HasPrefix(text[i:], "$(") {
			l.checked = i
			return false
		}
		if quote == '"' {
			if c == quote {
				quote = 0
			}
			continue
		}
		switch c {
		case '\'', '"':
			quote = c
		case '(':
			depth++
		case ')':
			depth--
			if depth == 0 {
				l.checked = i + 1
				return text[i-1] != ')'
			}
		}
	}
	l.checked = len(text)
	return false
}

// inspect reads a physical line once. The stack survives a newline inside
// arithmetic, including when a nested command reads its heredoc first.
func (l *heredocLexer) inspect(line string, dst []heredoc, textHasCR bool, text string, lineStart int, work *parserWork) (docs []heredoc, reliable, odd, cr, uncertain bool) {
	if work != nil {
		work.rescans.submit(len(line))
	}
	lastCR := -1
	if textHasCR {
		lastCR = work.lastIndexByte(line, '\r')
	}
	docs = dst
	reliable = true
	wordStart := true
	firstDocFrame := -1
	continued := l.arithmetic > 0
	shift := false
	if len(l.stack) == 0 {
		l.stack = append(l.stack, heredocFrame{})
	}
	for i := 0; i < len(line); i++ {
		if work != nil {
			work.rescans.visits++
		}
		top := &l.stack[len(l.stack)-1]
		c := line[i]
		var next byte
		if i+1 < len(line) {
			next = line[i+1]
		}
		if top.quote == '\'' {
			if c == '\'' {
				top.quote = 0
			}
			continue
		}
		if c == '\\' {
			wordStart = false
			i++
			continue
		}
		if c == '"' {
			if top.quote == '"' {
				top.quote = 0
			} else {
				top.quote = '"'
			}
			wordStart = false
			continue
		}
		if c == '$' && next == '(' {
			arith := strings.HasPrefix(line[i:], "$((") && !l.subshell(text, lineStart+i+1, work)
			l.stack = append(l.stack, heredocFrame{arith: arith})
			if arith {
				l.arithmetic++
				i++
			}
			i++
			wordStart = true
			continue
		}
		if c == '`' && l.arithmetic > 0 {
			uncertain = true
		}
		if top.quote == '"' {
			continue
		}
		if c == '\'' {
			top.quote = '\''
			wordStart = false
			continue
		}
		if c == '$' && next == '\'' {
			end, closed := ansiCEndClosed(line, i)
			if !closed {
				uncertain = true
			}
			i = end - 1
			wordStart = false
			continue
		}
		if !top.arith && wordStart && c == 'f' && strings.HasPrefix(line[i:], "for") && work.atCommandPosition(line, i) {
			k := i + 3
			for k < len(line) && (line[k] == ' ' || line[k] == '\t') {
				if work != nil {
					work.rescans.visits++
				}
				k++
			}
			if strings.HasPrefix(line[k:], "((") {
				l.stack = append(l.stack, heredocFrame{arith: true})
				l.arithmetic++
				i = k + 1
				continue
			}
		}
		if c == '(' && !top.arith && next == '(' && work.atCommandPosition(line, i) {
			l.stack = append(l.stack, heredocFrame{arith: true})
			l.arithmetic++
			i++
			continue
		}
		if c == '(' {
			top.depth++
			wordStart = true
			continue
		}
		if c == ')' {
			wordStart = true
			if top.depth > 0 {
				top.depth--
			} else if len(l.stack) > 1 {
				if top.arith {
					if next == ')' {
						i++
					} else {
						uncertain = true
					}
					l.arithmetic--
				}
				l.stack = l.stack[:len(l.stack)-1]
				wordStart = false
			}
			continue
		}
		if top.arith {
			if c == '<' && next == '<' {
				shift = true
			}
			continue
		}
		if c == '#' && wordStart {
			break
		}
		wordStart = c == '\r' || byteClass[c]&bcHeredocWS != 0
		if c != '<' || next != '<' {
			continue
		}
		if strings.HasPrefix(line[i:], "<<<") {
			reliable = false
			wordStart = false
			i += 2
			continue
		}
		doc, end, docReliable, docOdd, docCR := work.readHeredocWord(line, i, lastCR >= i)
		reliable = reliable && docReliable
		odd = odd || docOdd
		cr = cr || docCR
		wordStart = false
		if end == 0 {
			continue
		}
		if firstDocFrame < 0 {
			firstDocFrame = len(l.stack)
		}
		docs = append(docs, doc)
		i = end - 1
	}
	top := l.stack[len(l.stack)-1]
	if len(docs) > 0 && (top.quote != 0 || top.arith || len(l.stack) > firstDocFrame) {
		// An intro cannot end in a quote or in a command opened after
		// its operator. The apparent body may still be executable text.
		uncertain = true
		l.arithmetic = 0
	}
	if shift && (continued || l.arithmetic > 0) {
		uncertain = true
	}
	if l.arithmetic == 0 {
		l.stack = l.stack[:0]
	}
	return docs, reliable, odd, cr, uncertain
}

type lineState struct {
	single, double, ansi, continued, backtick bool
	subst                                     []int // paren depth per $( opened inside double quotes
}

func (s *lineState) clean() bool {
	return !s.single && !s.double && !s.ansi && !s.continued && !s.backtick && len(s.subst) == 0
}

// scan advances the state across one line. A # at word start outside any
// quote ends the scan; a trailing unescaped backslash sets continued.
func (s *lineState) scan(line string, work *parserWork) {
	if work != nil {
		work.rescans.submit(len(line))
	}
	s.continued = false
	wordStart := true
	for i := 0; i < len(line); i++ {
		if work != nil {
			work.rescans.visits++
		}
		c := line[i]
		switch {
		case s.single:
			if c == '\'' {
				s.single = false
			}
		case s.ansi:
			if c == '\\' {
				i++
			} else if c == '\'' {
				s.ansi = false
			}
		case s.double && len(s.subst) == 0:
			switch {
			case c == '\\':
				i++
			case c == '"':
				s.double = false
			case c == '$' && i+1 < len(line) && line[i+1] == '(':
				s.subst = append(s.subst, 1)
				i++
			case c == '`':
				s.backtick = !s.backtick
			}
		default:
			switch {
			case c == '\\':
				if i == len(line)-1 {
					s.continued = true
				}
				i++
			case c == '#' && wordStart && len(s.subst) == 0:
				return
			case c == '\'' && i > 0 && line[i-1] == '$':
				s.ansi = true
			case c == '\'':
				s.single = true
			case c == '"' && len(s.subst) > 0:
				j := work.indexByte(line[i+1:], '"')
				if j < 0 {
					s.double, s.subst = true, s.subst[:0] // unclosed: fail closed
					return
				}
				i += j + 1
			case c == '"':
				s.double = true
			case c == '`':
				s.backtick = !s.backtick
			case len(s.subst) > 0 && c == '(':
				s.subst[len(s.subst)-1]++
			case len(s.subst) > 0 && c == ')':
				s.subst[len(s.subst)-1]--
				if s.subst[len(s.subst)-1] == 0 {
					s.subst = s.subst[:len(s.subst)-1]
					s.double = true // back inside the enclosing double quotes
				}
			}
			wordStart = byteClass[c]&bcHeredocWS != 0
		}
	}
}
