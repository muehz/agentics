package commandguard

import (
	"fmt"
	"math/rand"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/argv"
	"github.com/muehz/agentics/hooks/go/internal/shellwords"
)

func TestBankPrefilterIndicesMatchRows(t *testing.T) {
	rows := threatPatternBank()
	if len(rows) != bankRowCount {
		t.Fatalf("threatPatternBank() has %d rows, want %d", len(rows), bankRowCount)
	}
	wantIDs := []ruleID{
		ruleBankRmRfRoot.id,
		ruleBankRmRfHome.id,
		ruleBankRmRfCurrentDir.id,
		ruleBankRmRfParentDir.id,
		ruleBankEnvDeletion.id,
		ruleBankGitDirDeletion.id,
		ruleBankDropTable.id,
		ruleBankDropDatabase.id,
		ruleBankTruncateTable.id,
		ruleBankUnboundedDeleteFrom.id,
		ruleBankChmod777.id,
		ruleBankRecursiveChmod777.id,
		ruleBankCurlPipeBash.id,
		ruleBankWgetPipeShell.id,
		ruleBankCurlDataUpload.id,
		ruleBankSudo.id,
		ruleBankNpmPublish.id,
		ruleBankRdDriveRoot.id,
		ruleBankDelDriveRoot.id,
		ruleBankFormatVolume.id,
		ruleBankClearDisk.id,
		ruleBankFormatDrive.id,
		ruleBankRegDeleteMachineKey.id,
		ruleBankRemoveRegistryKey.id,
		ruleBankRemoveMachineRegistryValue.id,
		ruleBankServiceDelete.id,
		ruleBankAddLocalAdministrator.id,
		ruleBankAddUser.id,
		ruleBankDisableFirewall.id,
		ruleBankSystemExecutionPolicy.id,
		ruleBankFullControlGrant.id,
		ruleBankInvokeExpressionDownload.id,
		ruleBankBootConfiguration.id,
		ruleBankDisableComputer.id,
		ruleBankForceRestart.id,
		ruleBankForceShutdown.id,
		ruleBankResolveReviewThread.id,
		ruleBankAlertDismissedState.id,
		ruleBankAlertDismissedReason.id,
		ruleBankFindExecGrep.id,
		ruleBankFindExecCat.id,
		ruleBankFindExecWc.id,
		ruleBankFindExecHead.id,
		ruleBankFindExecSed.id,
		ruleBankFindDelete.id,
		ruleBankRecursiveForceRm.id,
	}
	for i, want := range wantIDs {
		if rows[i].rule.id != want {
			t.Errorf("row %d rule id = %q, want %q", i, rows[i].rule.id, want)
		}
		isFallback := bankFallbackMask&(uint64(1)<<i) != 0
		if rows[i].fallbackOnly != isFallback {
			t.Errorf("row %d (%s) fallbackOnly=%v, mask bit=%v", i, want, rows[i].fallbackOnly, isFallback)
		}
		isSuperseded := bankSupersededMask&(uint64(1)<<i) != 0
		if rows[i].superseded != isSuperseded {
			t.Errorf("row %d (%s) superseded=%v, mask bit=%v", i, want, rows[i].superseded, isSuperseded)
		}
	}
}

