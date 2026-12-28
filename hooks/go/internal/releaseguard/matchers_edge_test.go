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

	"github.com/muehz/agentics/hooks/go/internal/argv"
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

func literalWords(parts ...string) []shellwords.Word {
	words := make([]shellwords.Word, len(parts))
	for i, part := range parts {
		words[i] = shellwords.Word{Text: part, Literal: true}
	}
	return words
}

func TestSharedGrammarExemptionHelpers(t *testing.T) {
	kubectlApply := kubectlSpecs["apply"].exact
	helmUpgrade := helmSpecs["upgrade"].exact
	kubectlApplyNL := kubectlSpecs["apply"].nonLiteral
	helmUpgradeNL := helmSpecs["upgrade"].nonLiteral

	t.Run("hasHelpScan", func(t *testing.T) {
		for _, tc := range []struct {
			name string
			spec argv.Spec
			args []shellwords.Word
			want bool
		}{
			{"kubectl flag before help", kubectlApply, literalWords("--server-side", "--help"), true},
			{"kubectl attached short before help", kubectlApply, literalWords("-fapp.yaml", "--help"), true},
			{"kubectl attached value holding --help rejected", kubectlApply, literalWords("-f--help"), false},
			{"kubectl attached dry-run before help", kubectlApply, literalWords("--dry-run=client", "--help"), true},
			{"kubectl bare dry-run before help", kubectlApply, literalWords("--dry-run", "--help"), false},
			{"kubectl bare dry-run before -f --help", kubectlApply, literalWords("--dry-run", "-f", "--help"), false},
			{"helm bare dry-run before --set --help", helmUpgrade, literalWords("--dry-run", "--set", "--help"), false},
		} {
			t.Run(tc.name, func(t *testing.T) {
				if got := hasHelpScan(tc.args, true, true, tc.spec); got != tc.want {
					t.Fatalf("hasHelpScan = %v, want %v", got, tc.want)
				}
			})
		}
		if isStandaloneHelpFlag(shellwords.Word{Text: "--help", Literal: false}, true) {
			t.Fatal("non-literal --help must not be treated as a standalone help flag")
		}
	})

	t.Run("helpConflictFromScan", func(t *testing.T) {
		if !helpConflictFromScan(kubectlApplyNL.Scan(literalWords("--server-side", "--dry-run=client", "-f", "prod.yaml", "--help", "--help=false")), true) {
			t.Fatal("valid ArityFlag short-circuited helpConflictFromScan")
		}
		if helpConflictFromScan(kubectlApplyNL.Scan(literalWords("--dry-run=client", "-f", "prod.yaml", "--", "--help", "--help=false")), true) {
			t.Fatal("helpConflictFromScan read past --")
		}
	})

	t.Run("exactValueFromScan", func(t *testing.T) {
		for _, tc := range []struct {
			name string
			spec argv.Spec
			args []shellwords.Word
			want bool
		}{
			{"kubectl attached lowercase", kubectlApplyNL, literalWords("--dry-run=client"), true},
			{"kubectl attached short value", kubectlApplyNL, literalWords("-fapp.yaml", "--dry-run=client"), true},
			{"kubectl wrong-case attached short rejected", kubectlApplyNL, literalWords("-Fapp.yaml", "--dry-run=client"), false},
			{"kubectl boolean attached short rejected", kubectlApplyNL, literalWords("-Rdir", "--dry-run=client"), false},
			{"kubectl attached short holding dry-run rejected", kubectlApplyNL, literalWords("-f--dry-run=client"), false},
			{"kubectl non-literal attached short value allowed", kubectlApplyNL, []shellwords.Word{{Text: "-f$VAR", Literal: false}, {Text: "--dry-run=client", Literal: true}}, true},
			{"kubectl uppercase rejected", kubectlApplyNL, literalWords("--dry-run=CLIENT"), false},
			{"kubectl separate rejected", kubectlApplyNL, literalWords("--dry-run", "client"), false},
			{"kubectl unknown rejected", kubectlApplyNL, literalWords("--mystery", "--dry-run=client"), false},
			{"kubectl unknown after end ignored", kubectlApplyNL, literalWords("--dry-run=client", "--", "--mystery"), true},
			{"kubectl non-literal option rejected", kubectlApplyNL, []shellwords.Word{{Text: "--$X", Literal: false}, {Text: "--dry-run=client", Literal: true}}, false},
			{"kubectl not-literal operand cannot mask missing value", kubectlApplyNL, []shellwords.Word{{Text: "$VAR", Literal: false}, {Text: "--dry-run=client", Literal: true}, {Text: "-f", Literal: true}}, false},
			{"kubectl non-literal value allowed", kubectlApplyNL, []shellwords.Word{{Text: "--dry-run=client", Literal: true}, {Text: "-f", Literal: true}, {Text: "$VAR", Literal: false}}, true},
			{"helm attached lowercase", helmUpgradeNL, literalWords("--dry-run=client"), true},
			{"helm attached short value", helmUpgradeNL, literalWords("-fvalues.yaml", "--dry-run=client"), true},
			{"helm wrong-case attached short rejected", helmUpgradeNL, literalWords("-Fvalues.yaml", "--dry-run=client"), false},
			{"helm separate rejected", helmUpgradeNL, literalWords("--dry-run", "client"), false},
			{"helm uppercase rejected", helmUpgradeNL, literalWords("--dry-run=CLIENT"), false},
		} {
			t.Run(tc.name, func(t *testing.T) {
				if got := exactValueFromScan(tc.spec.Scan(tc.args), "--dry-run", "client"); got != tc.want {
					t.Fatalf("exactValueFromScan = %v, want %v", got, tc.want)
				}
			})
		}
	})

	t.Run("exactBoolFromScan", func(t *testing.T) {
		for _, tc := range []struct {
			name string
			args []shellwords.Word
			want bool
		}{
			{"bare hide-secret", literalWords("--hide-secret"), true},
			{"attached short values with hide-secret", literalWords("-fvalues.yaml", "--hide-secret"), true},
			{"wrong-case attached short rejected", literalWords("-Fvalues.yaml", "--hide-secret"), false},
			{"joined uppercase TRUE", literalWords("--hide-secret=TRUE"), true},
			{"joined false", literalWords("--hide-secret=false"), false},
			{"joined invalid", literalWords("--hide-secret=invalid"), false},
			{"unknown flag rejected", literalWords("--mystery", "--hide-secret"), false},
			{"negative flag rejected", literalWords("--hide-secret", "--no-hide-secret"), false},
			{"unknown after end ignored", literalWords("--hide-secret", "--", "--mystery"), true},
		} {
			t.Run(tc.name, func(t *testing.T) {
				if got := exactBoolFromScan(helmUpgradeNL.Scan(tc.args), "--hide-secret", true); got != tc.want {
					t.Fatalf("exactBoolFromScan = %v, want %v", got, tc.want)
				}
			})
		}
	})
}
