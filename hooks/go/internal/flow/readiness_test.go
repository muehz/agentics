package flow

import (
	"bytes"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestPlanSourceEvidenceAtWrite(t *testing.T) {
	t.Parallel()
	const intent = "# Intent\n"
	for _, tc := range []struct {
		name                string
		when                string
		interrupted, linked bool
	}{
		{name: "guarded bytes with preceding tied sources", when: "2026-11-01T10:00:00Z", linked: true},
		{name: "source approvals later in trail", when: "2026-11-01T10:00:01Z"},
		{name: "interrupted ledger line swallows approval", when: "2026-11-01T10:00:00Z", interrupted: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fx := withFiles(map[string]string{"plan.md": linkedPlan, "spec.md": linkedSpec, "intent.md": intent})(t)
			specHash := firstRuleHash(fx.repo, fx.folder, "spec.md")
			if specHash == "" {
				t.Fatal("missing spec blob")
			}
			writeState(t, fx.repo, fx.folder,
				row(tc.when, "intent", "approve", "intent.md", "ok", "approved", "text="+sha256Hex(intent), contractNext),
				row(tc.when, "spec", "approve", "spec.md", "ok", "approved", "blob="+specHash, contractNext))
			ledger := tc.when + "\tapprove\t" + fx.folder + "\tintent.md\t" + sha256Hex(intent) + "\n" +
				tc.when + "\tapprove\t" + fx.folder + "\tspec.md\t" + specHash + "\n"
			if tc.interrupted {
				ledger += "partial\t"
			}
			writeFile(t, fx.repo, ".git/agentics/flow/ledger.tsv", ledger)
			// The clock is first sampled when appending state, after the guard.
			at := time.Date(2026, 11, 1, 10, 0, 0, 0, time.UTC)
			now := func() time.Time {
				writeFile(t, fx.repo, fx.folder+"/plan.md", "# Replacement\n")
				sampled := at
				at = at.Add(time.Second)
				return sampled
			}
			hash := sha256Hex(linkedPlan)
			var out bytes.Buffer
			if code := Run(expectBlobArgs("plan.md", "auto", hash, fx.folder), fx.repo, os.Getenv, now, &out, &out); code != 0 {
				t.Fatalf("exit %d: %s", code, out.String())
			}
			rows := stateRowsIn(t, fx.statePath())
			if len(rows) != 3 || rows[2][7] != "text="+hash {
				t.Fatalf("approval lost or changed: %v", rows)
			}
			entries := readLedger(filepath.Join(fx.repo, ".git"), fx.folder, nil)
			if got := entries[ledgerEntry{"approve", fx.folder, "plan.md", hash}]; (got != "") == tc.interrupted {
				t.Fatalf("unexpected plan attestation %q, interrupted=%v", got, tc.interrupted)
			} else if !tc.interrupted && got != rows[2][0] {
				t.Fatalf("plan receipt timestamp %q, want state timestamp %q", got, rows[2][0])
			}
			want := ""
			if tc.linked {
				want = entries[ledgerEntry{"approve", fx.folder, "plan.md", hash}]
			}
			if got := entries[ledgerEntry{"plan-source", fx.folder, "plan.md", hash}]; got != want {
				t.Fatalf("plan-source timestamp %q, want %q", got, want)
			}
		})
	}
}

const (
	linkedPlan = "---\nderived-from: [spec.md]\n---\n\n# Plan\n"
	linkedSpec = "---\nderived-from: [intent.md]\n---\n\n# Spec\n"
)

