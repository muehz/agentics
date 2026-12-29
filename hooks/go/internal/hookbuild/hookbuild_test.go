package hookbuild_test

import (
	"debug/buildinfo"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/hookbuild"
	"github.com/muehz/agentics/hooks/go/internal/hookprovenance"
	"github.com/muehz/agentics/hooks/go/internal/hookutil/hookutiltest"
	"github.com/muehz/agentics/hooks/go/internal/hosttest"
)

// TestContractBinariesNamesTheSixAgxTargets pins the contract names, in
// contract order, that run-hook.cmd and hooks/SHA256SUMS select by.
func TestContractBinariesNamesTheSixAgxTargets(t *testing.T) {
	want := []string{
		"agx-darwin-amd64",
		"agx-darwin-arm64",
		"agx-linux-amd64",
		"agx-linux-arm64",
		"agx-windows-amd64.exe",
		"agx-windows-arm64.exe",
	}
	if strings.Join(hookbuild.ContractBinaries, ",") != strings.Join(want, ",") {
		t.Fatalf("ContractBinaries = %q, want %q", hookbuild.ContractBinaries, want)
	}
	if len(hookbuild.ContractTargets) != len(want) {
		t.Fatalf("ContractTargets has %d entries, want %d", len(hookbuild.ContractTargets), len(want))
	}
	for _, name := range want {
		if _, ok := hookbuild.ContractTargets[name]; !ok {
			t.Errorf("ContractTargets has no entry for %q", name)
		}
	}
}

func TestVerifyRuntimeMismatch(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	observed, err := hookbuild.FileSHA256(exe)
	if err != nil {
		t.Fatal(err)
	}
	var result hookbuild.Result
	var lines []string
	for _, name := range hookbuild.ContractBinaries {
		result.Targets = append(result.Targets, hookbuild.Target{Name: name, Path: exe})
		lines = append(lines, strings.Repeat("a", 64)+"  bin/"+name+"\n")
	}
	manifest := hookprovenance.ParseManifest([]byte(strings.Join(lines, "")))
	err = result.Verify(runtime.Version(), manifest)
	mismatch, ok := errors.AsType[*hookbuild.RuntimeMismatch](err)
	if !ok || mismatch.Asset != hookbuild.ContractBinaries[0] || mismatch.Expected != strings.Repeat("a", 64) || mismatch.Observed != observed {
		t.Fatalf("want first contract mismatch with both digests, got %#v", err)
	}
	// A later compilation failure wins even if its diagnostic looks like a mismatch.
	failure := errors.New(err.Error())
	result.Targets[5].Err = failure
	if got := result.Verify(runtime.Version(), manifest); got != failure {
		t.Fatalf("want original compiler error, got %#v", got)
	}
}

// TestBuildHostMatchesManifest checks the host rebuild against the source
// record in hooks/BUILD-SHA256SUMS. The shipped release can differ.
func TestBuildHostMatchesManifest(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping a real go build in -short mode")
	}
	name := hookbuild.HostBinary(runtime.GOOS, runtime.GOARCH)
	if name == "" {
		t.Skip("no contract target for this GOOS/GOARCH")
	}
	root := hosttest.Checkout(t)
	hooksDir := filepath.Join(root, "hooks", "go")
	outDir := t.TempDir()

	res := rebuild(t, hookbuild.Request{SourceDir: hooksDir, GoBin: "go", OutDir: outDir, Names: []string{name}})

	manifest, err := hookprovenance.LoadManifest(filepath.Join(root, "hooks", "BUILD-SHA256SUMS"))
	if err != nil {
		t.Fatalf("LoadManifest: %v", err)
	}
	pin, err := hookprovenance.PinnedToolchain(hooksDir)
	if err != nil {
		t.Fatalf("PinnedToolchain: %v", err)
	}

	if err := res.Verify(pin, manifest); err != nil {
		t.Errorf("a fresh build must reproduce hooks/BUILD-SHA256SUMS: %s", strings.ReplaceAll(err.Error(), "hooks/SHA256SUMS", "hooks/BUILD-SHA256SUMS"))
	}
}

