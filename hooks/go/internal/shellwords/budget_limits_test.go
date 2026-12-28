package shellwords

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"testing"
)

// A run references a complete set of measured counts. Identical processes
// share a set so that every counter has a single place to review.
type budgetBaseline struct {
	Runs    map[string][]string
	Samples map[string]map[string]budgetCounts
}

type budgetCounts map[string]int64

// A JSON null must not become a measured zero.
func (c *budgetCounts) UnmarshalJSON(data []byte) error {
	var fields map[string]*int64
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	*c = make(budgetCounts, len(fields))
	for name, n := range fields {
		if n == nil || *n < 0 {
			return fmt.Errorf("invalid count for %s", name)
		}
		(*c)[name] = *n
	}
	return nil
}

// Only the field names and input length come from the current invocation.
// Even zero-valued counters must appear in every reviewed sample.
func (b budgetBaseline) limits(id string, got budgetCounts) (budgetCounts, error) {
	limits := make(budgetCounts)
	for _, platform := range []string{"windows/amd64", "linux/amd64", "darwin/arm64"} {
		runs := b.Runs[platform]
		if len(runs) != 5 {
			return nil, fmt.Errorf("%s: expected five runs, got %d", platform, len(runs))
		}
		first := b.Samples[runs[0]][id]
		for i, key := range runs {
			row := b.Samples[key][id]
			if row == nil {
				return nil, fmt.Errorf("%s run %d: missing fixture %s", platform, i+1, id)
			}
			for name := range got {
				n, ok := row[name]
				if !ok {
					return nil, fmt.Errorf("%s run %d %s: missing dimension %s", platform, i+1, id, name)
				}
				if name == "actualBytes" && n != got[name] {
					return nil, fmt.Errorf("%s actualBytes mismatch: observed=%d expected=%d", id, got[name], n)
				}
				if name != "allocations" && n != first[name] {
					return nil, fmt.Errorf("%s run %d %s: unstable work %s (%d vs %d)", platform, i+1, id, name, n, first[name])
				}
				limits[name] = max(limits[name], n)
			}
			if len(row) != len(got) {
				return nil, fmt.Errorf("%s: unexpected baseline dimension", id)
			}
		}
	}
	// AllocsPerRun reports whole numbers. Add ceil(max/10) without
	// rounding an exact multiple of ten up again.
	limits["allocations"] += (limits["allocations"] + 9) / 10
	return limits, nil
}

func checkBudget(id string, got, limits budgetCounts) error {
	var excess []error
	for name, limit := range limits {
		if n, ok := got[name]; !ok {
			return fmt.Errorf("%s: missing observation %s", id, name)
		} else if n > limit {
			excess = append(excess, fmt.Errorf("%s %s observed=%d limit=%d", id, name, n, limit))
		}
	}
	return errors.Join(excess...)
}

// Walk the counter structs after measurement. A newly added counter must
// have a reviewed baseline before it can pass, including nested pass fields.
func measuredCounts(f budgetFixture, allocations float64, work any) budgetCounts {
	counts := budgetCounts{"actualBytes": int64(len(f.text)), "allocations": int64(allocations)}
	var collect func(string, reflect.Value)
	collect = func(prefix string, v reflect.Value) {
		for i := 0; i < v.NumField(); i++ {
			field := v.Field(i)
			name := prefix + v.Type().Field(i).Name
			if field.Kind() == reflect.Struct {
				collect(name+".", field)
			} else {
				counts[name] = field.Int()
			}
		}
	}
	collect("", reflect.ValueOf(work))
	return counts
}

func TestWorkBudgets(t *testing.T) {
	if raceSlowdown != 1 || testing.CoverMode() != "" {
		t.Skip("allocation budgets require a separate uninstrumented test process")
	}
	raw, err := os.ReadFile("testdata/work-budgets.json")
	if err != nil {
		t.Fatal(err)
	}
	var baseline budgetBaseline
	if err := json.Unmarshal(raw, &baseline); err != nil {
		t.Fatal(err)
	}

	seen := make(map[string]bool)
	for _, f := range budgetFixtures() {
		const command = "bash /ws/s.sh"
		opts := parserFixtureOptions(f)
		var result Result
		parseAllocs := testing.AllocsPerRun(budgetRepetitions, func() {
			result = ParseScripts(context.Background(), command, POSIX, opts)
		})
		var hits []textHit
		scan := func() { hits = scanTextConstructs(f.text) }
		scanAllocs := testing.AllocsPerRun(budgetRepetitions, scan)
		if err := f.check(result, hits); err != nil {
			t.Fatalf("%s/%d: %v", f.family, f.nominal, err)
		}
		observed, parser := parseWithWork(command, opts)
		var scanner scannerWork
		if !reflect.DeepEqual(observed, result) || !slices.Equal(scanTextConstructsWithWork(f.text, &scanner), hits) {
			t.Fatalf("%s/%d: observation changed decisions", f.family, f.nominal)
		}
		for op, counts := range map[string]budgetCounts{
			"parse": measuredCounts(f, parseAllocs, parser),
			"scan":  measuredCounts(f, scanAllocs, scanner),
		} {
			id := fmt.Sprintf("%s/%d/%s", f.family, f.nominal, op)
			if seen[id] {
				t.Fatalf("duplicate fixture %s", id)
			}
			seen[id] = true
			limits, err := baseline.limits(id, counts)
			if err != nil {
				t.Fatal(err)
			}
			if err := checkBudget(id, counts, limits); err != nil {
				t.Error(err)
			}
			if id == "benign/16384/scan" {
				checkScanControls(t, f, id, counts, limits)
			}
		}
	}
	if len(seen) != 18 {
		t.Fatalf("checked %d operations, want 18", len(seen))
	}
	if !seen["benign/16384/scan"] {
		t.Fatal("missing scan control fixture")
	}
	if !t.Failed() {
		t.Log("Checked 18 work budgets")
	}
}

