package shellwords

import "testing"

func TestPSNormalizeHelperBoundaries(t *testing.T) {
	t.Run("isAllPSDashes, asciiLower, isASCIILetter, hasExeSuffix", func(t *testing.T) {
		if isAllPSDashes("") || isAllPSDashes("-a") || !isAllPSDashes("-") || !isAllPSDashes("\u2013\u2014\u2015") {
			t.Fatal("isAllPSDashes boundary failed")
		}
		if got := asciiLower("AZ@[az"); got != "az@[az" {
			t.Fatalf("asciiLower(AZ@[az) = %q, want az@[az", got)
		}
		for _, c := range []byte{'a', 'z', 'A', 'Z'} {
			if !isASCIILetter(c) {
				t.Fatalf("isASCIILetter(%q) = false, want true", c)
			}
		}
		for _, c := range []byte{'`', '{', '@', '[', '0', '9'} {
			if isASCIILetter(c) {
				t.Fatalf("isASCIILetter(%q) = true, want false", c)
			}
		}
		if !hasExeSuffix(".exe") || !hasExeSuffix("APP.EXE") || hasExeSuffix("exe") {
			t.Fatal("hasExeSuffix boundary failed")
		}
	})

	t.Run("isUnquotedFlagHead and normalizeLeadingDashes", func(t *testing.T) {
		for _, raw := range []string{"-Path", "--force", "\u2014Path", "-\u2014Path", "\u2014-Path", "-Path:val", "-foo\x80"} {
			if !isUnquotedFlagHead(raw) {
				t.Fatalf("isUnquotedFlagHead(%q) = false, want true", raw)
			}
		}
		for _, raw := range []string{"", "plain", ":val", "-", "---", "\u2014", "\x80foo", "-a b", "-a\u00a0b", "-a$b"} {
			if isUnquotedFlagHead(raw) {
				t.Fatalf("isUnquotedFlagHead(%q) = true, want false", raw)
			}
		}
		if got := normalizeLeadingDashes("-foo"); got != "-foo" {
			t.Fatalf("normalizeLeadingDashes(-foo) = %q", got)
		}
		if got := normalizeLeadingDashes("\u2014-foo"); got != "--foo" {
			t.Fatalf("normalizeLeadingDashes(emdash-foo) = %q", got)
		}
		if got := normalizeLeadingDashes("-\u2014foo\x80"); got != "--foo\x80" {
			t.Fatalf("normalizeLeadingDashes(-emdashfoo\\x80) = %q", got)
		}
		if got := normalizeLeadingDashes("\u2014\x80"); got != "-\x80" {
			t.Fatalf("normalizeLeadingDashes(emdash\\x80) = %q", got)
		}
	})

	t.Run("isPSScalarRaw and hasUnquotedBrace", func(t *testing.T) {
		for _, raw := range []string{"plain", "'a''b'", `"a""b"`, "\"a`\"b\"", "a`,b", "a`"} {
			if !isPSScalarRaw(raw) {
				t.Fatalf("isPSScalarRaw(%q) = false, want true", raw)
			}
		}
		for _, raw := range []string{"", "a,b", "@x", "{a}", "(a)", "'unclosed", `"unclosed`, "\"a`"} {
			if isPSScalarRaw(raw) {
				t.Fatalf("isPSScalarRaw(%q) = true, want false", raw)
			}
		}
		for _, raw := range []string{"plain", "'a''{b}'", `"a""{b}"`, "\"a`\"{b}\"", "a`{b", "a`"} {
			if hasUnquotedBrace(raw) {
				t.Fatalf("hasUnquotedBrace(%q) = true, want false", raw)
			}
		}
		for _, raw := range []string{"{x}", "a}b", "'x'{y}"} {
			if !hasUnquotedBrace(raw) {
				t.Fatalf("hasUnquotedBrace(%q) = false, want true", raw)
			}
		}
	})

	t.Run("isTypedStartProcessAllowed parameter and positional contracts", func(t *testing.T) {
		lit := func(ss ...string) []Word {
			out := make([]Word, len(ss))
			for i, s := range ss {
				out[i] = Word{Text: s, Raw: s, Literal: true}
			}
			return out
		}
		for _, args := range [][]Word{
			lit("Start-Process", "-FilePath:notepad.exe"),
			lit("Start-Process", "-fi", "notepad.exe", "-ArgumentList:hello"),
			lit("Start-Process", "-FilePath", "notepad.exe", "-ArgumentList", "arg1", "-WorkingDirectory", `C:\tmp`, "-WindowStyle", "Hidden", "-NoNewWindow:$true", "-Wait:$false", "-PassThru:true"),
			lit("Start-Process", "-FilePath", "notepad.exe", "-WindowStyle", "Normal", "-nnw"),
			lit("Start-Process", "-FilePath", "notepad.exe", "-WindowStyle", "Minimized"),
			lit("Start-Process", "-FilePath", "notepad.exe", "-WindowStyle", "Maximized"),
			lit("Start-Process", "notepad.exe", "arg1"),
		} {
			if !isTypedStartProcessAllowed(args) {
				t.Fatalf("isTypedStartProcessAllowed(%v) = false, want true", args)
			}
		}
		for _, args := range [][]Word{
			lit("Start-Process", "-FilePath"),
			lit("Start-Process", "-FilePath:"),
			lit("Start-Process", "-FilePath", "notepad.exe", "-ArgumentList"),
			lit("Start-Process", "-FilePath", "notepad.exe", "-ArgumentList:{x}"),
			lit("Start-Process", "-FilePath", "notepad.exe", "-ArgumentList:"),
			lit("Start-Process", "-FilePath", "notepad.exe", "-WindowStyle", "Bogus"),
			lit("Start-Process", "-FilePath", "notepad.exe", "-Wait:bad"),
			lit("Start-Process", "-FilePath", "notepad.exe", "-PassThru:bad"),
			lit("Start-Process", "-FilePath", "notepad.exe", "-nnw:bad"),
			lit("Start-Process", "notepad.exe", "arg1", "extra-third-positional"),
		} {
			if isTypedStartProcessAllowed(args) {
				t.Fatalf("isTypedStartProcessAllowed(%v) = true, want false", args)
			}
		}
	})

	t.Run("classifyStartProcessTarget and hasOtherURIScheme", func(t *testing.T) {
		for _, okTarget := range []string{"https://example.test/path", "http://example.test", `C:\tools\app.exe`, "C:/tools/app.exe", "/app.exe", "notepad.exe"} {
			if !classifyStartProcessTarget(okTarget) {
				t.Fatalf("classifyStartProcessTarget(%q) = false, want true", okTarget)
			}
		}
		for _, badTarget := range []string{"", "http://\xff", ":bad.exe", "C:", "C:/", "C:/a:b.exe", "file:///etc/passwd", "ab:thing"} {
			if classifyStartProcessTarget(badTarget) {
				t.Fatalf("classifyStartProcessTarget(%q) = true, want false", badTarget)
			}
		}
		for _, scheme := range []string{"ab:", "a09+.-:rest"} {
			if !hasOtherURIScheme(scheme) {
				t.Fatalf("hasOtherURIScheme(%q) = false, want true", scheme)
			}
		}
		for _, nonScheme := range []string{"a:", "0a:", "a/:", "a_:", "abc"} {
			if hasOtherURIScheme(nonScheme) {
				t.Fatalf("hasOtherURIScheme(%q) = true, want false", nonScheme)
			}
		}
	})
}

