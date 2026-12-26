package shellwords

import (
	"slices"
	"strings"
	"testing"
)

func TestQuotedHeredocView(t *testing.T) {
	for _, tc := range []struct {
		name, command               string
		complete, reliable, removed bool
	}{
		{"complete", "cat <<'EOF'\nbody\nEOF\necho later\n", true, true, true},
		{"crlf", "cat <<'EOF'\r\nbody\r\nEOF\r\necho later\r\n", false, false, false},
		{"tabs", "cat <<-'EOF'\n\tbody\n\tEOF\n", true, true, true},
		{"multiple", "cat <<'A' <<'B'\nbody\nA\nbody\nB\necho later", true, true, true},
		{"sequential", "cat <<'A'\nbody\nA\ncat <<'B'\nbody\nB\n", true, true, true},
		{"unterminated", "cat <<'EOF'\nbody\n", false, true, false},
		{"unquoted", "cat <<EOF\nbody $(echo later)\nEOF\n", true, true, false},
		{"quoted fake", "echo \"cat <<'EOF'\"\necho body", true, true, false},
		{"comment fake", "echo x # cat <<'EOF'\necho body", true, true, false},
		{"substitution", "echo \"$(cat <<'EOF'\nbody\nEOF\n)\"", true, false, false},
		{"process substitution", "cat <(cat <<'EOF'\nbody\nEOF\n)", true, false, false},
		{"unsupported intro", "cat <<\nbody", true, false, false},
		// A here-string opens no heredoc: the line is complete, but stays unreliable so callers remain conservative.
		{"here string", "cat <<< body", true, false, false},
		{"here string then heredoc", "cat <<< x\ncat <<'EOF'\nbody\nEOF\necho later\n", true, false, false}, // an unreliable line removes nothing
	} {
		t.Run(tc.name, func(t *testing.T) {
			view := QuotedHeredocView(tc.command)
			if view.Complete != tc.complete || view.Reliable != tc.reliable {
				t.Fatalf("view = %+v", view)
			}
			if tc.removed == strings.Contains(view.Text, "body") {
				t.Fatalf("unexpected body view %q", view.Text)
			}
			if len(view.Text) != len(tc.command) {
				t.Fatal("source offsets changed")
			}
			if strings.Contains(tc.command, "echo later") && !strings.Contains(view.Text, "echo later") {
				t.Fatal("later executable evidence erased")
			}
			if (!tc.complete || !tc.reliable) && view.Text != tc.command {
				t.Fatal("uncertain view changed input")
			}
		})
	}
}

func TestDataRedirections(t *testing.T) {
	redirects, complete := (Invocation{Raw: `cat > "$TMPDIR/draft.md" <<'EOF' 3>&1`, Dialect: POSIX}).OwnRedirects()
	if !complete || len(redirects) != 3 {
		t.Fatalf("redirects=%+v complete=%v", redirects, complete)
	}
	if redirects[0].Operator != ">" || redirects[0].Target.Text != "$TMPDIR/draft.md" || redirects[0].Target.Literal {
		t.Fatalf("output=%+v", redirects[0])
	}
	if redirects[1].Operator != "<<" || !redirects[1].Target.Quoted {
		t.Fatalf("heredoc=%+v", redirects[1])
	}
	if redirects[2].Operator != ">&" || redirects[2].FD != 3 {
		t.Fatalf("descriptor=%+v", redirects[2])
	}
	if _, complete := (Invocation{Raw: "cat >", Dialect: POSIX}).OwnRedirects(); complete {
		t.Fatal("missing target is complete")
	}
	parsed := Parse("Set-Content x -Value y > out.txt", PowerShell)
	if len(parsed.Invocations) != 1 {
		t.Fatalf("invocations = %+v", parsed.Invocations)
	}
	redirects, complete = parsed.Invocations[0].OwnRedirects()
	if !complete || len(redirects) != 1 || redirects[0].Operator != ">" || redirects[0].Target.Text != "out.txt" {
		t.Fatalf("PowerShell redirects=%+v complete=%v", redirects, complete)
	}
}