// Run the real host comparison in a private checkout. Only the host entry
// differs, so selecting the wrong record reverses both verdicts.
func TestHostComparisonUsesBuildRecord(t *testing.T) {
	name := hookbuild.HostBinary(runtime.GOOS, runtime.GOARCH)
	if testing.Short() || name == "" {
		t.Skip("requires a real host build")
	}
	src := filepath.Join(hosttest.Checkout(t), "hooks")
	root := t.TempDir()
	if err := os.CopyFS(filepath.Join(root, "hooks", "go"), os.DirFS(filepath.Join(src, "go"))); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(src, "BUILD-SHA256SUMS"))
	if err != nil {
		t.Fatal(err)
	}
	fresh := string(data)
	entry := "  bin/" + name + "\n"
	end := strings.Index(fresh, entry)
	if end < 64 {
		t.Fatalf("missing host entry for %s", name)
	}
	wrong := strings.Repeat("0", 64)
	stale := fresh[:end-64] + wrong + fresh[end:]
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ name, build, shipped string }{
		{"fresh build", fresh, stale},
		{"stale build", stale, fresh},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for file, body := range map[string]string{"BUILD-SHA256SUMS": tc.build, "SHA256SUMS": tc.shipped} {
				if err := os.WriteFile(filepath.Join(root, "hooks", file), []byte(body), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			cmd := exec.Command(exe, "-test.run=^TestBuildHostMatchesManifest$")
			cmd.Env = append(os.Environ(), "AGX_REPO_ROOT="+root)
			out, err := cmd.CombinedOutput()
			if tc.build == fresh {
				if err != nil {
					t.Fatalf("fresh build rejected: %v\n%s", err, out)
				}
			} else if err == nil || !strings.Contains(string(out), name+" built as sha256 "+fresh[end-64:end]) || !strings.Contains(string(out), wrong) {
				t.Fatalf("want host build digest mismatch, got %v\n%s", err, out)
			}
		})
	}
}

// TestBuildResolvesARelativeOutDirFromTheWorkingDirectory pins the call shape
// of a caller that hands Rebuild a relative directory: go build runs from the
// source directory, so a relative -o would land the binaries inside it
// instead of where every later read looks.
func TestBuildResolvesARelativeOutDirFromTheWorkingDirectory(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping a real go build in -short mode")
	}
	name := hookbuild.HostBinary(runtime.GOOS, runtime.GOARCH)
	if name == "" {
		t.Skip("no contract target for this GOOS/GOARCH")
	}
	hooksDir := filepath.Join(hosttest.Checkout(t), "hooks", "go")
	work := t.TempDir()
	t.Chdir(work)

	rebuild(t, hookbuild.Request{SourceDir: hooksDir, GoBin: "go", OutDir: "release-assets", Names: []string{name}})
	if _, err := os.Stat(filepath.Join(work, "release-assets", name)); err != nil {
		t.Errorf("binary not under the working directory's release-assets: %v", err)
	}
	if _, err := os.Stat(filepath.Join(hooksDir, "release-assets")); err == nil {
		t.Errorf("Rebuild wrote into hooksDir/release-assets")
		os.RemoveAll(filepath.Join(hooksDir, "release-assets"))
	}
}

// TestLauncherIdentifiersNameTheWindowsAmd64Launcher pins the launcher's
// package, platform and repository-relative output, and keeps it out of the
// six-binary contract that run-hook.cmd and hooks/SHA256SUMS select by.
func TestLauncherIdentifiersNameTheWindowsAmd64Launcher(t *testing.T) {
	if hookbuild.LauncherPackage != "./cmd/launcher" {
		t.Errorf("LauncherPackage = %q, want ./cmd/launcher", hookbuild.LauncherPackage)
	}
	if hookbuild.LauncherTarget != [2]string{"windows", "amd64"} {
		t.Errorf("LauncherTarget = %q, want windows/amd64", hookbuild.LauncherTarget)
	}
	if hookbuild.LauncherOutput != "bin/agx.exe" {
		t.Errorf("LauncherOutput = %q, want bin/agx.exe", hookbuild.LauncherOutput)
	}
	for _, name := range hookbuild.ContractBinaries {
		if name == "agx.exe" || name == hookbuild.LauncherOutput {
			t.Errorf("ContractBinaries contains the launcher %q", name)
		}
	}
	for name := range hookbuild.ContractTargets {
		if name == "agx.exe" || name == hookbuild.LauncherOutput {
			t.Errorf("ContractTargets contains the launcher %q", name)
		}
	}
}

// TestLauncherBuildArgsDifferFromBuildArgsOnlyInThePackage proves the
// launcher gets the contract binaries' exact flags and stamp.
func TestLauncherBuildArgsDifferFromBuildArgsOnlyInThePackage(t *testing.T) {
	const stamp, out = "agentics-src-0123", "/tmp/agx.exe"
	hook, launcher := hookbuild.BuildArgs(stamp, out), hookbuild.LauncherBuildArgs(stamp, out)
	if len(hook) != len(launcher) {
		t.Fatalf("LauncherBuildArgs = %q, BuildArgs = %q", launcher, hook)
	}
	last := len(hook) - 1
	if strings.Join(hook[:last], "\x00") != strings.Join(launcher[:last], "\x00") {
		t.Errorf("LauncherBuildArgs = %q differs from BuildArgs = %q before the package", launcher, hook)
	}
	if hook[last] != "./cmd/hook" || launcher[last] != hookbuild.LauncherPackage {
		t.Errorf("package arguments = %q and %q, want ./cmd/hook and %q", hook[last], launcher[last], hookbuild.LauncherPackage)
	}
}

