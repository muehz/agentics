package shellwords

import (
	"slices"
	"strings"
	"testing"
	"time"
)

// heredocExtentsRow is one input of TestHeredocExtents under the unified POSIX heredoc grammar.
type heredocExtentsRow struct {
	name string
	text string

	// at is the offset of an operator readHeredocWord reads; 0 skips the operator check, since no row has an
	// operator at offset 0.
	at         int
	doc        heredoc
	end        int
	opReliable bool
	opOdd      bool
	opCR       bool

	extents          []heredocExtent
	complete         bool
	reliable         bool
	boundaryProvable bool
	odd              int
	strip, blank     string
}

func TestHeredocExtents(t *testing.T) {
	for _, row := range []heredocExtentsRow{
		{
			name: "bare delimiter", text: "cat <<EOF\nhi $x\nEOF\necho done\n",
			at: 4, doc: heredoc{delimiter: "EOF"}, end: 9, opReliable: true,
			extents:  []heredocExtent{{delimiter: "EOF", bodyStart: 10, bodyEnd: 20, terminated: true}},
			complete: true, reliable: true, boundaryProvable: true,
			strip: "cat <<EOF\necho done\n",
		},
		{
			name: "single-quoted delimiter", text: "cat <<'EOF'\n$x\nEOF\n",
			at: 4, doc: heredoc{delimiter: "EOF", quoted: true}, end: 11, opReliable: true,
			extents:  []heredocExtent{{delimiter: "EOF", quoted: true, bodyStart: 12, bodyEnd: 19, terminated: true}},
			complete: true, reliable: true, boundaryProvable: true,
			blank: "cat <<'EOF'\n  \nEOF\n",
		},
		{
			name: "double-quoted delimiter", text: "cat <<\"EOF\"\n$x\nEOF\n",
			at: 4, doc: heredoc{delimiter: "EOF", quoted: true}, end: 11, opReliable: true,
			extents:  []heredocExtent{{delimiter: "EOF", quoted: true, bodyStart: 12, bodyEnd: 19, terminated: true}},
			complete: true, reliable: true, boundaryProvable: true,
			blank: "cat <<\"EOF\"\n  \nEOF\n",
		},
		{
			name: "backslash delimiter", text: "cat <<\\EOF\n$x\nEOF\n",
			at: 4, doc: heredoc{delimiter: "EOF", quoted: true}, end: 10, opReliable: true,
			extents:  []heredocExtent{{delimiter: "EOF", quoted: true, bodyStart: 11, bodyEnd: 18, terminated: true}},
			complete: true, reliable: true, boundaryProvable: true,
			blank: "cat <<\\EOF\n  \nEOF\n",
		},
		{
			name: "tab-indented closing line", text: "cat <<-EOF\n\tx\n\tEOF\necho\n",
			at: 4, doc: heredoc{delimiter: "EOF", stripTabs: true}, end: 10, opReliable: true,
			extents:  []heredocExtent{{delimiter: "EOF", stripTabs: true, bodyStart: 11, bodyEnd: 19, terminated: true}},
			complete: true, reliable: true, boundaryProvable: true,
		},
		{
			name: "CRLF introducing and closing line", text: "cat <<EOF\r\nx\r\nEOF\r\necho\r\n",
			at: 4, doc: heredoc{delimiter: "EOF"}, end: 9, opReliable: true, opCR: true,
			extents:  []heredocExtent{{delimiter: "EOF", bodyStart: 11, bodyEnd: 25, terminated: false}},
			complete: false, reliable: false, boundaryProvable: false,
			strip: "cat <<EOF\r\nx\r\nEOF\r\necho\r\n",
		},
		{
			name: "body-only CR with LF intro and close", text: "cat <<'EOF'\nbody\r\nEOF\n",
			at: 4, doc: heredoc{delimiter: "EOF", quoted: true}, end: 11, opReliable: true,
			extents:  []heredocExtent{{delimiter: "EOF", quoted: true, bodyStart: 12, bodyEnd: 22, terminated: true}},
			complete: true, reliable: true, boundaryProvable: true,
			blank: "cat <<'EOF'\n    \r\nEOF\n",
		},
		{
			name: "unterminated body", text: "cat <<EOF\nx\n",
			at: 4, doc: heredoc{delimiter: "EOF"}, end: 9, opReliable: true,
			extents:  []heredocExtent{{delimiter: "EOF", bodyStart: 10, bodyEnd: 12}},
			complete: false, reliable: true, boundaryProvable: false,
			strip: "cat <<EOF\nx\n",
		},
		{
			name: "here-string", text: "cat <<<x\necho\n",
			at:       4,
			complete: true, reliable: false, boundaryProvable: true,
		},
		{
			name: "two heredocs on one line", text: "cat <<A <<'B'\na\nA\n$b\nB\n",
			at: 4, doc: heredoc{delimiter: "A"}, end: 7, opReliable: true,
			extents: []heredocExtent{
				{delimiter: "A", bodyStart: 14, bodyEnd: 18, terminated: true},
				{delimiter: "B", quoted: true, bodyStart: 18, bodyEnd: 23, terminated: true},
			},
			complete: true, reliable: true, boundaryProvable: true,
			blank: "cat <<A <<'B'\na\nA\n  \nB\n",
		},
		{
			name: "operator inside quotes", text: "echo '\ncat <<EOF\n'\n",
			complete: true, reliable: false, boundaryProvable: false,
		},
		{
			name: "operator after a continuation", text: "echo \\\ncat <<EOF\nEOF\n",
			complete: true, reliable: false, boundaryProvable: false,
		},
		{
			name: "operator inside $(", text: "x=$(cat <<EOF\nhi\nEOF\n)\n",
			at: 8, doc: heredoc{delimiter: "EOF"}, end: 13, opReliable: true,
			extents:  []heredocExtent{{delimiter: "EOF", bodyStart: 14, bodyEnd: 21, terminated: true}},
			complete: true, reliable: false, boundaryProvable: true,
		},
		{
			name: "operator inside $((", text: "echo $((1<<2))\ncat\n",
			complete: true, reliable: true, boundaryProvable: true,
		},
		{
			name: "E-1", text: "cat <<E-1\nx\nE-1\n",
			at: 4, doc: heredoc{delimiter: "E-1"}, end: 9, opReliable: true,
			extents:  []heredocExtent{{delimiter: "E-1", bodyStart: 10, bodyEnd: 16, terminated: true}},
			complete: true, reliable: true, boundaryProvable: true,
		},
		{
			name: "E.F", text: "cat <<E.F\nE.F\n",
			at: 4, doc: heredoc{delimiter: "E.F"}, end: 9, opReliable: true,
			extents:  []heredocExtent{{delimiter: "E.F", bodyStart: 10, bodyEnd: 14, terminated: true}},
			complete: true, reliable: true, boundaryProvable: true,
		},
		{
			name: "1", text: "cat <<1\nx\n1\n",
			at: 4, doc: heredoc{delimiter: "1"}, end: 7, opReliable: true,
			extents:  []heredocExtent{{delimiter: "1", bodyStart: 8, bodyEnd: 12, terminated: true}},
			complete: true, reliable: true, boundaryProvable: true,
		},
		{
			name: "single-quoted slash delimiter", text: "cat <<'//PATHSPECS'\nbody\n//PATHSPECS\n",
			at: 4, doc: heredoc{delimiter: "//PATHSPECS", quoted: true}, end: 19, opReliable: true,
			extents:  []heredocExtent{{delimiter: "//PATHSPECS", quoted: true, bodyStart: 20, bodyEnd: 37, terminated: true}},
			complete: true, reliable: true, boundaryProvable: true,
			strip: "cat <<'//PATHSPECS'\n",
		},
		{
			name: "bare slash delimiter is odd", text: "cat <<EOF/\nbody\nEOF/\n",
			at: 4, doc: heredoc{delimiter: "EOF/"}, end: 10, opOdd: true,
			extents:  []heredocExtent{{delimiter: "EOF/", bodyStart: 11, bodyEnd: 21, terminated: true}},
			complete: true, reliable: false, boundaryProvable: false, odd: 1,
			strip: "cat <<EOF/\nbody\nEOF/\n",
		},
		{
			name: "mixed quote and backslash", text: "cat <<'E'\\OF\nx\nEOF\n",
			at: 4, doc: heredoc{delimiter: "EOF", quoted: true}, end: 12, opOdd: true,
			extents:  []heredocExtent{{delimiter: "EOF", quoted: true, bodyStart: 13, bodyEnd: 19, terminated: true}},
			complete: true, reliable: false, boundaryProvable: false, odd: 1,
			strip: "cat <<'E'\\OF\nx\nEOF\n",
		},
		{
			name: "unclosed quote before CR", text: "cat <<'E\r\nx\r\nE\r\nfoo\r\n",
			at: 4, doc: heredoc{delimiter: "E\r", quoted: true}, end: 9, opOdd: true, opCR: true,
			extents:  []heredocExtent{{delimiter: "E\r", quoted: true, bodyStart: 10, bodyEnd: 21}},
			complete: false, reliable: false, boundaryProvable: false, odd: 1,
			strip: "cat <<'E\r\nx\r\nE\r\nfoo\r\n", blank: "cat <<'E\r\n \r\n \r\n   \r\n",
		},
		{
			name: "backslash before CR", text: "cat <<E\\\r\nx\r\nE\r\nfoo\r\n",
			at: 4, doc: heredoc{delimiter: "E\r", quoted: true}, end: 9, opOdd: true, opCR: true,
			extents:  []heredocExtent{{delimiter: "E\r", quoted: true, bodyStart: 10, bodyEnd: 21}},
			complete: false, reliable: false, boundaryProvable: false, odd: 1,
			strip: "cat <<E\\\r\nx\r\nE\r\nfoo\r\n",
		},
		{
			name: "empty delimiter", text: "cat <<''\n\nx\n",
			at: 4, opOdd: true,
			complete: true, reliable: false, boundaryProvable: false, odd: 1,
		},
		{
			name: "active body with a tab-indented closing line", text: "cat <<-E\n\t$(id)\n\tE\nnext\n",
			at: 4, doc: heredoc{delimiter: "E", stripTabs: true}, end: 8, opReliable: true,
			extents:  []heredocExtent{{delimiter: "E", stripTabs: true, bodyStart: 9, bodyEnd: 19, terminated: true}},
			complete: true, reliable: true, boundaryProvable: true,
			strip: "cat <<-E\n  (id)\nnext\n",
		},
		{
			name: "active body with a tab-led delimiter", text: "cat <<-\\\tE\n\tE\n$(id)\n",
			at: 4, doc: heredoc{delimiter: "\tE", stripTabs: true, quoted: true}, end: 10, opOdd: true,
			extents:  []heredocExtent{{delimiter: "\tE", stripTabs: true, quoted: true, bodyStart: 11, bodyEnd: 20}},
			complete: false, reliable: false, boundaryProvable: false, odd: 1,
			strip: "cat <<-\\\tE\n\tE\n$(id)\n",
		},
	} {
		t.Run(row.name, func(t *testing.T) {
			if row.at > 0 {
				line := row.text
				if n := strings.IndexByte(line[row.at:], '\n'); n >= 0 {
					line = line[:row.at+n]
				}
				doc, end, reliable, odd, cr := readHeredocWord(line, row.at, strings.IndexByte(line[row.at:], '\r') >= 0)
				if doc != row.doc || end != row.end || reliable != row.opReliable || odd != row.opOdd || cr != row.opCR {
					t.Errorf("readHeredocWord(%q, %d) = (%+v, %d, reliable=%v, odd=%v, cr=%v); want (%+v, %d, reliable=%v, odd=%v, cr=%v)",
						row.text, row.at, doc, end, reliable, odd, cr, row.doc, row.end, row.opReliable, row.opOdd, row.opCR)
				}
			}
			h := readHeredocExtents(row.text)
			if !slices.Equal(h.extents, row.extents) {
				t.Errorf("extents = %+v; want %+v", h.extents, row.extents)
			}
			if h.complete() != row.complete || h.reliable() != row.reliable || h.boundaryProvable != row.boundaryProvable || h.oddLine() != row.odd {
				t.Errorf("complete, reliable, boundaryProvable, oddLine = %v, %v, %v, %d; want %v, %v, %v, %d",
					h.complete(), h.reliable(), h.boundaryProvable, h.oddLine(), row.complete, row.reliable, row.boundaryProvable, row.odd)
			}
			if row.strip != "" && h.stripBodies(row.text) != row.strip {
				t.Errorf("stripBodies = %q; want %q", h.stripBodies(row.text), row.strip)
			}
			if row.blank != "" && h.blankQuoted(row.text) != row.blank {
				t.Errorf("blankQuoted = %q; want %q", h.blankQuoted(row.text), row.blank)
			}
		})
	}
}