func TestPlanReadinessSourceReceipts(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, target string
		tied, before bool
	}{
		{"later spec", "spec.md", false, false},
		{"tied intent", "intent.md", true, false},
		{"before plan", "spec.md", false, true},
		{"tied before plan", "spec.md", true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			files := map[string]string{"intent.md": "# Intent\n", "spec.md": linkedSpec, "plan.md": linkedPlan}
			fx := withFiles(files)(t)
			at := time.Date(2026, 11, 1, 10, 0, 0, 0, time.UTC)
			now := func() time.Time {
				sampled := at
				if !tc.tied {
					at = at.Add(time.Second)
				}
				return sampled
			}
			log := func(args []string) {
				t.Helper()
				var out bytes.Buffer
				if code := Run(args, fx.repo, os.Getenv, now, &out, &out); code != 0 {
					t.Fatalf("log %v: exit %d: %s", args, code, out.String())
				}
			}
			approve := func(target string) {
				t.Helper()
				log(expectBlobArgs(target, "auto", sha256Hex(files[target]), fx.folder))
			}
			approve("intent.md")
			approve("spec.md")
			if tc.tied {
				// Identical spec rows count once in the trail, even when
				// both guarded writes left receipts.
				approve("spec.md")
			}
			if !tc.before {
				approve("plan.md")
			}
			log(contractLog(strings.TrimSuffix(tc.target, ".md"), "approve", tc.target, "ok", "typed", "text="+sha256Hex(files[tc.target]), contractNext))
			if tc.before {
				approve("plan.md")
			}
			ledger := strings.Join(readLines(t, ledgerPathOf(fx.repo)), "\n")
			if linked := strings.Contains(ledger, "\tplan-source\t"); linked == tc.before {
				t.Errorf("unexpected source link, ledger %q", ledger)
			}
			lines := statusOf(t, fx.repo, fx.folder)
			if got := lineWith(lines, "approvals: "+tc.target+" "); !strings.HasSuffix(got, " current") {
				t.Errorf("earlier consent still confirms the content: %q", got)
			}
			if got := lineWith(lines, "readiness:"); got != "readiness: plan.md blocked" {
				t.Errorf("typed source moved readiness: %q", got)
			}
			at = at.Add(time.Second)
			approve(tc.target)
			// A genuine renewal confirms the latest source. It cannot prove
			// the spec at plan approval when that row was typed.
			want := "compare"
			if tc.before {
				want = "blocked"
			}
			if got := lineWith(statusOf(t, fx.repo, fx.folder), "readiness:"); got != "readiness: plan.md "+want {
				t.Errorf("after guarded renewal want %s, got %q", want, got)
			}
		})
	}
}

func TestPlanReadinessStatusRepeatedPlanHash(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, want string
		step       time.Duration
		relinked   bool
	}{
		{"distinct seconds", "blocked", time.Second, false},
		{"same second", "blocked", 0, false},
		{"interrupted tied approval", "blocked", 0, false},
		{"fresh proof across seconds", "compare", time.Second, true},
		{"fresh proof within second", "compare", 0, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			fx := localState(nil)(t)
			dir := filepath.Dir(fx.statePath())
			at := time.Date(2026, 11, 1, 10, 0, 0, 0, time.UTC)
			// A nonzero step advances the clock between samples. Each guarded
			// plan approval uses one instant for its state and ledger writes.
			now := func() time.Time {
				sampled := at
				at = at.Add(tc.step)
				return sampled
			}
			approve := func(target, body, why string) {
				t.Helper()
				writeFile(t, dir, target, body)
				args := expectBlobArgs(target, "auto", sha256Hex(body), fx.folder)
				args[5] = why
				var out bytes.Buffer
				if code := Run(args, fx.repo, os.Getenv, now, &out, &out); code != 0 {
					t.Fatalf("approve %s: exit %d: %s", target, code, out.String())
				}
			}
			approve("intent.md", "# Intent\n", "initial")
			approve("spec.md", linkedSpec, "initial")
			approve("plan.md", linkedPlan, "initial")
			revision := strings.Replace(linkedSpec, "[intent.md]", "none", 1)
			links := 1
			if tc.relinked {
				revision = linkedSpec + "Second revision\n"
				links++
			}
			approve("spec.md", revision, "revised")
			if tc.name == "interrupted tied approval" {
				// An unfinished line swallows the next approval, leaving
				// only the earlier consent and link readable for this hash.
				path := ledgerPathOf(fx.repo)
				writeFile(t, filepath.Dir(path), filepath.Base(path), strings.Join(readLines(t, path), "\n")+"\npartial\t")
			}
			approve("plan.md", linkedPlan, "renewed")
			approve("spec.md", linkedSpec+"Third revision\n", "latest")
			writeFile(t, dir, "plan.md", linkedPlan+"Edited\n")

			ledger := strings.Join(readLines(t, ledgerPathOf(fx.repo)), "\n")
			key := "\t" + fx.folder + "\tplan.md\t" + sha256Hex(linkedPlan)
			if strings.Count(ledger, "\tapprove"+key) != 2 || strings.Count(ledger, "\tplan-source"+key) != links {
				t.Fatalf("want two plan approvals and %d links, got %q", links, ledger)
			}
			lines := statusOf(t, fx.repo, fx.folder)
			if got := lineWith(lines, "readiness:"); got != "readiness: plan.md "+tc.want {
				t.Fatalf("want %s after identical plan reapproval, got %q", tc.want, got)
			}
		})
	}
}

