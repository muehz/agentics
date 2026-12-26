package shellwords

import (
	"context"
	"reflect"
	"regexp"
	"runtime"
	"strings"
	"testing"
	"unicode"
	"unicode/utf8"

	"github.com/muehz/agentics/hooks/go/internal/pathshape"
)

func TestOwnRedirectsCachingAndFallback(t *testing.T) {
	t.Run("parsed_with_redirects_cached_zero_alloc", func(t *testing.T) {
		res := Parse(`cat > "$TMPDIR/draft.md" <<'EOF' 3>&1`, POSIX)
		if len(res.Invocations) != 1 {
			t.Fatalf("invocations = %+v", res.Invocations)
		}
		inv := res.Invocations[0]
		if !inv.ownRedirectsKnown {
			t.Fatal("expected OwnRedirects to be pre-populated during lexing")
		}
		got, complete := inv.OwnRedirects()
		wantRedirs, wantComplete := redirections(inv.Raw, inv.Dialect)
		if complete != wantComplete || !reflect.DeepEqual(got, wantRedirs) {
			t.Fatalf("OwnRedirects() = (%+v, %v), want (%+v, %v)", got, complete, wantRedirs, wantComplete)
		}
		if n := testing.AllocsPerRun(100, func() { _, _ = inv.OwnRedirects() }); n != 0 {
			t.Fatalf("cached OwnRedirects allocated %v times, want 0", n)
		}
	})

	t.Run("parsed_without_redirects_cached_zero_alloc", func(t *testing.T) {
		res := Parse(`git status --short`, POSIX)
		if len(res.Invocations) != 1 {
			t.Fatalf("invocations = %+v", res.Invocations)
		}
		inv := res.Invocations[0]
		if !inv.ownRedirectsKnown {
			t.Fatal("expected OwnRedirects to be pre-populated for redirect-free invocation")
		}
		got, complete := inv.OwnRedirects()
		if !complete || len(got) != 0 {
			t.Fatalf("OwnRedirects() = (%+v, %v), want (nil, true)", got, complete)
		}
		if n := testing.AllocsPerRun(100, func() { _, _ = inv.OwnRedirects() }); n != 0 {
			t.Fatalf("cached redirect-free OwnRedirects allocated %v times, want 0", n)
		}
	})

	t.Run("parameter_word_with_angle_bracket_falls_back_cleanly", func(t *testing.T) {
		// Regression test: in script-reader POSIX mode, lexSegmentInto enables parameterWords
		// and consumes ${foo > bar} atomically, whereas OwnRedirects uses lexSegment (parameterWords=false).
		// Tracking usedParamWord ensures the divergent parameter-word lex is not cached as OwnRedirects.
		res := ParseScripts(context.Background(), `echo ${foo > bar}`, POSIX, ScriptOptions{
			Reader:  fakeReader{},
			Context: provenPOSIX,
			Cwd:     "/ws",
		})
		if len(res.Invocations) != 1 {
			t.Fatalf("invocations = %+v", res.Invocations)
		}
		inv := res.Invocations[0]
		if inv.ownRedirectsKnown {
			t.Fatal("expected ownRedirectsKnown=false when parameterWords consumed ${...}")
		}
		got, complete := inv.OwnRedirects()
		wantRedirs, wantComplete := redirections(inv.Raw, inv.Dialect)
		if complete != wantComplete || !reflect.DeepEqual(got, wantRedirs) {
			t.Fatalf("OwnRedirects() = (%+v, %v), want (%+v, %v)", got, complete, wantRedirs, wantComplete)
		}
		if len(got) != 1 || got[0].Operator != ">" {
			t.Fatalf("expected fallback redirections from lexSegment, got %+v", got)
		}
	})

	t.Run("unterminated_redirect_and_quote_preserve_incompleteness", func(t *testing.T) {
		for _, cmd := range []string{`cat >`, `cat "unterminated > out.txt`, `cat <<`} {
			res := Parse(cmd, POSIX)
			if len(res.Invocations) != 1 {
				t.Fatalf("%q: invocations = %+v", cmd, res.Invocations)
			}
			inv := res.Invocations[0]
			got, complete := inv.OwnRedirects()
			wantRedirs, wantComplete := redirections(inv.Raw, inv.Dialect)
			if complete != wantComplete || !reflect.DeepEqual(got, wantRedirs) {
				t.Fatalf("%q: OwnRedirects() = (%+v, %v), want (%+v, %v)", cmd, got, complete, wantRedirs, wantComplete)
			}
		}
	})

	t.Run("synthetic_invocation_fallback", func(t *testing.T) {
		inv := Invocation{Raw: `echo hi > out.txt`, Dialect: POSIX}
		if inv.ownRedirectsKnown {
			t.Fatal("zero-value Invocation should not mark ownRedirectsKnown")
		}
		got, complete := inv.OwnRedirects()
		if !complete || len(got) != 1 || got[0].Operator != ">" || got[0].Target.Text != "out.txt" {
			t.Fatalf("synthetic OwnRedirects() = (%+v, %v)", got, complete)
		}
	})
}

