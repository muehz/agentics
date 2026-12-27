package flow

import (
	"context"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestLedgerWorktrees(t *testing.T) {
	t.Parallel()
	repo := newRepo(t)
	common := filepath.Join(repo, ".git")
	root, err := os.Stat(common)
	if err != nil {
		t.Fatal(err)
	}
	trees := t.TempDir()
	branches := []string{"left", "right"}
	for _, branch := range branches {
		dir := filepath.Join(trees, branch)
		git(t, repo, "worktree", "add", "-q", "-b", branch, dir)
		got := gitOut(t, dir, "rev-parse", "--path-format=absolute", "--git-common-dir")
		info, err := os.Stat(got)
		if err != nil || !os.SameFile(root, info) {
			t.Fatalf("%s: common directory %q, want %q (stat: %v)", branch, got, common, err)
		}
		writeFile(t, dir, folderX+"/spec.md", branch+"\n")
	}

	t.Cleanup(func() {
		if !t.Failed() {
			return
		}
		rev := runCmd(t, ".", "git", []string{"rev-parse", "HEAD"}, baseEnv())
		t.Logf("%s/%s %s revision=%s", runtime.GOOS, runtime.GOARCH, runtime.Version(), rev.combined())
		for _, branch := range branches {
			dir := filepath.Join(trees, branch)
			local := newRepoView(dir, os.Getenv).common()
			state, stateErr := os.ReadFile(filepath.Join(dir, folderX, "state.tsv"))
			receipts, readErr := os.ReadFile(ledgerFile(local))
			t.Logf("%s common=%q want=%q target=spec.md hash=%s state=%q (%v) local receipts=%q (%v)",
				branch, local, common, sha256Hex(branch+"\n"), state, stateErr, receipts, readErr)
		}
	})
	runLedgerWriters(t, trees, branches)

	// A lookup drops malformed lines and coalesces retries. Compare raw
	// receipts instead, including the second recorded in each state file.
	want, got := make(map[string]int), make(map[string]int)
	for _, branch := range branches {
		path := filepath.Join(trees, branch, folderX, "state.tsv")
		hash := sha256Hex(branch + "\n")
		rows := stateRowsIn(t, path)
		if len(rows) != 1 || rows[0][3] != "approve" || rows[0][4] != "spec.md" ||
			rows[0][5] != "ok" || rows[0][7] != "text="+hash {
			t.Errorf("%s: want one guarded spec.md approval for %s, got %q", path, hash, rows)
			continue
		}
		want[rows[0][0]+"\tapprove\t"+folderX+"\tspec.md\t"+hash]++
	}
	body, err := os.ReadFile(ledgerFile(common))
	if err != nil {
		t.Fatal(err)
	}
	for line := range strings.Lines(string(body)) {
		row, complete := strings.CutSuffix(line, "\n")
		fields := cells(row)
		_, err := time.Parse("2006-01-02T15:04:05Z", fields[0])
		if !complete || len(fields) != 5 || err != nil {
			t.Errorf("malformed ledger row %q", line)
		}
		got[row]++
	}
	if !maps.Equal(got, want) {
		t.Errorf("receipt counts: got %v, want %v", got, want)
	}
}

func runLedgerWriters(t *testing.T, trees string, branches []string) {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), runTimeout)
	var wg sync.WaitGroup
	// On a barrier failure, kill and reap started children before cleanup.
	defer wg.Wait()
	defer cancel()
	for _, branch := range branches {
		wg.Go(func() {
			cmd := exec.CommandContext(ctx, exe, "-test.run=^TestLedgerWriterProcessHelper$", "-test.v")
			cmd.Dir = filepath.Join(trees, branch)
			cmd.Env = baseEnv("AGX_FLOW_LEDGER_TREE=" + cmd.Dir)
			cmd.WaitDelay = time.Second
			out, err := cmd.CombinedOutput()
			t.Logf("%s writer (%v):\n%s", branch, cmd.ProcessState, out)
			if err != nil {
				t.Errorf("%s writer: %v", branch, err)
				cancel()
			}
		})
	}
	// Neither writer can finish successfully until both have reached the barrier.
	for _, branch := range branches {
		waitLedgerSignal(t, ctx, filepath.Join(trees, branch, "ready"))
	}
	writeFile(t, trees, "start", "")
	wg.Wait()
}

func TestLedgerWriterProcessHelper(t *testing.T) {
	dir := os.Getenv("AGX_FLOW_LEDGER_TREE")
	if dir == "" {
		return
	}
	branch := filepath.Base(dir)
	args := expectBlobArgs("spec.md", "auto", sha256Hex(branch+"\n"), folderX)
	writeFile(t, dir, "ready", "")
	ctx, cancel := context.WithTimeout(t.Context(), runTimeout)
	defer cancel()
	waitLedgerSignal(t, ctx, filepath.Join(filepath.Dir(dir), "start"))
	res := runFlow(t, dir, nil, args...)
	t.Logf("pid %d %v: exit %d, stdout=%q stderr=%q", os.Getpid(), args, res.code, res.stdout, res.stderr)
	mustExit(t, res, 0, "guarded approval")
}

func waitLedgerSignal(t *testing.T, ctx context.Context, path string) {
	t.Helper()
	tick := time.NewTicker(time.Millisecond)
	defer tick.Stop()
	for {
		if _, err := os.Stat(path); err == nil {
			return
		} else if !os.IsNotExist(err) {
			t.Fatal(err)
		}
		select {
		case <-ctx.Done():
			t.Fatalf("waiting for %s: %v", path, ctx.Err())
		case <-tick.C:
		}
	}
}