func TestPlanReadinessStatusFreshProofAfterUnconfirmedPlan(t *testing.T) {
	t.Parallel()
	files := map[string]string{"intent.md": "# Intent\n", "spec.md": linkedSpec, "plan.md": linkedPlan}
	older := row("2026-11-01T10:00:00Z", "decompose", "approve", "plan.md", "ok", "typed", "text="+sha256Hex(linkedPlan), contractNext)
	fx := localState(files, older)(t)
	now := func() time.Time { return time.Date(2026, 11, 1, 10, 0, 1, 0, time.UTC) }
	for _, target := range []string{"intent.md", "spec.md", "plan.md"} {
		args := expectBlobArgs(target, "auto", sha256Hex(files[target]), fx.folder)
		var out bytes.Buffer
		if code := Run(args, fx.repo, os.Getenv, now, &out, &out); code != 0 {
			t.Fatalf("approve %s: exit %d: %s", target, code, out.String())
		}
	}
	ledger := strings.Join(readLines(t, ledgerPathOf(fx.repo)), "\n")
	key := "\t" + fx.folder + "\tplan.md\t" + sha256Hex(linkedPlan)
	if strings.Count(ledger, "\tapprove"+key) != 1 || strings.Count(ledger, "\tplan-source"+key) != 1 {
		t.Fatalf("want one guarded plan approval and source link, got %q", ledger)
	}
	writeFile(t, filepath.Dir(fx.statePath()), "plan.md", linkedPlan+"Edited\n")
	if got := lineWith(statusOf(t, fx.repo, fx.folder), "readiness:"); got != "readiness: plan.md compare" {
		t.Fatalf("want compare after fresh guarded approval, got %q", got)
	}
}

func TestPlanReadinessStatusUnconfirmedCutoff(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, key string
		edited    bool
	}{
		{"current plan", "text", false},
		{"historical plan", "text", true},
		{"historical blob", "blob", true},
	} {
		for _, step := range []time.Duration{0, time.Second} {
			t.Run(tc.name+"/"+step.String(), func(t *testing.T) {
				t.Parallel()
				spec := linkedSpec
				if tc.edited {
					spec = strings.Replace(spec, "[intent.md]", "none", 1)
				}
				files := map[string]string{"intent.md": "# Intent\n", "spec.md": spec, "plan.md": linkedPlan}
				fx := withFiles(files)(t)
				at := time.Date(2026, 11, 1, 10, 0, 0, 0, time.UTC)
				log := func(args []string) {
					t.Helper()
					var out bytes.Buffer
					if code := Run(args, fx.repo, os.Getenv, func() time.Time { return at }, &out, &out); code != 0 {
						t.Fatalf("log %v: exit %d: %s", args, code, out.String())
					}
				}
				for _, target := range []string{"intent.md", "spec.md"} {
					log(expectBlobArgs(target, "auto", sha256Hex(files[target]), fx.folder))
				}
				hash := sha256Hex(linkedPlan)
				if tc.key == "blob" {
					hash = firstRuleHash(fx.repo, fx.folder, "plan.md")
					log(contractLog("decompose", "approve", "plan.md", "ok", "original", "blob="+hash, contractNext))
					entry := ledgerEntry{"approve", fx.folder, "plan.md", hash}
					if err := appendLedger(filepath.Join(fx.repo, ".git"), entry, at); err != nil {
						t.Fatal(err)
					}
				} else {
					log(expectBlobArgs("plan.md", "auto", hash, fx.folder))
				}
				commitAll(t, fx.repo, "original documents")
				at = at.Add(step)
				revised := linkedSpec + "Revised\n"
				writeFile(t, fx.repo, fx.folder+"/spec.md", revised)
				log(expectBlobArgs("spec.md", "auto", sha256Hex(revised), fx.folder))
				at = at.Add(step)
				log(contractLog("decompose", "approve", "plan.md", "ok", "typed", tc.key+"="+hash, contractNext))
				want := "current"
				if tc.edited {
					writeFile(t, fx.repo, fx.folder+"/plan.md", linkedPlan+"Edited\n")
					want = "stale"
				}
				lines := statusOf(t, fx.repo, fx.folder)
				if got := lineWith(lines, "approvals: plan.md "); got != "approvals: plan.md approved 2026-11-01 "+want {
					t.Fatalf("want unchanged %s approval diagnostic, got %q", want, got)
				}
				if got := lineWith(lines, "readiness:"); got != "readiness: plan.md blocked" {
					t.Fatalf("unconfirmed repeat moved the governing spec cutoff: %q", got)
				}
			})
		}
	}
}

