package releaseguard

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/shellwords"
)

func TestEnvironmentRuleZeroAllocGroups(t *testing.T) {
	inv := shellwords.Invocation{
		Wrappers:    []shellwords.Word{{Text: "env", Literal: true}},
		Assignments: []shellwords.Word{{Text: "TARGET=staging", Literal: true}},
		Words:       []shellwords.Word{{Text: "kubectl", Literal: true}, {Text: "apply", Literal: true}},
	}
	idx, ok := environmentRule(inv, []string{"prod", "staging"})
	if !ok || idx != 1 {
		t.Fatalf("environmentRule = (%d, %v), want (1, true)", idx, ok)
	}
	inv.Assignments = append(inv.Assignments, shellwords.Word{Text: "$ENV", Literal: false})
	idx, ok = environmentRule(inv, []string{"prod"})
	if !ok || idx != -1 {
		t.Fatalf("non-literal environmentRule = (%d, %v), want (-1, true)", idx, ok)
	}
}

func TestValidReleaseRecordHashBoundaries(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()

	for _, tc := range []struct {
		name string
		size int
	}{
		{"small under 64KiB", 1024},
		{"exact 64KiB", recordReadLimit},
		{"over 64KiB", recordReadLimit + 4096},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := recordMarker + " release\n" + strings.Repeat("a", tc.size-len(recordMarker)-len(" release\n"))
			sum := sha256.Sum256([]byte(body))
			p := filepath.Join(dir, strings.ReplaceAll(tc.name, " ", "_")+".md")
			if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
				t.Fatal(err)
			}
			t.Setenv(recordHashVar, hex.EncodeToString(sum[:]))
			if err := validReleaseRecord(p, now); err != nil {
				t.Fatalf("validReleaseRecord(%s) = %v, want nil", tc.name, err)
			}
			t.Setenv(recordHashVar, strings.Repeat("0", 64))
			if err := validReleaseRecord(p, now); !errors.Is(err, errRecordHashMismatch) {
				t.Fatalf("mismatch error = %v, want errRecordHashMismatch", err)
			}
		})
	}
}
