package main

import (
	"os"
	"runtime"
	"testing"
)

func TestIsDigestEnvEnabledLive(t *testing.T) {
	t.Setenv(printDigestEnv, "")
	if isDigestEnvEnabled() {
		t.Fatal("empty AGX_SOURCE_DIGEST must be false")
	}
	if err := os.Unsetenv(printDigestEnv); err != nil {
		t.Fatal(err)
	}
	if isDigestEnvEnabled() {
		t.Fatal("unset AGX_SOURCE_DIGEST must be false")
	}
	for _, val := range []string{"0", "true", "1 ", "10", "123456"} {
		t.Setenv(printDigestEnv, val)
		if isDigestEnvEnabled() {
			t.Fatalf("AGX_SOURCE_DIGEST=%q must be false", val)
		}
	}
	t.Setenv(printDigestEnv, "1")
	if !isDigestEnvEnabled() {
		t.Fatal("AGX_SOURCE_DIGEST=1 must be true")
	}
}

func TestIsDigestEnvEnabledZeroAllocWindows(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows zero-alloc GetEnvironmentVariable check")
	}
	t.Setenv(printDigestEnv, "1")
	if allocs := testing.AllocsPerRun(100, func() {
		if !isDigestEnvEnabled() {
			t.Fatal("expected enabled")
		}
	}); allocs != 0 {
		t.Fatalf("isDigestEnvEnabled(set) allocs = %.1f, want 0", allocs)
	}
	if err := os.Unsetenv(printDigestEnv); err != nil {
		t.Fatal(err)
	}
	if allocs := testing.AllocsPerRun(100, func() {
		if isDigestEnvEnabled() {
			t.Fatal("expected disabled")
		}
	}); allocs != 0 {
		t.Fatalf("isDigestEnvEnabled(unset) allocs = %.1f, want 0", allocs)
	}
}