func compoundWithDirectoryChangeRef(text string) bool {
	stripped := strings.Map(func(r rune) rune {
		if r == '\\' || r == '"' || r == '\'' {
			return -1
		}
		return r
	}, text)
	compound, change := false, strings.ContainsAny(stripped, expandingChars)
	for _, w := range strings.FieldsFunc(stripped, func(r rune) bool {
		return unicode.IsSpace(r) || strings.ContainsRune(";&|()<>`{}$", r)
	}) {
		switch strings.ToLower(w) {
		case "if", "then", "elif", "else", "do", "while", "until", "for", "case", "select", "function":
			compound = true
		case "cd", "pushd", "popd", "chdir", "sl", "set-location", "push-location", "pop-location":
			change = true
		}
	}
	return compound && change
}

func TestCompoundWithDirectoryChangeMatchesReference(t *testing.T) {
	cases := []string{
		"",
		"echo hello world",
		"cd /tmp && ls",
		"if true; then echo ok; fi",
		"if true; then cd /tmp; fi",
		`if true; then c\d /tmp; fi`,
		`if true; then "cd" /tmp; fi`,
		`IF true; THEN Set-Location /tmp; FI`,
		"while true; do push-location /x; done",
		"until false; do pop-location; done",
		"for x in a b; do sl /tmp; done",
		"case x in a) chdir /tmp;; esac",
		"select x in a; do pushd /tmp; done",
		"function f { popd; }",
		"if true; then echo $HOME; fi",
		"if true; then echo `pwd`; fi",
		"if true; then echo {a,b}; fi",
		"if true; then echo a*; fi",
		"if true; then echo a?; fi",
		"if true; then echo a[b]; fi",
		"if true; then echo }; fi",
		"if\u00a0true;then\u2003cd\u3000/tmp;fi",
		"if true; then echo \u212a; fi",
		"if true; then echo \u017fl; fi",
		"if true; then verylongidentifierbeyondsixteenbytes; fi",
		"if true; then écd; fi",
		"if{cd}",
		`if""cd`,
		`i\f;c'd'`,
		"then;cd",
		"elif;cd",
		"else;cd",
		"do;cd",
		"while;cd",
		"until;cd",
		"for;cd",
		"case;cd",
		"select;cd",
		"function;cd",
		"echo if; echo $x",
		"echo if; echo foo*bar",
	}
	for _, s := range cases {
		got := compoundWithDirectoryChange(s)
		want := compoundWithDirectoryChangeRef(s)
		if got != want {
			t.Errorf("compoundWithDirectoryChange(%q) = %v, want %v", s, got, want)
		}
	}
	for _, s := range []string{
		"git status --short && echo ok",
		"if true; then echo plain && ls -la; fi",
		"if true; then cd /tmp; fi",
	} {
		if n := testing.AllocsPerRun(100, func() { _ = compoundWithDirectoryChange(s) }); n != 0 {
			t.Errorf("compoundWithDirectoryChange(%q) allocated %v times, want 0", s, n)
		}
	}
}