func TestScanHeredocs(t *testing.T) {
	for _, tc := range []struct {
		name             string
		command          string
		lineStarts       []bool
		extents          []HeredocExtent
		complete         bool
		reliable         bool
		boundaryProvable bool
	}{
		{
			name:             "clean LF",
			command:          "cat <<'EOF'\nbody\nEOF\necho ok\n",
			lineStarts:       []bool{true, false, false, true, true},
			extents:          []HeredocExtent{{IntroLine: 0, Delimiter: "EOF", Quoted: true, BodyStart: 12, BodyEnd: 21, Terminated: true}},
			complete:         true,
			reliable:         true,
			boundaryProvable: true,
		},
		{
			name:             "strip tabs",
			command:          "cat <<-EOF\n\tbody\n\tEOF\n",
			lineStarts:       []bool{true, false, false, true},
			extents:          []HeredocExtent{{IntroLine: 0, Delimiter: "EOF", StripTabs: true, BodyStart: 11, BodyEnd: 22, Terminated: true}},
			complete:         true,
			reliable:         true,
			boundaryProvable: true,
		},
		{
			name:             "backslash quoted",
			command:          "cat <<\\EOF\n$x\nEOF\n",
			lineStarts:       []bool{true, false, false, true},
			extents:          []HeredocExtent{{IntroLine: 0, Delimiter: "EOF", Quoted: true, BodyStart: 11, BodyEnd: 18, Terminated: true}},
			complete:         true,
			reliable:         true,
			boundaryProvable: true,
		},
		{
			name:             "command substitution stays boundary provable",
			command:          "git commit -m \"$(cat <<'EOF'\nbody\nEOF\n)\"",
			lineStarts:       []bool{true, false, false, false},
			extents:          []HeredocExtent{{IntroLine: 0, Delimiter: "EOF", Quoted: true, BodyStart: 29, BodyEnd: 38, Terminated: true}},
			complete:         true,
			reliable:         false,
			boundaryProvable: true,
		},
		{
			name:             "here-string then heredoc stays boundary provable",
			command:          "cat <<< x\ncat <<'EOF'\nbody\nEOF\n",
			lineStarts:       []bool{true, true, false, false, true},
			extents:          []HeredocExtent{{IntroLine: 1, Delimiter: "EOF", Quoted: true, BodyStart: 22, BodyEnd: 31, Terminated: true}},
			complete:         true,
			reliable:         false,
			boundaryProvable: true,
		},
		{
			name:             "CRLF fails closed",
			command:          "cat <<'EOF'\r\nbody\r\nEOF\r\n",
			lineStarts:       []bool{true, false, false, false},
			extents:          []HeredocExtent{{IntroLine: 0, Delimiter: "EOF", Quoted: true, BodyStart: 13, BodyEnd: 24, Terminated: false}},
			complete:         false,
			reliable:         false,
			boundaryProvable: false,
		},
		{
			name:             "non-CR unterminated keeps reliable true",
			command:          "cat <<'EOF'\nbody\n",
			lineStarts:       []bool{true, false, false},
			extents:          []HeredocExtent{{IntroLine: 0, Delimiter: "EOF", Quoted: true, BodyStart: 12, BodyEnd: 17, Terminated: false}},
			complete:         false,
			reliable:         true,
			boundaryProvable: false,
		},
		{
			name:             "odd delimiter clears reliable and boundary provable",
			command:          "cat <<E\\OF\nbody\nEOF\n",
			lineStarts:       []bool{true, false, false, true},
			extents:          []HeredocExtent{{IntroLine: 0, Delimiter: "EOF", Quoted: true, BodyStart: 11, BodyEnd: 20, Terminated: true}},
			complete:         true,
			reliable:         false,
			boundaryProvable: false,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := ScanHeredocs(tc.command)
			if !slices.Equal(got.LineStarts, tc.lineStarts) {
				t.Errorf("LineStarts = %v, want %v", got.LineStarts, tc.lineStarts)
			}
			if !slices.Equal(got.Extents, tc.extents) {
				t.Errorf("Extents = %+v, want %+v", got.Extents, tc.extents)
			}
			if got.Complete != tc.complete || got.Reliable != tc.reliable || got.BoundaryProvable != tc.boundaryProvable {
				t.Errorf("Complete, Reliable, BoundaryProvable = %v, %v, %v; want %v, %v, %v",
					got.Complete, got.Reliable, got.BoundaryProvable, tc.complete, tc.reliable, tc.boundaryProvable)
			}
		})
	}
}