func checkScanControls(t *testing.T, f budgetFixture, id string, ordinary, limits budgetCounts) {
	t.Helper()
	// Retain one distinct object per call, including warmup. Grow no
	// container inside the measurement and keep the scan decision unchanged.
	retained := make([]*byte, 0, budgetRepetitions+1)
	measure := func(escape bool) int64 {
		return int64(testing.AllocsPerRun(budgetRepetitions, func() {
			if hits := scanTextConstructs(f.text); len(hits) != 0 {
				t.Fatal("scan control changed decision")
			}
			if escape {
				retained = append(retained, new(byte))
			}
		}))
	}
	broken := maps.Clone(ordinary)
	broken["allocations"] = measure(true)
	runtime.KeepAlive(retained)
	err := checkBudget(id, broken, limits)
	if broken["allocations"] <= ordinary["allocations"] || err == nil || !strings.Contains(err.Error(), id+" allocations observed=") {
		t.Fatalf("%s: escaping allocation went undetected: %d -> %d, error=%v", id, ordinary["allocations"], broken["allocations"], err)
	}
	restored := measure(false)
	if restored != 0 || limits["allocations"] != 0 {
		t.Fatalf("%s: restored allocations=%d limit=%d, want zero", id, restored, limits["allocations"])
	}
	t.Logf("escaping allocation rejected: %v, restored=%d", err, restored)

	var work scannerWork
	repeated := testing.AllocsPerRun(budgetRepetitions, func() {
		work = scannerWork{}
		for range 2 {
			if hits := scanTextConstructsWithWork(f.text, &work); len(hits) != 0 {
				t.Fatal("rescan changed decision")
			}
		}
	})
	err = checkBudget(id, measuredCounts(f, repeated, work), limits)
	if repeated != 0 || err == nil || !strings.Contains(err.Error(), id+" physicalBytes observed=") {
		t.Fatalf("%s: rescan allocations=%g, error=%v", id, repeated, err)
	}
	t.Logf("rescan rejected: %s physicalBytes observed=%d limit=%d allocations=%g", id, work.physicalBytes, limits["physicalBytes"], repeated)
}

func TestWorkBudgetControls(t *testing.T) {
	const id = "synthetic/16384/scan"
	sample := budgetCounts{"actualBytes": 16401, "allocations": 0, "lineScans": 3, "joinedBytes": 0}
	baseline := budgetBaseline{
		Runs: map[string][]string{
			"windows/amd64": {"a", "a", "a", "a", "a"},
			"linux/amd64":   {"a", "a", "a", "a", "a"},
			"darwin/arm64":  {"a", "a", "a", "a", "a"},
		},
		Samples: map[string]map[string]budgetCounts{"a": {id: sample}},
	}
	requireError := func(err error, want string) {
		t.Helper()
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("want %q, got %v", want, err)
		}
	}
	check := func(got budgetCounts) error {
		limits, err := baseline.limits(id, got)
		if err != nil {
			return err
		}
		return checkBudget(id, got, limits)
	}
	if err := check(sample); err != nil {
		t.Fatal(err)
	}
	for name, n := range sample {
		broken := maps.Clone(sample)
		broken[name]++
		if name == "actualBytes" {
			requireError(check(broken), "actualBytes mismatch")
		} else {
			requireError(check(broken), fmt.Sprintf("%s %s observed=%d limit=%d", id, name, n+1, n))
		}
	}
	windows := baseline.Runs["windows/amd64"]
	delete(baseline.Runs, "windows/amd64")
	requireError(check(sample), "windows/amd64: expected five runs")
	baseline.Runs["windows/amd64"] = windows[:4]
	requireError(check(sample), "windows/amd64: expected five runs")
	baseline.Runs["windows/amd64"] = windows
	windows[4] = "b"
	baseline.Samples["b"] = map[string]budgetCounts{}
	requireError(check(sample), "missing fixture "+id)
	b := maps.Clone(sample)
	baseline.Samples["b"][id] = b
	delete(b, "joinedBytes")
	requireError(check(sample), "missing dimension joinedBytes")
	b["joinedBytes"] = 1
	requireError(check(sample), "unstable work joinedBytes")
	b["joinedBytes"] = 0
	got := maps.Clone(sample)
	for maxAllocs, limit := range map[int64]int64{10: 11, 11: 13} {
		b["allocations"] = maxAllocs
		got["allocations"] = limit
		if err := check(got); err != nil {
			t.Fatal(err)
		}
		got["allocations"]++
		requireError(check(got), fmt.Sprintf("%s allocations observed=%d limit=%d", id, limit+1, limit))
	}
	var invalid budgetCounts
	requireError(json.Unmarshal([]byte(`{"joinedBytes":null}`), &invalid), "invalid count for joinedBytes")
}