func TestHeredocExtentsAreLinear(t *testing.T) {
	const operators = 10000
	line := "cat" + strings.Repeat(" <<A", operators)
	line += strings.Repeat(" ", 100000-len(line))
	many := line + "\n" + strings.Repeat("A\n", operators)
	noNewline := "cat" + strings.Repeat(" <<A", 100000/4)
	within := func(name string, run func()) {
		t.Helper()
		start := time.Now()
		run()
		if elapsed := time.Since(start); elapsed > time.Second {
			t.Errorf("%s took %v; want at most 1s", name, elapsed)
		}
	}
	within("readHeredocExtents over many operators", func() {
		h := readHeredocExtents(many)
		if len(h.extents) != operators || !h.complete() || !h.boundaryProvable {
			t.Errorf("extents = %d, complete = %v, boundaryProvable = %v; want %d, true, true", len(h.extents), h.complete(), h.boundaryProvable, operators)
		}
	})
	within("readHeredocExtents over one line", func() {
		h := readHeredocExtents(noNewline)
		if len(h.extents) != 100000/4 || h.complete() || h.boundaryProvable {
			t.Errorf("extents = %d, complete = %v, boundaryProvable = %v; want %d, false, false", len(h.extents), h.complete(), h.boundaryProvable, 100000/4)
		}
	})
	within("nested arithmetic shifts", func() {
		command := strings.Repeat("$((", operators) + "1" + strings.Repeat(")) << 2 ", operators-1) + "))\necho after\n2"
		h := readHeredocExtents(command)
		if !h.boundaryProvable || !h.reliable() || len(h.extents) != 0 {
			t.Errorf("nested shifts: boundaryProvable=%v reliable=%v extents=%d", h.boundaryProvable, h.reliable(), len(h.extents))
		}
	})
}

