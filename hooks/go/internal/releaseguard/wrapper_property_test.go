package releaseguard

import (
	"fmt"
	"math/rand"
	"regexp"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/settings/settingstest"
)

type wrapperDecision struct {
	id, want, got, wantCategory, gotCategory string
}

var releaseCategory = regexp.MustCompile(`\b[a-z0-9_]+_deploy\b`)

func (d wrapperDecision) mismatch() string {
	if d.got != d.want {
		return fmt.Sprintf("%s: got %s, want %s", d.id, d.got, d.want)
	}
	if d.want == "deny" && d.gotCategory != d.wantCategory {
		return fmt.Sprintf("%s: got category %q, want %q", d.id, d.gotCategory, d.wantCategory)
	}
	return ""
}

func releaseWrapperTrace(t *testing.T, seed int64, dir string) []wrapperDecision {
	t.Helper()
	fixtures := []struct{ id, command, want, category string }{
		{"apply", "kubectl apply -f production.yaml", "deny", "kubernetes_deploy"},
		{"client-preview", "kubectl apply --dry-run=client -f production.yaml", "pass", ""},
		{"server-preview", "kubectl apply --dry-run=server -f production.yaml", "deny", "kubernetes_deploy"},
		{"plan", "terraform plan", "pass", ""},
		{"destroy", "terraform destroy -auto-approve", "deny", "terraform_deploy"},
	}
	wrappers := []struct{ id, format string }{
		{"sudo", "sudo %s"},
		{"env", "env EXAMPLE=local %s"},
		{"conjunction", "true && %s"},
		{"sequence", "true; %s"},
		{"subshell", "( %s )"},
		{"bash", "bash -c '%s'"},
	}
	source := settingstest.Policy().Source()
	rng := rand.New(rand.NewSource(seed))
	var trace []wrapperDecision
	for _, f := range fixtures {
		check := func(tool, wrapper, command string) {
			id := fmt.Sprintf("seed=%d case=%d dialect=%s fixture=%s/%s", seed, len(trace), tool, wrapper, f.id)
			event := buildEventAt(t, dir, tool, map[string]any{"command": command})
			got, message := runFrom(t, source, event)
			trace = append(trace, wrapperDecision{id, f.want, got, f.category, releaseCategory.FindString(message)})
		}
		for _, w := range wrappers {
			command := fmt.Sprintf(w.format, f.command)
			check("Bash", w.id, command)
			// Compound outer forms preserve the single-quoted bash body.
			outer := wrappers[2+rng.Intn(3)]
			check("Bash", outer.id+"/"+w.id, fmt.Sprintf(outer.format, command))
		}
		check("PowerShell", "sequence", "Write-Output ok; "+f.command)
		check("PowerShell", "conjunction", "Write-Output ok && "+f.command)
		check("PowerShell", "call", "& "+f.command)
	}
	return trace
}

func TestReleaseWrapperDecisions(t *testing.T) {
	unsetEnv(t, "AGX_RELEASE_ENVIRONMENTS")
	unsetEnv(t, "AGX_RELEASE_RECORD_SHA256")
	t.Setenv("RELEASE_GUARD_LOG_DIR", t.TempDir())
	dir := t.TempDir()
	const seed = 113
	trace := releaseWrapperTrace(t, seed, dir)
	replay := releaseWrapperTrace(t, seed, dir)
	if len(trace) != 75 || len(replay) != len(trace) {
		t.Fatalf("seed=%d: got %d and %d cases, want 75 each", seed, len(trace), len(replay))
	}
	for i, d := range trace {
		if mismatch := d.mismatch(); mismatch != "" {
			t.Fatal(mismatch)
		}
		if replay[i] != d {
			t.Fatalf("replay changed: %+v vs %+v", d, replay[i])
		}
		t.Logf("%s decision=%s category=%s", d.id, d.got, d.gotCategory)
	}

	lost := trace[0]
	lost.got, lost.gotCategory = "pass", ""
	const want = "seed=113 case=0 dialect=Bash fixture=sudo/apply: got pass, want deny"
	if got := lost.mismatch(); got != want {
		t.Fatalf("lost denial: got %q, want %q", got, want)
	}
	for _, message := range []string{"inspection failed", "denied (terraform_deploy)"} {
		wrong := trace[12]
		wrong.gotCategory = releaseCategory.FindString(message)
		reason := fmt.Sprintf("seed=113 case=12 dialect=PowerShell fixture=sequence/apply: got category %q, want %q", wrong.gotCategory, "kubernetes_deploy")
		if got := wrong.mismatch(); got != reason {
			t.Fatalf("wrong denial reason: got %q, want %q", got, reason)
		}
	}
}