func TestBankPrefilterMatchesUngatedReference(t *testing.T) {
	flowBytes, err := os.ReadFile("../shellwords/testdata/flow.sh")
	if err != nil {
		t.Fatal(err)
	}
	var cases []string
	for _, seed := range gateSeeds {
		cases = append(cases, foldVariants(seed)...)
	}
	cases = append(cases,
		"format C:", "format c:", "format \u017F:", "format \u212A:", "format string", "format 1:", "format AB:", "format  C:",
		"rd /s C:\\\\ ", "rd /q /s C:\\\\ ", "rd C:\\\\ /s", "del /s /q D:\\\\ ", "del D:\\\\ /s",
		"DROP\tTABLE x", `DROP\nDATABASE y`, `DROP\NTABLE x`, `DROP\RDATABASE y`, `drop\Ttable z`,
		"unlin\u212A .env", "unlin\u212A .git", "rm foo\necho .git", "echo .git",
		"TRUNCATE\tONLY t", "DELETE\tFROM t;",
		"net localgroup admini\u017Ftrators u /add", "net u\u017Fer u p /add",
		"net\u017Fh advfirewall set allprofiles state di\u017Fable",
		"re\u017FolveReviewThread", "di\u017Fable-computer", "re\u017Ftart-computer -force", "\u017Ftop-computer -force",
		"Invoke-Expre\u017F\u017Fion (iwr http://x)",
		string(flowBytes),
	)
	rows := threatPatternBank()
	type hit struct {
		id         ruleID
		match      string
		suggestion string
	}
	reference := func(texts []string, commandPresent, protectedComplete bool) []hit {
		var out []hit
		for _, p := range rows {
			if commandPresent && protectedComplete && p.superseded {
				continue
			}
			if commandPresent && p.fallbackOnly {
				continue
			}
			for _, text := range texts {
				if m := p.find(text); m != "" {
					out = append(out, hit{p.rule.id, m, p.suggestion})
					break
				}
			}
		}
		return out
	}
	// Several texts per scan: a late match, two rules in two texts, and one
	// rule in both, where the first text's match must win.
	inputs := [][]string{
		{"echo safe\n", "DROP TABLE x\n"},
		{"TRUNCATE ONLY t\n", "net user u p /add\n"},
		{"DROP TABLE x\n", "drop table y\n"},
	}
	for _, text := range cases {
		inputs = append(inputs, []string{text + "\n"})
	}
	for _, cmdPresent := range []bool{false, true} {
		for _, protComplete := range []bool{false, true} {
			for _, texts := range inputs {
				var got []hit
				scanThreatPatternBank(texts, cmdPresent, protComplete, func(r rule, m, s string) {
					got = append(got, hit{r.id, m, s})
				})
				want := reference(texts, cmdPresent, protComplete)
				if !reflect.DeepEqual(got, want) {
					t.Errorf("cmdPresent=%v protComplete=%v on %.60q:\n got  %v\n want %v", cmdPresent, protComplete, texts, got, want)
				}
			}
		}
	}
}

// TestDeletionPrefilterMatchesRegexpsOnMixedLines builds texts from verbs,
// protected names and line breaks, so the running verb state is tested across
// many candidates and lines. The rows' own regexps are the reference.
func TestDeletionPrefilterMatchesRegexpsOnMixedLines(t *testing.T) {
	rows := threatPatternBank()
	rng := rand.New(rand.NewSource(1))
	parts := []string{"rm", "RM", "del", "unlink", "UNLIN\u212A", "r", "de", "unlin", "m", ".", ".env", ".ENV", ".git", ".github", "\n", "\n", " ", " ", " ", "a", "*", "\r"}
	matched := 0
	for range 4000 {
		var b strings.Builder
		for range 2 + rng.Intn(24) {
			b.WriteString(parts[rng.Intn(len(parts))])
		}
		text := b.String()
		got := map[ruleID]string{}
		scanThreatPatternBank([]string{text}, true, false, func(r rule, m, _ string) { got[r.id] = m })
		for _, idx := range []int{bankEnvDeletion, bankGitDirDeletion} {
			id, want := rows[idx].rule.id, rows[idx].find(text)
			if got[id] != want {
				t.Fatalf("%s on %q = %q, want %q", id, text, got[id], want)
			}
			if want != "" {
				matched++
			}
		}
	}
	if matched < 100 {
		t.Fatalf("only %d texts matched; the inputs no longer test the prefilter", matched)
	}
}

// TestProtectedNamesOnOneLineScanInLinearTime scans one line of protected names
// that no deletion verb precedes. A prefilter that reads the line again for
// each name takes about 256 times as long on 16 times the names.
func TestProtectedNamesOnOneLineScanInLinearTime(t *testing.T) {
	for _, name := range []string{"a/.env.x ", "a/.git/x "} {
		cost := func(n int) time.Duration {
			text := strings.Repeat(name, n)
			return fastest(t, func() {
				if mask := prefilterBankText(text, bankAllMask); mask != 0 {
					t.Fatalf("prefilter mask for %q = %b, want 0", name, mask)
				}
			})
		}
		short, long := cost(1000), cost(16000)
		if long > 64*short {
			t.Errorf("%q: 1000 names take %v and 16000 take %v", name, short, long)
		}
	}
}