func TestIsPlainDelimiterMatchesRegex(t *testing.T) {
	re := regexp.MustCompile(`^(?:[A-Za-z0-9_.-]+|'[A-Za-z0-9_./-]+'|"[A-Za-z0-9_.-]+"|\\[A-Za-z0-9_.-]+)$`)
	cases := []string{
		"", "EOF", "end_1", "a.b-c_0", "Z", "0", "-", ".", "_",
		"EOF ", " EOF", "E\nOF", "E\tOF", "'EOF'", `"EOF"`, `\EOF`, `''`, `""`, `\`, `'EOF"`, `"EOF'`, `E\OF`, "$EOF",
		"'//PATHSPECS'", "'EOF/1'", `"EOF/"`, `\EOF/`,
		"EOF/", "EOF:", "café", "\xff",
	}
	for _, s := range cases {
		if got, want := isPlainDelimiter(s), re.MatchString(s); got != want {
			t.Errorf("isPlainDelimiter(%q) = %v, regex = %v", s, got, want)
		}
	}
}

func TestExecutableNameEdgeCasesAndAllocs(t *testing.T) {
	cases := []struct {
		in, want string
	}{
		{"", ""},
		{".exe", ".exe"},
		{".EXE", ".EXE"},
		{"git.exe", "git"},
		{"GIT.EXE", "GIT"},
		{"/usr/bin/git.exe", "git"},
		{`C:\Windows\System32\cmd.EXE`, "cmd"},
		{`a/b\c.exe`, "c"},
		{"/usr/bin/", ""},
		{"bash", "bash"},
		{"a.exe.sh", "a.exe.sh"},
	}
	for _, tc := range cases {
		if got := ExecutableName(tc.in); got != tc.want {
			t.Errorf("ExecutableName(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
	for _, in := range []string{"/usr/bin/git.exe", `C:\Windows\System32\cmd.EXE`, "bash"} {
		if n := testing.AllocsPerRun(100, func() { _ = ExecutableName(in) }); n != 0 {
			t.Errorf("ExecutableName(%q) allocated %v times, want 0", in, n)
		}
	}
}

func TestScriptLinesLazyNormAndLocate(t *testing.T) {
	t.Run("plain_script_skips_norm_zero_alloc", func(t *testing.T) {
		src := "#!/bin/sh\necho one\necho two\ngit status --short\n"
		sl := newScriptLines(src)
		line, next := sl.locate(0, "echo two")
		if line != 3 || next <= 0 {
			t.Fatalf("locate(0, echo two) = (%d, %d), want (3, >0)", line, next)
		}
		if sl.normBuilt {
			t.Fatal("norm was eagerly built on direct hit")
		}
		if n := testing.AllocsPerRun(100, func() { _, _ = sl.locate(0, "git status --short") }); n != 0 {
			t.Fatalf("direct locate allocated %v times, want 0", n)
		}
	})

	t.Run("continuation_and_wrap_around", func(t *testing.T) {
		src := "echo one\necho \\\ntwo\necho three\n"
		sl := newScriptLines(src)
		line, _ := sl.locate(0, "echo two")
		if line != 2 {
			t.Fatalf("continued command line = %d, want 2", line)
		}
		if !sl.normBuilt {
			t.Fatal("expected lazy norm build on backslash continuation")
		}
		// Searching from past the target must wrap around and still locate line 1.
		line1, _ := sl.locate(len(src)-1, "echo one")
		if line1 != 1 {
			t.Fatalf("wrap-around locate = %d, want 1", line1)
		}
	})

	t.Run("firstNonBlankLine", func(t *testing.T) {
		for _, tc := range []struct{ in, want string }{
			{"", ""},
			{"   \t\r\n\n  \n", ""},
			{"\n  \t echo hi  \nnext\n", "echo hi"},
			{"single", "single"},
		} {
			if got := firstNonBlankLine(tc.in); got != tc.want {
				t.Errorf("firstNonBlankLine(%q) = %q, want %q", tc.in, got, tc.want)
			}
		}
	})
}

func isUnquotedFlagHeadRef(raw string) bool {
	if raw == "" {
		return false
	}
	head := raw
	if colon := strings.IndexByte(raw, ':'); colon >= 0 {
		head = raw[:colon]
		if head == "" {
			return false
		}
	}
	first, size := utf8.DecodeRuneInString(head)
	if !isPSDashRune(first) {
		return false
	}
	i := size
	for i < len(head) {
		r, w := utf8.DecodeRuneInString(head[i:])
		if !isPSDashRune(r) {
			break
		}
		i += w
	}
	if i >= len(head) {
		return false
	}
	for _, r := range head[i:] {
		if unicode.IsSpace(r) {
			return false
		}
		switch r {
		case '\'', '"', '`', '$', '@', '(', ')', '{', '}':
			return false
		}
	}
	return true
}

func normalizeLeadingDashesRef(text string) string {
	if text == "" {
		return text
	}
	i := 0
	var b strings.Builder
	for i < len(text) {
		r, w := utf8.DecodeRuneInString(text[i:])
		if !isPSDashRune(r) {
			break
		}
		b.WriteByte('-')
		i += w
	}
	if i == 0 {
		return text
	}
	b.WriteString(text[i:])
	return b.String()
}

