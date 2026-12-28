package flow

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A source-free plan has exactly two guarded effects, the approval row and
// its local receipt. Keep physical lines intact, even for identical writes.
const modelPlan = "---\nderived-from: none\n---\n# Plan\n"

type approvalPrefix struct {
	plan, state, ledger string
}

func (p approvalPrefix) replay(t *testing.T) string {
	t.Helper()
	repo := newRepo(t)
	writeFile(t, repo, folderX+"/plan.md", p.plan)
	writeFile(t, repo, folderX+"/state.tsv", p.state)
	if p.ledger != "" {
		writeFile(t, repo, ".git/agentics/flow/ledger.tsv", p.ledger)
	}
	return repo
}

func (p approvalPrefix) check(t *testing.T, repo string, approval, readiness string) string {
	t.Helper()
	for path, want := range map[string]string{
		filepath.Join(repo, folderX, "plan.md"):   p.plan,
		filepath.Join(repo, folderX, "state.tsv"): p.state,
		ledgerPathOf(repo):                        p.ledger,
	} {
		got, err := os.ReadFile(path)
		if want == "" && os.IsNotExist(err) {
			continue
		}
		if err != nil || want == "" || string(got) != want {
			t.Fatalf("%s: got %q (%v), want %q", filepath.Base(path), got, err, want)
		}
	}
	lines := statusOf(t, repo, folderX)
	if got := lineWith(lines, "hashes: plan.md "); got != "hashes: plan.md text="+sha256Hex(p.plan) {
		t.Fatalf("plan hash mismatch: %q", got)
	}
	want := "approvals: none"
	if approval != "none" {
		want = "approvals: plan.md approved 2026-10-14 " + approval
	}
	if got := lineWith(lines, "approvals:"); got != want {
		t.Fatalf("approval: got %q, want %q", got, want)
	}
	got := lineWith(lines, "readiness:")
	if got != "readiness: plan.md "+readiness {
		t.Fatalf("readiness: got %q, want %q", got, readiness)
	}
	return got
}

func modelApproval(at, hash string) string {
	return row(at, "decompose", "approve", "plan.md", "ok", "approved", "text="+hash, "execute go") + "\n"
}

func TestApprovalModelMissingReceipt(t *testing.T) {
	t.Parallel()
	p := approvalPrefix{plan: modelPlan, state: headerRow + "\n" + modelApproval("2026-10-14T12:00:01Z", sha256Hex(modelPlan))}
	got := p.check(t, p.replay(t), "unconfirmed here", "blocked")

	// A hash-only model would grant readiness on this exact replay. Require
	// the disagreement to be about readiness, after verifying the hash.
	hashOnly := "blocked"
	if strings.Contains(p.state, "\ttext="+sha256Hex(p.plan)+"\t") {
		hashOnly = "current"
	}
	if got == "readiness: plan.md "+hashOnly {
		t.Fatalf("matching hash alone after replay without receipt escaped detection: %q", got)
	}
}

func runApprovalLog(t *testing.T, repo string, at time.Time, cells []string, want int, reject string) {
	t.Helper()
	args := append([]string{"log", "decompose"}, cells...)
	args = append(args, "--folder", folderX)
	var out, err strings.Builder
	env := make(map[string]string)
	for _, entry := range baseEnv("FLOW_SESSION=s1") {
		key, value, _ := strings.Cut(entry, "=")
		env[key] = value
	}
	getenv := func(key string) string { return env[key] }
	code := Run(args, repo, getenv, func() time.Time { return at }, &out, &err)
	if code != want || !strings.Contains(err.String(), reject) || (reject == "" && err.Len() != 0) {
		t.Fatalf("log %v: exit %d, stdout %q, stderr %q, want exit %d with %q", cells, code, out.String(), err.String(), want, reject)
	}
}