func TestHeredocIntroQuoteBoundary(t *testing.T) {
	for _, intro := range []string{
		`cat <<'EOF' "unfinished`,
		`cat <<'EOF' '`,
		`cat <<'EOF' $'unfinished`,
		`echo "$(cat <<'EOF' "unfinished`,
		`cat <<'EOF' "$(echo`,
		"cat <<'EOF' `unfinished",
		`echo "$(cat <<'EOF'`,
	} {
		cmd := intro + "\nbody\nEOF\n"
		if scan := ScanHeredocs(cmd); scan.Reliable || scan.BoundaryProvable {
			t.Errorf("%q: unbalanced intro accepted: %+v", intro, scan)
		}
		if view := QuotedHeredocView(cmd); view.Reliable || view.Text != cmd {
			t.Errorf("%q: uncertain body blanked: %+v", intro, view)
		}
		if got := stripHeredocBodies(cmd); got != cmd {
			t.Errorf("%q: uncertain body stripped: %q", intro, got)
		}
		if lines := newScriptLines(cmd); lines.scan != cmd || lines.stripped != cmd {
			t.Errorf("%q: body missing from script scan %q or stripped text %q", intro, lines.scan, lines.stripped)
		}
	}
	for _, intro := range []string{`cat <<'EOF' "finished"`, `cat <<'EOF' 'done'`, `cat <<'EOF' # "comment`} {
		cmd := intro + "\nbody\nEOF\n"
		if scan := ScanHeredocs(cmd); !scan.Reliable || !scan.BoundaryProvable || stripHeredocBodies(cmd) != intro+"\n" {
			t.Errorf("%q: clean introduction rejected: %+v", intro, scan)
		}
	}
}