func TestPriorPlanOrigin(t *testing.T) {
	t.Parallel()
	const at = "2026-11-01T10:00:00Z"
	const intent = "# Intent\n"
	for _, tc := range []struct {
		name, want string
		renewSpec  bool
	}{
		{"text with deleted revision", "compare", false},
		{"legacy blob with replaced spec", "compare", true},
		{"same spec under new hash rule", "compare", true},
		{"interrupted link", "compare", false},
		{"unchanged plan with renewed spec", "compare", true},
		{"new plan header", "blocked", false},
		{"new spec header", "blocked", true},
		{"missing old plan copy", "blocked", false},
		{"missing old spec copy", "blocked", true},
		{"spec first approved after plan", "blocked", true},
		{"spec revoked before plan", "blocked", true},
		{"unconfirmed prior spec", "blocked", true},
		{"no local copy", "blocked", false},
		{"interrupted consent", "blocked", false},
		{"replayed consent", "blocked", false},
		{"outside history window", "blocked", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			plan, spec := linkedPlan, linkedSpec
			switch tc.name {
			case "new plan header":
				plan = strings.Replace(plan, "[spec.md]", "none", 1)
			case "new spec header":
				spec = strings.Replace(spec, "[intent.md]", "none", 1)
			}
			files := map[string]string{"intent.md": intent, "spec.md": spec, "plan.md": plan}
			setup := withFiles(files)
			if tc.name == "no local copy" {
				setup = localState(files)
			}
			fx := setup(t)
			dir := filepath.Dir(fx.statePath())
			var rows []string
			var ledger string
			when := at
			approve := func(target, key, hash string, confirmed bool) {
				t.Helper()
				if hash == "" {
					t.Fatal("missing approval hash for " + target)
				}
				phase := strings.TrimSuffix(target, ".md")
				if target == "plan.md" {
					phase = "decompose"
				}
				rows = append(rows, row(when, phase, "approve", target, "ok", "approved", key+"="+hash, contractNext))
				if confirmed {
					ledger += when + "\tapprove\t" + fx.folder + "\t" + target + "\t" + hash + "\n"
				}
			}
			key, specHash, planHash := "text", sha256Hex(spec), sha256Hex(plan)
			if tc.name == "legacy blob with replaced spec" || tc.name == "same spec under new hash rule" {
				key = "blob"
				specHash = firstRuleHash(fx.repo, fx.folder, "spec.md")
				planHash = firstRuleHash(fx.repo, fx.folder, "plan.md")
			}
			approve("intent.md", "text", sha256Hex(intent), true)
			if tc.name != "spec first approved after plan" {
				approve("spec.md", key, specHash, tc.name != "unconfirmed prior spec")
			}
			switch tc.name {
			case "spec revoked before plan":
				rows = append(rows, row(at, "spec", "revoke", "spec.md", "ok", "withdrawn", "none", contractNext))
			case "replayed consent":
				rows = append(rows, row(at, "decompose", "revoke", "plan.md", "ok", "withdrawn", "none", contractNext))
			}
			approve("plan.md", key, planHash, tc.name != "interrupted consent")
			switch tc.name {
			case "interrupted consent":
				ledger += at + "\tapprove\t" + fx.folder + "\tplan.md\t" + planHash[:8]
			case "interrupted link":
				ledger += at + "\tplan-source\t" + fx.folder + "\tplan.md\t" + planHash[:8]
			}
			switch tc.name {
			case "missing old spec copy", "same spec under new hash rule":
				writeFile(t, dir, "spec.md", linkedSpec+"Never approved\n")
			case "missing old plan copy":
				writeFile(t, dir, "plan.md", linkedPlan+"Never approved\n")
			}
			pointer := localPointer
			if !fx.local {
				commitAll(t, fx.repo, "initial documents")
				pointer = foundPointer(t, fx.repo, "HEAD", fx.folder+"/plan.md")
			}
			switch tc.name {
			case "text with deleted revision":
				git(t, fx.repo, "rm", "-q", fx.folder+"/plan.md")
				commitAll(t, fx.repo, "delete plan")
			case "outside history window":
				for i := range 20 {
					writeFile(t, dir, "plan.md", linkedPlan+strconv.Itoa(i)+"\n")
					commitAll(t, fx.repo, "revise plan")
				}
				pointer = stalePointerText
			case "missing old plan copy":
				pointer = stalePointerText
			}
			if tc.renewSpec {
				revised := linkedSpec + "Revised\n"
				if tc.name == "same spec under new hash rule" {
					revised = linkedSpec
				}
				writeFile(t, dir, "spec.md", revised)
				if tc.name == "spec revoked before plan" {
					// The renewal must be confirmed after the revoke so only
					// the missing pre-plan approval blocks comparison.
					when = "2026-11-01T10:00:01Z"
				}
				approve("spec.md", "text", sha256Hex(revised), true)
			}
			if tc.name != "unchanged plan with renewed spec" {
				writeFile(t, dir, "plan.md", linkedPlan+"Reordered tasks\n")
			}
			state := headerRow + "\n" + strings.Join(rows, "\n") + "\n"
			writeFile(t, dir, "state.tsv", state)
			writeFile(t, fx.repo, ".git/agentics/flow/ledger.tsv", ledger)
			lines := statusOf(t, fx.repo, fx.folder)
			if got := lineWith(lines, "readiness:"); got != "readiness: plan.md "+tc.want {
				t.Fatalf("want %s, got %s", tc.want, got)
			}
			if tc.name != "unchanged plan with renewed spec" {
				advice := planNext
				if tc.want == "compare" {
					advice = "Compare the plan with the approved scope before proceeding."
				}
				if got := lineWith(lines, "stale: "+fx.folder+"/plan.md "); !strings.HasSuffix(got, "). "+pointer+". "+advice) {
					t.Fatalf("unexpected pointer or advice: %s", got)
				}
			}
			for path, want := range map[string]string{fx.statePath(): state, ledgerPathOf(fx.repo): ledger} {
				if got, err := os.ReadFile(path); err != nil || string(got) != want {
					t.Fatalf("status changed %s: %v", path, err)
				}
			}
		})
	}
}