func TestPSNormalizeDashAndScannerEdgeCases(t *testing.T) {
	samples := []string{
		"", "-", "--", "–", "—", "―", "-–-", "–-–", "-Path", "--Force", "-Path:val",
		"-–Flag", "–-Flag", "-–-Flag", "—Flag:val", "―Path:C:\\x", ":val", "-:val",
		"-a b", "-a'b'", `-a"b"`, "-a`b", "-a$b", "-a@b", "-a(b)", "-a{b}", "-a\u00a0b",
		`"-Flag"`, `'-Flag'`, "plain", "café", "-café", "\xff-Flag",
	}
	for _, s := range samples {
		if got, want := isUnquotedFlagHead(s), isUnquotedFlagHeadRef(s); got != want {
			t.Errorf("isUnquotedFlagHead(%q) = %v, want %v", s, got, want)
		}
		if got, want := normalizeLeadingDashes(s), normalizeLeadingDashesRef(s); got != want {
			t.Errorf("normalizeLeadingDashes(%q) = %q, want %q", s, got, want)
		}
	}
	for _, s := range []string{"-Path", "--Force", "-Path:C:/tmp", "plain"} {
		if n := testing.AllocsPerRun(100, func() { _ = isUnquotedFlagHead(s); _ = normalizeLeadingDashes(s) }); n != 0 {
			t.Errorf("ASCII PS flag helpers allocated %v times on %q", n, s)
		}
	}

	// Zero-copy PowerShell single/double/composite argument scanning edge cases via the PS script parser.
	psCases := []struct {
		cmd      string
		wantWord []string
		wantLit  []bool
	}{
		{`Write-Output 'plain' 'it''s'`, []string{"Write-Output", "plain", "it's"}, []bool{true, true, true}},
		{"Write-Output \"plain\" \"a\"\"b\" \"c`\"d\" \"e`$f\" \"$x\"", []string{"Write-Output", "plain", `a"b`, `c"d`, `e$f`, `$x`}, []bool{true, true, true, true, true, false}},
		{`Get-ChildItem -Path:'C:\tmp' foo'bar'baz`, []string{"Get-ChildItem", `-Path:C:\tmp`, "foobarbaz"}, []bool{true, true, true}},
		{"Write-Output 'bad\xffutf8'", []string{"Write-Output", "bad\xffutf8"}, []bool{true, true}},
	}
	for _, tc := range psCases {
		res := ParseScripts(context.Background(), tc.cmd, PowerShell, ScriptOptions{
			Reader:  fakeReader{},
			Context: ExecutionContext{Dialect: PowerShell, Proven: true},
			Cwd:     "/ws",
			Host:    pathshape.For("linux"),
		})
		if len(res.Invocations) != 1 {
			t.Fatalf("%q: invocations = %+v", tc.cmd, res.Invocations)
		}
		words := res.Invocations[0].Words
		if len(words) != len(tc.wantWord) {
			t.Fatalf("%q: got %d words %+v, want %d", tc.cmd, len(words), words, len(tc.wantWord))
		}
		for i, w := range words {
			if w.Text != tc.wantWord[i] || w.Literal != tc.wantLit[i] {
				t.Errorf("%q word[%d] = {%q, lit=%v}, want {%q, lit=%v}", tc.cmd, i, w.Text, w.Literal, tc.wantWord[i], tc.wantLit[i])
			}
		}
	}
}

