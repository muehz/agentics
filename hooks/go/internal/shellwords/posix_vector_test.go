package shellwords_test

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/shellwords"
)

// The two names expose command reordering even when their arguments match.
// NUL cannot occur in argv. The count distinguishes no arguments from one
// empty argument, without treating embedded whitespace as a separator.
const posixRecorder = `printf 'agx-posix-v1\000%s\000' "${BASH_VERSION-}"
emit() {
    printf '%s\000' "$#" "$@"
}
agx_record() { emit agx_record "$@"; }
agx_next() { emit agx_next "$@"; }
`

func TestPOSIXLiteralVectors(t *testing.T) {
	// Make inherited startup files and an inherited working directory observable
	// from the very first launch, including any interpreter probes.
	ambient := fileOracle{dir: t.TempDir()}
	t.Chdir(ambient.dir)
	profile := ambient.write(t, ".profile", `: > "${BASH_ENV:-$ENV}.ran"`+"\n")
	ambient.write(t, "recorder.sh", ": > ./recorder.sh.ran\n"+posixRecorder)
	t.Setenv("BASH_ENV", filepath.ToSlash(profile))
	t.Setenv("ENV", filepath.ToSlash(profile))
	t.Setenv("HOME", ambient.dir)
	t.Setenv("XDG_CONFIG_HOME", ambient.dir)

	for _, name := range []string{"sh", "bash"} {
		t.Run(name, func(t *testing.T) {
			checkPOSIXLiterals(t, name, ambient)
		})
	}
}

func checkPOSIXAmbient(ambient fileOracle) error {
	// A probe may discard its output. The markers survive until inspected.
	for _, sentinel := range []struct{ file, message string }{
		{".profile.ran", "ambient profile ran"},
		{"recorder.sh.ran", "ambient cwd ran"},
	} {
		_, err := os.Stat(filepath.Join(ambient.dir, sentinel.file))
		if err == nil {
			return fmt.Errorf("%s", sentinel.message)
		}
		if !os.IsNotExist(err) {
			return err
		}
	}
	return nil
}

func checkPOSIXLiterals(t *testing.T, name string, ambient fileOracle) {
	// Discovery must not run a candidate in the test process's environment.
	path, err := oracleInterpreterPath(name, filepath.SplitList(os.Getenv("PATH")))
	if leak := checkPOSIXAmbient(ambient); leak != nil {
		t.Fatal(leak)
	}
	if err != nil {
		t.Fatal(err)
	}
	if path == "" {
		for _, required := range strings.Split(os.Getenv("AGX_REQUIRED_INTERPRETERS"), ",") {
			if strings.TrimSpace(required) == name {
				t.Fatalf("%s required by AGX_REQUIRED_INTERPRETERS is absent", name)
			}
		}
		t.Skipf("optional interpreter %s is absent from PATH", name)
	}

	work := fileOracle{dir: t.TempDir()}
	work.write(t, "recorder.sh", posixRecorder)
	home, config, bin := t.TempDir(), t.TempDir(), t.TempDir()
	args := []string{"-s"}
	if name == "bash" {
		args = []string{"--noprofile", "--norc", "-s"}
	}
	record := func(t *testing.T, dir, source string, exposeProfile bool) ([][]string, error) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, path, args...)
		cmd.Dir = dir
		cmd.Env = []string{
			"PATH=" + bin, "HOME=" + home, "USERPROFILE=" + home,
			"XDG_CONFIG_HOME=" + config, "LC_ALL=C",
		}
		script := "set -e\n. ./recorder.sh\n" + source + "\n"
		if exposeProfile {
			profile := filepath.ToSlash(filepath.Join(ambient.dir, ".profile"))
			if name == "bash" {
				cmd.Env = append(cmd.Env, "BASH_ENV="+profile)
			} else {
				// Noninteractive sh ignores ENV, so source the synthetic profile explicitly.
				cmd.Env = append(cmd.Env, "ENV="+profile)
				script = ". \"$ENV\"\n" + script
			}
		}
		cmd.Stdin = strings.NewReader(script)
		cmd.WaitDelay = time.Second
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("%s recorder failed: %v", name, err)
		}
		recorded, version, err := decodePOSIXVectors(string(out))
		if err != nil {
			t.Fatal(err)
		}
		if name == "bash" && version == "" {
			t.Fatal("bash recorder did not report BASH_VERSION")
		}
		t.Logf("%s (%s), BASH_VERSION=%q, calls=%d", name, path, version, len(recorded))
		return recorded, checkPOSIXAmbient(ambient)
	}
	for _, control := range []struct{ id, dir, marker, want string }{
		{"profile", work.dir, ".profile.ran", "ambient profile ran"},
		{"cwd", ambient.dir, "recorder.sh.ran", "ambient cwd ran"},
	} {
		t.Run(control.id, func(t *testing.T) {
			_, err := record(t, control.dir, "agx_record first '' last", control.id == "profile")
			if err == nil || err.Error() != control.want {
				t.Errorf("exposed %s: got %v, want %s", control.id, err, control.want)
			}
			if err := os.Remove(filepath.Join(ambient.dir, control.marker)); err != nil {
				t.Fatal(err)
			}
		})
	}
	// Only these reviewed literal calls enter the shell. Noninteractive
	// sh skips login profiles and receives neither ENV nor BASH_ENV.
	for _, fixture := range []struct{ id, source string }{
		{"empty", `agx_record first '' last`},
		{"quotes", `agx_record 'two words' "a; b" joined' with '"quotes" 'literal $text'`},
		{"escapes", `agx_record a\ b c\;d "a\"b" 'a'\''b' x\\y`},
		{"continuations", "agx_record un\\\nquoted \"dou\\\nble\""},
		{"boundaries", "agx_record; agx_next \"\"\nagx_record '' \"\""},
		{"order", "agx_next same; agx_record same; agx_next 'line\nbreak'"},
	} {
		t.Run(fixture.id, func(t *testing.T) {
			recorded, err := record(t, work.dir, fixture.source, false)
			if err != nil {
				t.Fatal(err)
			}
			parsed := shellwords.Parse(fixture.source, shellwords.POSIX)
			if err := comparePOSIXVectors(parsed, recorded); err != nil {
				t.Fatal(err)
			}
			if fixture.id == "empty" {
				recorded[0][2] = "changed"
				const want = `command 0 argv[2]: Parse "", recorder "changed"`
				if err := comparePOSIXVectors(parsed, recorded); err == nil || err.Error() != want {
					t.Fatalf("altered empty argument: got %v, want %s", err, want)
				}
			}
		})
	}
}