func TestHeredocArithmeticControls(t *testing.T) {
	rmCmd := "rm -" + "rf /"

	t.Run("double parens inside multiline quoted data", func(t *testing.T) {
		command := "cat <<'E'\nbody\nE\nawk '\nif (((x) || y) && z) print x\n'\ncat <<'F'\nbody\nF\n"
		if got := stripHeredocBodies(command); got != "cat <<'E'\nawk '\nif (((x) || y) && z) print x\n'\ncat <<'F'\n" {
			t.Errorf("multiline quote changed heredoc boundaries: %q", got)
		}
	})

	t.Run("nested command substitution inside arithmetic keeps heredoc", func(t *testing.T) {
		cmd := "echo $(( $(cat <<EOF\n1\nEOF\n) + 1 ))"
		scan := ScanHeredocs(cmd)
		if len(scan.Extents) != 1 || scan.Extents[0].Delimiter != "EOF" || !scan.Extents[0].Terminated {
			t.Fatalf("Extents = %+v, want 1 terminated EOF heredoc", scan.Extents)
		}
		if !scan.Complete || scan.Reliable || !scan.BoundaryProvable {
			t.Fatalf("flags = (Complete=%v, Reliable=%v, BoundaryProvable=%v), want (true, false, true)",
				scan.Complete, scan.Reliable, scan.BoundaryProvable)
		}
	})

	t.Run("outer arithmetic resumes after nested heredoc", func(t *testing.T) {
		cmd := "echo $(( $(cat <<'EOF'\n1\nEOF\n) << 2 ))\necho after\n2\n"
		scan := ScanHeredocs(cmd)
		if len(scan.Extents) != 1 || scan.Extents[0].Delimiter != "EOF" || !scan.Extents[0].Terminated {
			t.Fatalf("Extents = %+v, want only the nested EOF heredoc", scan.Extents)
		}
		if scan.Reliable || scan.BoundaryProvable || stripHeredocBodies(cmd) != cmd {
			t.Fatalf("ambiguous multiline shift stripped text: %+v", scan)
		}
	})

	t.Run("multiline double-paren wrapping heredoc does not hide command", func(t *testing.T) {
		cmd := "(( (cat <<EOF\n" + rmCmd + "\nEOF\n) ))"
		if got := stripHeredocBodies(cmd); got != cmd {
			t.Errorf("stripHeredocBodies changed command to %q", got)
		}
		foundRM := false
		for _, inv := range Parse(cmd, POSIX).Invocations {
			if len(inv.Words) > 0 && inv.Words[0].Text == "rm" {
				foundRM = true
			}
		}
		if !foundRM {
			t.Errorf("Parse(%q) hid rm invocation: %+v", cmd, Parse(cmd, POSIX).Invocations)
		}
	})

	t.Run("command substitution heredoc contract preserved", func(t *testing.T) {
		cmd := "echo $(cat <<EOF\n" + rmCmd + "\nEOF\n)"
		scan := ScanHeredocs(cmd)
		if len(scan.Extents) != 1 || scan.Extents[0].Delimiter != "EOF" || !scan.Extents[0].Terminated {
			t.Fatalf("Extents = %+v, want 1 terminated EOF heredoc", scan.Extents)
		}
		if !scan.Complete || scan.Reliable || !scan.BoundaryProvable {
			t.Fatalf("flags = (Complete=%v, Reliable=%v, BoundaryProvable=%v), want (true, false, true)",
				scan.Complete, scan.Reliable, scan.BoundaryProvable)
		}
	})

	t.Run("heredoc after standalone arithmetic on same line", func(t *testing.T) {
		cmd := "((a<<b)); cat <<'EOF'\nhi\nEOF\n"
		scan := ScanHeredocs(cmd)
		if len(scan.Extents) != 1 || scan.Extents[0].Delimiter != "EOF" || !scan.Extents[0].Quoted || !scan.Extents[0].Terminated {
			t.Fatalf("Extents = %+v, want 1 terminated quoted EOF heredoc", scan.Extents)
		}
		if !scan.Complete || scan.Reliable || !scan.BoundaryProvable {
			t.Fatalf("flags = (Complete=%v, Reliable=%v, BoundaryProvable=%v), want (true, false, true)",
				scan.Complete, scan.Reliable, scan.BoundaryProvable)
		}
	})
}