// TestBuildLauncherStampsAWindowsAmd64Binary builds the real launcher and
// checks it carries this module's source stamp and the launcher platform.
func TestBuildLauncherStampsAWindowsAmd64Binary(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping a real go build in -short mode")
	}
	hooksDir := filepath.Join(hosttest.Checkout(t), "hooks", "go")
	work := t.TempDir()
	t.Chdir(work)
	t.Setenv("GOAMD64", "v3")
	rebuild(t, hookbuild.Request{SourceDir: hooksDir, GoBin: "go", OutDir: "scratch", Launcher: true})
	out := filepath.Join(work, "scratch", "agx.exe")
	data, err := os.ReadFile(out)
	if err != nil {
		t.Fatalf("launcher not under the working directory: %v", err)
	}
	digest, err := hookprovenance.SourceDigest(hooksDir)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "agentics-src-"+digest) {
		t.Errorf("launcher does not carry the stamp agentics-src-%s", digest)
	}
	info, err := buildinfo.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	if info.Path != "github.com/muehz/agentics/hooks/go/cmd/launcher" {
		t.Errorf("built package %q, want cmd/launcher", info.Path)
	}
	settings := map[string]string{}
	for _, s := range info.Settings {
		settings[s.Key] = s.Value
	}
	for key, want := range map[string]string{"GOOS": "windows", "GOARCH": "amd64", "CGO_ENABLED": "0", "GOAMD64": "v1", "-trimpath": "true"} {
		if settings[key] != want {
			t.Errorf("build setting %s = %q, want %q", key, settings[key], want)
		}
	}
}

// makeVars expands the simple `NAME := value` assignments of a Makefile, so a
// test can resolve a target named through a variable.
func makeVars(lines []string) func(string) string {
	vars := map[string]string{}
	expand := func(s string) string {
		for name, value := range vars {
			s = strings.ReplaceAll(s, "$("+name+")", value)
		}
		return s
	}
	for _, line := range lines {
		if strings.HasPrefix(line, "\t") || strings.HasPrefix(line, "#") {
			continue
		}
		name, value, ok := strings.Cut(line, ":=")
		if !ok || strings.ContainsAny(strings.TrimSpace(name), " \t") || strings.HasPrefix(strings.TrimSpace(name), "export") {
			continue
		}
		vars[strings.TrimSpace(name)] = expand(strings.TrimSpace(value))
	}
	return expand
}

// TestMakefileBuildsTheLauncher pins hooks/go/Makefile's launcher rule to
// the platform, package and output the Go identifiers name, and requires
// build-all to produce it.
func TestMakefileBuildsTheLauncher(t *testing.T) {
	data, err := os.ReadFile(filepath.Join(hosttest.Checkout(t), "hooks", "go", "Makefile"))
	if err != nil {
		t.Fatal(err)
	}
	text := strings.ReplaceAll(string(data), "\r\n", "\n")
	text = strings.ReplaceAll(text, "\\\n", " ")
	lines := strings.Split(text, "\n")
	expand := makeVars(lines)
	const recipe = "\tGOOS=windows GOARCH=amd64 $(GO) build $(BUILDOPTS) -o $@ ./cmd/launcher"
	target := ""
	for i, line := range lines {
		if line != recipe {
			continue
		}
		for j := i - 1; j >= 0; j-- {
			if !strings.HasPrefix(lines[j], "\t") {
				head, _, ok := strings.Cut(lines[j], ":")
				if !ok {
					t.Fatalf("the launcher recipe follows %q, not a rule", lines[j])
				}
				if target != "" {
					t.Fatal("the launcher recipe appears in more than one rule")
				}
				target = strings.TrimSpace(head)
				break
			}
		}
	}
	if target == "" {
		t.Fatalf("hooks/go/Makefile has no rule with the recipe %q", strings.TrimPrefix(recipe, "\t"))
	}
	if got := expand(target); got != "../../"+hookbuild.LauncherOutput {
		t.Errorf("the launcher rule's target %s expands to %q, want ../../%s", target, got, hookbuild.LauncherOutput)
	}
	listed := false
	for _, line := range lines {
		if prereqs, ok := strings.CutPrefix(line, "build-all:"); ok {
			for _, p := range strings.Fields(prereqs) {
				if expand(p) == "../../"+hookbuild.LauncherOutput {
					listed = true
				}
			}
		}
	}
	if !listed {
		t.Errorf("build-all does not list the launcher target %s", target)
	}
}

