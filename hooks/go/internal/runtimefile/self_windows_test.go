//go:build windows

package runtimefile

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/hookutil/hookutiltest"
)

// selfChildEnv makes this test program check its own file and report the
// result instead of running tests. The value "wait" holds the check back until
// the parent writes a line.
const (
	selfChildEnv     = "AGX_TEST_VERIFY_SELF"
	selfChildReady   = "ready"
	selfChildOK      = "accepted"
	selfChildRefused = 23
)

// errInvalidName is ERROR_INVALID_NAME, which syscall does not define.
const errInvalidName = syscall.Errno(123)

func TestMain(m *testing.M) {
	mode := os.Getenv(selfChildEnv)
	if mode == "" {
		os.Exit(m.Run())
	}
	if mode == "wait" {
		fmt.Println(selfChildReady)
		if _, err := bufio.NewReader(os.Stdin).ReadString('\n'); err != nil {
			fmt.Println("no go-ahead:", err)
			os.Exit(24)
		}
	}
	if err := VerifySelf(); err != nil {
		fmt.Println(err)
		os.Exit(selfChildRefused)
	}
	fmt.Println(selfChildOK)
	os.Exit(0)
}

// newSelfPlugin lays out a plugin folder whose bin\agx.exe is this test program
// and whose checksum list names it.
func newSelfPlugin(t *testing.T) string {
	t.Helper()
	root := filepath.Join(t.TempDir(), "plugin root folder")
	for _, dir := range []string{"bin", "hooks"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	program := selfProgram(t)
	writeSelfFile(t, selfGuard(root), program)
	writeSelfFile(t, selfList(root), selfListing(runtime.GOARCH, program))
	return root
}

func selfGuard(root string) string { return filepath.Join(root, "bin", "agx.exe") }

func selfList(root string) string { return filepath.Join(root, "hooks", "SHA256SUMS") }

func selfProgram(t *testing.T) []byte {
	t.Helper()
	path, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	program, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return program
}

func selfListing(arch string, content []byte) []byte {
	return fmt.Appendf(nil, "%x  bin/agx-windows-%s.exe\n", sha256.Sum256(content), arch)
}

func otherArch() string {
	if runtime.GOARCH == "arm64" {
		return "amd64"
	}
	return "arm64"
}

func writeSelfFile(t *testing.T, path string, content []byte) {
	t.Helper()
	if err := os.WriteFile(path, content, 0o700); err != nil {
		t.Fatal(err)
	}
}

func renameSelf(t *testing.T, from, to string) {
	t.Helper()
	if err := os.Rename(from, to); err != nil {
		t.Fatal(err)
	}
}

func selfCommand(t *testing.T, path, mode string) *exec.Cmd {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	cmd := exec.CommandContext(ctx, path)
	cmd.Env = append(os.Environ(), selfChildEnv+"="+mode)
	return cmd
}

// requireSelf checks the child's whole report, so a crash or a refusal for
// another reason does not pass. An empty refusal expects the child to accept.
func requireSelf(t *testing.T, cmd *exec.Cmd, output []byte, err error, refusal string) {
	t.Helper()
	want, wantExit := selfChildOK, 0
	if refusal != "" {
		want, wantExit = refusal, selfChildRefused
	}
	exit := -1
	if cmd.ProcessState != nil {
		exit = cmd.ProcessState.ExitCode()
	}
	if exit != wantExit || strings.TrimSpace(string(output)) != want {
		t.Fatalf("%s: exit=%d output=%q err=%v, want exit %d and %q", cmd.Path, exit, output, err, wantExit, want)
	}
}

func checkSelf(t *testing.T, path, refusal string) {
	t.Helper()
	cmd := selfCommand(t, path, "now")
	output, err := cmd.CombinedOutput()
	requireSelf(t, cmd, output, err, refusal)
}

func shortPath(t *testing.T, path string) string {
	t.Helper()
	long, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		t.Fatal(err)
	}
	buf := make([]uint16, syscall.MAX_LONG_PATH)
	n, err := syscall.GetShortPathName(long, &buf[0], uint32(len(buf)))
	if err != nil || int(n) >= len(buf) {
		t.Fatalf("GetShortPathName(%q) = %d, %v", path, n, err)
	}
	short := syscall.UTF16ToString(buf[:n])
	if !strings.Contains(filepath.Base(filepath.Dir(filepath.Dir(short))), "~") {
		t.Skipf("the drive has no 8.3 name for %q", path)
	}
	return short
}