func TestEncodeCompactCommandMatchesJSON(t *testing.T) {
	var allControls strings.Builder
	for b := byte(0); b < 0x20; b++ {
		allControls.WriteByte(b)
	}
	cases := []string{
		"",
		"git status --short",
		"echo 'hello \"world\"' && ls -la",
		`cat <<'EOF'\nline1\nEOF`,
		"echo <a> & b > c",
		"echo 'naïve café — ſtatus Kelvin'",
		"line1\u2028line2\u2029line3",
		allControls.String(),
		"bad\xffutf8\xfeend",
		string([]byte{'"', '\\', '\n', '\r', '\t', '\b', '\f', 0x00, 0x1f}),
	}
	for _, tc := range cases {
		got := encodeCompactCommand(tc)
		want, err := encodeCompact(map[string]string{"command": tc})
		if err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Errorf("encodeCompactCommand(%q) = %q, want %q", tc, got, want)
		}
	}
}

func TestInertLsArgsMatchesDecodeDataScan(t *testing.T) {
	refLs := func(words []shellwords.Word) bool {
		flags := []string{"--all", "--almost-all", "--directory", "--human-readable", "--recursive"}
		for _, word := range words[1:] {
			if word.Text == "--" {
				break
			}
			if len(word.Text) > 1 && word.Text[0] == '-' && strings.Trim(word.Text[1:], "aAldhR") == "" {
				flags = append(flags, word.Text)
			}
		}
		ok, _ := decodeDataScan(words, 1, newDataGrammar(dataOptions(flags, nil)), nil, false, false, false)
		return ok
	}
	commands := []string{
		"ls",
		"ls -la",
		"ls -aAldhR ./docs",
		"ls --all --almost-all --directory --human-readable --recursive foo",
		"ls --all=1",
		"ls -l -l=1",
		"ls -x",
		"ls -",
		"ls -- -x --unknown",
		"ls --unknown",
		"ls -a -- -l=1",
	}
	for _, cmd := range commands {
		parsed := shellwords.Parse(cmd, shellwords.POSIX)
		words := parsed.Invocations[0].Words
		if got, want := isInertLsArgs(words), refLs(words); got != want {
			t.Errorf("isInertLsArgs(%q) = %v, want %v", cmd, got, want)
		}
	}
}

func TestCheckProtectedDeletionShortCircuitAndDirectReports(t *testing.T) {
	// Even with needComplete=false (no .env/.git in bank texts), deletion checks still report.
	parsed := shellwords.Parse("rm .env", shellwords.POSIX)
	var reported []ruleID
	complete := checkProtectedDeletionWithContext(parsed.Invocations, nil, false, func(r rule, _, _ string) {
		reported = append(reported, r.id)
	})
	if complete {
		t.Fatal("needComplete=false returned complete=true")
	}
	if len(reported) != 1 || reported[0] != ruleProtectedDeletion.id {
		t.Fatalf("reported = %v, want [%s]", reported, ruleProtectedDeletion.id)
	}

	// Non-inert first command short-circuits later inert-context checks and returns false.
	parsed2 := shellwords.Parse("unknown-cmd && ls -la ./docs", shellwords.POSIX)
	if checkProtectedDeletion(parsed2.Invocations, func(rule, string, string) {}) {
		t.Fatal("expected complete=false when first command is non-inert")
	}

	// Inert ls followed by rm keeps complete=true.
	parsed3 := shellwords.Parse("ls -la && rm ./tmp.txt", shellwords.POSIX)
	if !checkProtectedDeletion(parsed3.Invocations, func(rule, string, string) {}) {
		t.Fatal("expected complete=true for inert ls && literal rm")
	}
}