// TestBuildArgsMatchMakefile pins the Go restatement of the Makefile's
// build flags to the Makefile text. The conformance rebuild comparison in
// checkBuildContract is only meaningful while the two agree: a flag added
// to one side and not the other makes every committed binary read as
// tampered after the next `make build-all`.
func TestBuildArgsMatchMakefile(t *testing.T) {
	data, err := os.ReadFile(filepath.Join(hosttest.Checkout(t), "hooks", "go", "Makefile"))
	if err != nil {
		t.Fatal(err)
	}
	// Join backslash line continuations before splitting into lines, so a
	// value the Makefile wraps across multiple lines (as BINARIES does, and
	// LDFLAGS/BUILDOPTS may grow to) is not silently truncated at the first
	// line.
	text := strings.ReplaceAll(string(data), "\\\r\n", " ")
	text = strings.ReplaceAll(text, "\\\n", " ")

	want := map[string]string{}
	for _, line := range strings.Split(text, "\n") {
		for _, key := range []string{"LDFLAGS", "BUILDOPTS"} {
			if strings.HasPrefix(line, key) {
				if _, value, ok := strings.Cut(line, ":="); ok {
					want[key] = strings.Join(strings.Fields(value), " ")
				}
			}
		}
	}
	const digest = "0123456789abcdef"
	if got, exp := hookbuild.Ldflags("agentics-src-"+digest), strings.Join(strings.Fields(strings.ReplaceAll(want["LDFLAGS"], "$(SOURCE_DIGEST)", digest)), " "); got != exp {
		t.Errorf("Ldflags = %q, but hooks/go/Makefile LDFLAGS renders %q", got, exp)
	}
	if got, exp := strings.Join(strings.Fields(strings.Join(hookbuild.BuildOpts, " ")+` -ldflags="$(LDFLAGS)"`), " "), want["BUILDOPTS"]; got != exp {
		t.Errorf("BuildOpts render %q, but hooks/go/Makefile BUILDOPTS is %q", got, exp)
	}
}

// goStub stands in for $(GO). It records its arguments and answers the two
// cmd/sourcedigest calls the Makefile makes while it is parsed.
const goStub = `printf '%s\n' "$*" >>calls
case "$*" in
"run ./cmd/sourcedigest") printf '%s' "$STUB_DIGEST" ;;
"run ./cmd/sourcedigest --list") printf '%s' "$STUB_SOURCES" ;;
esac
`