// dottedBin spells the guard's path in a way that Windows resolves but keeps as
// the process's launch path.
func dottedBin(_ *testing.T, root string) string { return root + `\bin.\agx.exe` }

// startSelf starts path exactly as given, without exec.Cmd's extension lookup,
// and returns the child's exit code and report, or the start failure.
func startSelf(t *testing.T, path string) (int, string, error) {
	t.Helper()
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer read.Close()
	process, startErr := os.StartProcess(path, []string{path}, &os.ProcAttr{
		Env:   append(os.Environ(), selfChildEnv+"=now"),
		Files: []*os.File{nil, write, write},
	})
	_ = write.Close()
	if startErr != nil {
		return 0, "", startErr
	}
	stop := time.AfterFunc(30*time.Second, func() { _ = process.Kill() })
	defer stop.Stop()
	output, readErr := io.ReadAll(read)
	state, err := process.Wait()
	if err != nil || readErr != nil {
		t.Fatalf("wait: %v, read: %v", err, readErr)
	}
	return state.ExitCode(), strings.TrimSpace(string(output)), nil
}

func throughJunction(t *testing.T, root string) string {
	t.Helper()
	link := filepath.Join(t.TempDir(), "link")
	hookutiltest.JunctionOrSkip(t, filepath.Dir(root), link)
	return selfGuard(filepath.Join(link, filepath.Base(root)))
}

func TestVerifySelfAcceptsTheListedFile(t *testing.T) {
	spellings := map[string]func(*testing.T, string) string{
		"full path":             func(_ *testing.T, root string) string { return selfGuard(root) },
		"other letter case":     func(_ *testing.T, root string) string { return strings.ToUpper(selfGuard(root)) },
		"8.3 name":              func(t *testing.T, root string) string { return shortPath(t, selfGuard(root)) },
		"junction above plugin": throughJunction,
		"trailing dot on bin":   dottedBin,
	}
	for name, spell := range spellings {
		t.Run(name, func(t *testing.T) {
			checkSelf(t, spell(t, newSelfPlugin(t)), "")
		})
	}
}

func TestVerifySelfRefusesAnUnlistedFile(t *testing.T) {
	cases := []struct {
		name, refusal string
		change        func(t *testing.T, root string)
	}{
		{"one byte appended", selfWrongDigest, func(t *testing.T, root string) {
			writeSelfFile(t, selfGuard(root), append(selfProgram(t), 0))
		}},
		{"list missing", selfNoList, func(t *testing.T, root string) {
			if err := os.Remove(selfList(root)); err != nil {
				t.Fatal(err)
			}
		}},
		{"list over the size limit", selfNoList, func(t *testing.T, root string) {
			padding := bytes.Repeat([]byte("\n"), MaxMetadataBytes)
			writeSelfFile(t, selfList(root), append(selfListing(runtime.GOARCH, selfProgram(t)), padding...))
		}},
		{"list is a symlink", selfNoList, func(t *testing.T, root string) {
			target := filepath.Join(root, "list")
			renameSelf(t, selfList(root), target)
			hookutiltest.SymlinkOrSkip(t, target, selfList(root))
		}},
		{"list lacks this architecture", selfNoEntry, func(t *testing.T, root string) {
			writeSelfFile(t, selfList(root), selfListing(otherArch(), selfProgram(t)))
		}},
		{"guard is a symlink", selfNotRegular, func(t *testing.T, root string) {
			target := filepath.Join(root, "guard.exe")
			renameSelf(t, selfGuard(root), target)
			hookutiltest.SymlinkOrSkip(t, target, selfGuard(root))
		}},
		{"bin is a junction", selfLinkedFolder, func(t *testing.T, root string) {
			target := filepath.Join(root, "elsewhere")
			renameSelf(t, filepath.Join(root, "bin"), target)
			hookutiltest.JunctionOrSkip(t, target, filepath.Join(root, "bin"))
		}},
		{"hooks is a junction", selfLinkedFolder, func(t *testing.T, root string) {
			target := filepath.Join(root, "elsewhere")
			renameSelf(t, filepath.Join(root, "hooks"), target)
			hookutiltest.JunctionOrSkip(t, target, filepath.Join(root, "hooks"))
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			root := newSelfPlugin(t)
			tc.change(t, root)
			checkSelf(t, selfGuard(root), tc.refusal)
		})
	}
}