func TestPSDotNetHelperBoundaries(t *testing.T) {
	if _, ok := stripTrailingArrayRanks("]"); ok {
		t.Fatal("unmatched ] must fail stripTrailingArrayRanks")
	}
	if _, ok := stripTrailingArrayRanks("[]"); ok {
		t.Fatal("empty rank [] must fail stripTrailingArrayRanks")
	}
	if base, ok := stripTrailingArrayRanks("int[,]"); !ok || base != "int" {
		t.Fatalf("stripTrailingArrayRanks(int[,]) = (%q, %v)", base, ok)
	}
	if !isScriptBlockTypeName("Management.Automation.ScriptBlock") {
		t.Fatal("Management.Automation.ScriptBlock must be recognized")
	}
	if _, _, ok := resolvePSDotNetType("[int]", nil); ok {
		t.Fatal("leading [ must fail resolvePSDotNetType")
	}
	if _, _, ok := resolvePSDotNetType("System.Collections.Generic.List[string", nil); ok {
		t.Fatal("unclosed generic must fail resolvePSDotNetType")
	}
	if _, _, ok := resolvePSDotNetType("System.Collections.Generic.List[string]", nil); !ok {
		t.Fatal("valid generic List[string] failed resolvePSDotNetType")
	}

	for _, tc := range []struct {
		in, want string
	}{
		{"('a''b')", "'a''b'"},
		{`("a""b")`, `"a""b"`},
		{"(\"a`\"b\")", "\"a`\"b\""},
		{"(`(a`))", "`(a`)"},
		{"(`(a`)", "(`(a`)"},
		{"(a)(b)", "(a)(b)"},
		{"((x))", "x"},
	} {
		if got := unwrapOuterParensTrim(tc.in); got != tc.want {
			t.Fatalf("unwrapOuterParensTrim(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	if isMemoryStreamCtorRaw("[]::new()", nil) || isMemoryStreamCtorRaw("New-Object", nil) || isMemoryStreamCtorRaw("New-Object System.IO.MemoryStream extra", nil) {
		t.Fatal("invalid MemoryStream ctor unexpectedly matched")
	}
	if !isMemoryStreamCtorRaw("New-Object\tSystem.IO.MemoryStream", nil) {
		t.Fatal("tab-separated New-Object MemoryStream failed")
	}
	if !isMemoryStreamCtorRaw("New-Object System.IO.MemoryStream ()", nil) {
		t.Fatal("parenthesized New-Object MemoryStream failed")
	}
	if isConsoleStdCallRaw("[]::OpenStandardInput()", "openstandardinput", nil) {
		t.Fatal("empty bracket type matched Console std call")
	}
}
