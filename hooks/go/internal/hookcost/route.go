package hookcost

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/hookprovenance"
	"github.com/muehz/agentics/hooks/go/internal/hosttest"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

// Probe is one hook call: the argv the binary receives, its stdin, and how
// long a launch of it may run.
type Probe struct {
	Name    string
	Argv    []string
	Stdin   string
	Timeout time.Duration
}

// Result is what one hook call returned.
type Result struct {
	Code           int
	Stdout, Stderr string
}

// Route is one way a call reaches the hook. Prepare records the reference
// result for a probe and verifies that the route measures the intended hook;
// Invoke runs the probe once, timed, and fails when its result differs from
// the reference of the last Prepare.
type Route interface {
	Name() string
	Prepare(Probe) error
	Invoke(Probe) (time.Duration, error)
}

// RunFunc is the hook's in-process entry point.
type RunFunc func(argv []string, stdin io.Reader, stdout, stderr io.Writer) int

func call(run RunFunc, p Probe) Result {
	var stdout, stderr bytes.Buffer
	code := run(p.Argv, strings.NewReader(p.Stdin), &stdout, &stderr)
	return Result{Code: code, Stdout: stdout.String(), Stderr: stderr.String()}
}

type inProcess struct {
	run  RunFunc
	want *Result
}

// InProcess returns the route that calls run directly. Its reference is its
// own first result, whatever the exit code, because a latency probe may be
// one the hook denies.
func InProcess(run RunFunc) Route { return &inProcess{run: run} }

func (r *inProcess) Name() string { return "in-process" }

func (r *inProcess) Prepare(p Probe) error {
	want := call(r.run, p)
	r.want = &want
	return nil
}

func (r *inProcess) Invoke(p Probe) (time.Duration, error) {
	start := time.Now()
	got := call(r.run, p)
	elapsed := time.Since(start)
	if r.want == nil {
		r.want = &got
		return elapsed, nil
	}
	if got != *r.want {
		return elapsed, fmt.Errorf("output mismatch exit=%d stdout=%q stderr=%q", got.Code, got.Stdout, got.Stderr)
	}
	return elapsed, nil
}

// LaunchRoute is a route that starts the hook as a process. Its reference
// is the in-process result for the probe, which must exit zero, and every
// launch first checks that the measured binary exists, so a fail-open launch
// cannot pass as a cheap one.
type LaunchRoute struct {
	name      string
	target    Target
	fixture   string
	env       []string
	reference RunFunc
	command   func(Probe) Command
	// resolve: the launch reaches the binary through a wrapper, so Prepare
	// proves which binary the wrapper selected.
	resolve bool
	// direct: the launch starts the plugin's own bin/agx, which prints no
	// resolution line, so Prepare proves the binary from the files and, where
	// bin/agx is a script, from a traced run.
	direct bool
	// guard is the direct launch of bin/agx that a shell text tries before the
	// dispatcher, and nil for any other launch. Prepare proves it and requires
	// that the dispatcher did not answer in its place.
	guard *LaunchRoute
	// setupErr is a failure building the launch, reported by every call.
	setupErr error
	want     *Result
	// kept is the result of a call made before any Prepare, judged by the
	// next Prepare so a cold sample is still checked.
	kept *Result
}

// Native returns the route that starts target.Binary with the probe's argv
// in fixture, under env.
func Native(target Target, fixture string, env []string, reference RunFunc) *LaunchRoute {
	return &LaunchRoute{name: "native", target: target, fixture: fixture, env: env, reference: reference, command: func(p Probe) Command {
		return Command{Executable: target.Binary, Args: p.Argv, Payload: p.Stdin, TimeoutSeconds: timeoutSeconds(p)}
	}}
}

// Dispatcher returns the route that starts the shipped run-hook.cmd from
// target.HooksDir, under cmd.exe on Windows and bash elsewhere, as the hosts
// do. Its Prepare reruns the probe with AGX_DEBUG=1 and requires the
// dispatcher to name target.Binary.
func Dispatcher(target Target, fixture string, env []string, reference RunFunc) *LaunchRoute {
	shell, prefix := "bash", []string{"run-hook.cmd"}
	if runtime.GOOS == "windows" {
		// Absolute: NoDefaultCurrentDirectoryInExePath hosts refuse bare names.
		shell, prefix = "cmd.exe", []string{"/d", "/c", target.Dispatcher}
	}
	path, err := exec.LookPath(shell)
	if err != nil {
		err = fmt.Errorf("find %s: %w", shell, err)
	}
	return &LaunchRoute{name: "dispatcher", target: target, fixture: fixture, env: env, reference: reference, resolve: true, setupErr: err, command: func(p Probe) Command {
		return Command{Executable: path, Args: append(append([]string(nil), prefix...), p.Argv...), WorkingDir: target.HooksDir, Payload: p.Stdin, TimeoutSeconds: timeoutSeconds(p)}
	}}
}