// Each spelling below is tried in four path forms. Windows either starts the
// guard from it, and then the guard checks itself, or does not start it at all.
func TestVerifySelfChecksEveryLaunchSpelling(t *testing.T) {
	root := newSelfPlugin(t)
	writeSelfFile(t, selfList(root), selfListing(runtime.GOARCH, []byte("other")))
	forms := map[string]func(root string) string{
		"drive":    func(root string) string { return root },
		"extended": func(root string) string { return `\\?\` + root },
		"device":   func(root string) string { return `\\.\` + root },
		"share":    func(root string) string { return `\\localhost\` + root[:1] + "$" + root[2:] },
	}
	// The extended form reaches the file system as written, so a spelling that
	// Windows would resolve in the other forms names no file there.
	all := []string{"drive", "extended", "device", "share"}
	resolved := []string{"drive", "device", "share"}
	for _, tc := range []struct {
		name, tail string
		starts     []string
	}{
		{"plain", `\bin\agx.exe`, all},
		{"other letter case", `\BIN\AGX.EXE`, all},
		{"forward slashes", `/bin/agx.exe`, resolved},
		{"dot segment", `\bin\.\agx.exe`, resolved},
		{"trailing dot", `\bin\agx.exe.`, resolved},
		{"trailing space", `\bin\agx.exe `, resolved},
		{"trailing dot on bin", `\bin.\agx.exe`, resolved},
		{"trailing space on bin", `\bin \agx.exe`, nil},
		{"file stream", `\bin\agx.exe::$DATA`, nil},
		{"folder stream", `\bin::$INDEX_ALLOCATION\agx.exe`, all},
		{"named folder stream", `\bin:$I30:$INDEX_ALLOCATION\agx.exe`, all},
		{"folder stream, forward slashes", `/bin::$INDEX_ALLOCATION/agx.exe`, resolved},
		{"folder stream, mixed slashes", `\bin::$INDEX_ALLOCATION/agx.exe`, resolved},
		{"named folder stream, forward slashes", `/bin:$I30:$INDEX_ALLOCATION/agx.exe`, resolved},
		{"named folder stream, mixed slashes", `\bin:$I30:$INDEX_ALLOCATION/agx.exe`, resolved},
	} {
		for form, prefix := range forms {
			t.Run(tc.name+"/"+form, func(t *testing.T) {
				base := prefix(root)
				if _, err := os.Stat(base); err != nil {
					if form != "share" {
						t.Fatal(err)
					}
					t.Skipf("the administrative share is not reachable: %v", err)
				}
				exit, report, err := startSelf(t, base+tc.tail)
				if !slices.Contains(tc.starts, form) {
					if !errors.Is(err, syscall.ERROR_FILE_NOT_FOUND) && !errors.Is(err, syscall.ERROR_PATH_NOT_FOUND) &&
						!errors.Is(err, errInvalidName) {
						t.Fatalf("exit=%d report=%q err=%v, want a name that Windows cannot start", exit, report, err)
					}
					return
				}
				if err != nil || exit != selfChildRefused || report != selfWrongDigest {
					t.Fatalf("exit=%d report=%q err=%v, want exit %d and %q",
						exit, report, err, selfChildRefused, selfWrongDigest)
				}
			})
		}
	}
	t.Run("relative first word without extension", func(t *testing.T) {
		cmd := selfCommand(t, selfGuard(root), "now")
		cmd.Args = []string{"./bin/agx"}
		cmd.Dir = root
		output, err := cmd.CombinedOutput()
		requireSelf(t, cmd, output, err, selfWrongDigest)
	})
}

func TestPlainPath(t *testing.T) {
	const want = `C:\root\bin\agx.exe`
	for _, path := range []string{
		want,
		`C:/root/bin/agx.exe`,
		`C:/root/bin::$INDEX_ALLOCATION/agx.exe`,
		`C:\root\bin::$INDEX_ALLOCATION/agx.exe`,
		`C:/root/bin:$I30:$INDEX_ALLOCATION\agx.exe`,
		`C:/root/bin/agx.exe::$DATA`,
	} {
		if got, err := plainPath(path); err != nil || got != want {
			t.Errorf("plainPath(%q) = %q, %v, want %q", path, got, err, want)
		}
	}
}

func TestVerifySelfRefusesAReplacedFile(t *testing.T) {
	for name, spell := range map[string]func(*testing.T, string) string{
		"full path":             func(_ *testing.T, root string) string { return selfGuard(root) },
		"8.3 name":              func(t *testing.T, root string) string { return shortPath(t, selfGuard(root)) },
		"junction above plugin": throughJunction,
		"trailing dot on bin":   dottedBin,
	} {
		t.Run(name, func(t *testing.T) {
			root := newSelfPlugin(t)
			cmd := selfCommand(t, spell(t, root), "wait")
			stdin, err := cmd.StdinPipe()
			if err != nil {
				t.Fatal(err)
			}
			stdout, err := cmd.StdoutPipe()
			if err != nil {
				t.Fatal(err)
			}
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			defer func() {
				_ = cmd.Process.Kill()
				_ = cmd.Wait()
			}()
			output := bufio.NewReader(stdout)
			if line, err := output.ReadString('\n'); err != nil || strings.TrimSpace(line) != selfChildReady {
				t.Fatalf("child start = %q, %v", line, err)
			}
			renameSelf(t, selfGuard(root), filepath.Join(root, "bin", "old.exe"))
			writeSelfFile(t, selfGuard(root), selfProgram(t))
			if _, err := io.WriteString(stdin, "go\n"); err != nil {
				t.Fatal(err)
			}
			report, err := io.ReadAll(output)
			if err != nil {
				t.Fatal(err)
			}
			requireSelf(t, cmd, report, cmd.Wait(), selfReplaced)
		})
	}
}

func TestVerifySelfUsesTheCompiledArchitecture(t *testing.T) {
	root := newSelfPlugin(t)
	writeSelfFile(t, selfList(root), append(
		selfListing(otherArch(), []byte("other")), selfListing(runtime.GOARCH, selfProgram(t))...))
	cmd := selfCommand(t, selfGuard(root), "now")
	other := strings.ToUpper(otherArch())
	cmd.Env = append(cmd.Env, "PROCESSOR_ARCHITECTURE="+other, "PROCESSOR_ARCHITEW6432="+other)
	output, err := cmd.CombinedOutput()
	requireSelf(t, cmd, output, err, "")
}

func TestVerifySelfIgnoresOtherPaths(t *testing.T) {
	for _, rel := range []string{`bin\agx-windows.exe`, `bin\xagx.exe`, `tools\agx.exe`, `mybin\agx.exe`} {
		t.Run(rel, func(t *testing.T) {
			root := newSelfPlugin(t)
			if err := os.Remove(selfList(root)); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(root, rel)
			if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
				t.Fatal(err)
			}
			renameSelf(t, selfGuard(root), path)
			checkSelf(t, path, "")
		})
	}
}

func TestVerifySelfRefusesAnUnknownLaunchPath(t *testing.T) {
	err := verifySelf(func() (string, error) { return "", errors.New("no name") })
	if err == nil || err.Error() != selfNoName {
		t.Fatalf("err = %v, want %q", err, selfNoName)
	}
}
