package conformance

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

// The Windows dispatcher buffers the stdout of an Antigravity pre-tool hook in a
// file under %TEMP%, so these cases vary what %TEMP% names.
func TestDispatcherNativeWindowsAntigravityStdoutBuffer(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("the cmd half of the dispatcher")
	}
	root := t.TempDir()
	source := filepath.Join(root, "echo.go")
	program := `package main
import ("io"; "os")
func main() { io.Copy(os.Stdout, os.Stdin) }
`
	if err := os.WriteFile(source, []byte(program), 0o644); err != nil {
		t.Fatal(err)
	}
	helper := filepath.Join(root, "echo.exe")
	if output, err := exec.Command("go", "build", "-o", helper, source).CombinedOutput(); err != nil {
		t.Fatalf("build the echo fixture: %v\n%s", err, output)
	}
	data, err := os.ReadFile(helper)
	if err != nil {
		t.Fatal(err)
	}
	run := func(t *testing.T, temp string) (int, string, string) {
		t.Helper()
		f := newFetchFixture(t)
		recordManifest(t, f.hooksDir, f.name, data)
		if err := os.WriteFile(filepath.Join(f.hooksDir, "bin", f.name), data, 0o755); err != nil {
			t.Fatal(err)
		}
		f.stdin = `{"payload":"echoed"}`
		return f.dispatch(t, []string{"AGX_NO_FETCH=1", "AGX_DEBUG=", "TEMP=" + temp, "TMP=" + temp}, "antigravity", "pre-tool")
	}
	for _, name := range []string{"plain", "two words & (more)", "outside-the-code-page-\u0436-\u03bb-\u76ee"} {
		t.Run(name, func(t *testing.T) {
			temp := filepath.Join(t.TempDir(), name)
			if err := os.Mkdir(temp, 0o755); err != nil {
				t.Fatal(err)
			}
			status, stdout, stderr := run(t, temp)
			if status != 0 || stdout != `{"payload":"echoed"}` || stderr != "" {
				t.Fatalf("healthy hook: exit %d stdout %q stderr %q", status, stdout, stderr)
			}
			left, err := filepath.Glob(filepath.Join(temp, "agx-pretool-*"))
			if err != nil || len(left) != 0 {
				t.Fatalf("buffer left behind: %v %v", left, err)
			}
		})
	}
	t.Run("no buffer possible", func(t *testing.T) {
		temp := filepath.Join(t.TempDir(), "a-file")
		if err := os.WriteFile(temp, nil, 0o644); err != nil {
			t.Fatal(err)
		}
		status, stdout, stderr := run(t, temp)
		if status != 0 {
			t.Fatalf("exit %d stdout %q stderr %q", status, stdout, stderr)
		}
		assertAntigravityFailClosedJSON(t, stdout, "agx: guard runtime unavailable - failing closed")
	})
}
