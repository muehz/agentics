package shellwords

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math"
	"os"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"testing"
)

const budgetSamples = budgetRepetitions + 1 // warmup plus all warmed repetitions

var budgetPlatforms = []string{"windows/amd64", "linux/amd64", "darwin/arm64"}

// A run references a complete set of measured counts. Identical processes
// share a set so that every counter has a single place to review.
type budgetBaseline struct {
	Runs    map[string][]string                `json:"runs"`
	Samples map[string]map[string]budgetCounts `json:"samples"`
}

type budgetCounts map[string]int64

// UnmarshalJSON rejects null and negative counts so they cannot become measured zeros.
func (c *budgetCounts) UnmarshalJSON(data []byte) error {
	var fields map[string]*int64
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	if fields == nil {
		return errors.New("budget counts cannot be null")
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

func decodeBudgetBaseline(raw []byte) (budgetBaseline, error) {
	var baseline budgetBaseline
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&baseline); err != nil {
		return budgetBaseline{}, err
	}
	if err := dec.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return budgetBaseline{}, errors.New("unexpected trailing JSON data")
	}
	return baseline, nil
}

// Only the field names and input length come from the current invocation.
// Even zero-valued counters must appear in every reviewed sample.
func (b budgetBaseline) limits(id string, got budgetCounts) (budgetCounts, error) {
	if _, ok := got["actualBytes"]; !ok {
		return nil, fmt.Errorf("%s: missing actualBytes observation", id)
	}
	if _, ok := got["allocations"]; !ok {
		return nil, fmt.Errorf("%s: missing allocations observation", id)
	}
	for _, platform := range slices.Sorted(maps.Keys(b.Runs)) {
		if !slices.Contains(budgetPlatforms, platform) {
			return nil, fmt.Errorf("unexpected platform %s", platform)
		}
	}
	limits := make(budgetCounts, len(got))
	for _, platform := range budgetPlatforms {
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
			for _, name := range slices.Sorted(maps.Keys(got)) {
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
	// rounding an exact multiple of ten up again; zero stays zero.
	limits["allocations"] += (limits["allocations"] + 9) / 10
	return limits, nil
}

// Every reviewed sample set must be referenced and contain exactly the
// operations exercised by the gate, so dropping a fixture cannot pass.
func (b budgetBaseline) checkCoverage(seen map[string]bool) error {
	used := make(map[string]bool, len(b.Samples))
	for _, platform := range budgetPlatforms {
		runs := b.Runs[platform]
		if len(runs) != 5 {
			return fmt.Errorf("%s: expected five runs, got %d", platform, len(runs))
		}
		for i, key := range runs {
			sample := b.Samples[key]
			if sample == nil {
				return fmt.Errorf("%s run %d: missing sample %s", platform, i+1, key)
			}
			used[key] = true
			for _, id := range slices.Sorted(maps.Keys(sample)) {
				if !seen[id] {
					return fmt.Errorf("%s run %d: unexercised fixture %s", platform, i+1, id)
				}
			}
			if len(sample) != len(seen) {
				return fmt.Errorf("%s run %d: expected %d fixtures, got %d", platform, i+1, len(seen), len(sample))
			}
		}
	}
	for _, key := range slices.Sorted(maps.Keys(b.Samples)) {
		if !used[key] {
			return fmt.Errorf("unreferenced sample %s", key)
		}
	}
	return nil
}

func checkBudget(id string, got, limits budgetCounts) error {
	var excess []error
	for _, name := range slices.Sorted(maps.Keys(limits)) {
		limit := limits[name]
		n, ok := got[name]
		if !ok {
			return fmt.Errorf("%s: missing observation %s", id, name)
		}
		if name == "actualBytes" {
			if n != limit {
				excess = append(excess, fmt.Errorf("%s actualBytes mismatch: observed=%d expected=%d", id, n, limit))
			}
			continue
		}
		if n > limit {
			excess = append(excess, fmt.Errorf("%s %s observed=%d limit=%d", id, name, n, limit))
		}
	}
	if len(got) != len(limits) {
		for _, name := range slices.Sorted(maps.Keys(got)) {
			if _, ok := limits[name]; !ok {
				excess = append(excess, fmt.Errorf("%s: unexpected observation %s", id, name))
			}
		}
	}
	return errors.Join(excess...)
}

// Walk the counter structs after measurement. A newly added counter must
// have a reviewed baseline before it can pass, including nested pass fields.
func measuredCounts(f budgetFixture, allocations float64, work any) budgetCounts {
	counts := budgetCounts{"actualBytes": int64(len(f.text)), "allocations": int64(math.Ceil(allocations))}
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

func measureRepeatedParser(parse func() (Result, parserWork)) ([]Result, []parserWork, float64) {
	results := make([]Result, budgetSamples)
	works := make([]parserWork, budgetSamples)
	sample := 0
	allocs := testing.AllocsPerRun(budgetRepetitions, func() {
		results[sample], works[sample] = parse()
		sample++
	})
	return results[:sample], works[:sample], allocs
}

func measureRepeatedScanner(scan func(*scannerWork) []textHit) ([][]textHit, []scannerWork, float64) {
	hits := make([][]textHit, budgetSamples)
	works := make([]scannerWork, budgetSamples)
	sample := 0
	allocs := testing.AllocsPerRun(budgetRepetitions, func() {
		works[sample] = scannerWork{}
		hits[sample] = scan(&works[sample])
		sample++
	})
	return hits[:sample], works[:sample], allocs
}

// Enforce every invocation recorded during warmup and all warmed repetitions,
// not only the final repetition, so an earlier excess or unstable count fails.
func checkRepeatedWork[W comparable](id string, f budgetFixture, allocs float64, works []W, limits budgetCounts) error {
	if math.IsNaN(allocs) || math.IsInf(allocs, 0) || allocs < 0 {
		return fmt.Errorf("%s: invalid allocation count %v", id, allocs)
	}
	if len(works) != budgetSamples {
		return fmt.Errorf("%s: expected %d samples, got %d", id, budgetSamples, len(works))
	}
	var errs []error
	failedFirst := false
	for i, w := range works {
		if err := checkBudget(id, measuredCounts(f, allocs, w), limits); err != nil {
			if i == 0 || !failedFirst || w != works[0] {
				errs = append(errs, fmt.Errorf("sample %d: %w", i, err))
				if i == 0 {
					failedFirst = true
				}
			}
		}
		if i > 0 && w != works[0] {
			errs = append(errs, fmt.Errorf("%s sample %d: unstable work: got %+v want %+v", id, i, w, works[0]))
		}
	}
	return errors.Join(errs...)
}

// TestWorkBudgets enforces the reviewed work and allocation limits while preserving ordinary decisions.
func TestWorkBudgets(t *testing.T) {
	if raceSlowdown != 1 || testing.CoverMode() != "" {
		t.Skip("allocation budgets require a separate uninstrumented test process")
	}
	raw, err := os.ReadFile("testdata/work-budgets.json")
	if err != nil {
		t.Fatal(err)
	}
	baseline, err := decodeBudgetBaseline(raw)
	if err != nil {
		t.Fatal(err)
	}

	seen := make(map[string]bool, 18)
	for _, f := range budgetFixtures() {
		const command = "bash /ws/s.sh"
		opts := parserFixtureOptions(f)

		ordinaryResults := make([]Result, budgetSamples)
		parseSample := 0
		parseAllocs := testing.AllocsPerRun(budgetRepetitions, func() {
			ordinaryResults[parseSample] = ParseScripts(context.Background(), command, POSIX, opts)
			parseSample++
		})
		if parseSample != budgetSamples {
			t.Fatalf("%s/%d/parse: expected %d ordinary samples, got %d", f.family, f.nominal, budgetSamples, parseSample)
		}

		ordinaryHits := make([][]textHit, budgetSamples)
		scanSample := 0
		scanAllocs := testing.AllocsPerRun(budgetRepetitions, func() {
			ordinaryHits[scanSample] = scanTextConstructs(f.text)
			scanSample++
		})
		if scanSample != budgetSamples {
			t.Fatalf("%s/%d/scan: expected %d ordinary samples, got %d", f.family, f.nominal, budgetSamples, scanSample)
		}

		for i := range budgetSamples {
			if err := f.check(ordinaryResults[i], ordinaryHits[i]); err != nil {
				t.Fatalf("%s/%d sample %d: %v", f.family, f.nominal, i, err)
			}
			if i > 0 && !reflect.DeepEqual(ordinaryResults[i], ordinaryResults[0]) {
				t.Fatalf("%s/%d sample %d: ordinary parse decision changed", f.family, f.nominal, i)
			}
			if i > 0 && !slices.Equal(ordinaryHits[i], ordinaryHits[0]) {
				t.Fatalf("%s/%d sample %d: ordinary scan decision changed", f.family, f.nominal, i)
			}
		}

		observedResults, parseWorks, observedParseAllocs := measureRepeatedParser(func() (Result, parserWork) {
			return parseWithWork(command, opts)
		})
		if len(observedResults) != budgetSamples {
			t.Fatalf("%s/%d/parse: expected %d observed samples, got %d", f.family, f.nominal, budgetSamples, len(observedResults))
		}
		for i, res := range observedResults {
			if !reflect.DeepEqual(res, ordinaryResults[0]) {
				t.Fatalf("%s/%d/parse sample %d: observation changed decisions", f.family, f.nominal, i)
			}
		}
		if observedParseAllocs > parseAllocs {
			t.Errorf("%s/%d/parse: observation added allocations: observed=%g ordinary=%g", f.family, f.nominal, observedParseAllocs, parseAllocs)
		}

		observedHits, scanWorks, observedScanAllocs := measureRepeatedScanner(func(w *scannerWork) []textHit {
			return scanTextConstructsWithWork(f.text, w)
		})
		if len(observedHits) != budgetSamples {
			t.Fatalf("%s/%d/scan: expected %d observed samples, got %d", f.family, f.nominal, budgetSamples, len(observedHits))
		}
		for i, hits := range observedHits {
			if !slices.Equal(hits, ordinaryHits[0]) {
				t.Fatalf("%s/%d/scan sample %d: observation changed decisions", f.family, f.nominal, i)
			}
		}
		if observedScanAllocs != scanAllocs {
			t.Errorf("%s/%d/scan: observation changed allocations: observed=%g ordinary=%g", f.family, f.nominal, observedScanAllocs, scanAllocs)
		}

		parseID := fmt.Sprintf("%s/%d/parse", f.family, f.nominal)
		if seen[parseID] {
			t.Fatalf("duplicate fixture %s", parseID)
		}
		seen[parseID] = true
		effectiveParseAllocs := max(parseAllocs, observedParseAllocs)
		parseLimits, err := baseline.limits(parseID, measuredCounts(f, effectiveParseAllocs, parseWorks[0]))
		if err != nil {
			t.Fatal(err)
		}
		if err := checkRepeatedWork(parseID, f, effectiveParseAllocs, parseWorks, parseLimits); err != nil {
			t.Error(err)
		}
		if parseID == "heredoc/16384/parse" {
			checkParseControls(t, f, parseID, ordinaryResults[0], parseAllocs, parseLimits)
		}

		scanID := fmt.Sprintf("%s/%d/scan", f.family, f.nominal)
		if seen[scanID] {
			t.Fatalf("duplicate fixture %s", scanID)
		}
		seen[scanID] = true
		effectiveScanAllocs := max(scanAllocs, observedScanAllocs)
		scanLimits, err := baseline.limits(scanID, measuredCounts(f, effectiveScanAllocs, scanWorks[0]))
		if err != nil {
			t.Fatal(err)
		}
		if err := checkRepeatedWork(scanID, f, effectiveScanAllocs, scanWorks, scanLimits); err != nil {
			t.Error(err)
		}
		if scanID == "benign/16384/scan" {
			checkScanControls(t, f, scanID, ordinaryHits[0], scanAllocs, scanWorks, scanLimits)
		}
	}

	if len(seen) != 18 {
		t.Fatalf("checked %d operations, want 18", len(seen))
	}
	if err := baseline.checkCoverage(seen); err != nil {
		t.Fatal(err)
	}
	if !seen["benign/16384/scan"] || !seen["heredoc/16384/parse"] {
		t.Fatal("missing live control fixture")
	}
	if !t.Failed() {
		t.Log("Checked 18 work budgets")
	}
}

func checkParseControls(t *testing.T, f budgetFixture, id string, want Result, ordinaryAllocs float64, limits budgetCounts) {
	t.Helper()
	const command = "bash /ws/s.sh"
	opts := parserFixtureOptions(f)
	lines := newScriptLines(f.text)
	repeat := func(child *parser) {
		child.markScriptTextConstructs(lines, 0, nil, nil, -1, true)
	}
	// Inject an extra scanner submission only on sample 1 (first warmed repetition),
	// leaving warmup and the final repetition normal, to prove early-repetition enforcement.
	sample := 0
	results, works, allocs := measureRepeatedParser(func() (Result, parserWork) {
		p := newParser(context.Background(), POSIX, opts)
		p.observing = true
		if sample == 1 {
			p.script.parseHook = repeat
		}
		sample++
		res := p.parse(command)
		return res, p.work
	})
	for i, res := range results {
		if !reflect.DeepEqual(res, want) {
			t.Fatalf("%s early resubmission sample %d changed parse decision", id, i)
		}
	}
	if allocs > ordinaryAllocs {
		t.Fatalf("%s early resubmission added allocations: got=%g ordinary=%g", id, allocs, ordinaryAllocs)
	}
	if works[len(works)-1].scannerCalls != limits["scannerCalls"] {
		t.Fatalf("%s final repetition was not clean: scannerCalls=%d limit=%d", id, works[len(works)-1].scannerCalls, limits["scannerCalls"])
	}
	err := checkRepeatedWork(id, f, allocs, works, limits)
	wantCalls := fmt.Sprintf("%s scannerCalls observed=%d limit=%d", id, limits["scannerCalls"]+1, limits["scannerCalls"])
	wantBytes := fmt.Sprintf("%s scannerBytes observed=%d limit=%d", id, 2*limits["scannerBytes"], limits["scannerBytes"])
	if err == nil || !strings.Contains(err.Error(), "sample 1:") || !strings.Contains(err.Error(), wantCalls) || !strings.Contains(err.Error(), wantBytes) {
		t.Fatalf("%s early-repetition parser resubmission went undetected: %v", id, err)
	}
	t.Logf("early parser resubmission rejected: sample 1 %s, %s, allocations=%g", wantCalls, wantBytes, allocs)
}

func checkScanControls(t *testing.T, f budgetFixture, id string, wantHits []textHit, ordinaryAllocs float64, ordinaryWorks []scannerWork, limits budgetCounts) {
	t.Helper()
	// Retain one distinct object per call, including warmup. Grow no
	// container inside the measurement and keep the scan decision unchanged.
	retained := make([]*byte, 0, budgetSamples)
	measure := func(escape bool) float64 {
		hitsSamples := make([][]textHit, budgetSamples)
		sample := 0
		allocs := testing.AllocsPerRun(budgetRepetitions, func() {
			hitsSamples[sample] = scanTextConstructs(f.text)
			sample++
			if escape {
				retained = append(retained, new(byte))
			}
		})
		if sample != budgetSamples {
			t.Fatalf("%s: expected %d scan control samples, got %d", id, budgetSamples, sample)
		}
		for i, hits := range hitsSamples {
			if !slices.Equal(hits, wantHits) {
				t.Fatalf("%s sample %d: scan control changed decision", id, i)
			}
		}
		return allocs
	}
	brokenAllocs := measure(true)
	if len(retained) != budgetSamples {
		t.Fatalf("%s: retained %d objects, want %d", id, len(retained), budgetSamples)
	}
	runtime.KeepAlive(retained)
	err := checkRepeatedWork(id, f, brokenAllocs, ordinaryWorks, limits)
	if brokenAllocs <= ordinaryAllocs || err == nil || !strings.Contains(err.Error(), id+" allocations observed=") {
		t.Fatalf("%s: escaping allocation went undetected: %g -> %g, error=%v", id, ordinaryAllocs, brokenAllocs, err)
	}
	restored := measure(false)
	if restored != 0 || limits["allocations"] != 0 {
		t.Fatalf("%s: restored allocations=%g limit=%d, want zero", id, restored, limits["allocations"])
	}
	if err := checkRepeatedWork(id, f, restored, ordinaryWorks, limits); err != nil {
		t.Fatalf("%s: restored ordinary scan failed budget: %v", id, err)
	}
	t.Logf("escaping allocation rejected: %v, restored=%g", err, restored)

	rescanHits, rescanWorks, repeated := measureRepeatedScanner(func(w *scannerWork) []textHit {
		var hits []textHit
		for range 2 {
			hits = scanTextConstructsWithWork(f.text, w)
		}
		return hits
	})
	for i, hits := range rescanHits {
		if !slices.Equal(hits, wantHits) {
			t.Fatalf("%s rescan sample %d changed decision", id, i)
		}
	}
	err = checkRepeatedWork(id, f, repeated, rescanWorks, limits)
	if repeated != 0 || err == nil || !strings.Contains(err.Error(), id+" physicalBytes observed=") {
		t.Fatalf("%s: rescan allocations=%g, error=%v", id, repeated, err)
	}
	t.Logf("rescan rejected: %s physicalBytes observed=%d limit=%d allocations=%g", id, rescanWorks[0].physicalBytes, limits["physicalBytes"], repeated)
}

// TestWorkBudgetControls checks boundary rounding and rejection of invalid baselines and excess work.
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
	requireError := func(label string, err error, want string) {
		t.Helper()
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: want %q, got %v", label, want, err)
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

	// Reject a one-unit excess on every metric, including nonzero allocation against zero.
	for _, name := range slices.Sorted(maps.Keys(sample)) {
		n := sample[name]
		broken := maps.Clone(sample)
		broken[name]++
		if name == "actualBytes" {
			requireError("actualBytes+1", check(broken), "actualBytes mismatch")
			smaller := maps.Clone(sample)
			smaller[name]--
			requireError("actualBytes-1", check(smaller), "actualBytes mismatch")
		} else {
			requireError(name+"+1", check(broken), fmt.Sprintf("%s %s observed=%d limit=%d", id, name, n+1, n))
		}
	}

	// Reject missing platform, unexpected platform, wrong run count, missing fixture,
	// missing or extra dimension, and unstable work within a platform.
	for _, platform := range budgetPlatforms {
		saved := slices.Clone(baseline.Runs[platform])
		delete(baseline.Runs, platform)
		requireError("missing "+platform, check(sample), platform+": expected five runs")
		baseline.Runs[platform] = saved[:4]
		requireError("four runs "+platform, check(sample), platform+": expected five runs")
		baseline.Runs[platform] = append(slices.Clone(saved), "a")
		requireError("six runs "+platform, check(sample), platform+": expected five runs")
		baseline.Runs[platform] = saved
	}
	baseline.Runs["freebsd/amd64"] = []string{"a", "a", "a", "a", "a"}
	requireError("unexpected platform", check(sample), "unexpected platform freebsd/amd64")
	delete(baseline.Runs, "freebsd/amd64")

	baseline.Runs["windows/amd64"][4] = "b"
	baseline.Samples["b"] = map[string]budgetCounts{}
	requireError("missing fixture", check(sample), "missing fixture "+id)
	b := maps.Clone(sample)
	baseline.Samples["b"][id] = b
	delete(b, "joinedBytes")
	requireError("missing dimension", check(sample), "missing dimension joinedBytes")
	b["joinedBytes"] = 0
	b["extraMetric"] = 0
	requireError("extra dimension", check(sample), "unexpected baseline dimension")
	delete(b, "extraMetric")
	b["joinedBytes"] = 1
	requireError("unstable work", check(sample), "unstable work joinedBytes")
	b["joinedBytes"] = 0

	// Boundary equality and headroom rounding: ceil(max * 1.10), zero stays zero.
	got := maps.Clone(sample)
	for _, tc := range []struct{ maxAllocs, limit int64 }{
		{0, 0}, {1, 2}, {9, 10}, {10, 11}, {11, 13},
		{56, 62}, {63, 70}, {182, 201}, {275, 303}, {458, 504},
	} {
		b["allocations"] = tc.maxAllocs
		got["allocations"] = tc.limit
		if err := check(got); err != nil {
			t.Errorf("boundary max=%d limit=%d failed: %v", tc.maxAllocs, tc.limit, err)
		}
		got["allocations"]++
		requireError(fmt.Sprintf("allocs max=%d excess", tc.maxAllocs), check(got),
			fmt.Sprintf("%s allocations observed=%d limit=%d", id, tc.limit+1, tc.limit))
	}
	b["allocations"] = 0

	// Reject malformed JSON counts and baseline structure.
	for name, payload := range map[string]string{
		"null count":     `{"joinedBytes":null}`,
		"negative count": `{"joinedBytes":-1}`,
		"null object":    `null`,
	} {
		var invalid budgetCounts
		if err := json.Unmarshal([]byte(payload), &invalid); err == nil {
			t.Errorf("%s: expected error", name)
		}
	}
	if _, err := decodeBudgetBaseline([]byte(`{"runs":{},"samples":{},"unknown":1}`)); err == nil {
		t.Error("unknown top-level field: expected error")
	}
	if _, err := decodeBudgetBaseline([]byte(`{"runs":{},"samples":{}} {}`)); err == nil {
		t.Error("trailing JSON: expected error")
	}

	// Reject missing/unexpected observations and coverage drift.
	limits := budgetCounts{"actualBytes": 16401, "allocations": 0, "lineScans": 3, "joinedBytes": 0}
	missingObs := maps.Clone(sample)
	delete(missingObs, "joinedBytes")
	requireError("missing observation", checkBudget(id, missingObs, limits), "missing observation joinedBytes")
	extraObs := maps.Clone(sample)
	extraObs["extra"] = 0
	requireError("unexpected observation", checkBudget(id, extraObs, limits), "unexpected observation extra")
	smallBytes := maps.Clone(sample)
	smallBytes["actualBytes"] = 16400
	requireError("direct actualBytes mismatch", checkBudget(id, smallBytes, limits), "actualBytes mismatch")

	requireError("coverage unexercised", baseline.checkCoverage(map[string]bool{}), "unexercised fixture "+id)
	baseline.Samples["orphan"] = map[string]budgetCounts{id: sample}
	requireError("coverage orphan", baseline.checkCoverage(map[string]bool{id: true}), "unreferenced sample orphan")
	delete(baseline.Samples, "orphan")

	// Reject an earlier-repetition excess, sub-ceiling instability, wrong sample count,
	// and fractional/invalid allocations in checkRepeatedWork.
	type synthWork struct {
		lineScans   int64
		joinedBytes int64
	}
	f := budgetFixture{text: strings.Repeat("x", 16401)}
	for _, excessAt := range []int{0, 1, 5, budgetRepetitions - 1, budgetRepetitions} {
		works := make([]synthWork, budgetSamples)
		for i := range works {
			works[i] = synthWork{lineScans: 3, joinedBytes: 0}
		}
		works[excessAt].lineScans = 4
		err := checkRepeatedWork(id, f, 0, works, limits)
		requireError(fmt.Sprintf("excess at %d", excessAt), err, fmt.Sprintf("sample %d:", excessAt))
		requireError(fmt.Sprintf("excess detail at %d", excessAt), err, fmt.Sprintf("%s lineScans observed=4 limit=3", id))
	}
	unstable := make([]synthWork, budgetSamples)
	for i := range unstable {
		unstable[i] = synthWork{lineScans: 3, joinedBytes: 0}
	}
	unstable[1].lineScans = 2
	requireError("sub-ceiling instability", checkRepeatedWork(id, f, 0, unstable, limits), id+" sample 1: unstable work")
	requireError("short sample list", checkRepeatedWork(id, f, 0, unstable[:1], limits), "expected 11 samples, got 1")
	stable := make([]synthWork, budgetSamples)
	for i := range stable {
		stable[i] = synthWork{lineScans: 3, joinedBytes: 0}
	}
	requireError("fractional alloc", checkRepeatedWork(id, f, 0.5, stable, limits), id+" allocations observed=1 limit=0")
	requireError("negative alloc", checkRepeatedWork(id, f, -1, stable, limits), "invalid allocation count")
	requireError("nan alloc", checkRepeatedWork(id, f, math.NaN(), stable, limits), "invalid allocation count")

	// Verify frozen baseline schema (including scannerCalls/scannerBytes) and real
	// early-repetition work enforcement for both parser and scanner.
	raw, err := os.ReadFile("testdata/work-budgets.json")
	if err != nil {
		t.Fatal(err)
	}
	frozen, err := decodeBudgetBaseline(raw)
	if err != nil {
		t.Fatal(err)
	}
	seen := make(map[string]bool, 18)
	var heredoc16, benign16 budgetFixture
	for _, fx := range budgetFixtures() {
		parseID := fmt.Sprintf("%s/%d/parse", fx.family, fx.nominal)
		scanID := fmt.Sprintf("%s/%d/scan", fx.family, fx.nominal)
		seen[parseID] = true
		seen[scanID] = true
		parseRow := measuredCounts(fx, 0, parserWork{})
		if len(parseRow) != 41 {
			t.Fatalf("expected 41 parser dimensions (39 work + actualBytes + allocations), got %d", len(parseRow))
		}
		if _, err := frozen.limits(parseID, parseRow); err != nil {
			t.Fatalf("frozen %s invalid: %v", parseID, err)
		}
		scanRow := measuredCounts(fx, 0, scannerWork{})
		if len(scanRow) != 14 {
			t.Fatalf("expected 14 scanner dimensions (12 work + actualBytes + allocations), got %d", len(scanRow))
		}
		if _, err := frozen.limits(scanID, scanRow); err != nil {
			t.Fatalf("frozen %s invalid: %v", scanID, err)
		}
		if fx.family == "heredoc" && fx.nominal == 16<<10 {
			heredoc16 = fx
		}
		if fx.family == "benign" && fx.nominal == 16<<10 {
			benign16 = fx
		}
	}
	if err := frozen.checkCoverage(seen); err != nil {
		t.Fatal(err)
	}
	// Removing scannerCalls or scannerBytes from the baseline must fail.
	for _, dim := range []string{"scannerCalls", "scannerBytes"} {
		altered := maps.Clone(frozen.Samples["common"]["heredoc/16384/parse"])
		delete(altered, dim)
		copySamples := maps.Clone(frozen.Samples["common"])
		copySamples["heredoc/16384/parse"] = altered
		brokenBaseline := budgetBaseline{
			Runs:    frozen.Runs,
			Samples: map[string]map[string]budgetCounts{"common": copySamples},
		}
		_, err := brokenBaseline.limits("heredoc/16384/parse", measuredCounts(heredoc16, 0, parserWork{}))
		requireError("removed "+dim, err, "missing dimension "+dim)
	}
	// Real early-repetition scanner excess on sample 1 while final sample 10 stays clean.
	scanLimits, err := frozen.limits("benign/16384/scan", measuredCounts(benign16, 0, scannerWork{}))
	if err != nil {
		t.Fatal(err)
	}
	idx := 0
	_, scanWorks, _ := measureRepeatedScanner(func(w *scannerWork) []textHit {
		hits := scanTextConstructsWithWork(benign16.text, w)
		if idx == 1 {
			hits = scanTextConstructsWithWork(benign16.text, w)
		}
		idx++
		return hits
	})
	if scanWorks[len(scanWorks)-1].physicalBytes != benign16.actual {
		t.Fatalf("final scanner repetition was not clean: %d != %d", scanWorks[len(scanWorks)-1].physicalBytes, benign16.actual)
	}
	err = checkRepeatedWork("benign/16384/scan", benign16, 0, scanWorks, scanLimits)
	requireError("early scanner rescan sample", err, "sample 1:")
	requireError("early scanner rescan bytes", err, fmt.Sprintf("benign/16384/scan physicalBytes observed=%d limit=%d", 2*benign16.actual, benign16.actual))
}