func TestZeroCopyLexAndSplitEdgeCases(t *testing.T) {
	t.Run("amp_gt_redirect_lexing", func(t *testing.T) {
		res := Parse("foo &>bar", POSIX)
		if len(res.Invocations) != 1 || len(res.Invocations[0].Words) != 1 || res.Invocations[0].Words[0].Text != "foo" {
			t.Fatalf("foo &>bar invocations = %+v", res.Invocations)
		}
		redirs, complete := res.Invocations[0].OwnRedirects()
		if !complete || len(redirs) != 1 || redirs[0].Operator != ">" || redirs[0].Target.Text != "bar" {
			t.Fatalf("foo &>bar redirects = (%+v, %v)", redirs, complete)
		}
		// Unspaced foo&>bar preserves legacy lexer behavior (combines into redirect target without flushing).
		lexed := lexSegment("foo&>bar", POSIX)
		if len(lexed.words) != 0 || len(lexed.redirects) != 1 || lexed.redirects[0].Target.Text != "foobar" {
			t.Fatalf("foo&>bar lexed = %+v", lexed)
		}
	})

	t.Run("leading_continuation_and_empty_quotes", func(t *testing.T) {
		res := Parse("\\\n echo \"\" ''", POSIX)
		if len(res.Invocations) != 1 {
			t.Fatalf("invocations = %+v", res.Invocations)
		}
		got := res.Invocations[0].Words
		if len(got) != 3 || got[0].Text != "echo" || got[1].Text != "" || !got[1].Quoted || got[2].Text != "" || !got[2].Quoted {
			t.Fatalf("words = %+v", got)
		}
	})

	t.Run("nested_and_unclosed_substitutions", func(t *testing.T) {
		nested := Parse("echo $(a $(b c))", POSIX)
		if len(nested.Invocations) != 3 {
			t.Fatalf("nested invocations = %d, want 3: %+v", len(nested.Invocations), nested.Invocations)
		}
		// Both clean and quote-dirty outer segments with an unclosed $(...) extract the child invocation cleanly.
		for _, tc := range []struct {
			cmd      string
			wantRaw0 string
		}{
			{"echo $(foo", "echo $(foo"},
			{`echo "a" $(foo`, `echo "a" $(foo`},
		} {
			res := Parse(tc.cmd, POSIX)
			if len(res.Invocations) != 2 || res.Invocations[0].Raw != tc.wantRaw0 || res.Invocations[1].Raw != "foo" || res.Invocations[1].Parent != 0 {
				t.Errorf("%q produced unexpected invocations: %+v", tc.cmd, res.Invocations)
			}
		}
	})

	t.Run("many_closed_groups_piped", func(t *testing.T) {
		res := Parse("{ echo 1; } | { echo 2; } | { echo 3; }", POSIX)
		if len(res.Invocations) != 3 {
			t.Fatalf("piped brace groups = %d, want 3", len(res.Invocations))
		}
		if !res.Invocations[0].PipelineOutput || !res.Invocations[1].PipelineInput || !res.Invocations[1].PipelineOutput || !res.Invocations[2].PipelineInput {
			t.Fatalf("expected pipeline edges across brace groups: %+v", res.Invocations)
		}
	})

	t.Run("stripPrefixes_openers_and_compound_assignments", func(t *testing.T) {
		res := Parse("if ! time FOO=1 echo ok; then BAR+=2; ARR[0]=3; fi", POSIX)
		if len(res.Invocations) < 3 {
			t.Fatalf("invocations = %+v", res.Invocations)
		}
		if res.Invocations[0].Words[0].Text != "echo" || len(res.Invocations[0].Assignments) != 1 || res.Invocations[0].Assignments[0].Text != "FOO=1" {
			t.Fatalf("first invocation = %+v", res.Invocations[0])
		}
		// BAR+=2 and ARR[0]=3 are not plain prefix assignments, so they arrive as command words.
		if res.Invocations[1].Words[0].Text != "BAR+=2" || res.Invocations[2].Words[0].Text != "ARR[0]=3" {
			t.Fatalf("compound assignments misclassified: %+v", res.Invocations[1:])
		}
	})
}