func TestNpmSortedFlagLookupMatchesLinearScan(t *testing.T) {
	refKind := func(token string) npmOptionKind {
		var walk func(string) npmOptionKind
		walk = func(tok string) npmOptionKind {
			base := tok
			if eq := strings.IndexByte(base, '='); eq >= 0 {
				base = base[:eq]
			}
			if !strings.HasPrefix(base, "--") {
				return npmOptionUnknown
			}
			if strings.HasPrefix(base, "--no-") {
				if walk("--"+strings.TrimPrefix(base, "--no-")) == npmOptionBoolean {
					return npmOptionBoolean
				}
				return npmOptionUnknown
			}
			if _, ok := npmBooleanConfigFlags[base]; ok {
				return npmOptionBoolean
			}
			if _, ok := npmValueConfigFlags[base]; ok {
				return npmOptionValue
			}
			var cand npmOptionKind
			count := 0
			for flag := range npmBooleanConfigFlags {
				if strings.HasPrefix(flag, base) {
					cand = npmOptionBoolean
					count++
				}
			}
			for flag := range npmValueConfigFlags {
				if strings.HasPrefix(flag, base) {
					cand = npmOptionValue
					count++
				}
			}
			if count == 1 {
				return cand
			}
			return npmOptionUnknown
		}
		return walk(token)
	}
	refResolved := func(base string, want npmOptionKind) string {
		if !strings.HasPrefix(base, "--") {
			return ""
		}
		target := npmValueConfigFlags
		if want == npmOptionBoolean {
			target = npmBooleanConfigFlags
		} else if want != npmOptionValue {
			return ""
		}
		if _, ok := target[base]; ok {
			return base
		}
		res := ""
		count := 0
		for flag := range target {
			if strings.HasPrefix(flag, base) {
				res, count = flag, count+1
			}
		}
		if count == 1 {
			return res
		}
		return ""
	}
	tokens := []string{
		"", "-", "--", "-f", "-c", "-fc", "-cf", "--dry-run", "--dry", "--no-dry", "--no-dry-run",
		"--reg", "--registr", "--registry", "--registry=https://x", "--no-registry", "--diff", "--diff-",
		"--unknown-flag", "--zzz", "--a", "--b", "--c", "--browser", "--color", "--color=always",
		"publish", "help", "--help", "--usage", "--usag", "--no-usag",
	}
	for flag := range npmBooleanConfigFlags {
		tokens = append(tokens, flag, flag[:max(3, len(flag)-2)], "--no-"+strings.TrimPrefix(flag, "--"))
	}
	for flag := range npmValueConfigFlags {
		tokens = append(tokens, flag, flag[:max(3, len(flag)-2)], flag+"=val")
	}
	for _, tok := range tokens {
		if got, want := npmLongOptionKind(tok), refKind(tok); got != want {
			t.Errorf("npmLongOptionKind(%q) = %v, want %v", tok, got, want)
		}
		base := tok
		if eq := strings.IndexByte(base, '='); eq >= 0 {
			base = base[:eq]
		}
		for _, kind := range []npmOptionKind{npmOptionBoolean, npmOptionValue, npmOptionUnknown} {
			if got, want := npmResolvedLongName(base, kind), refResolved(base, kind); got != want {
				t.Errorf("npmResolvedLongName(%q, %v) = %q, want %q", base, kind, got, want)
			}
		}
		wantUnknown := strings.HasPrefix(tok, "-") && tok != "-" && tok != "--" &&
			!npmFixedAlias(tok) && !npmBooleanConfigFlag(tok) && !consumesNpmValue(tok) &&
			tok != "--browser" && !strings.HasPrefix(tok, "--color")
		if got := npmUnknownOption(tok); got != wantUnknown {
			t.Errorf("npmUnknownOption(%q) = %v, want %v", tok, got, wantUnknown)
		}
	}
}

func BenchmarkScanThreatPatternBankFlowSH64KB(b *testing.B) {
	data, err := os.ReadFile("../shellwords/testdata/flow.sh")
	if err != nil {
		b.Fatal(err)
	}
	raw := string(data)
	var sb strings.Builder
	for sb.Len() < 64<<10 {
		sb.WriteString(raw)
		sb.WriteByte('\n')
	}
	texts := []string{sb.String()}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		scanThreatPatternBank(texts, true, false, func(rule, string, string) {})
	}
}

func BenchmarkNpmFlagLookup(b *testing.B) {
	parsed := shellwords.Parse("npm --unknown-one --unknown-two --dry --registr https://example.test --no-prog publish", shellwords.POSIX)
	words := parsed.Invocations[0].Words
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = readNpm(words)
	}
}