func TestHeredocWithMultilineArithmeticDoesNotPanic(t *testing.T) {
	for _, tc := range []struct {
		name            string
		command         string
		wantExtents     int
		wantTrueStart   int
		wantTrailingExe string
	}{
		{
			name:        "heredoc semicolon multiline add",
			command:     "cat <<A; ((1+\n2))\nA\n",
			wantExtents: 1,
		},
		{
			name:            "heredoc and multiline shift",
			command:         "cat <<'A' && (( 1 <<\n2 ))\nx\nA\necho hi\n",
			wantExtents:     1,
			wantTrueStart:   4,
			wantTrailingExe: "echo",
		},
		{
			name:        "heredoc semicolon multiline for",
			command:     "cat <<'A'; for ((i=1;\ni<2;i++)); do :; done\nx\nA\n",
			wantExtents: 1,
		},
		{
			name:            "heredoc and multiline dollar arith",
			command:         "cat <<'A' && echo $((1+\n2))\nx\nA\n:",
			wantExtents:     1,
			wantTrueStart:   4,
			wantTrailingExe: ":",
		},
		{
			name:          "heredoc and unclosed double paren before second heredoc",
			command:       "cat <<'A' && (( 1 +\nx\nA\ncat <<'B'\ny\nB\n",
			wantExtents:   2,
			wantTrueStart: 3,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			scan := ScanHeredocs(tc.command)
			if scan.Reliable || scan.BoundaryProvable {
				t.Errorf("ScanHeredocs flags = (Reliable=%v, BoundaryProvable=%v), want (false, false)",
					scan.Reliable, scan.BoundaryProvable)
			}
			if len(scan.Extents) != tc.wantExtents {
				t.Errorf("ScanHeredocs extents = %+v, want %d extents", scan.Extents, tc.wantExtents)
			}
			if view := QuotedHeredocView(tc.command); view.Reliable || view.Text != tc.command {
				t.Errorf("QuotedHeredocView = %+v, want Reliable=false unchanged text", view)
			}
			starts := LineStarts(tc.command)
			if len(starts) != strings.Count(tc.command, "\n")+1 {
				t.Errorf("LineStarts len = %d, want %d", len(starts), strings.Count(tc.command, "\n")+1)
			}
			if tc.wantTrueStart > 0 && (len(starts) <= tc.wantTrueStart || !starts[tc.wantTrueStart]) {
				t.Errorf("LineStarts(%q) = %v, want line %d true", tc.command, starts, tc.wantTrueStart)
			}
			if got := stripHeredocBodies(tc.command); got != tc.command {
				t.Errorf("stripHeredocBodies changed command to %q", got)
			}
			invocations := Parse(tc.command, POSIX).Invocations
			if tc.wantTrailingExe != "" {
				found := false
				for _, inv := range invocations {
					if len(inv.Words) > 0 && inv.Words[0].Text == tc.wantTrailingExe {
						found = true
					}
				}
				if !found {
					t.Errorf("Parse(%q) hid trailing %s: %+v", tc.command, tc.wantTrailingExe, invocations)
				}
			}
			_ = newScriptLines(tc.command)
		})
	}
}