// dryRunMake runs `make -n` for goals on a copy of hooks/go/Makefile with
// goStub as $(GO). It returns the combined output, how often make asked for the
// digest and for the source list, and the exit error. The copy keeps a
// guard regression from reaching the checkout's own binaries.
func dryRunMake(t *testing.T, makeBin, shell, stubDigest, stubSources string, goals ...string) (out string, digests, lists int, err error) {
	t.Helper()
	makefile, readErr := os.ReadFile(filepath.Join(hosttest.Checkout(t), "hooks", "go", "Makefile"))
	if readErr != nil {
		t.Fatal(readErr)
	}
	dir := filepath.Join(t.TempDir(), "hooks", "go")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string][]byte{"Makefile": makefile, "stub.sh": []byte(goStub)} {
		if err := os.WriteFile(filepath.Join(dir, name), data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	cmd := exec.Command(makeBin, append([]string{"-n", "GO=sh ./stub.sh"}, goals...)...)
	cmd.Dir = dir
	// A test started by `make test` inherits that make's flags and overrides.
	for _, entry := range os.Environ() {
		name, _, _ := strings.Cut(entry, "=")
		switch strings.ToUpper(name) {
		case "PATH", "MAKEFLAGS", "GNUMAKEFLAGS", "MFLAGS", "MAKEFILES", "MAKELEVEL", "MAKEOVERRIDES", "MAKECMDGOALS":
			continue
		}
		cmd.Env = append(cmd.Env, entry)
	}
	// make on Windows takes the first sh on PATH as its shell and falls back
	// to cmd.exe, which cannot run the Makefile.
	cmd.Env = append(cmd.Env,
		"PATH="+filepath.Dir(shell)+string(os.PathListSeparator)+os.Getenv("PATH"),
		"STUB_DIGEST="+stubDigest, "STUB_SOURCES="+stubSources)
	combined, err := cmd.CombinedOutput()
	calls, readErr := os.ReadFile(filepath.Join(dir, "calls"))
	if readErr != nil && !os.IsNotExist(readErr) {
		t.Fatal(readErr)
	}
	for line := range strings.Lines(string(calls)) {
		switch call := strings.TrimSpace(line); call {
		case "run ./cmd/sourcedigest":
			digests++
		case "run ./cmd/sourcedigest --list":
			lists++
		default:
			t.Errorf("make -n %q ran $(GO) %s", goals, call)
		}
	}
	return string(combined), digests, lists, err
}

// TestMakefileGuardsLazyDigestEvaluation proves goals that build nothing skip
// cmd/sourcedigest, verify asks only for the digest, and every other goal asks
// for the digest and the source list exactly once. It also proves an empty
// answer stops each goal that needs it, so no artifact gets an empty stamp.
func TestMakefileGuardsLazyDigestEvaluation(t *testing.T) {
	makeBin, err := exec.LookPath("make")
	if err != nil {
		t.Skip("make unavailable on this host")
	}
	shell := hookutiltest.RequireInterpreter(t, "sh")
	const (
		digest, sources = "0123456789abcdef", "Makefile"
		noDigest        = "cmd/sourcedigest printed no digest;"
		noSources       = "cmd/sourcedigest --list printed no files;"
	)
	for _, tc := range []struct {
		name            string
		goals           []string
		digest, sources string
		digests, lists  int
		stop            string // the $(error) text that must end the run
	}{
		{"non-build", []string{"test", "mutation", "vet", "fmt", "bench", "bench-update", "bench-e2e", "clean"}, digest, sources, 0, 0, ""},
		{"non-build without a digest", []string{"test"}, "", "", 0, 0, ""},
		{"default", nil, digest, sources, 1, 1, ""},
		{"build-all", []string{"build-all"}, digest, sources, 1, 1, ""},
		{"one binary", []string{"../bin/agx-linux-amd64"}, digest, sources, 1, 1, ""},
		{"mixed non-build and build", []string{"test", "build-all"}, digest, sources, 1, 1, ""},
		{"verify", []string{"verify"}, digest, sources, 1, 0, ""},
		{"mixed non-build and verify", []string{"vet", "verify"}, digest, sources, 1, 0, ""},
		{"verify without sources", []string{"verify"}, digest, "", 1, 0, ""},
		{"default without a digest", nil, "", sources, 1, 0, noDigest},
		{"build-all without a digest", []string{"build-all"}, "", sources, 1, 0, noDigest},
		{"verify without a digest", []string{"verify"}, "", sources, 1, 0, noDigest},
		{"build-all without sources", []string{"build-all"}, digest, "", 1, 1, noSources},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			out, digests, lists, err := dryRunMake(t, makeBin, shell, tc.digest, tc.sources, tc.goals...)
			if digests != tc.digests || lists != tc.lists {
				t.Errorf("make asked for the digest %d times and the source list %d times, want %d and %d", digests, lists, tc.digests, tc.lists)
			}
			if tc.stop != "" {
				if err == nil || !strings.Contains(out, tc.stop) {
					t.Errorf("make must stop with %q, got error %v and output:\n%s", tc.stop, err, out)
				}
				return
			}
			if err != nil {
				t.Fatalf("make -n: %v\n%s", err, out)
			}
			if tc.digests > 0 && !strings.Contains(out, "agentics-src-"+tc.digest) {
				t.Errorf("the recipes do not carry the stamp agentics-src-%s:\n%s", tc.digest, out)
			}
		})
	}
}

func BenchmarkRebuildAll(b *testing.B) {
	hooksDir := filepath.Join(hosttest.Checkout(b), "hooks", "go")
	digest, err := hookprovenance.SourceDigest(hooksDir)
	if err != nil {
		b.Fatal(err)
	}
	req := hookbuild.Request{
		SourceDir: hooksDir,
		GoBin:     "go",
		OutDir:    b.TempDir(),
		Digest:    digest,
		Names:     hookbuild.ContractBinaries,
		Launcher:  true,
	}
	// Warm the Go build cache before timing.
	if _, err := hookbuild.Rebuild(req); err != nil {
		b.Fatal(err)
	}
	b.ResetTimer()
	for range b.N {
		res, err := hookbuild.Rebuild(req)
		if err != nil {
			b.Fatal(err)
		}
		for _, target := range res.Targets {
			if target.Err != nil {
				b.Fatal(target.Err)
			}
		}
		if res.Launcher == nil || res.Launcher.Err != nil {
			b.Fatalf("launcher failed: %+v", res.Launcher)
		}
	}
}
