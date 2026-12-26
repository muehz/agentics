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
	if n := strings.IndexByte(line[i:], '\n'); n >= 0 {
		line = line[:i+n]
	}
	return readHeredocWord(line, i, strings.IndexByte(line[i:], '\r') >= 0)
}

func readHeredocWord(line string, i int, cr bool) (doc heredoc, end int, reliable, odd, crOut bool) {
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
func walkHeredocBody(text string, from int, doc heredoc) (end, lines int, terminated, crClose bool) {
	for from < len(text) {
		line, after := text[from:], len(text)
		if n := strings.IndexByte(line, '\n'); n >= 0 {
			line, after = line[:n], from+n+1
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
	return readHeredocExtentsMode(text, true)
}

// readHeredocExtentsMode reads text in a single pass with the unified POSIX
// heredoc grammar. When needStarts is false, the per-line start mask is skipped.
func readHeredocExtentsMode(text string, needStarts bool) heredocExtents {
	h := heredocExtents{
		isComplete:       true,
		isReliable:       true,
		boundaryProvable: true,
		hasOperator:      strings.Contains(text, "<<"),
	}
	if !h.hasOperator {
		if !needStarts {
			return h
		}
		h.starts = make([]bool, strings.Count(text, "\n")+1)
		var st lineState
		walkIntroLines(text, func(index, _ int, raw string) ([]heredoc, bool) {
			h.starts[index] = st.clean()
			st.scan(strings.TrimSuffix(raw, "\r"))
			return nil, false
		}, nil)
		return h
	}
	textHasCR := strings.IndexByte(text, '\r') >= 0
	if needStarts {
		h.starts = make([]bool, strings.Count(text, "\n")+1)
	}
	var st lineState
	var docsBuf [4]heredoc
	arithClose := -1
	walkIntroLines(text, func(index, lineStart int, raw string) ([]heredoc, bool) {
		clean := st.clean()
		if needStarts {
			h.starts[index] = clean
		}
		scanRaw := raw
		scanOffset := 0
		if arithClose >= 0 {
			if arithClose < lineStart {
				arithClose = -1
			} else {
				if needStarts {
					h.starts[index] = false
				}
				if lineStart+len(raw) <= arithClose {
					return nil, false
				}
				scanOffset = arithClose - lineStart + 1
				scanRaw = raw[scanOffset:]
				arithClose = -1
			}
		}
		var docs []heredoc
		var introCR bool
		stRaw := scanRaw
		if strings.Contains(scanRaw, "<<") || strings.Contains(scanRaw, "((") {
			var reliable, odd bool
			var nextArithClose, arithCut int
			var arithAmbiguous bool
			docs, reliable, odd, introCR, nextArithClose, arithCut, arithAmbiguous = inspectHeredocsOnLineInto(scanRaw, docsBuf[:0], textHasCR, text, lineStart+scanOffset)
			if !reliable {
				h.isReliable = false
			}
			if arithAmbiguous {
				h.isReliable = false
				h.boundaryProvable = false
			}
			if nextArithClose >= 0 && clean {
				// Never propagate arithClose across a heredoc body opened on
				// the same line: walkIntroLines will advance past the body and
				// could jump past nextArithClose, leaving a stale offset.
				if len(docs) > 0 {
					h.isReliable = false
					h.boundaryProvable = false
				} else {
					arithClose = nextArithClose
					if arithCut >= 0 {
						stRaw = scanRaw[:arithCut]
					}
				}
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
				if len(docs) > 0 && strings.ContainsAny(scanRaw, "`()") {
					h.isReliable = false
				}
				if len(docs) > 0 && strings.HasSuffix(scanRaw, "\\") {
					h.isReliable = false
					h.boundaryProvable = false
				}
			}
		}
		st.scan(strings.TrimSuffix(stRaw, "\r"))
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
	return h
}

// walkIntroLines calls visit for every line outside a heredoc body with its 0-based index, byte start offset, and
// bytes without the newline, and steps over the bodies of the heredocs visit returns. When introCR is true, every body
// introduced on that line is marked unterminated through the end of text. The lines are those of strings.Split on \n,
// so a text ending in a newline has an empty last line; a body with no closing line takes every remaining line.
func walkIntroLines(text string, visit func(index, lineStart int, raw string) ([]heredoc, bool), body func(heredocExtent, bool)) {
	lines := strings.Count(text, "\n") + 1
	pos := 0
	for index := 0; index < lines; {
		end := len(text)
		if n := strings.IndexByte(text[pos:], '\n'); n >= 0 {
			end = pos + n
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
				bodyEnd, read, terminated, crClose = walkHeredocBody(text, pos, doc)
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
		end := e.contentEnd(text)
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
		if e.quoted || !strings.Contains(body, "$(") && !strings.Contains(body, "`") {
			continue
		}
		doc := e.heredoc()
		var data strings.Builder
		for line := range strings.Lines(body) {
			if !doc.closedBy(strings.TrimSuffix(line, "\n")) {
				data.WriteString(line)
			}
		}
		out.WriteString(maskHeredocData(data.String()))
	}
	out.WriteString(text[pos:])
	return out.String()
}

// contentEnd is where the closing line starts, or bodyEnd for a body with no closing line.
func (e heredocExtent) contentEnd(text string) int {
	if !e.terminated {
		return e.bodyEnd
	}
	last := e.bodyEnd
	if last > e.bodyStart && text[last-1] == '\n' {
		last--
	}
	return e.bodyStart + strings.LastIndexByte(text[e.bodyStart:last], '\n') + 1
}

// arithSpanEnd returns the index of the closing ')' of the (( starting at
// s[open:] when it closes with adjacent '))' outside quotes and escapes, with
// no nested $( or backtick inside. hitEOF is true when s ends before the outer
// parens close. Anything else — a close like `) )` with a space, or a nested
// command substitution — returns (0, false, false) so callers keep inspecting
// it instead of skipping a possible subshell or command substitution.
func arithSpanEnd(s string, open int) (end int, ok, hitEOF bool) {
	depth := 0
	var quote byte
	for j := open; j < len(s); j++ {
		c := s[j]
		if quote == '\'' {
			if c == '\'' {
				quote = 0
			}
			continue
		}
		if c == '\\' {
			j++
			continue
		}
		if quote == '"' {
			if c == '"' {
				quote = 0
			} else if c == '`' || c == '$' && j+1 < len(s) && s[j+1] == '(' {
				return 0, false, false
			}
			continue
		}
		switch c {
		case '\'', '"':
			quote = c
		case '`':
			return 0, false, false
		case '$':
			if j+1 < len(s) && s[j+1] == '(' {
				return 0, false, false
			}
		case '(':
			depth++
		case ')':
			depth--
			if depth == 0 {
				if j > open && s[j-1] == ')' {
					return j, true, false
				}
				return 0, false, false
			}
		}
	}
	return 0, false, true
}

func inspectHeredocsOnLineInto(line string, dst []heredoc, textHasCR bool, text string, lineStart int) (docs []heredoc, reliable, odd, cr bool, arithClose, arithCut int, arithAmbiguous bool) {
	arithClose, arithCut = -1, -1
	if !strings.Contains(line, "<<") && !strings.Contains(line, "((") {
		return nil, true, false, false, -1, -1, false
	}
	lastCR := -1
	if textHasCR {
		lastCR = strings.LastIndexByte(line, '\r')
	}
	docs = dst
	reliable = true
	inSingle, inDouble := false, false
	// quotedSubst holds one paren depth per $( opened inside double quotes.
	// Inside such a frame the shell is unquoted again, so a heredoc intro
	// there is recognized exactly as in an unquoted $( … ).
	var quotedSubst []int
	wordStart := true
	tryArith := func(open int) (end int, skip, stopLine bool) {
		if j, ok, hitEOF := arithSpanEnd(line, open); ok {
			return j, true, false
		} else if !hitEOF || lineStart+len(line) >= len(text) {
			if hitEOF {
				arithAmbiguous = true
				reliable = false
				arithClose = len(text)
				arithCut = open
				return 0, false, true
			}
			return 0, false, false
		}
		absOpen := lineStart + open
		if absEnd, ok, hitEOF := arithSpanEnd(text, absOpen); ok {
			if strings.Contains(text[absOpen:absEnd], "<<") {
				arithAmbiguous = true
				reliable = false
			}
			arithClose = absEnd
			arithCut = open
			return 0, false, true
		} else if hitEOF {
			arithAmbiguous = true
			reliable = false
			arithClose = len(text)
			arithCut = open
			return 0, false, true
		}
		return 0, false, false
	}
	for i := 0; i+1 < len(line); i++ {
		c := line[i]
		if inSingle {
			if c == '\'' {
				inSingle = false
			}
			continue
		}
		if !inDouble && c == '$' && line[i+1] == '\'' {
			i = ansiCEnd(line, i) - 1
			wordStart = false
			continue
		}
		if c == '\\' {
			wordStart = false
			i++
			continue
		}
		// Arithmetic spans ($((...)), standalone ((...)), and C-style
		// for ((...))) use << as a bit-shift, never a heredoc. Skip any span
		// that closes with adjacent `))` outside quotes and escapes with no
		// nested $( or backtick. A span closing like `) )` or containing $( or
		// backtick falls through so nested command substitutions and subshells
		// (e.g. $((cmd) )) keep their heredocs visible; multiline or unclosed
		// spans mark arithClose and fail closed when they contain <<.
		if c == '$' && line[i+1] == '(' && i+2 < len(line) && line[i+2] == '(' {
			if j, skip, stopLine := tryArith(i + 1); skip {
				i = j
				wordStart = false
				continue
			} else if stopLine {
				break
			}
		}
		if !inDouble && wordStart && c == 'f' && strings.HasPrefix(line[i:], "for") && atCommandPosition(line, i) {
			k := i + 3
			for k < len(line) && (line[k] == ' ' || line[k] == '\t') {
				k++
			}
			if k+1 < len(line) && line[k] == '(' && line[k+1] == '(' {
				if j, skip, stopLine := tryArith(k); skip {
					i = j
					wordStart = true
					continue
				} else if stopLine {
					break
				}
			}
		}
		if !inDouble && c == '(' && line[i+1] == '(' && atCommandPosition(line, i) {
			if j, skip, stopLine := tryArith(i); skip {
				i = j
				wordStart = true
				continue
			} else if stopLine {
				break
			}
		}
		if inDouble && c == '$' && line[i+1] == '(' {
			quotedSubst = append(quotedSubst, 1)
			inDouble = false
			wordStart = true
			i++
			continue
		}
		if !inDouble && len(quotedSubst) > 0 && (c == '(' || c == ')') {
			top := len(quotedSubst) - 1
			if c == '(' {
				quotedSubst[top]++
			} else {
				quotedSubst[top]--
			}
			if quotedSubst[top] == 0 {
				quotedSubst = quotedSubst[:top]
				inDouble = true
				wordStart = false
				continue
			}
			wordStart = true
			continue
		}
		if c == '"' {
			inDouble = !inDouble
			wordStart = false
			continue
		}
		if !inDouble && c == '\'' {
			inSingle = true
			wordStart = false
			continue
		}
		// A shell comment cannot introduce a heredoc on a later executable line.
		if !inDouble && c == '#' && wordStart {
			break
		}
		if !inDouble {
			wordStart = c == '\r' || byteClass[c]&bcHeredocWS != 0
		}
		// A here-string (<<<) feeds one word to a command and opens no body. Consume all three characters: leaving the
		// second and third to the loop reads them as a << introducer whose delimiter is the word after the here-string,
		// and every following line is then swallowed as heredoc data. The span stays unreliable so callers that need
		// proof of the line's shape keep treating it conservatively.
		if !inDouble && c == '<' && line[i+1] == '<' && i+2 < len(line) && line[i+2] == '<' {
			reliable = false
			wordStart = false
			i += 2
			continue
		}
		if inDouble || c != '<' || line[i+1] != '<' {
			continue
		}
		doc, end, docReliable, docOdd, docCR := readHeredocWord(line, i, lastCR >= i)
		if !docReliable {
			reliable = false
		}
		if docOdd {
			odd, reliable = true, false
		}
		if docCR {
			cr = true
		}
		if end == 0 {
			wordStart = false
			continue
		}
		docs = append(docs, doc)
		i = end - 1
		wordStart = false
	}
	return docs, reliable, odd, cr, arithClose, arithCut, arithAmbiguous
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
func (s *lineState) scan(line string) {
	s.continued = false
	wordStart := true
	for i := 0; i < len(line); i++ {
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
				j := strings.IndexByte(line[i+1:], '"')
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