// startsGuard matches a shell text that names the plugin's own bin/agx. The
// registration reader accepts only texts that start it first.
var startsGuard = regexp.MustCompile(`bin(/agx|\\agx\.exe)"`)

// Configured returns the route that replays r's shipped command as Launch
// resolves it, under the host shell or as a direct program. The plugin root is
// the parent of target.HooksDir, and Antigravity runs its commands from there.
// The error is Launch's.
func Configured(r hosttest.Registration, target Target, fixture string, env []string, reference RunFunc) (*LaunchRoute, error) {
	root := filepath.Dir(target.HooksDir)
	base, err := Launch(r, root)
	if err != nil {
		return nil, err
	}
	if r.Surface == surface.Antigravity {
		base.WorkingDir = root
	}
	direct := r.ProgramArgs != nil
	var guard *LaunchRoute
	if !direct && startsGuard.MatchString(r.Command) {
		program := r
		program.ProgramArgs = append([]string{string(r.Surface), r.Hook}, r.Args...)
		if guard, err = Configured(program, target, fixture, env, reference); err != nil {
			return nil, err
		}
	}
	return &LaunchRoute{name: "config", target: target, fixture: fixture, env: env, reference: reference, resolve: !direct, direct: direct, guard: guard, command: func(p Probe) Command {
		c := base
		c.Args = append([]string(nil), base.Args...)
		c.Payload = p.Stdin
		c.TimeoutSeconds = timeoutSeconds(p)
		return c
	}}, nil
}

func timeoutSeconds(p Probe) int { return int(math.Ceil(p.Timeout.Seconds())) }

// Name is the route's layer word: native, dispatcher, or config.
func (l *LaunchRoute) Name() string { return l.name }

// Command is the launch for p, as a capture records it.
func (l *LaunchRoute) Command(p Probe) Command { return l.command(p) }

// Prepare records the reference for p, proves the binary that a wrapped or
// direct launch runs, and judges a result kept from an earlier unprepared call.
func (l *LaunchRoute) Prepare(p Probe) error {
	if err := l.check(p); err != nil {
		return err
	}
	want := call(l.reference, p)
	if want.Code != 0 {
		return fmt.Errorf("reference input rejected: exit=%d stderr=%q", want.Code, want.Stderr)
	}
	l.want = &want
	if l.resolve {
		if err := l.verifyResolution(p, want); err != nil {
			return fmt.Errorf("resolution verification: %w", err)
		}
	}
	if l.direct {
		if err := l.verifyDirect(p, want); err != nil {
			return fmt.Errorf("direct launch verification: %w", err)
		}
	}
	if l.guard != nil {
		if err := l.guard.Prepare(p); err != nil {
			return err
		}
	}
	if kept := l.kept; kept != nil {
		l.kept = nil
		if kept.Stdout != want.Stdout || kept.Stderr != want.Stderr {
			return fmt.Errorf("first-call output mismatch stdout=%q stderr=%q", kept.Stdout, kept.Stderr)
		}
	}
	return nil
}

// verifyResolution reruns p with AGX_DEBUG=1, which makes the dispatcher
// name the binary it selected on stderr. The run must otherwise answer as the
// reference does, so the debug switch cannot hide a different hook result. A
// launch that starts bin/agx must instead not reach the dispatcher at all.
func (l *LaunchRoute) verifyResolution(p Probe, want Result) error {
	base := l.env
	if base == nil {
		base = os.Environ()
	}
	c := l.command(p)
	_, got, err := l.exec(c, append(append([]string(nil), base...), "AGX_DEBUG=1"))
	if err != nil {
		return fmt.Errorf("%w stdout=%q stderr=%q", err, got.Stdout, got.Stderr)
	}
	// A non-zero exit is already an error above, and the reference exits zero.
	if got.Stdout != want.Stdout {
		return fmt.Errorf("debug run stdout=%q, want the reference stdout %q", got.Stdout, want.Stdout)
	}
	if l.guard != nil {
		if len(resolvedPaths(got.Stderr)) != 0 {
			return fmt.Errorf("the dispatcher answered instead of bin/agx: %q", got.Stderr)
		}
		return nil
	}
	return CheckResolution(got.Stderr, c.workingDir(l.fixture), l.target.Binary)
}