func TestPlanReadinessStatus(t *testing.T) {
	t.Parallel()
	const standalone = "---\nderived-from: none\n---\n\n# Plan\n"
	const changed = linkedPlan + "Reordered tasks\n"
	const compare = "Compare the plan with the approved scope before proceeding."
	for _, tc := range []struct {
		name, want, approval, advice string
	}{
		{"linked tied approvals", "current", "current", ""},
		{"exact copies without link receipt", "current", "current", ""},
		{"edited local plan", "compare", "stale", compare},
		{"edited committed plan", "compare", "stale", compare},
		{"later spec approval", "compare", "current", ""},
		{"later intent approval", "compare", "current", ""},
		{"changed reapproved intent", "compare", "current", ""},
		{"stale intent", "blocked", "current", ""},
		{"stale spec", "blocked", "current", ""},
		{"stale spec and plan", "blocked", "stale", "Resolve spec.md first."},
		{"missing intent", "blocked", "current", ""},
		{"unreadable spec", "blocked", "current", ""},
		{"revoked spec", "blocked", "current", ""},
		{"unconfirmed intent", "blocked", "current", ""},
		{"no plan approval", "blocked", "", ""},
		{"missing plan", "blocked", "stale", "Restore a readable plan.md first."},
		{"unreadable plan", "blocked", "stale", "Restore a readable plan.md first."},
		{"revoked missing plan", "blocked", "", ""},
		{"replayed after revoke", "blocked", "stale", ""},
		{"expired link", "blocked", "stale", ""},
		{"foreign approval", "blocked", "stale", ""},
		{"foreign link", "blocked", "stale", ""},
		{"forged approval", "blocked", "stale", ""},
		{"wrong hash rule", "blocked", "stale", ""},
		{"invalid header", "blocked", "current", ""},
		{"removed link", "blocked", "stale", ""},
		{"spec lost link", "blocked", "current", ""},
		{"standalone", "current", "current", ""},
		{"edited standalone", "blocked", "stale", planNext},
		{"added link", "blocked", "stale", planNext},
		{"legacy design", "current", "current", ""},
		{"missing design", "blocked", "current", ""},
		{"direct intent", "current", "current", ""},
		{"edited direct intent plan", "blocked", "stale", planNext},
		{"direct modern intent", "blocked", "current", ""},
		{"direct incomplete intent", "blocked", "current", ""},
		{"brief only", "", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			plan := linkedPlan
			switch tc.name {
			case "standalone", "edited standalone", "added link":
				plan = standalone
			case "legacy design", "missing design":
				plan = strings.Replace(plan, "spec.md", "design.md", 1)
			case "direct intent", "edited direct intent plan", "direct modern intent", "direct incomplete intent":
				plan = strings.Replace(plan, "spec.md", "intent.md", 1)
			case "invalid header":
				plan = strings.Replace(plan, "spec.md", "../spec.md", 1)
			}
			files := map[string]string{"plan.md": plan, "spec.md": linkedSpec, "intent.md": "# Intent\n"}
			targets := []string{"intent.md", "spec.md", "plan.md"}
			switch tc.name {
			case "legacy design":
				files["design.md"] = "# Design\n"
			case "direct intent", "edited direct intent plan", "direct modern intent", "direct incomplete intent":
				delete(files, "spec.md")
				targets = []string{"plan.md"}
				if tc.name != "direct incomplete intent" {
					files["intent.md"] += "## Problem\n## Outcome\n## Constraints\n## Decisions\n## Open questions\n"
				}
				if tc.name == "direct modern intent" {
					files["intent.md"] += "## Affected users and systems\n"
					targets = []string{"intent.md", "plan.md"}
				}
			case "brief only":
				files, targets = map[string]string{"brief.md": "# Brief\n"}, []string{"brief.md"}
			case "no plan approval":
				targets = targets[:2]
			}
			setup := withFiles(files)
			if tc.name == "edited local plan" {
				setup = localState(files)
			}
			fx := setup(t)
			dir := filepath.Dir(fx.statePath())
			at := time.Date(2026, 11, 1, 10, 0, 0, 0, time.UTC)
			log := func(args ...string) {
				t.Helper()
				var out bytes.Buffer
				if code := Run(args, fx.repo, os.Getenv, func() time.Time { return at }, &out, &out); code != 0 {
					t.Fatalf("exit %d: %s", code, out.String())
				}
			}
			approve := func(target, why string) {
				t.Helper()
				hash, ok := fileTextHash(dir, target)
				if !ok {
					t.Fatal(target)
				}
				args := expectBlobArgs(target, "auto", hash, fx.folder)
				args[5] = why
				log(args...)
			}
			for _, target := range targets {
				approve(target, "initial")
			}
			remove := func(target string) {
				t.Helper()
				if err := os.Remove(filepath.Join(dir, target)); err != nil {
					t.Fatal(err)
				}
			}
			ledger := ledgerPathOf(fx.repo)
			replace := func(path, old, new string) {
				t.Helper()
				body, err := os.ReadFile(path)
				if err != nil || !strings.Contains(string(body), old) {
					t.Fatalf("missing %q in %s: %v", old, path, err)
				}
				writeFile(t, filepath.Dir(path), filepath.Base(path), strings.Replace(string(body), old, new, 1))
			}
			switch tc.name {
			case "exact copies without link receipt":
				replace(ledger, "\tplan-source\t", "\tpartial\t")
			case "later spec approval":
				approve("spec.md", "renewed")
			case "later intent approval":
				approve("intent.md", "renewed")
			case "changed reapproved intent", "stale intent":
				writeFile(t, dir, "intent.md", "# Revised\n")
				if tc.name == "changed reapproved intent" {
					approve("intent.md", "renewed")
				}
			case "stale spec", "stale spec and plan":
				writeFile(t, dir, "spec.md", linkedSpec+"Edit\n")
			case "missing intent":
				remove("intent.md")
			case "unreadable spec", "unreadable plan":
				name := strings.TrimPrefix(tc.name, "unreadable ") + ".md"
				remove(name)
				if err := os.Mkdir(filepath.Join(dir, name), 0o755); err != nil {
					t.Fatal(err)
				}
			case "revoked spec":
				log(contractLog("spec", "revoke", "spec.md", "ok", "withdrawn", "none", contractNext)...)
			case "missing plan":
				remove("plan.md")
			case "revoked missing plan", "replayed after revoke", "expired link":
				log(contractLog("decompose", "revoke", "plan.md", "ok", "withdrawn", "none", contractNext)...)
				if tc.name == "revoked missing plan" {
					remove("plan.md")
				} else {
					log(contractLog("decompose", "approve", "plan.md", "ok", "replayed", "text="+sha256Hex(plan), contractNext)...)
					if tc.name == "expired link" {
						replace(ledger, "00Z\tapprove\t"+fx.folder+"\tplan.md", "01Z\tapprove\t"+fx.folder+"\tplan.md")
					} else {
						// Isolate the consent check from the link's own expiry.
						replace(ledger, "00Z\tplan-source\t", "01Z\tplan-source\t")
					}
				}
			case "unconfirmed intent":
				replace(ledger, "\tintent.md\t", "\tother.md\t")
			case "foreign approval":
				replace(ledger, "approve\t"+fx.folder+"\tplan.md", "approve\tother\tplan.md")
			case "foreign link":
				replace(ledger, "plan-source\t"+fx.folder, "plan-source\tother")
			case "forged approval":
				replace(fx.statePath(), "text="+sha256Hex(plan), "text="+sha256Hex("other"))
				replace(ledger, "plan-source\t"+fx.folder+"\tplan.md\t"+sha256Hex(plan), "plan-source\t"+fx.folder+"\tplan.md\t"+sha256Hex("other"))
			case "wrong hash rule":
				replace(fx.statePath(), "text="+sha256Hex(plan), "blob="+sha256Hex(plan))
			case "spec lost link":
				writeFile(t, dir, "spec.md", strings.Replace(linkedSpec, "[intent.md]", "none", 1))
				approve("spec.md", "renewed")
			case "removed link":
				writeFile(t, dir, "plan.md", standalone)
			case "added link":
				writeFile(t, dir, "plan.md", linkedPlan)
			case "edited standalone", "edited direct intent plan":
				writeFile(t, dir, "plan.md", plan+"Edit\n")
			}
			switch tc.name {
			case "edited local plan", "edited committed plan", "stale spec and plan", "replayed after revoke", "expired link", "foreign approval", "foreign link":
				writeFile(t, dir, "plan.md", changed)
			}
			before := func(path string) string {
				t.Helper()
				b, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				return string(b)
			}
			stateRows, records := before(fx.statePath()), before(ledger)
			lines := statusOf(t, fx.repo, fx.folder)
			if !slices.Equal(lines, statusOf(t, fx.repo, fx.folder)) || stateRows != before(fx.statePath()) || records != before(ledger) {
				t.Fatal("repeated status changed output, state or ledger")
			}
			var readiness []string
			for _, line := range lines {
				if strings.HasPrefix(line, "readiness:") {
					readiness = append(readiness, line)
				}
			}
			if tc.want == "" {
				if len(readiness) != 0 {
					t.Fatalf("unexpected readiness: %q", readiness)
				}
				return
			}
			want := "readiness: plan.md " + tc.want
			if !slices.Equal(readiness, []string{want}) || slices.Index(lines, want)+1 != slices.Index(lines, "orders: none") {
				t.Fatalf("want only %q before orders, got %q", want, lines)
			}
			approval := ""
			if tc.approval != "" {
				approval = "approvals: plan.md approved 2026-11-01 " + tc.approval
			}
			if got := lineWith(lines, "approvals: plan.md "); got != approval {
				t.Fatalf("plan approval %q, want %q", got, approval)
			}
			if tc.advice != "" {
				stale := lineWith(lines, "stale: "+fx.folder+"/plan.md ")
				if !strings.HasSuffix(stale, ". "+tc.advice) || tc.want == "compare" && strings.Contains(stale, "approve it again") {
					t.Fatalf("want %q, got %q", tc.advice, stale)
				}
			}
		})
	}
}

