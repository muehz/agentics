package provider

import (
	"os"
	"runtime"
	"strings"
	"testing"
)

func TestGetenvLiveAndEdgeCases(t *testing.T) {
	// Empty key returns empty string without error.
	if got := getenv(""); got != "" {
		t.Fatalf("getenv(\"\") = %q, want empty", got)
	}
	// Key containing NUL returns empty string cleanly.
	if got := getenv("AGX_BAD\x00KEY"); got != "" {
		t.Fatalf("getenv(NUL) = %q, want empty", got)
	}

	// Known constant keys must reflect live Setenv and Unsetenv changes.
	for _, key := range []string{
		"AGX_VAULT",
		"CLAUDE_PLUGIN_ROOT",
		"CLAUDE_PLUGIN_DATA",
		"COPILOT_PLUGIN_ROOT",
		"COPILOT_PLUGIN_DATA",
		"PLUGIN_ROOT",
		"PLUGIN_DATA",
	} {
		t.Run(key, func(t *testing.T) {
			t.Setenv(key, "initial")
			if got := getenv(key); got != "initial" {
				t.Fatalf("getenv(%q) = %q, want initial", key, got)
			}
			t.Setenv(key, "updated")
			if got := getenv(key); got != "updated" {
				t.Fatalf("getenv(%q) = %q, want updated", key, got)
			}
			if err := os.Unsetenv(key); err != nil {
				t.Fatal(err)
			}
			if got := getenv(key); got != "" {
				t.Fatalf("getenv(%q) after unset = %q, want empty", key, got)
			}
		})
	}

	// Values exceeding the 256-unit stack buffer and non-ASCII UTF-16 values.
	longVal := strings.Repeat("a", 512)
	t.Setenv("AGX_VAULT", longVal)
	if got := getenv("AGX_VAULT"); got != longVal {
		t.Fatalf("long getenv len=%d, want %d", len(got), len(longVal))
	}

	unicodeVal := "C:\\café\\日本語\\🚀"
	t.Setenv("AGX_VAULT", unicodeVal)
	if got := getenv("AGX_VAULT"); got != unicodeVal {
		t.Fatalf("unicode getenv = %q, want %q", got, unicodeVal)
	}

	// Unknown keys work live too.
	t.Setenv("AGX_TEST_CUSTOM_ENV", "custom-value")
	if got := getenv("AGX_TEST_CUSTOM_ENV"); got != "custom-value" {
		t.Fatalf("custom getenv = %q, want custom-value", got)
	}
}

func TestGetenvZeroAllocWhenUnsetOnWindows(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows zero-alloc GetEnvironmentVariable check")
	}
	t.Setenv("AGX_VAULT", "")
	if err := os.Unsetenv("AGX_VAULT"); err != nil {
		t.Fatal(err)
	}
	allocs := testing.AllocsPerRun(100, func() {
		if v := getenv("AGX_VAULT"); v != "" {
			t.Fatalf("unexpected value %q", v)
		}
	})
	if allocs != 0 {
		t.Fatalf("getenv(unset known key) allocs = %.1f, want 0", allocs)
	}
}
