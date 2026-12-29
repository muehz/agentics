package flow

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// TestFlowHandoff follows guarded consent across linked worktrees. The
// separate TestSmallFixAttribution covers audit without a bound folder.
func TestFlowHandoff(t *testing.T) {
	t.Parallel()
	repo := newRepo(t)
	base := gitOut(t, repo, "rev-parse", "HEAD")
	ledger := ledgerPathOf(repo)
	trees := t.TempDir()
	left, right := filepath.Join(trees, "left"), filepath.Join(trees, "right")
	const original = "Keep changes local."
	const changed = "Run integration tests."
	plan := func(dir, order string) {
		writeFile(t, dir, folderX+"/plan.md", srcPlan+"\n## Standing orders\n\n- "+order+"\n")
	}
	state := func(dir string) string { return filepath.Join(dir, folderX, "state.tsv") }
	for _, dir := range []string{left, right} {
		git(t, repo, "worktree", "add", "-q", "-b", filepath.Base(dir), dir)
		writeFile(t, dir, folderX+"/state.tsv", headerRow+"\n")
		plan(dir, original)
	}
	preview := func(dir, order string) string {
		t.Helper()
		const prefix = "order: 1 entry="
		lines := statusOf(t, dir, folderX, "--orders")
		digest := strings.TrimPrefix(lineWith(lines, prefix), prefix)
		if digest != sha256Hex(order+"\n") || !slices.Contains(lines, "  "+order) {
			t.Fatalf("wrong preview for %q: %q", order, lines)
		}
		return digest
	}
	record := func(dir, digest string) result {
		// Order state and ledger writes sample the clock separately.
		return runFlowWithClock(t, dir, nil, fixedStateClock, "log", "execute", "order", "1", "ok", "confirmed", "auto", "execute go", "--folder", folderX, "--expect-entry", digest)
	}
	read := func(path string) []byte {
		t.Helper()
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	first := preview(left, original)
	mustExit(t, record(left, first), 0, "first confirmation")
	stale := preview(right, original)
	plan(right, changed)
	before, receipts := read(state(right)), read(ledger)
	refused := record(right, stale)
	mustExit(t, refused, 2, "changed order")
	if !strings.Contains(refused.stderr, "does not match --expect-entry") {
		t.Fatal(refused.stderr)
	}
	assertPortabilityBytes(t, state(right), before)
	assertPortabilityBytes(t, ledger, receipts)
	pending := statusOf(t, right, folderX)
	if lineWith(pending, "next:") != "next: none" || lineWith(pending, "orders:") != "orders: 0 recorded, 1 unrecorded" {
		t.Fatalf("premature handoff: %q", pending)
	}
	fresh := preview(right, changed)
	mustExit(t, record(right, fresh), 0, "fresh confirmation")
	receipt := func(dir, digest string) string {
		t.Helper()
		rows := stateRowsIn(t, state(dir))
		if len(rows) != 1 || rows[0][3] != "order" || rows[0][4] != "1" || rows[0][7] != "entry="+digest || rows[0][8] != "execute go" {
			t.Fatalf("expected only the confirmed order in %s: %q", dir, rows)
		}
		return rows[0][0] + "\torder\t" + folderX + "\t1\t" + digest
	}
	want := []string{receipt(left, first), receipt(right, fresh)}
	got := readLines(t, ledger)
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Fatalf("order receipts = %q, want %q", got, want)
	}

	logOK(t, right, folderX, "intent", "bind", "right", "ok", "bound", "none", "execute go")
	// Start the pair 30 seconds before logging so both verdicts are deferred.
	started := time.Now().UTC().Add(-30 * time.Second)
	at := func(second int) string {
		return started.Add(time.Duration(second) * time.Second).Format(time.RFC3339)
	}
	review := func(target, status, blocked, start, end string) {
		t.Helper()
		evidence := "kind=packet round=1 blocked=" + blocked + " dispatched=" + start + " returned=" + end
		logOK(t, right, folderX, "execute", "review", target, status, "review", evidence, "execute go")
	}
	review("task-1", "ok", "2", at(0), at(10))
	review("task-2", "failed", "3", at(4), at(12))

	files := map[string][]byte{state(left): read(state(left)), state(right): read(state(right)), ledger: read(ledger)}
	unchanged := func() {
		t.Helper()
		for path, before := range files {
			assertPortabilityBytes(t, path, before)
		}
	}
	metrics := statusOf(t, right, folderX, "--metrics")
	unchanged()
	if lineWith(metrics, "orders:") != "orders: 1 recorded, 0 unrecorded" || lineWith(metrics, "next:") != "next: execute go" {
		t.Fatalf("missing confirmed handoff: %q", metrics)
	}
	if lineWith(metrics, "review-time:") != "review-time: latency=18s blocked=5s" {
		t.Fatalf("unexpected deferred review metrics: %q", metrics)
	}
	wantLines(t, auditOf(t, right, "", "--folder", folderX, "--base", base), []string{"audit: clean"})
	unchanged()
}