func TestPOSIXRecorderRejectsWrongIdentity(t *testing.T) {
	const foreign = "other-recorder\x00version\x001\x00agx_record\x00"
	if _, _, err := decodePOSIXVectors(foreign); err == nil || err.Error() != "invalid POSIX recorder identity" {
		t.Fatalf("foreign recorder: got %v, want invalid POSIX recorder identity", err)
	}
}

func decodePOSIXVectors(output string) ([][]string, string, error) {
	fields := strings.Split(output, "\x00")
	if fields[0] != "agx-posix-v1" {
		return nil, "", fmt.Errorf("invalid POSIX recorder identity")
	}
	if len(fields) < 3 || fields[len(fields)-1] != "" {
		return nil, "", fmt.Errorf("incomplete POSIX recorder output")
	}
	version := fields[1]
	fields = fields[2 : len(fields)-1]
	var calls [][]string
	for len(fields) > 0 {
		n, err := strconv.Atoi(fields[0])
		if err != nil || n < 1 || n >= len(fields) {
			return nil, "", fmt.Errorf("invalid POSIX recorder frame at command %d", len(calls))
		}
		calls = append(calls, fields[1:n+1])
		fields = fields[n+1:]
	}
	if len(calls) == 0 {
		return nil, "", fmt.Errorf("POSIX recorder returned no calls")
	}
	return calls, version, nil
}

func comparePOSIXVectors(parsed shellwords.Result, recorded [][]string) error {
	if len(parsed.Invocations) != len(recorded) {
		return fmt.Errorf("Parse found %d commands, recorder saw %d", len(parsed.Invocations), len(recorded))
	}
	for i, inv := range parsed.Invocations {
		if inv.Dialect != shellwords.POSIX || !inv.Complete || !inv.Inspectable || inv.Reason.Refused() {
			return fmt.Errorf("command %d is not transparent POSIX: %v", i, inv.Reason)
		}
		if len(inv.Words) != len(recorded[i]) {
			return fmt.Errorf("command %d: Parse found %d words, recorder saw %d", i, len(inv.Words), len(recorded[i]))
		}
		for j, word := range inv.Words {
			if !word.Literal {
				return fmt.Errorf("command %d argv[%d] is not literal", i, j)
			}
			if word.Text != recorded[i][j] {
				return fmt.Errorf("command %d argv[%d]: Parse %q, recorder %q", i, j, word.Text, recorded[i][j])
			}
		}
	}
	return nil
}