func TestHeredocDelimiterAndEdgeBoundaries(t *testing.T) {
	for _, good := range []string{"az", "AZ", "09", "a_.-", "'a/b'"} {
		if !isPlainDelimiter(good) {
			t.Fatalf("isPlainDelimiter(%q) = false, want true", good)
		}
	}
	for _, bad := range []string{"", "@", "[", "`", "{", ":", "a/b"} {
		if isPlainDelimiter(bad) {
			t.Fatalf("isPlainDelimiter(%q) = true, want false", bad)
		}
	}

	// Double-quoted delimiter containing escaped quote.
	cmdEsc := "cat <<\"E\\\"F\"\nhi\nE\"F\n"
	if scan := ScanHeredocs(cmdEsc); len(scan.Extents) != 1 || !scan.Extents[0].Terminated || scan.Extents[0].Delimiter != `E"F` {
		t.Fatalf("escaped quote delimiter scan = %+v", scan)
	}

	// Trailing backslash on heredoc intro line and backtick-wrapped heredoc stay unreliable.
	for _, cmd := range []string{
		"cat <<'EOF' \\\nhi\nEOF\n",
		"`cat <<'EOF'\nhi\nEOF\n`",
	} {
		if scan := ScanHeredocs(cmd); scan.Reliable {
			t.Fatalf("ScanHeredocs(%q) unexpectedly Reliable: %+v", cmd, scan)
		}
	}

	// Empty heredoc body and ANSI-C quote before heredoc stay complete and terminated.
	for _, cmd := range []string{
		"cat <<'EOF'\nEOF\n",
		"echo $'a\\'b'; cat <<'EOF'\nhi\nEOF\n",
	} {
		scan := ScanHeredocs(cmd)
		if len(scan.Extents) != 1 || !scan.Extents[0].Terminated || !scan.Complete {
			t.Fatalf("ScanHeredocs(%q) = %+v", cmd, scan)
		}
	}

	// Subshell lookahead spanning quotes and command substitution.
	subCmd := "(echo 'x'; echo $(date); echo `date`); cat <<'EOF'\nhi\nEOF\n"
	if scan := ScanHeredocs(subCmd); len(scan.Extents) != 1 || !scan.Extents[0].Terminated {
		t.Fatalf("subshell before heredoc scan = %+v", scan)
	}
}
