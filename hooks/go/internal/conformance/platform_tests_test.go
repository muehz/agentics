package conformance

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHostTestsKeepCommandIntegrationOnUnix(t *testing.T) {
	root := hostTestsFixture(t, "")
	for _, host := range []string{"windows", "linux", "darwin"} {
		t.Run(host, func(t *testing.T) {
			failures, err := checkHostTests(root, "go", host)
			if err != nil {
				t.Fatal(err)
			}
			if host == "windows" {
				if len(failures) != 0 {
					t.Fatalf("Windows compiled excluded command tests: %v", failures)
				}
			} else if len(failures) != 1 || !strings.Contains(failures[0].Message, "commandIntegrationMustNotCompileOnWindows") {
				t.Fatalf("%s omitted command integration tests: %v", host, failures)
			}
		})
	}
}

func TestHostTestsWindowsPropagatesRemainingPackageFailure(t *testing.T) {
	root := hostTestsFixture(t, `t.Fatal("remaining-package-failure")`)
	failures, err := checkHostTests(root, "go", "windows")
	if err != nil {
		t.Fatal(err)
	}
	if len(failures) != 1 || failures[0].Rule != "module-test" || !strings.Contains(failures[0].Message, "remaining-package-failure") {
		t.Fatalf("remaining package failure was lost: %v", failures)
	}
}

func TestHostTestsWindowsKeepsBuriedFailure(t *testing.T) {
	root := hostTestsFixture(t, `t.Fatal("buried-diagnostic")`)
	const later = `package value
import "testing"
func TestLater(t *testing.T) {
	for i := 0; i < 47; i++ {
		println("later output", i)
	}
}
`
	if err := os.WriteFile(filepath.Join(root, "internal", "value", "zz_later_test.go"), []byte(later), 0o644); err != nil {
		t.Fatal(err)
	}
	failures, err := checkHostTests(root, "go", "windows")
	if err != nil {
		t.Fatal(err)
	}
	if len(failures) != 1 || failures[0].Rule != "module-test" {
		t.Fatalf("want one module-test failure, got %v", failures)
	}
	_, summary, _ := strings.Cut(failures[0].Message, "\n")
	if !strings.Contains(summary, "--- FAIL: TestValue") || !strings.Contains(summary, "buried-diagnostic") {
		t.Fatalf("Windows summary lost the failing test or its diagnostic:\n%s", failures[0].Message)
	}
	if lines := strings.Count(strings.TrimRight(summary, "\n"), "\n") + 1; lines > 40 {
		t.Fatalf("Windows summary has %d lines, want at most 40", lines)
	}
}

func hostTestsFixture(t *testing.T, testBody string) string {
	t.Helper()
	root := t.TempDir()
	files := map[string]string{
		"go.mod":                       "module example.test/hooks\n\n" + tinyGoDirective(t) + "\n",
		"cmd/hook/main.go":             "package main\nfunc main() {}\n",
		"cmd/hook/main_test.go":        "package main\nvar _ = commandIntegrationMustNotCompileOnWindows\n",
		"internal/value/value.go":      "package value\nfunc Value() int { return 1 }\n",
		"internal/value/value_test.go": "package value\nimport \"testing\"\nfunc TestValue(t *testing.T) { " + testBody + " }\n",
	}
	for rel, body := range files {
		path := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root
}
