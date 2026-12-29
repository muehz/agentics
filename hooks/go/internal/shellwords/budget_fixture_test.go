package shellwords

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"testing"
)

type budgetFixture struct {
	family          string
	nominal, actual int
	text            string
	block           [][]string
	blocks          int
}

func budgetFixtures() []budgetFixture {
	// One whole 543-byte benign block, including commands inside substitutions.
	benign := [][]string{
		{"set", "-eu"}, {"for", "item", "in", "alpha", "beta", "gamma"}, {"count", "+", "1"},
		{"echo", "item $item of $count"}, {"done"}, {"[", "-n", "${name:-}", "]"}, {"[", "$count", "-gt", "2", "]"},
		{"printf", "%s\\n", "$name"}, {"sed", "-e", "s/a/b/"}, {"grep", "-c", "b"}, {"fi"},
		{"report"}, {"local", "label=$1"}, {"echo", "report: $label"}, {"report", "summary"},
		{"echo", "hello"}, {"tr", "a-z", "A-Z"}, {"[[", "$value", "==", "HELLO", "]]"}, {"echo", "ok"}, {"fi"},
		{"cat"}, {"git", "status", "--short"}, {"ls", "-la", "./docs"}, {"head", "-n", "3"}, {"echo", "done"},
	}
	var fixtures []budgetFixture
	for i, n := range []int{16 << 10, 32 << 10, 64 << 10} {
		body := strings.Repeat("q", n)
		size := []int{16833, 33123, 65703}[i]
		fixtures = append(fixtures,
			budgetFixture{"benign", n, size, benignScriptBody(n), benign, size / 543},
			budgetFixture{"quotes", n, n + 25, "echo \"$(printf '%s' '" + body + "')\"\n", [][]string{{"echo", "$(printf '%s' '" + body + "')"}, {"printf", "%s", body}}, 1},
			budgetFixture{"heredoc", n, n + 17, "cat <<'END'\n" + strings.Repeat("a", n) + "\nEND\n", [][]string{{"cat"}}, 1},
		)
	}
	return fixtures
}

func (f budgetFixture) check(res Result, hits []textHit) error {
	if len(f.text) != f.actual {
		return fmt.Errorf("got %d bytes, want %d", len(f.text), f.actual)
	}
	if len(res.Invocations) == 0 {
		return fmt.Errorf("no invocations")
	}
	if len(res.Scripts) != 1 || res.Scripts[0].Bytes != f.actual || res.Scripts[0].Text != f.text {
		return fmt.Errorf("wrong script")
	}
	if want := len(f.block) * f.blocks; len(res.Invocations) != want {
		return fmt.Errorf("got %d invocations, want %d", len(res.Invocations), want)
	}
	for i, inv := range res.Invocations {
		want := f.block[i%len(f.block)]
		if inv.Reason != (Refusal{}) || len(inv.Words) != len(want) {
			return fmt.Errorf("unexpected invocation %d", i)
		}
		for j, word := range inv.Words {
			if word.Text != want[j] {
				return fmt.Errorf("wrong word %d in invocation %d", j, i)
			}
		}
	}
	if len(hits) != 0 {
		return fmt.Errorf("unexpected scan hits")
	}
	return nil
}

// TestBudgetFixtureRejectsEmptyParse checks that skipping all invocations invalidates a measurement.
func TestBudgetFixtureRejectsEmptyParse(t *testing.T) {
	f := budgetFixtures()[0]
	if err := f.check(Result{}, nil); err == nil || err.Error() != "no invocations" {
		t.Fatalf("empty parse: %v", err)
	}
}

const budgetRepetitions = 10

func (f budgetFixture) prefix(revision string, run int, operation string) string {
	return fmt.Sprintf("AGX_CALIBRATION\t%s\t%d\t%s\t%s\t%s\t%s\t%d\t%d\t%s\t%d\t", revision, run, runtime.GOOS, runtime.GOARCH, runtime.Version(), f.family, f.nominal, f.actual, operation, budgetRepetitions)
}

func calibrationRevision(t *testing.T) string {
	t.Helper()
	revision := os.Getenv("AGX_CALIBRATION_REVISION")
	if !regexp.MustCompile("^[0-9a-f]{40}$").MatchString(revision) || os.Getenv("CGO_ENABLED") != "0" || os.Getenv("GOFLAGS") != "" || testing.CoverMode() != "" || !testing.Verbose() {
		t.Fatal("calibration requires a full revision, CGO_ENABLED=0, empty GOFLAGS and verbose uninstrumented tests")
	}
	return revision
}

// TestBudgetCalibration checks fixture decisions before and after any allocation measurements.
func TestBudgetCalibration(t *testing.T) {
	raw, collect := os.LookupEnv("AGX_CALIBRATION_RUN")
	_, requested := os.LookupEnv("AGX_CALIBRATION_REVISION")
	run, err := strconv.Atoi(raw)
	var revision string
	if collect || requested {
		revision = calibrationRevision(t)
		if err != nil || run < 1 || run > 5 {
			t.Fatal("expected calibration run 1..5")
		}
	}
	for _, f := range budgetFixtures() {
		// The parser reads fixture text only through the in-memory reader.
		opts := ScriptOptions{Reader: fakeReader{"/ws/s.sh": {Text: f.text, Bytes: len(f.text)}}, Context: provenPOSIX, Cwd: "/ws"}
		var res Result
		var hits []textHit
		parse := func() { res = ParseScripts(context.Background(), "bash /ws/s.sh", POSIX, opts) }
		scan := func() { hits = scanTextConstructs(f.text) }
		parse()
		scan()
		if err := f.check(res, hits); err != nil {
			t.Fatalf("%s/%d: %v", f.family, f.nominal, err)
		}
		if collect {
			for _, op := range []struct {
				name    string
				measure func()
			}{{"parse", parse}, {"scan", scan}} {
				allocs := testing.AllocsPerRun(budgetRepetitions, op.measure)
				if err := f.check(res, hits); err != nil {
					t.Fatalf("%s/%d %s: %v", f.family, f.nominal, op.name, err)
				}
				fmt.Printf("%s%.0f\n", f.prefix(revision, run, op.name), allocs)
			}
		}
	}
}