func TestGhStripQuotesMatchesReference(t *testing.T) {
	refDQ := regexp.MustCompile(`"(?:\\.|[^"\\])*"`)
	refSQ := regexp.MustCompile(`'[^']*'`)
	cases := []string{
		"",
		`"`,
		`"\`,
		`\"`,
		`\"\"\"`,
		`\"\"\"\"`,
		`\"\"\"\"a"`,
		`""\"\"`,
		`\"\\`,
		`"\\"`,
		`"\\""b"`,
		`"\\\"a"`,
		`"\\\"`,
		`"\\\\`,
		`"\\\\\`,
		"\"\\\n\"",
		"\"\\\n\"b\"",
		"\"\\\"\\\n\"b\"",
		"\"\\\\\\\"\\\n\"b\"",
		"\"\\\\\"\\\n\"b\"",
		"\"\n\"b\"",
		"\"\\\"\n\"b\"",
		"\"\\\\\"\n\"b\"",
		"\"\\\"\\\"\\\n\\\"\\\"\\\n\"ok\"\"",
		`"\"\"\\"`,
		`"\"\"\\`,
		`'\"\"\"'`,
		`"\\é"`,
		`"\é"`,
		`"\é"x"`,
		`"\é`,
		"\"\\é\\\n\"ok\"",
		`gh pr create --draft`,
		`gh pr create --title "feat: \"quoted\"" --body 'single quoted' --draft`,
		`gh pr create --body 'a"b' --title "c"`,
		`gh pr create --title "unclosed`,
		`gh pr create --title 'unclosed`,
		`gh pr create --title "escape at end\`,
		"gh pr create --title \"backslash newline\\\nstill\"",
		`gh pr create --title "a\\""b" 'c''d'`,
		`gh --repo owner/repo pr create --title "x" -- --draft`,
	}
	// Exhaustively check every string of length 0..6 over the four-byte
	// alphabet that exercises every branch of ghStripDoubleQuotes.
	alpha4 := []byte{'"', '\\', '\n', 'a'}
	var buf [6]byte
	for length := 0; length <= 6; length++ {
		total := 1
		for range length {
			total *= len(alpha4)
		}
		for n := range total {
			v := n
			for k := 0; k < length; k++ {
				buf[k] = alpha4[v%len(alpha4)]
				v /= len(alpha4)
			}
			s := string(buf[:length])
			if got, want := ghStripDoubleQuotes(s), refDQ.ReplaceAllString(s, ""); got != want {
				t.Fatalf("ghStripDoubleQuotes(%q) = %q, want %q", s, got, want)
			}
		}
	}
	rng := rand.New(rand.NewSource(7))
	alphabet := []string{`"`, `'`, `\`, "a", " ", "\n", "é", "--draft"}
	for range 1000 {
		var sb strings.Builder
		for range 1 + rng.Intn(48) {
			sb.WriteString(alphabet[rng.Intn(len(alphabet))])
		}
		cases = append(cases, sb.String())
	}
	for _, s := range cases {
		if got, want := ghStripDoubleQuotes(s), refDQ.ReplaceAllString(s, ""); got != want {
			t.Errorf("ghStripDoubleQuotes(%q) = %q, want %q", s, got, want)
		}
		got := ghStripQuotes(s)
		want := refSQ.ReplaceAllString(refDQ.ReplaceAllString(s, ""), "")
		if got != want {
			t.Errorf("ghStripQuotes(%q) = %q, want %q", s, got, want)
		}
	}
	if n := testing.AllocsPerRun(100, func() {
		if ghStripQuotes("gh pr create --draft") != "gh pr create --draft" {
			t.Fatal("unexpected change")
		}
	}); n != 0 {
		t.Errorf("ghStripQuotes allocated %v times on quote-free input, want 0", n)
	}
}

func FuzzGhStripDoubleQuotes(f *testing.F) {
	refDQ := regexp.MustCompile(`"(?:\\.|[^"\\])*"`)
	for _, seed := range []string{
		"", `"`, `"\`, `\"`, `\"\"\"`, `"\\"`, `"\\\"`, "\"\\\n\"b\"",
		"\"\\\"\\\n\"b\"", "\"\\\"\n\"b\"", `"\\é"`, `"\é`, `'\"\"\"'`,
	} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, s string) {
		if got, want := ghStripDoubleQuotes(s), refDQ.ReplaceAllString(s, ""); got != want {
			t.Fatalf("ghStripDoubleQuotes(%q) = %q, want %q", s, got, want)
		}
	})
}

