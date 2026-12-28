package flow

import (
	"fmt"
	"maps"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
	"time"
)

// Group by timestamp so file order within a second is independent of how
// the reader sorts rows. The fixtures are small enough for linear membership.
func historyUnion(lines []string) []string {
	groups := make(map[string][]string)
	for _, line := range lines {
		ts, _, _ := strings.Cut(line, "\t")
		if strings.HasPrefix(ts, "#") || ts == "ts" || strings.Count(line, "\t") < 8 {
			continue
		}
		if !slices.Contains(groups[ts], line) {
			groups[ts] = append(groups[ts], line)
		}
	}
	var ordered []string
	for _, ts := range slices.Sorted(maps.Keys(groups)) {
		ordered = append(ordered, groups[ts]...)
	}
	return ordered
}

type historyOutput struct {
	where, status result
}

// Only the state file changes. No approval writes or local receipts are
// involved, since physical approval counts matter independently of replay.
func readHistory(t *testing.T, repo string, lines []string) historyOutput {
	t.Helper()
	writeState(t, repo, folderX, lines...)
	env := make(map[string]string)
	for _, entry := range baseEnv("FLOW_SESSION=s1") {
		key, value, _ := strings.Cut(entry, "=")
		env[key] = value
	}
	getenv := func(key string) string { return env[key] }
	now := func() time.Time { return time.Date(2026, 10, 14, 13, 0, 0, 0, time.UTC) }
	run := func(args ...string) result {
		var stdout, stderr strings.Builder
		code := Run(args, repo, getenv, now, &stdout, &stderr)
		return result{code, stdout.String(), stderr.String()}
	}
	// An explicit folder lets status inspect the last row even after done.
	return historyOutput{run("where"), run("status", "--folder", folderX)}
}

func historyTies() (done, reopen string) {
	const ts = "2026-10-14T12:00:00Z"
	done = row(ts, "gate", "done", "branch", "ok", "merged", "none", "done")
	reopen = row(ts, "spec", "create", "spec.md", "ok", "revised", "spec.md", "decompose go")
	return done, reopen
}

func TestHistoryUnionTieOrder(t *testing.T) {
	t.Parallel()
	repo := newRepo(t)
	writeFile(t, repo, folderX+"/spec.md", "revision\n")
	done, reopen := historyTies()
	earlier := row("2026-10-14T11:00:00Z", "spec", "create", "spec.md", "ok", "draft", "spec.md", "spec go")
	for _, pair := range [][]string{{done, reopen}, {reopen, done}} {
		// A distinct earlier row forces a sort even after deduplication.
		lines := []string{pair[0], pair[1], pair[0], earlier}
		got := historyUnion(lines)
		expected := []string{earlier, pair[0], pair[1]}
		if !slices.Equal(got, expected) {
			t.Fatalf("equal-time replay lost first-file order: got %q, want %q", got, expected)
		}
		wantWhere := result{stdout: folderX + "\n"}
		phase := "phase: spec (create, ok)\n"
		if pair[1] == done {
			wantWhere = result{code: 3, stderr: "flow: no flow found\n"}
			phase = "phase: gate (done, ok)\n"
		}
		out := readHistory(t, repo, lines)
		if out.where != wantWhere || out.status.code != 0 || !strings.Contains(out.status.stdout, phase) {
			t.Fatalf("tie %q: got %+v, want where %+v and status %q", pair, out, wantWhere, phase)
		}
	}

	// Sorting these ties by content would reopen a closed flow. Both readers
	// must distinguish that broken reference from the file-order result.
	closed := historyUnion([]string{reopen, done})
	broken := slices.Clone(closed)
	slices.Sort(broken)
	want, wrong := readHistory(t, repo, closed), readHistory(t, repo, broken)
	if want.where == wrong.where || want.status == wrong.status {
		t.Fatalf("content-sorted tie escaped detection: file order %+v, sorted %+v", want, wrong)
	}
}

func TestInterleavedFlowHistories(t *testing.T) {
	t.Parallel()
	repo := newRepo(t)
	writeFile(t, repo, folderX+"/intent.md", "intent\n")
	writeFile(t, repo, folderX+"/spec.md", "revision\n")
	start := row("2026-10-14T09:00:00Z", "intent", "create", "intent.md", "ok", "capture", "intent.md", "spec go")
	draft := row("2026-10-14T11:00:00Z", "spec", "create", "spec.md", "ok", "draft", "spec.md", "spec go")
	done, reopen := historyTies()
	comment := "#" + strings.Replace(done, "\ts1\t", "\tignored\t", 1)
	short := strings.TrimSuffix(done, "\tdone")
	for _, seed := range []uint64{17, 113} {
		for i := range 8 {
			t.Run(fmt.Sprintf("seed=%d/case=%d", seed, i), func(t *testing.T) {
				rng := rand.New(rand.NewPCG(seed, uint64(i)))
				// Merge the two branch logs, preserving each branch's order.
				left := []string{start, comment, draft, done}
				right := []string{start, headerRow, short, reopen}
				var merged []string
				for len(left)+len(right) > 0 {
					if rng.IntN(len(left)+len(right)) < len(left) {
						merged = append(merged, left[0])
						left = left[1:]
					} else {
						merged = append(merged, right[0])
						right = right[1:]
					}
				}
				// Replay the first side of the tie. Keeping the last copy
				// would change whether the flow is open.
				first, last := done, reopen
				if slices.Index(merged, reopen) < slices.Index(merged, done) {
					first, last = reopen, done
				}
				merged = append(merged, first, draft, start)
				canonical := historyUnion(merged)
				if !slices.Equal(canonical, []string{start, draft, first, last}) {
					t.Fatalf("unexpected reference union %q for %q", canonical, merged)
				}
				want := readHistory(t, repo, canonical)
				got := readHistory(t, repo, merged)
				if got != want {
					t.Fatalf("merged %q: %+v\ncanonical %q: %+v", merged, got, canonical, want)
				}
			})
		}
	}
}