// A successful go test with an unmatched -run filter produces no samples.
// Check the transcript of each process independently, including participation.
func checkBudgetProcess(log, revision string, run int) error {
	expected := map[string]bool{}
	// Keep the roster independent of the generator so dropping a fixture
	// cannot also remove the obligation to report it.
	for i, n := range []int{16384, 32768, 65536} {
		for family, size := range map[string]int{"benign": []int{16833, 33123, 65703}[i], "quotes": n + 25, "heredoc": n + 17} {
			for _, op := range []string{"parse", "scan"} {
				key := fmt.Sprintf("AGX_CALIBRATION\t%s\t%d\t%s\t%s\t%s\t%s\t%d\t%d\t%s\t10\t", revision, run, runtime.GOOS, runtime.GOARCH, runtime.Version(), family, n, size, op)
				expected[key] = false
			}
		}
	}
	started, passed := false, false
	for line := range strings.SplitSeq(strings.ReplaceAll(log, "\r\n", "\n"), "\n") {
		switch {
		case line == "=== RUN   TestBudgetCalibration":
			if started {
				return fmt.Errorf("duplicate test")
			}
			started = true
		case strings.HasPrefix(line, "--- SKIP:"):
			return fmt.Errorf("skipped test")
		case strings.HasPrefix(line, "--- PASS: TestBudgetCalibration ("):
			if !started || passed {
				return fmt.Errorf("unexpected test result")
			}
			passed = true
		case strings.HasPrefix(line, "AGX_CALIBRATION"):
			if !started || passed {
				return fmt.Errorf("sample outside test")
			}
			index := strings.LastIndexByte(line, '\t') + 1
			key := line[:index]
			seen, ok := expected[key]
			if !ok {
				return fmt.Errorf("unexpected sample or metadata")
			}
			if seen {
				return fmt.Errorf("duplicate sample")
			}
			if _, err := strconv.ParseUint(line[index:], 10, 64); err != nil {
				return fmt.Errorf("invalid allocation count")
			}
			expected[key] = true
		case started && !passed && line != "":
			return fmt.Errorf("unexpected calibration output")
		}
	}
	if !passed {
		return fmt.Errorf("missing TestBudgetCalibration pass")
	}
	for key, seen := range expected {
		if !seen {
			return fmt.Errorf("missing sample %s", key)
		}
	}
	return nil
}

func checkBudgetEvidence(dir, revision string) error {
	for run := 1; run <= 5; run++ {
		data, err := os.ReadFile(filepath.Join(dir, fmt.Sprintf("run-%d.log", run)))
		if err != nil {
			return fmt.Errorf("cannot read process %d: %w", run, err)
		}
		if err := checkBudgetProcess(string(data), revision, run); err != nil {
			return fmt.Errorf("process %d: %w", run, err)
		}
	}
	return nil
}

// TestBudgetEvidence requires complete samples from five processes when calibration logs are supplied.
func TestBudgetEvidence(t *testing.T) {
	if dir, ok := os.LookupEnv("AGX_CALIBRATION_DIR"); ok {
		if err := checkBudgetEvidence(dir, calibrationRevision(t)); err != nil {
			t.Fatal(err)
		}
		fmt.Println("Validated five calibration processes")
	}
}

// TestBudgetEvidenceControls checks rejection of incomplete, duplicate and malformed calibration records.
func TestBudgetEvidenceControls(t *testing.T) {
	dir := t.TempDir()
	revision := strings.Repeat("a", 40)
	var log, row string
	for run := 1; run <= 5; run++ {
		log = "=== RUN   TestBudgetCalibration\n"
		for _, f := range budgetFixtures() {
			for _, op := range []string{"parse", "scan"} {
				row = f.prefix(revision, run, op) + "0\n"
				log += row
			}
		}
		log += "--- PASS: TestBudgetCalibration (0.01s)\n"
		if run == 5 {
			if err := checkBudgetEvidence(dir, revision); err == nil || !strings.Contains(err.Error(), "cannot read process 5") {
				t.Fatalf("missing process: %v", err)
			}
		}
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("run-%d.log", run)), []byte(log), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := checkBudgetEvidence(dir, revision); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ name, broken, want string }{
		{"no-op", "PASS\n", "missing TestBudgetCalibration pass"},
		{"skip", strings.Replace(log, "--- PASS:", "--- SKIP:", 1), "skipped test"},
		{"missing pass", strings.Split(log, "--- PASS:")[0], "missing TestBudgetCalibration pass"},
		{"duplicate", strings.Replace(log, row, row+row, 1), "duplicate sample"},
		{"missing", strings.Replace(log, row, "", 1), "missing sample"},
		{"unknown", strings.Replace(log, "heredoc", "unknown", 1), "unexpected sample or metadata"},
		{"metadata", strings.Replace(log, revision, "", 1), "unexpected sample or metadata"},
		{"wrong run", strings.Replace(log, "\t5\t", "\t4\t", 1), "unexpected sample or metadata"},
		{"allocations", strings.Replace(log, "\t0\n", "\t\n", 1), "invalid allocation count"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := checkBudgetProcess(tc.broken, revision, 5); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("want %q, got %v", tc.want, err)
			}
		})
	}
}