// TestGhStripDoubleQuotesLinearTime verifies that repeated escaped double
// quotes in an unclosed or backslash-newline-terminated region scale linearly
// rather than rescanning the suffix for every intermediate quote.
func TestGhStripDoubleQuotesLinearTime(t *testing.T) {
	cases := []struct {
		name string
		make func(n int) (in, want string)
	}{
		{
			name: "single-quoted repeated escaped double quotes",
			make: func(n int) (string, string) {
				s := "gh pr create --body '" + strings.Repeat(`\"`, n) + "' --draft"
				return s, s
			},
		},
		{
			name: "repeated escaped double quotes before backslash-newline",
			make: func(n int) (string, string) {
				prefix := strings.Repeat(`\"`, n) + "\\\n"
				return prefix + `"ok"`, prefix
			},
		},
		{
			name: "repeated escaped double quotes before trailing backslash",
			make: func(n int) (string, string) {
				s := strings.Repeat(`\"`, n) + `\`
				return s, s
			},
		},
	}
	check := func(name string, prepare func(int) func()) {
		t.Helper()
		short, long := prepare(1000), prepare(16000)
		// Pair adjacent batches so both sizes see similar runner load. The
		// median keeps a scheduling pause in either half from deciding the test.
		var ratios [5]float64
		for i := range ratios {
			small := batchTime(t, short)
			large := batchTime(t, long)
			ratios[i] = float64(large) / float64(small)
		}
		slices.Sort(ratios[:])
		t.Logf("%s: n=16000 / n=1000 ratios %.1f", name, ratios)
		if median := ratios[len(ratios)/2]; median > 64 {
			t.Errorf("%s: median ratio %.1fx, want <= 64x", name, median)
		}
	}
	for _, tc := range cases {
		check(tc.name, func(n int) func() {
			in, want := tc.make(n)
			return func() {
				if got := ghStripDoubleQuotes(in); got != want {
					t.Fatalf("%s (n=%d): unexpected result len=%d want=%d", tc.name, n, len(got), len(want))
				}
			}
		})
	}
	check("ghEffectiveSegment repeated escaped double quotes", func(n int) func() {
		seg := "gh pr create --body '" + strings.Repeat(`\"`, n) + "' --draft"
		return func() {
			if got := ghEffectiveSegment(seg); got != "gh pr create --body  --draft" {
				t.Fatalf("ghEffectiveSegment (n=%d) = %q, want %q", n, got, "gh pr create --body  --draft")
			}
		}
	})
}

func TestStripHeredocsCacheAndNonHeredocGate(t *testing.T) {
	var cmdLines []string
	for i := range 200 {
		cmdLines = append(cmdLines, fmt.Sprintf("git status --short && echo step %d && ls -la ./src", i))
	}
	cmdLines = append(cmdLines, "cat <<'EOF'", "rm -rf /", "EOF")
	command := strings.Join(cmdLines, "\n")
	text := "Bash " + encodeCompactCommand(command)
	invs := shellwords.Parse(command, shellwords.POSIX).Invocations

	var cache runCache
	cache.init(invs)

	bank := stripHeredocsForWithCache(text, command, invs, true, &cache)
	if strings.Contains(bank, "rm -rf /") {
		t.Fatal("catTee=true strip failed to remove quoted cat heredoc body")
	}
	if cache.heredoc == nil || !cache.heredoc.canStrip {
		t.Fatal("expected runCache.heredoc to be populated")
	}
	// catTee=false must keep cat heredoc bodies intact while reusing cache.heredoc.
	gh := stripHeredocsForWithCache(text, command, invs, false, &cache)
	if gh != text {
		t.Fatal("catTee=false should return original text unchanged when no commit heredoc is present")
	}

	// Negative: an unquoted heredoc with active substitution must stay visible.
	activeCmd := "cat <<EOF\n$(rm -rf /)\nEOF"
	activeText := "Bash " + encodeCompactCommand(activeCmd)
	activeInvs := shellwords.Parse(activeCmd, shellwords.POSIX).Invocations
	if got := stripHeredocsFor(activeText, activeCmd, activeInvs, true); !strings.Contains(got, "rm -rf /") {
		t.Fatal("unquoted active substitution heredoc body was stripped")
	}
}

func BenchmarkStripHeredocs200Lines(b *testing.B) {
	var cmdLines []string
	for i := range 200 {
		cmdLines = append(cmdLines, fmt.Sprintf("git status --short && echo step %d && ls -la ./src", i))
	}
	cmdLines = append(cmdLines, "cat <<'EOF'", "hello world", "EOF")
	command := strings.Join(cmdLines, "\n")
	text := "Bash " + encodeCompactCommand(command)
	invs := shellwords.Parse(command, shellwords.POSIX).Invocations
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		var cache runCache
		cache.init(invs)
		_ = stripHeredocsForWithCache(text, command, invs, true, &cache)
		_ = stripHeredocsForWithCache(text, command, invs, false, &cache)
	}
}

func BenchmarkGhEffectiveSegment(b *testing.B) {
	seg := `gh --repo owner/repo pr create --title "feat: add policy parity for gh" --body 'long body text with details' --draft`
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = ghEffectiveSegment(seg)
	}
}

// Keep argv import exercised if needed for direct spec assertions.
var _ = argv.ArityFlag