// verifyDirect proves that a direct launch runs the target's binary. Where
// bin/agx is a script, the files only show which binary it may select, so this
// reruns p with the shell's trace on and requires the script to exec that
// binary. The run must otherwise answer as the reference does.
func (l *LaunchRoute) verifyDirect(p Probe, want Result) error {
	c := l.command(p)
	if err := checkDirect(runtime.GOOS, c.Executable, l.target); err != nil || runtime.GOOS == "windows" {
		return err
	}
	base := l.env
	if base == nil {
		base = os.Environ()
	}
	traced := c
	traced.Executable, traced.Args = "/bin/sh", append([]string{"-x", c.Executable}, c.Args...)
	_, got, err := l.exec(traced, append(append([]string(nil), base...), "PS4=+ "))
	if err != nil {
		return fmt.Errorf("%w stdout=%q stderr=%q", err, got.Stdout, got.Stderr)
	}
	if got.Stdout != want.Stdout {
		return fmt.Errorf("traced run stdout=%q, want the reference stdout %q", got.Stdout, want.Stdout)
	}
	program, err := tracedProgram(got.Stderr, c.Args)
	if err != nil {
		return err
	}
	started, err := filepath.EvalSymlinks(program)
	if err != nil {
		return err
	}
	binary, err := filepath.EvalSymlinks(l.target.Binary)
	if err != nil {
		return err
	}
	if started != binary {
		return fmt.Errorf("started program runs %s, want %s", started, binary)
	}
	return nil
}

// tracedProgram returns the program that a script traced with PS4="+ " replaced
// itself with, started with args. bash quotes a traced word that needs it and
// dash never does.
func tracedProgram(stderr string, args []string) (string, error) {
	var programs []string
	for line := range strings.SplitSeq(stderr, "\n") {
		if call, ok := strings.CutPrefix(line, "+ exec "); ok {
			if program, ok := strings.CutSuffix(call, " "+strings.Join(args, " ")); ok {
				programs = append(programs, program)
			}
		}
	}
	if len(programs) != 1 {
		return "", fmt.Errorf("started program must exec exactly one runtime with its own arguments, got %q", programs)
	}
	program := programs[0]
	if len(program) > 1 && program[0] == '\'' && program[len(program)-1] == '\'' {
		program = strings.ReplaceAll(program[1:len(program)-1], `'\''`, "'")
	}
	return program, nil
}

// Invoke launches p once and compares the result with the reference. Before
// any Prepare it keeps the result for the next Prepare to judge.
func (l *LaunchRoute) Invoke(p Probe) (time.Duration, error) {
	if err := l.check(p); err != nil {
		return 0, err
	}
	return l.invoke(p)
}

// check holds the failures that come before a launch, whose text a capture
// records without the arm's id.
func (l *LaunchRoute) check(p Probe) error {
	if p.Timeout <= 0 {
		return fmt.Errorf("probe %q has no launch timeout", p.Name)
	}
	if l.setupErr != nil {
		return l.setupErr
	}
	return CheckBinary(l.target.Binary)
}

func (l *LaunchRoute) invoke(p Probe) (time.Duration, error) {
	elapsed, got, err := l.exec(l.command(p), l.env)
	if err != nil {
		return elapsed, fmt.Errorf("%w stdout=%q stderr=%q", err, got.Stdout, got.Stderr)
	}
	if l.want == nil {
		l.kept = &got
		return elapsed, nil
	}
	if got.Stdout != l.want.Stdout || got.Stderr != l.want.Stderr {
		return elapsed, fmt.Errorf("output mismatch stdout=%q stderr=%q", got.Stdout, got.Stderr)
	}
	return elapsed, nil
}

func (l *LaunchRoute) exec(c Command, env []string) (time.Duration, Result, error) {
	ns, stdout, stderr, err := Exec(c, l.fixture, env)
	got := Result{Stdout: stdout, Stderr: stderr}
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		got.Code = exit.ExitCode()
	}
	return time.Duration(ns), got, err
}

// resolvedPaths returns the path of each line in which a dispatcher names the
// binary it selected.
func resolvedPaths(stderr string) []string {
	var paths []string
	for line := range strings.SplitSeq(stderr, "\n") {
		line = strings.TrimSuffix(line, "\r")
		for _, prefix := range []string{"run-hook resolved binary: ", "run-hook.cmd resolved binary: "} {
			if path, ok := strings.CutPrefix(line, prefix); ok {
				paths = append(paths, path)
			}
		}
	}
	return paths
}