func TestScanHeredocsArithmeticShifts(t *testing.T) {
	hasCmd := func(command, exe, arg string) bool {
		for _, inv := range Parse(command, POSIX).Invocations {
			if len(inv.Words) > 1 && inv.Words[0].Text == exe && inv.Words[1].Text == arg {
				return true
			}
		}
		return false
	}

	for _, tc := range []struct {
		name             string
		command          string
		exe, arg         string
		checkOddZero     bool
		checkSingleClean bool
		wantLineStarts   []bool
	}{
		{
			name:             "standalone arithmetic command",
			command:          "b() { :; }\n((a<<b))\nkubectl apply -f prod.yaml\nb",
			exe:              "kubectl",
			arg:              "apply",
			checkOddZero:     true,
			checkSingleClean: true,
		},
		{
			name:             "for arithmetic spaced",
			command:          "for ((i=1<<2; i<10; i++)); do\nkubectl apply -f prod.yaml\ndone\n2",
			exe:              "kubectl",
			arg:              "apply",
			checkOddZero:     true,
			checkSingleClean: true,
		},
		{
			name:             "for arithmetic attached",
			command:          "for((i=1<<2; i<10; i++)); do\nkubectl apply -f prod.yaml\ndone\n2",
			exe:              "kubectl",
			arg:              "apply",
			checkOddZero:     true,
			checkSingleClean: true,
		},
		{
			name:             "dollar arithmetic shift",
			command:          "echo $((a<<b))\ncat .env\nb",
			exe:              "cat",
			arg:              ".env",
			checkSingleClean: true,
		},
		{
			name:             "dollar arithmetic nested parens",
			command:          "echo $(( (a<<b) ))\ncat .env\nb",
			exe:              "cat",
			arg:              ".env",
			checkSingleClean: true,
		},
		{
			name:             "dollar arithmetic quote-aware parens",
			command:          "echo $(( ')' == ')' && a<<b ))\ncat .env\nb",
			exe:              "cat",
			arg:              ".env",
			checkSingleClean: true,
		},
		{
			name:           "multiline standalone arithmetic",
			command:        "(( a << b\n))\ngit status\nb",
			exe:            "git",
			arg:            "status",
			wantLineStarts: []bool{true, false, true, true},
		},
		{
			name:           "multiline for arithmetic",
			command:        "for ((i=1<<2;\ni<10; i++)); do\nkubectl apply -f prod.yaml\ndone\n2",
			exe:            "kubectl",
			arg:            "apply",
			wantLineStarts: []bool{true, false, true, true, true},
		},
		{
			name:           "multiline for arithmetic shifts on both lines",
			command:        "for ((i=1<<2;\nj=1<<3; i<10; i++)); do\nkubectl apply -f prod.yaml\ndone\n3",
			exe:            "kubectl",
			arg:            "apply",
			wantLineStarts: []bool{true, false, true, true, true},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			scan := ScanHeredocs(tc.command)
			if len(scan.Extents) != 0 {
				t.Errorf("ScanHeredocs extents = %+v, want none", scan.Extents)
			}
			if tc.checkSingleClean && (!scan.Complete || !scan.Reliable || !scan.BoundaryProvable) {
				t.Errorf("ScanHeredocs flags = (Complete=%v, Reliable=%v, BoundaryProvable=%v), want all true",
					scan.Complete, scan.Reliable, scan.BoundaryProvable)
			}
			if tc.wantLineStarts != nil && !slices.Equal(scan.LineStarts, tc.wantLineStarts) {
				t.Errorf("LineStarts = %v, want %v", scan.LineStarts, tc.wantLineStarts)
			}
			if got := stripHeredocBodies(tc.command); got != tc.command {
				t.Errorf("stripHeredocBodies changed command to %q", got)
			}
			if !hasCmd(tc.command, tc.exe, tc.arg) {
				t.Errorf("Parse(%q) hid %s %s: %+v", tc.command, tc.exe, tc.arg, Parse(tc.command, POSIX).Invocations)
			}
			if tc.checkOddZero {
				if odd := newScriptLines(tc.command).oddHeredoc; odd != 0 {
					t.Errorf("newScriptLines(%q).oddHeredoc = %d, want 0", tc.command, odd)
				}
			}
		})
	}
}

func TestScanHeredocsWithMultilineArithmeticDoesNotPanic(t *testing.T) {
	for _, tc := range []struct {
		name        string
		command     string
		wantExtents int
	}{
		{"heredoc semicolon multiline add", "cat <<A; ((1+\n2))\nA\n", 1},
		{"heredoc and multiline shift", "cat <<'A' && (( 1 <<\n2 ))\nx\nA\necho hi\n", 1},
		{"heredoc semicolon multiline for", "cat <<'A'; for ((i=1;\ni<2;i++)); do :; done\nx\nA\n", 1},
		{"heredoc and multiline dollar arith", "cat <<'A' && echo $((1+\n2))\nx\nA\n:", 1},
		{"heredoc and unclosed double paren before second heredoc", "cat <<'A' && (( 1 +\nx\nA\ncat <<'B'\ny\nB\n", 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			scan := ScanHeredocs(tc.command)
			if len(scan.Extents) != tc.wantExtents {
				t.Errorf("Extents = %+v, want %d", scan.Extents, tc.wantExtents)
			}
			if scan.Reliable || scan.BoundaryProvable {
				t.Errorf("flags = (Reliable=%v, BoundaryProvable=%v), want (false, false)",
					scan.Reliable, scan.BoundaryProvable)
			}
		})
	}
}