func TestScanTextConstructsAndFuncDefEdgeCases(t *testing.T) {
	funcRe := regexp.MustCompile(`(?:^|[\s;&|(){])([^\s()<>;&|'"` + "`" + `$\\{}]+)\s*\(\s*\)`)
	lines := []string{
		"",
		"rm() { :; }",
		"rm()git()",
		"rm();git()",
		"rm() git()",
		"a(rm()",
		"(rm ())",
		"rm()()",
		`echo "rm()"`,
		"a()b(); curl()",
		"foo() { rm(); }",
		"command_not_found_handle ( ) {",
		"echo)rm()",
		"rm\t(\f)",
	}
	for _, line := range lines {
		var got, want hitCollector
		scanFuncDefParens(line, 1, &got)
		for _, m := range funcRe.FindAllStringSubmatch(line, -1) {
			checkFuncName(m[1], 1, &want)
		}
		if !reflect.DeepEqual(got.hits, want.hits) {
			t.Errorf("scanFuncDefParens(%q) = %+v, regex = %+v", line, got.hits, want.hits)
		}
	}

	// Continuation inside multi-line ((...)) and [[...]] can form $( across a backslash-newline.
	for _, script := range []string{
		"((\na[$\n(id)]\n))\n",
		"((\na[$\\\n(id)]\n))\n",
		"[[\na[$\\\n(id)] -eq 0\n]]\n",
	} {
		hits := scanTextConstructs(script)
		wantHit := strings.Contains(script, `$\`+"\n"+`(`)
		gotHit := false
		for _, h := range hits {
			if h.rule == constructArithmeticSubstitution {
				gotHit = true
			}
		}
		if gotHit != wantHit {
			t.Errorf("scanTextConstructs(%q): arithSub=%v, want %v (hits=%+v)", script, gotHit, wantHit, hits)
		}
	}

	// Negative test: verify defaultAssign and descriptorVar still catch pinned variables.
	if hits := scanTextConstructs("echo ${PATH:=x}\nexec {HOME}>out\n"); len(hits) != 2 {
		t.Fatalf("expected 2 pinned hits, got %+v", hits)
	}

	// Clean multi-line script allocates 0 times in scanTextConstructs.
	clean := benignScriptBody(8 << 10)
	if hits := scanTextConstructs(clean); len(hits) != 0 {
		t.Fatalf("unexpected hits on benign script: %+v", hits)
	}
	if n := testing.AllocsPerRun(50, func() { _ = scanTextConstructs(clean) }); n != 0 {
		t.Fatalf("scanTextConstructs allocated %v times on benign script, want 0", n)
	}
}

func TestParseScriptsPowerShellChainIsolation(t *testing.T) {
	files := fakeReader{
		"/ws/a.ps1": {Text: "& /ws/b.ps1\nWrite-Output 'from-a'\n", Bytes: 36},
		"/ws/b.ps1": {Text: "Write-Output 'from-b'\nGet-ChildItem -Path ./docs\n", Bytes: 50},
	}
	res := ParseScripts(context.Background(), "pwsh -File /ws/a.ps1", PowerShell, ScriptOptions{
		Reader:  files,
		Context: ExecutionContext{Dialect: PowerShell, Proven: true},
		Cwd:     "/ws",
		Host:    pathshape.For("linux"),
	})
	var seenA, seenB bool
	for _, inv := range res.Invocations {
		if inv.Script == nil {
			continue
		}
		switch inv.Script.Path {
		case "/ws/a.ps1":
			seenA = true
			if len(inv.Script.Chain) != 0 {
				t.Fatalf("a.ps1 chain = %v, want empty", inv.Script.Chain)
			}
		case "/ws/b.ps1":
			seenB = true
			if !reflect.DeepEqual(inv.Script.Chain, []string{"/ws/a.ps1"}) {
				t.Fatalf("b.ps1 chain = %v, want [/ws/a.ps1]", inv.Script.Chain)
			}
		}
	}
	if !seenA || !seenB {
		t.Fatalf("missing scripts: seenA=%v seenB=%v invs=%+v", seenA, seenB, res.Invocations)
	}
}

// TestNestedCommandListsGrowTheResultGeometrically parses scripts made of
// nested command lists and compares the bytes allocated per list as the script
// grows. Reserving exactly for each list copies every earlier invocation again,
// which makes the cost per list grow with the script.
func TestNestedCommandListsGrowTheResultGeometrically(t *testing.T) {
	perList := func(lists int) float64 {
		text := strings.Repeat("bash -c 'echo x; echo y'\n", lists)
		files := fakeReader{"/ws/s.sh": {Text: text, Bytes: len(text)}}
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		res := ParseScripts(context.Background(), "bash /ws/s.sh", POSIX, ScriptOptions{Reader: files, Context: provenPOSIX, Cwd: "/ws"})
		runtime.ReadMemStats(&after)
		if want := 2 * lists; len(res.Invocations) != want || !res.Invocations[want-1].Inspectable {
			t.Fatalf("%d lists gave %d invocations, want %d, all inspectable", lists, len(res.Invocations), want)
		}
		return float64(after.TotalAlloc-before.TotalAlloc) / float64(lists)
	}
	perList(1) // package tables built on first use
	small, large := perList(100), perList(1600)
	t.Logf("bytes per list: %.0f at 100 lists, %.0f at 1600", small, large)
	if large > 3*small {
		t.Errorf("16 times the lists cost %.1f times the bytes per list (%.0f to %.0f)", large/small, small, large)
	}
}