// CheckResolution reports whether a dispatcher's AGX_DEBUG stderr names
// exactly one resolved binary and that it is binary. A relative path is read
// from cwd, and paths compare without case on Windows, as its file system
// does.
func CheckResolution(stderr, cwd, binary string) error {
	paths := resolvedPaths(stderr)
	if len(paths) != 1 || paths[0] == "" {
		return fmt.Errorf("dispatcher resolution requires exactly one binary path: %q", stderr)
	}
	resolved := paths[0]
	// Git Bash reports the install drive as /c/... even when the benchmark
	// runs as a native Windows process and expects C:\... .
	if drive := filepath.VolumeName(binary); runtime.GOOS == "windows" && len(drive) == 2 && drive[1] == ':' {
		prefix := "/" + drive[:1] + "/"
		if len(resolved) >= len(prefix) && strings.EqualFold(resolved[:len(prefix)], prefix) {
			resolved = drive + resolved[2:]
		}
	}
	// Git Bash prints a path under one of its mounts, such as /tmp for the
	// user's temporary directory, in that mount's spelling; only Git's own
	// cygpath can map it back.
	if runtime.GOOS == "windows" && strings.HasPrefix(resolved, "/") {
		if cygpath, err := exec.LookPath("cygpath"); err == nil {
			if out, err := exec.Command(cygpath, "-w", "--", resolved).Output(); err == nil {
				resolved = strings.TrimRight(string(out), "\r\n")
			}
		}
	}
	if !filepath.IsAbs(resolved) {
		resolved = filepath.Join(cwd, resolved)
	}
	resolved, err := filepath.Abs(resolved)
	if err != nil {
		return fmt.Errorf("dispatcher resolution path: %w", err)
	}
	want, err := filepath.Abs(binary)
	if err != nil {
		return fmt.Errorf("dispatcher expected path: %w", err)
	}
	match := resolved == want
	if runtime.GOOS == "windows" {
		match = strings.EqualFold(resolved, want)
	}
	if !match {
		return fmt.Errorf("dispatcher resolution identified %q, want %q", resolved, want)
	}
	return nil
}

// checkDirect reports whether program, the plugin's bin/agx, can run target's
// binary on goos. On Windows the program is a copy of the guard, so equal bytes
// prove it. Elsewhere it is a script that first selects a file in hooks/bin
// that hooks/SHA256SUMS lists by name and digest, so the target must be such a
// file, and verifyDirect then proves that the script selects it.
func checkDirect(goos, program string, target Target) error {
	want, err := os.ReadFile(target.Binary)
	if err != nil {
		return err
	}
	if goos == "windows" {
		got, err := os.ReadFile(program)
		if err != nil {
			return err
		}
		if !bytes.Equal(got, want) {
			return fmt.Errorf("started program %s has other bytes than %s", program, target.Binary)
		}
		return nil
	}
	name := filepath.Base(target.Binary)
	if filepath.Clean(target.Binary) != filepath.Join(target.HooksDir, "bin", name) {
		return fmt.Errorf("started program %s does not select %s, which is outside hooks/bin", program, target.Binary)
	}
	sums, err := hookprovenance.LoadManifest(filepath.Join(target.HooksDir, "SHA256SUMS"))
	if err != nil {
		return err
	}
	listed, ok := sums.Hash("bin/" + name)
	if !ok {
		return fmt.Errorf("started program %s does not select %s, which SHA256SUMS does not list", program, target.Binary)
	}
	if digest := sha256.Sum256(want); hex.EncodeToString(digest[:]) != listed {
		return fmt.Errorf("started program %s does not select %s, whose digest differs from SHA256SUMS", program, target.Binary)
	}
	return nil
}

// Samples prepares r for p, discards warmups calls, and returns the next n
// call times. It stops at the first error and returns only that error.
func Samples(r Route, p Probe, warmups, n int) ([]time.Duration, error) {
	if err := r.Prepare(p); err != nil {
		return nil, err
	}
	for k := 0; k < warmups; k++ {
		if _, err := r.Invoke(p); err != nil {
			return nil, err
		}
	}
	samples := make([]time.Duration, 0, n)
	for k := 0; k < n; k++ {
		d, err := r.Invoke(p)
		if err != nil {
			return nil, err
		}
		samples = append(samples, d)
	}
	return samples, nil
}
