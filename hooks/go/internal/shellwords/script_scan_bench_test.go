package shellwords

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hosttest"
	"github.com/muehz/agentics/hooks/go/internal/pathshape"
)

// benignScriptBody returns at least n bytes of varied benign shell: assignments, tests, loops, substitutions, a
// function with an unshadowed name, here-documents and comments, none of which any guard refuses.
func benignScriptBody(n int) string {
	block := []string{
		"#!/usr/bin/env bash",
		"set -eu",
		"# note: nothing here changes the environment",
		"count=0",
		"for item in alpha beta gamma; do",
		"  count=$((count + 1))",
		"  echo \"item $item of $count\"",
		"done",
		"if [ -n \"${name:-}\" ] && [ \"$count\" -gt 2 ]; then",
		"  printf '%s\\n' \"$name\" | sed -e 's/a/b/' | grep -c b",
		"fi",
		"report() {",
		"  local label=$1",
		"  echo \"report: $label\"",
		"}",
		"report summary",
		"value=$(echo hello | tr a-z A-Z)",
		"if [[ \"$value\" == HELLO ]]; then echo ok; fi",
		"cat <<'EOF'",
		"usage: tool [--flag] file",
		"EOF",
		"git status --short",
		"ls -la ./docs | head -n 3",
		"echo done # trailing comment",
		"",
	}
	var b strings.Builder
	for b.Len() < n {
		for _, l := range block {
			b.WriteString(l)
			b.WriteByte('\n')
		}
	}
	return b.String()
}

func benchParse(b *testing.B, text string) {
	files := fakeReader{"/ws/s.sh": {Text: text, Bytes: len(text)}}
	b.SetBytes(int64(len(text)))
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		res := ParseScripts(context.Background(), "bash /ws/s.sh", POSIX, ScriptOptions{Reader: files, Context: provenPOSIX, Cwd: "/ws"})
		if len(res.Invocations) == 0 {
			b.Fatal("no invocations")
		}
	}
}

func BenchmarkParseScripts64KiB(b *testing.B) { benchParse(b, benignScriptBody(64<<10)) }
func BenchmarkParseScripts16KiB(b *testing.B) { benchParse(b, benignScriptBody(16<<10)) }

func BenchmarkParseScriptsFlow(b *testing.B) {
	data, err := os.ReadFile(filepath.Join(hosttest.Checkout(b), "hooks", "go", "internal", "shellwords", "testdata", "flow.sh"))
	if err != nil {
		b.Skip(err)
	}
	benchParse(b, strings.ReplaceAll(string(data), "\r", ""))
}

func BenchmarkScanTextConstructs64KiB(b *testing.B) {
	text := benignScriptBody(64 << 10)
	b.SetBytes(int64(len(text)))
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		scanTextConstructs(text)
	}
}

func BenchmarkCompoundWithDirectoryChange(b *testing.B) {
	text := benignScriptBody(16 << 10)
	b.SetBytes(int64(len(text)))
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		_ = compoundWithDirectoryChange(text)
	}
}

func BenchmarkExecutableName(b *testing.B) {
	names := []string{"/usr/bin/git.exe", `C:\Windows\System32\cmd.EXE`, "bash", "./scripts/deploy.sh"}
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		_ = ExecutableName(names[i%len(names)])
	}
}

func BenchmarkNormalizeLeadingDashes(b *testing.B) {
	flags := []string{"-Path", "--Force", "-LiteralPath:C:/tmp", "\u2013Force"}
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		f := flags[i%len(flags)]
		if isUnquotedFlagHead(f) {
			_ = normalizeLeadingDashes(f)
		}
	}
}

func BenchmarkOwnRedirects(b *testing.B) {
	res := Parse(`cat > "$TMPDIR/draft.md" <<'EOF' 3>&1`, POSIX)
	inv := res.Invocations[0]
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		redirs, complete := inv.OwnRedirects()
		if !complete || len(redirs) != 3 {
			b.Fatalf("redirs=%d complete=%v", len(redirs), complete)
		}
	}
}

func BenchmarkParsePowerShellScript(b *testing.B) {
	block := strings.Join([]string{
		"# benign powershell script",
		"$items = @('alpha', 'beta', 'gamma')",
		"Write-Output 'starting build'",
		"Get-ChildItem -Path ./docs -Filter '*.md' | Select-Object -First 5",
		"Get-Content -LiteralPath ./README.md | Select-String -Pattern 'Agentics'",
		"git status --short",
		"",
	}, "\n")
	var sb strings.Builder
	for sb.Len() < 16<<10 {
		sb.WriteString(block)
	}
	text := sb.String()
	files := fakeReader{"/ws/s.ps1": {Text: text, Bytes: len(text)}}
	b.SetBytes(int64(len(text)))
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		res := ParseScripts(context.Background(), "pwsh -File /ws/s.ps1", PowerShell, ScriptOptions{
			Reader:  files,
			Context: ExecutionContext{Dialect: PowerShell, Proven: true},
			Cwd:     "/ws",
			Host:    pathshape.For("linux"),
		})
		if len(res.Scripts) != 1 || len(res.Invocations) == 0 {
			b.Fatalf("scripts=%d invocations=%d", len(res.Scripts), len(res.Invocations))
		}
	}
}

func BenchmarkScanParamsArithLookahead(b *testing.B) {
	text := strings.Repeat("$(( 'x))' ", 10000)
	b.SetBytes(int64(len(text)))
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		_, _ = scanParams(text)
	}
}

func BenchmarkScanParamsManyHeredocsOneLine(b *testing.B) {
	text := "cat" + strings.Repeat(" <<A", 10000) + "\n" + strings.Repeat("A\n", 10000)
	b.SetBytes(int64(len(text)))
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		_, _ = scanParams(text)
	}
}
