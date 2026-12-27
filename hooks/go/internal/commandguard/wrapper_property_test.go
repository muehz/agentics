package commandguard

import (
	"fmt"
	"math/rand"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hookspec"
	"github.com/muehz/agentics/hooks/go/internal/hosttest"
	"github.com/muehz/agentics/hooks/go/internal/settings/settingstest"
)

func checkWrapperDecision(t *testing.T, root, command, want string) error {
	t.Helper()
	out := Run(hookspec.Request{
		Provider: "claude-code", Hook: "command-guardian",
		Event:    buildEventIn(t, root, "Bash", commandInput(t, command), root),
		Settings: settingstest.Policy().Source(),
	})
	if got := out.Kind(); got != want {
		return fmt.Errorf("decision = %s, want %s", got, want)
	}
	return nil
}

func TestCommandWrapperDecisions(t *testing.T) {
	hosttest.ScrubGuardEnv(t)
	root := t.TempDir()
	const seed = 113
	rng := rand.New(rand.NewSource(seed))
	// Labels come from the Git, deletion and publication fixtures, independently
	// of how the guard classifies the unwrapped command.
	fixtures := []struct{ id, command, want string }{
		{"status", "git status", "pass"},
		{"delete-git", "rm -rf .git", "deny"},
		{"publish", "npm publish", "deny"},
		{"preview", "npm publish --dry-run", "pass"},
		{"preview-false", "npm publish --dry-run=false", "deny"},
	}
	wrappers := []struct{ id, format string }{
		{"sudo", "sudo %s"},
		{"env", "env %s"},
		{"and", "true && %s"},
		{"sequence", "true; %s"},
		{"subshell", "(%s)"},
		{"bash", "bash -c '%s'"},
	}
	index := 0
	for _, fixture := range fixtures {
		for _, wrapper := range wrappers {
			// Keep every single wrapper. For compositions, only put a
			// simple command inside a prefix or a single-quoted script.
			for _, inner := range []int{-1, rng.Intn(2)} {
				command, id, want := fixture.command, fixture.id, fixture.want
				if inner >= 0 {
					command = fmt.Sprintf(wrappers[inner].format, command)
					id += "-" + wrappers[inner].id
				}
				// The guard independently denies sudo, even for git status.
				if wrapper.id == "sudo" || inner >= 0 && wrappers[inner].id == "sudo" {
					want = "deny"
				}
				command = fmt.Sprintf(wrapper.format, command)
				name := fmt.Sprintf("seed=%d/case=%02d/%s-%s", seed, index, id, wrapper.id)
				t.Run(name, func(t *testing.T) {
					if err := checkWrapperDecision(t, root, command, want); err != nil {
						t.Fatal(err)
					}
				})
				index++
			}
		}
	}
}

func TestCommandWrapperRejectsFlippedLabel(t *testing.T) {
	hosttest.ScrubGuardEnv(t)
	err := checkWrapperDecision(t, t.TempDir(), "env rm -rf .git", "pass")
	if err == nil || err.Error() != "decision = deny, want pass" {
		t.Fatalf("seed=113 case=14 delete-git-env: expected flipped label rejection, got %v", err)
	}
}
