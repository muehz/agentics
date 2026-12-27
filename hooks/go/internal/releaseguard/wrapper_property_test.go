package releaseguard

import (
	"fmt"
	"math/rand"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/settings/settingstest"
)

type wrapperDecision struct {
	id, want, got string
}

func (d wrapperDecision) mismatch() string {
	if d.got != d.want {
		return fmt.Sprintf("%s: got %s, want %s", d.id, d.got, d.want)
	}
	return ""
}

func releaseWrapperTrace(t *testing.T, seed int64, dir string) []wrapperDecision {
	t.Helper()
	fixtures := []struct{ id, command, want string }{
		{"apply", "kubectl apply -f production.yaml", "deny"},
		{"client-preview", "kubectl apply --dry-run=client -f production.yaml", "pass"},
		{"server-preview", "kubectl apply --dry-run=server -f production.yaml", "deny"},
		{"plan", "terraform plan", "pass"},
		{"destroy", "terraform destroy -auto-approve", "deny"},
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
	for _, w := range wrappers {
		for _, f := range fixtures {
			command := fmt.Sprintf(w.format, f.command)
			// Prefixes need a simple command. These outer forms also accept
			// compound commands and keep the single-quoted bash body intact.
			outer := wrappers[2+rng.Intn(3)]
			for _, c := range []struct{ id, command string }{
				{w.id, command},
				{outer.id + "/" + w.id, fmt.Sprintf(outer.format, command)},
			} {
				id := fmt.Sprintf("seed=%d case=%d fixture=%s/%s", seed, len(trace), c.id, f.id)
				event := buildEventAt(t, dir, "Bash", map[string]any{"command": c.command})
				got, _ := runFrom(t, source, event)
				trace = append(trace, wrapperDecision{id, f.want, got})
			}
		}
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
	if len(trace) != 60 || len(replay) != len(trace) {
		t.Fatalf("seed=%d: got %d and %d cases, want 60 each", seed, len(trace), len(replay))
	}
	for i, d := range trace {
		if mismatch := d.mismatch(); mismatch != "" {
			t.Fatal(mismatch)
		}
		if replay[i] != d {
			t.Fatalf("replay changed: %+v vs %+v", d, replay[i])
		}
		t.Logf("%s decision=%s", d.id, d.got)
	}

	lost := trace[0]
	lost.got = "pass"
	const want = "seed=113 case=0 fixture=sudo/apply: got pass, want deny"
	if got := lost.mismatch(); got != want {
		t.Fatalf("lost denial: got %q, want %q", got, want)
	}
}