func TestPlanSourceEvidence(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, plan, spec, intent string
		linked                   bool
	}{
		{name: "linked", linked: true},
		{name: "legacy intent", intent: "---\r\nderived-from: none\r\n---\r\n\r\n# Intent\r\n", linked: true},
		{name: "typed plan"},
		{name: "failed plan"},
		{name: "changed offer"},
		{name: "typed spec"},
		{name: "stale intent"},
		{name: "missing intent"},
		{name: "foreign ledger"},
		{name: "missing ledger"},
		{name: "same-second revoke"},
		{name: "revoked spec"},
		{name: "no source", plan: "---\nderived-from: none\n---\n\n# Plan\n"},
		{name: "direct intent", plan: "---\nderived-from: [intent.md]\n---\n\n# Plan\n"},
		{name: "multiple fields", plan: "---\nderived-from: [spec.md]\nextra: yes\n---\n\n# Plan\n"},
		{name: "multiple sources", spec: "---\nderived-from: [intent.md, design.md]\n---\n\n# Spec\n"},
		{name: "non-sibling", plan: "---\nderived-from: [../spec.md]\n---\n\n# Plan\n"},
		{name: "malformed intent", intent: "---\nderived-from: [spec.md]\n---\n\n# Intent\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			plan, spec, intent := linkedPlan, linkedSpec, "# Intent\n"
			if tc.plan != "" {
				plan = tc.plan
			}
			if tc.spec != "" {
				spec = tc.spec
			}
			if tc.intent != "" {
				intent = tc.intent
			}
			fx := withFiles(map[string]string{"plan.md": plan, "spec.md": spec, "intent.md": intent})(t)
			ledger := ledgerPathOf(fx.repo)
			for _, target := range []string{"intent.md", "spec.md"} {
				hash, ok := fileTextHash(filepath.Dir(fx.statePath()), target)
				if !ok {
					t.Fatal(target)
				}
				args := expectBlobArgs(target, "auto", hash, fx.folder)
				if tc.name == "typed spec" && target == "spec.md" {
					args = contractLog("spec", "approve", target, "ok", "typed", "text="+hash, contractNext)
				}
				mustExit(t, runFlow(t, fx.repo, nil, args...), 0, "approve "+target)
			}
			hash := sha256Hex(plan)
			args := contractLog("decompose", "approve", "plan.md", "ok", contractWhy, "auto", contractNext, "--expect-blob", hash)
			step := contractStep{args: args, check: quiet}
			switch tc.name {
			case "typed plan":
				step.args = contractLog("decompose", "approve", "plan.md", "ok", contractWhy, "text="+hash, contractNext)
			case "failed plan":
				args[4] = "failed"
			case "changed offer":
				writeFile(t, fx.repo, fx.folder+"/plan.md", plan+"changed\n")
				step.code = 2
				step.check = func(t *testing.T, _ *contractFixture, r result) {
					if !strings.Contains(r.stderr, "does not match --expect-blob") {
						t.Fatal(r.stderr)
					}
				}
			case "stale intent":
				writeFile(t, fx.repo, fx.folder+"/intent.md", intent+"changed\n")
			case "missing intent":
				if err := os.Remove(filepath.Join(fx.repo, fx.folder, "intent.md")); err != nil {
					t.Fatal(err)
				}
			case "foreign ledger":
				body, err := os.ReadFile(ledger)
				if err != nil {
					t.Fatal(err)
				}
				writeFile(t, fx.repo, ".git/agentics/flow/ledger.tsv", strings.ReplaceAll(string(body), fx.folder, "other"))
			case "missing ledger":
				if err := os.Remove(ledger); err != nil {
					t.Fatal(err)
				}
			case "same-second revoke":
				ts := cells(readLines(t, ledger)[1])[0]
				writeState(t, fx.repo, fx.folder,
					row(ts, "intent", "approve", "intent.md", "ok", "approved", "text="+sha256Hex(intent), contractNext),
					row(ts, "spec", "revoke", "spec.md", "ok", "withdrawn", "none", contractNext),
					row(ts, "spec", "approve", "spec.md", "ok", "replay", "text="+sha256Hex(spec), contractNext))
			case "revoked spec":
				logOK(t, fx.repo, fx.folder, "spec", "revoke", "spec.md", "ok", "withdrawn", "none", contractNext)
			}
			before := readLines(t, fx.statePath())
			agreeStep(t, fx, step, 0, tc.linked)
			if step.code == 0 {
				row := cellsRow("decompose", "approve", "plan.md", args[4], contractWhy, "text="+hash, contractNext)
				after := readLines(t, fx.statePath())
				if len(after) != len(before)+1 || !slices.Equal(after[:len(before)], before) || !strings.HasSuffix(after[len(before)], "\t"+row) {
					t.Fatalf("want one ordinary approval row ending in %q, got %q", row, after)
				}
			} else if !slices.Equal(before, readLines(t, fx.statePath())) {
				t.Fatal("rejected approval changed state")
			}
		})
	}
}