func TestApprovalModelPrefixes(t *testing.T) {
	t.Parallel()
	const edited = modelPlan + "Revised\n"
	originalHash := sha256Hex(modelPlan)
	first := modelApproval("2026-10-14T12:00:01Z", originalHash)
	p := approvalPrefix{plan: modelPlan, state: headerRow + "\n"}
	repo := p.replay(t)
	p.check(t, repo, "none", "blocked")

	// Each row ends at a write boundary or a rejected command. The interim
	// column is the text status between the two writes of a guarded approval.
	// A receipt for earlier identical text can confirm it at that point.
	for i, step := range []struct {
		op                           string
		second                       int
		interim, approval, readiness string
	}{
		{"missing guard", 0, "", "none", "blocked"},
		{"approve", 1, "unconfirmed here", "current", "current"},
		{"approve", 1, "current", "current", "current"},
		{"merge duplicate", 1, "", "current", "blocked"},
		{"approve", 2, "current", "current", "current"},
		{"restore earlier branch", 3, "", "current", "blocked"},
		{"merge later approval", 4, "", "current", "blocked"},
		{"approve", 5, "current", "current", "current"},
		{"edit", 6, "", "stale", "blocked"},
		{"wrong guard", 7, "", "stale", "blocked"},
		{"approve", 8, "unconfirmed here", "current", "current"},
		{"invalid revoke", 9, "", "current", "current"},
		{"revoke", 10, "", "none", "blocked"},
		{"wrong guard", 10, "", "none", "blocked"},
		{"approve", 10, "unconfirmed here", "unconfirmed here", "blocked"},
		{"approve", 11, "unconfirmed here", "current", "current"},
	} {
		t.Logf("prefix %d: %s at second %d", i+1, step.op, step.second)
		at := time.Date(2026, 10, 14, 12, 0, step.second, 0, time.UTC)
		ts := at.Format(time.RFC3339)
		hash := sha256Hex(p.plan)
		approve := []string{"approve", "plan.md", "ok", "approved", "auto", "execute go"}
		switch step.op {
		case "approve":
			args := append(approve, "--expect-blob", hash)
			// Deny the receipt append in a clean copy. Restore the prior
			// ledger for the reader without borrowing the successful write.
			before := p
			before.ledger = ""
			cut := before.replay(t)
			path := ledgerPathOf(cut)
			if err := os.MkdirAll(path, 0o755); err != nil {
				t.Fatal(err)
			}
			runApprovalLog(t, cut, at, args, 1, "partial write: appended "+folderX+"/state.tsv but could not record approve receipt for plan.md")
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			if p.ledger != "" {
				writeFile(t, cut, ".git/agentics/flow/ledger.tsv", p.ledger)
			}
			p.state += modelApproval(ts, hash)
			p.check(t, cut, step.interim, "blocked")
			p.check(t, p.replay(t), step.interim, "blocked")
			runApprovalLog(t, repo, at, args, 0, "")
			p.ledger += ts + "\tapprove\t" + folderX + "\tplan.md\t" + hash + "\n"
		case "missing guard":
			runApprovalLog(t, repo, at, approve, 2, "approve needs --expect-blob")
		case "wrong guard":
			runApprovalLog(t, repo, at, append(approve, "--expect-blob", originalHash), 2, "current text="+hash+" does not match --expect-blob")
		case "invalid revoke":
			runApprovalLog(t, repo, at, []string{"revoke", "plan.md", "ok", "withdrawn", "auto", "decompose go"}, 2, "auto applies to approve, order")
		case "revoke":
			runApprovalLog(t, repo, at, []string{"revoke", "plan.md", "ok", "withdrawn", "none", "decompose go"}, 0, "")
			p.state += row(ts, "decompose", "revoke", "plan.md", "ok", "withdrawn", "none", "decompose go") + "\n"
		case "edit":
			p.plan = edited
			writeFile(t, repo, folderX+"/plan.md", edited)
		case "merge duplicate", "merge later approval":
			p.state += modelApproval(ts, hash)
			writeFile(t, repo, folderX+"/state.tsv", p.state)
		case "restore earlier branch":
			// The two original writes still have both receipts, but a
			// later receipt for this plan survives the branch change.
			p.state = headerRow + "\n" + first + first
			writeFile(t, repo, folderX+"/state.tsv", p.state)
		default:
			t.Fatalf("unknown operation %q", step.op)
		}
		p.check(t, repo, step.approval, step.readiness)
		p.check(t, p.replay(t), step.approval, step.readiness)
	}
}
