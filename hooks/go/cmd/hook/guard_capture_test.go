package main

import (
	"bytes"
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/muehz/agentics/hooks/go/internal/contract"
	"github.com/muehz/agentics/hooks/go/internal/hookspec"
	"github.com/muehz/agentics/hooks/go/internal/hosttest"
	"github.com/muehz/agentics/hooks/go/internal/provider"
	"github.com/muehz/agentics/hooks/go/internal/shellwords"
	"github.com/muehz/agentics/hooks/go/internal/surface"
	"github.com/muehz/agentics/hooks/go/internal/toolcall"
)

const capturePayloadExample = `{"provider":"codex","tool":"Bash","dialect":"posix",
	"guard":"command-guardian","category":"destructive_git_ops",
	"expected":{"command-guardian":{"decision":"deny","reason":"destructive_git_ops"},
	"secrets-guardian":{"decision":"pass"},"release-guardian":{"decision":"pass"}},
	"payload":{"hook_event_name":"PreToolUse","tool_name":"exec_command","cwd":"/synthetic","tool_input":{"command":"git clean -f"}}}`

const captureLogExample = `{"provider":"codex","tool":"Bash","dialect":"posix",
	"guard":"command-guardian","category":"destructive_git_ops",
	"expected":{"command-guardian":{"decision":"deny","reason":"destructive_git_ops"},
	"secrets-guardian":{"decision":"pass"},"release-guardian":{"decision":"pass"}},
	"synthetic_command":"git clean -f",
	"log":{"event":"threats_detected","mode":"block","tool":"Bash","threat_count":1,
	"threats":[{"category":"destructive_git_ops","severity":"high","match":"git clean","suggestion":"scope it"}]}}`

// TestCaptureFixture is the opt-in stdin entry for the local npm helper.
// Ordinary test runs must never consume the caller's input.
func TestCaptureFixture(t *testing.T) {
	if !slices.Equal(flag.Args(), []string{"capture-fixture"}) {
		return
	}
	const limit = 1 << 20
	input, err := io.ReadAll(io.LimitReader(os.Stdin, limit+1))
	if err != nil || len(input) > limit {
		fmt.Fprintln(os.Stderr, "AGX_CAPTURE_ERROR\tprovide one capture request up to 1 MiB")
		t.FailNow()
	}
	captureFixture(t, input)
}

type captureTestCase struct {
	name, input, want string
}

// TestCaptureReplay checks that only a successful replay emits a case and that
// private input stays out of both output streams.
func TestCaptureReplay(t *testing.T) {
	if args := flag.Args(); len(args) == 2 && args[0] == "capture-replay-test" {
		if args[1] == "grouped" {
			// Break only the event dispatch. Individual hooks retain their legal argv.
			configArgs()["codex"]["pre-tool"] = []string{"--invalid"}
		}
		input, err := io.ReadAll(os.Stdin)
		if err != nil {
			t.Fatal("read test input")
		}
		captureFixture(t, input)
		return
	}
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	sentinel := filepath.ToSlash(filepath.Join(t.TempDir(), "PRIVATE_SENTINEL"))
	replacement := func(original, synthetic string) string {
		request := strings.Replace(capturePayloadExample, "git clean -f", original, 1)
		return strings.Replace(request, `"payload":`, `"synthetic_command":"`+synthetic+`","payload":`, 1)
	}
	secrets := strings.NewReplacer("command-guardian", "secrets-guardian", "secrets-guardian", "command-guardian",
		"destructive_git_ops", "dotenv")
	release := strings.NewReplacer("command-guardian", "release-guardian", "release-guardian", "command-guardian",
		"destructive_git_ops", "kubernetes_deploy")
	twoThreats := func(first, second string) string {
		prefix, _, _ := strings.Cut(captureLogExample, `"threat_count":`)
		return prefix + `"threat_count":2,"threats":[` + first + "," + second + `]}}`
	}
	const match = `{"category":"destructive_git_ops"}`
	const other = `{"category":"permission_abuse","match":"PRIVATE_MATCH","metadata":{"detail":"PRIVATE_DETAIL"}}`
	cases := []captureTestCase{
		{"payload", capturePayloadExample, "case: git clean -f"},
		{"completed", captureLogExample, "case: git clean -f"},
		{"second threat matches", twoThreats(other, match), "case: git clean -f"},
		{"first threat matches", twoThreats(match, other), "case: git clean -f"},
		{"PowerShell", strings.NewReplacer("codex", "copilot", "Bash", "PowerShell", "posix", "powershell").Replace(captureLogExample), "case: git clean -f"},
		{"Claude stderr", strings.NewReplacer("codex", "claude-code", "exec_command", "Bash").Replace(capturePayloadExample), "case: git clean -f"},
		{"dotenv", secrets.Replace(replacement("cat PRIVATE/.env", "cat .env")), "case: cat .env"},
		{"deploy", release.Replace(replacement("kubectl apply -f PRIVATE/file.yaml", "kubectl apply -f example.yaml")), "case: kubectl apply -f example.yaml"},
		{"category in path", secrets.Replace(replacement("cat dotenv/example.pem", "cat .env")), "reproduce the reported denial on the originating provider"},
		{"ambiguous findings", secrets.Replace(replacement("cat .env example.pem", "cat .env")), "reproduce the reported denial on the originating provider"},
		{"fragment", strings.Replace(captureLogExample, `"synthetic_command":"git clean -f",`, "", 1), "supply a synthetic command for the detection log"},
		{"reason", strings.ReplaceAll(capturePayloadExample, "destructive_git_ops", "git_hook_bypass"), "reproduce the reported denial on the originating provider"},
		{"wrong origin", replacement("git status", "git clean -f"), "reproduce the reported denial on the originating provider"},
		{"lost trigger", replacement("git clean -f", "git status"), "check the synthetic command and all three guard decisions"},
		{"inert", replacement("git clean -f; echo executed > '"+sentinel+"'", "git clean -f"), "case: git clean -f"},
		{"skipped", capturePayloadExample, "check the synthetic command and all three guard decisions"},
		{"grouped", capturePayloadExample, "check the synthetic command and all three guard decisions"},
	}
	const badLog = "provide a matching block-mode detection log"
	for _, invalid := range []struct{ name, entry string }{
		{"null threat", `null`},
		{"empty threat", `{}`},
		{"absent category", `{"match":"PRIVATE_MATCH"}`},
		{"null category", `{"category":null}`},
		{"empty category", `{"category":""}`},
		{"blank category", `{"category":" \t"}`},
		{"invalid category", `{"category":"PRIVATE category"}`},
		{"numeric category", `{"category":1}`},
	} {
		cases = append(cases,
			captureTestCase{invalid.name + " before match", twoThreats(invalid.entry, match), badLog},
			captureTestCase{invalid.name + " after match", twoThreats(match, invalid.entry), badLog})
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cmd := exec.Command(binary, "-test.run=^TestCaptureReplay$")
			if tc.name == "skipped" {
				cmd.Args = append(cmd.Args, "-test.skip=^TestCaptureReplay$/^enabled$/.*$/^codex$/^secrets-guardian$")
			}
			cmd.Args = append(cmd.Args, "--", "capture-replay-test", tc.name)
			cmd.Stdin = strings.NewReader(tc.input)
			var out, diagnostic bytes.Buffer
			cmd.Stdout, cmd.Stderr = &out, &diagnostic
			err := cmd.Run()
			if strings.Contains(out.String()+diagnostic.String(), "PRIVATE") {
				t.Fatal("replay leaked input")
			}
			command, success := strings.CutPrefix(tc.want, "case: ")
			if !success {
				if err == nil || strings.Contains(out.String(), "AGX_CAPTURE_OK") || diagnostic.String() != "AGX_CAPTURE_ERROR\t"+tc.want+"\n" {
					t.Fatalf("expected unsuccessful replay with fixed guidance %q and no case", tc.want)
				}
				return
			}
			encoded, ok := strings.CutPrefix(out.String(), "AGX_CAPTURE_OK\t")
			encoded, trailer, passed := strings.Cut(encoded, "\nPASS\n")
			// A coverage-instrumented copy of this test binary prints one
			// extra line. The dedicated maintainer binary is built without it.
			if trailer != "" && (testing.CoverMode() == "" || !strings.HasPrefix(trailer, "coverage: ") || strings.Count(trailer, "\n") != 1) {
				t.Fatal("unexpected replay output")
			}
			var candidate guardRegressionCase
			if err != nil || diagnostic.Len() != 0 || !ok || !passed || json.Unmarshal([]byte(encoded), &candidate) != nil ||
				candidate.Command != command || candidate.ID == "" {
				t.Fatal("expected one replayed case and no diagnostic")
			}
		})
	}
	if _, err := os.Stat(sentinel); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("fixture command ran")
	}
}

func captureFixture(t *testing.T, input []byte) {
	reject := func(reason string) {
		fmt.Fprintln(os.Stderr, "AGX_CAPTURE_ERROR\t"+reason)
		t.FailNow()
	}
	req, err := readCaptureRequest(input)
	if err != nil {
		reject(err.Error())
	}
	tc, err := req.syntheticCase()
	if err != nil {
		reject(err.Error())
	}
	// Resolve the checked-in inputs before moving all hook writes to scratch.
	fixture := loadGuardRegressions(t)
	fixture.Cases = []guardRegressionCase{tc}
	if len(configArgs()) == 0 {
		reject("check the guard regression configuration")
	}
	t.Chdir(t.TempDir())
	if !req.reproducesDenial(t, fixture, tc) {
		reject("reproduce the reported denial on the originating provider")
	}
	executed, grouped := runGuardRegressions(t, fixture)
	if t.Failed() || executed != 3*len(surface.All()) || grouped != len(surface.All()) {
		reject("check the synthetic command and all three guard decisions")
	}
	encoded, err := json.Marshal(tc)
	if err != nil {
		reject("check synthetic case fields")
	}
	fmt.Printf("AGX_CAPTURE_OK\t%s\n", encoded)
}

func (req captureRequest) reproducesDenial(t *testing.T, fixture guardRegressionFixture, tc guardRegressionCase) bool {
	root := prepareGuardRegressionCase(t, fixture, tc)
	// A guard log can contain the original match. A non-regular leaf prevents
	// any append. Block mode still reports the actual denial on write failure.
	if err := os.Mkdir(filepath.Join(root, "guard.log"), 0o700); err != nil {
		return false
	}
	t.Setenv("COMMAND_GUARD_LOG_DIR", root)
	t.Setenv("RELEASE_GUARD_LOG_DIR", root)
	payload := req.Payload
	if req.Log != nil {
		payload = hosttest.Stdin(req.Provider, hosttest.Call{
			Tool: req.Tool, Input: map[string]any{"command": req.SyntheticCommand}, Cwd: root,
		})
	}
	// Keep the actual normalized tool input, including shell and environment
	// evidence. Never resolve repository settings relative to a supplied cwd.
	deps := productionHookDependencies()
	normalize := deps.normalize
	deps.normalize = func(id, name string, raw []byte) (hookspec.Event, *provider.Rendered) {
		event, rejected := normalize(id, name, raw)
		if rejected != nil {
			return event, rejected
		}
		fields, err := event.Read()
		if err != nil {
			t.Fatal("invalid normalized capture")
		}
		call, err := toolcall.Read(fields)
		if err != nil {
			t.Fatal("invalid normalized tool")
		}
		event, err = contract.NewEvent(contract.EventParts{
			SessionID: fields.SessionID, TurnID: fields.TurnID,
			Surface: req.Provider, Cwd: &root, Runtime: fields.Runtime, ToolName: call.Name(), ToolInput: call.Input(),
		})
		if err != nil {
			t.Fatal("cannot isolate capture")
		}
		return event, nil
	}
	code, out, diagnostic := invokeWithLegalArgsAndDependencies(t, deps, string(payload), req.Provider, req.Guard)
	// The usual test assertion prints both streams on failure. Keep the private
	// invocation in memory and expose only the comparison result.
	result := hosttest.Read(req.Provider, code, []byte(out), []byte(diagnostic))
	if result.Decision != hosttest.Deny {
		return false
	}
	pattern := captureDenialCategory[req.Guard]
	if pattern == nil {
		return false
	}
	match := pattern.FindStringSubmatch(result.Reason)
	return len(match) == 2 && match[1] == req.Category
}

// Match only the guard-generated category field of a single finding. Paths,
// suggestions and log-write diagnostics can also contain a category name.
var captureDenialCategory = map[string]*regexp.Regexp{
	"command-guardian": regexp.MustCompile(`^1 blocking threat\(s\) detected: ([a-z_]+) - `),
	"release-guardian": regexp.MustCompile(`^kubectl [a-z]+(?: [a-z]+)? is a production-shaped deploy command \(([a-z_]+)\)(?:; | in )`),
	"secrets-guardian": regexp.MustCompile(`^1 credential file read\(s\) blocked — this content would enter the transcript:\n- [^\r\n]+ \(([a-z_]+), critical\)\n[^\r\n]+\n?$`),
}

// TestCaptureRequestSources checks that each source retains the data needed for replay.
func TestCaptureRequestSources(t *testing.T) {
	for _, tc := range []struct {
		name, input string
		log         bool
	}{
		{"payload", capturePayloadExample, false},
		{"completed log", captureLogExample, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req, err := readCaptureRequest([]byte(tc.input))
			if err != nil || req.Provider != surface.Codex || req.Tool != "Bash" || req.Dialect != "posix" ||
				req.Guard != "command-guardian" || req.Category != "destructive_git_ops" || len(req.Expected) != 3 ||
				(len(req.Payload) == 0) != tc.log || (req.Log != nil) != tc.log || (req.SyntheticCommand == "git clean -f") != tc.log {
				t.Fatal("expected one complete capture request")
			}
		})
	}
}

// TestCaptureRejectsInvalidRequests requires fixed guidance without returning private input.
func TestCaptureRejectsInvalidRequests(t *testing.T) {
	const (
		badJSON     = "provide one unambiguous JSON capture request"
		badSource   = "provide exactly one payload or log object"
		badTool     = "specify a supported provider, tool and dialect"
		badLog      = "provide a matching block-mode detection log"
		badCommand  = "supply a synthetic command for the detection log"
		badExpected = "specify all three guard decisions and a known reason for each denial"
		badReport   = "match the reported guard and category to an expected denial"
	)
	payload := func(old, replacement string) string {
		return strings.Replace(capturePayloadExample, old, replacement, 1)
	}
	log := func(old, replacement string) string { return strings.Replace(captureLogExample, old, replacement, 1) }
	for _, tc := range []captureTestCase{
		{"empty", "", badJSON},
		{"trailing", captureLogExample + capturePayloadExample, badJSON},
		{"multiple", "[" + capturePayloadExample + "]", badJSON},
		{"unknown field", payload(`"payload":`, `"PRIVATE":1,"payload":`), badJSON},
		{"duplicate", payload(`"payload":`, `"payload":{},"payload":`), badJSON},
		{"duplicate command", payload(`"command":`, `"command":"PRIVATE","comm\u0061nd":`), badJSON},
		{"duplicate expectation", payload(`"decision":"deny"`, `"Decision":"pass","decision":"deny"`), badJSON},
		{"mixed", payload(`"payload":`, `"log":{},"payload":`), badSource},
		{"null source", payload(`"payload":`, `"log":null,"payload":`), badSource},
		{"null completion", payload(`"payload":`, `"synthetic_command":null,"payload":`), badJSON},
		{"empty completion", payload(`"payload":`, `"synthetic_command":" ","payload":`), badJSON},
		{"missing source", "{}", badSource},
		{"wrong payload type", strings.Split(capturePayloadExample, `"payload":`)[0] + `"payload":"PRIVATE"}`, badSource},
		{"empty payload", strings.Split(capturePayloadExample, `"payload":`)[0] + `"payload":{}}`, badSource},
		{"unsupported provider", payload("codex", "PRIVATE"), badTool},
		{"unsupported pair", payload("posix", "powershell"), badTool},
		{"missing guard", payload("command-guardian", "PRIVATE"), badReport},
		{"different category", payload("destructive_git_ops", "PRIVATE"), badReport},
		{"missing expectation", payload(`,"release-guardian":{"decision":"pass"}`, ""), badExpected},
		{"substitute guard", payload("release-guardian", "PRIVATE"), badExpected},
		{"fourth guard", payload(`"expected":{`, `"expected":{"extra-guardian":{"decision":"pass"},`), badExpected},
		{"unknown decision", payload("pass", "PRIVATE"), badExpected},
		{"reason on pass", payload(`"decision":"pass"`, `"decision":"pass","reason":"PRIVATE"`), badExpected},
		{"missing reason", payload(`,"reason":"destructive_git_ops"`, ""), badExpected},
		{"weak reason", strings.ReplaceAll(capturePayloadExample, "destructive_git_ops", "git"), badExpected},
		{"generic secrets denial", payload(`"secrets-guardian":{"decision":"pass"}`, `"secrets-guardian":{"decision":"deny","reason":"credential file read"}`), badExpected},
		{"generic release denial", payload(`"release-guardian":{"decision":"pass"}`, `"release-guardian":{"decision":"deny","reason":"production-shaped deploy command"}`), badExpected},
		{"opaque reason", strings.ReplaceAll(capturePayloadExample, "destructive_git_ops", "PRIVATE"), badExpected},
		{"wrong guard reason", payload(`"decision":"pass"`, `"decision":"deny","reason":"destructive_git_ops"`), badExpected},
		{"fragment alone", log(`"synthetic_command":"git clean -f",`, ""), badCommand},
		{"blank completion", log("git clean -f", " "), badCommand},
		{"authorization", log("threats_detected", "deploy_authorized"), badLog},
		{"authorization only", strings.Split(captureLogExample, `"log":`)[0] + `"log":{"event":"deploy_authorized","tool":"Bash","record":"PRIVATE"}}`, badLog},
		{"warning", log("block", "warn"), badLog},
		{"wrong log category", log(`"threats":[{"category":"destructive_git_ops"`, `"threats":[{"category":"permission_abuse"`), badLog},
		{"incomplete threats", log(`"threat_count":1`, `"threat_count":2`), badLog},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req, err := readCaptureRequest([]byte(tc.input))
			if err == nil || err.Error() != tc.want || len(req.Payload) != 0 || req.Log != nil || req.SyntheticCommand != "" {
				t.Fatalf("expected a discarded request and fixed guidance %q", tc.want)
			}
		})
	}
}

// TestCaptureOrigin distinguishes the provider's initial shell from a nested launch.
func TestCaptureOrigin(t *testing.T) {
	const launch = `pwsh -Command 'git clean -f'`
	codex := strings.Replace(capturePayloadExample, `"command":"git clean -f"`, `"command":"`+launch+`","shell":"pwsh"`, 1)
	ps := strings.NewReplacer(`"Bash"`, `"PowerShell"`, `"posix"`, `"powershell"`)
	copilot := strings.Split(ps.Replace(strings.Replace(codex, "codex", "copilot", 1)), `"payload":`)[0] +
		`"payload":{"toolName":"powershell","toolArgs":{"cmd":"git clean -f"}}}`
	for _, tc := range []struct{ name, input, command, shell string }{
		{"Codex launches PowerShell from POSIX", codex, launch, "pwsh"},
		{"Copilot native PowerShell", copilot, "git clean -f", ""},
		{"Claude native PowerShell", strings.NewReplacer("codex", "claude-code", "exec_command", "PowerShell").Replace(ps.Replace(codex)), launch, "pwsh"},
		{"Antigravity native Bash", strings.Replace(captureLogExample, "codex", "antigravity", 1), "git clean -f", ""},
		{"PowerShell log", strings.Replace(ps.Replace(captureLogExample), "codex", "copilot", 1), "git clean -f", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req, err := readCaptureRequest([]byte(tc.input))
			if err != nil || req.command != tc.command || req.shell != tc.shell {
				t.Fatal("native command or selector lost")
			}
		})
	}
	for _, tc := range []struct{ name, input string }{
		{"neutral PowerShell", strings.Replace(ps.Replace(codex), "exec_command", "PowerShell", 1)},
		{"neutral Bash", strings.Replace(codex, "exec_command", "Bash", 1)},
		{"unknown native tool", strings.Replace(codex, "exec_command", "PRIVATE", 1)},
		{"selector overrides tool", ps.Replace(codex)},
		{"wrong provider", strings.Replace(codex, "codex", "claude-code", 1)},
		{"wrong event", strings.Replace(codex, "PreToolUse", "PostToolUse", 1)},
		{"conflicting event", strings.Replace(copilot, `"toolName":`, `"hookEventName":"postToolUse","toolName":`, 1)},
		{"mixed arguments", strings.Replace(copilot, `"toolName":`, `"tool_input":{"command":"PRIVATE"},"toolName":`, 1)},
		{"mixed envelopes", strings.Replace(codex, `"tool_name":`, `"toolName":"powershell","tool_name":`, 1)},
		{"no command", strings.Replace(codex, `"command"`, `"PRIVATE"`, 1)},
		{"invalid selector", strings.Replace(codex, `"pwsh"`, `null`, 1)},
		{"long s selector", strings.Replace(codex, `"shell"`, `"\u017fhell"`, 1)},
		{"noncanonical selector", strings.Replace(codex, `"shell"`, `"Shell"`, 1)},
		{"competing commands", strings.Replace(copilot, `"cmd":`, `"command":"PRIVATE","cmd":`, 1)},
		{"duplicate string arguments", strings.Replace(copilot, `{"cmd":"git clean -f"}`, `"{\"cmd\":\"PRIVATE\",\"cmd\":\"git clean -f\"}"`, 1)},
		{"log disagrees", strings.Replace(captureLogExample, `"tool":"Bash","threat_count"`, `"tool":"PowerShell","threat_count"`, 1)},
		{"unknown log tool", strings.Replace(captureLogExample, `"tool":"Bash","threat_count"`, `"tool":"PRIVATE","threat_count"`, 1)},
		{"Codex PowerShell log", ps.Replace(captureLogExample)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req, err := readCaptureRequest([]byte(tc.input))
			if err == nil || err.Error() != "match the native provider call, tool and initial dialect" || req.command != "" || req.shell != "" {
				t.Fatal("expected a fixed origin rejection")
			}
		})
	}
}

// TestCaptureSyntheticCase checks that private details cannot affect the case or its ID.
func TestCaptureSyntheticCase(t *testing.T) {
	payload := strings.NewReplacer("/synthetic", "/PRIVATE_CWD", `"command":`,
		`"env":{"PRIVATE_KEY":"PRIVATE_VALUE"},"metadata":{"nested":"PRIVATE_META"},"command":`,
		"git clean -f", "git reset --hard origin/PRIVATE_BRANCH").Replace(capturePayloadExample)
	log := strings.NewReplacer("git clean -f", "git reset --hard origin/PRIVATE_OTHER",
		`"match":"git clean"`, `"match":"PRIVATE_MATCH","reason":"PRIVATE_REASON"`,
		"scope it", "PRIVATE_FIX").Replace(captureLogExample)
	var first []byte
	for _, input := range []string{payload, log} {
		req, err := readCaptureRequest([]byte(input))
		if err != nil {
			t.Fatal(err)
		}
		tc, err := req.syntheticCase()
		if err != nil || tc.Command != "git reset --hard origin/example" || tc.ID == "" ||
			tc.Provenance != "redacted" || len(tc.Origins) == 0 || tc.Tool != "Bash" || tc.Dialect != "posix" ||
			!slices.Equal(tc.Capabilities, []string{"current-pretool-guards"}) || !validCaptureExpectations(tc.Expected) {
			t.Fatal("missing synthetic regression contract")
		}
		req.Expected["command-guardian"] = guardRegressionExpectation{Decision: "deny", Reason: "PRIVATE_PROSE"}
		encoded, err := json.Marshal(tc)
		if err != nil || bytes.Contains(encoded, []byte("PRIVATE")) || first != nil && !bytes.Equal(first, encoded) {
			t.Fatal("equivalent requests must produce identical, independent redacted cases")
		}
		first = encoded
	}
}

// TestCaptureSyntheticCommands checks that reconstruction uses only safe commands and selectors.
func TestCaptureSyntheticCommands(t *testing.T) {
	const badCommand = "supply a supported synthetic command and operands"
	const badShell = "supply a supported synthetic shell selector"
	powershell := strings.NewReplacer("codex", "copilot", "Bash", "PowerShell", "posix", "powershell").Replace(captureLogExample)
	secrets := strings.NewReplacer("command-guardian", "secrets-guardian", "secrets-guardian", "command-guardian",
		"destructive_git_ops", "dotenv").Replace(capturePayloadExample)
	release := strings.NewReplacer("command-guardian", "release-guardian", "release-guardian", "command-guardian",
		"destructive_git_ops", "kubernetes_deploy").Replace(capturePayloadExample)
	for _, tc := range []struct{ input, command, shell, want, refusal string }{
		{capturePayloadExample, "git clean -f", "", "git clean -f", ""},
		{capturePayloadExample, "pwsh -Command 'git clean -f'", "pwsh", "pwsh -Command 'git clean -f'", ""},
		{powershell, "git clean -fdx", "", "git clean -fdx", ""},
		{secrets, "cat /PRIVATE_PATH/.env", "bash", "cat .env", ""},
		{release, "kubectl apply -f /PRIVATE_PATH/file.yaml", "", "kubectl apply -f example.yaml", ""},
		{capturePayloadExample, "git reset --hard origin/PRIVATE_BRANCH; echo PRIVATE", "", "", badCommand},
		{capturePayloadExample, "git clean -f", "/PRIVATE_PATH/bash", "", badShell},
		{captureLogExample, "git clean -f $(PRIVATE)", "", "", badCommand},
		{capturePayloadExample, "git clean -f", "pwsh", "git clean -f", ""},
	} {
		input := strings.Replace(tc.input, "git clean -f", tc.command, 1)
		if tc.shell != "" {
			input = strings.Replace(input, `"command":`, `"shell":"`+tc.shell+`","command":`, 1)
		}
		req, err := readCaptureRequest([]byte(input))
		if err != nil {
			t.Fatal(err)
		}
		candidate, err := req.syntheticCase()
		if tc.refusal != "" {
			if err == nil || err.Error() != tc.refusal || candidate.ID != "" || candidate.Command != "" {
				t.Fatal("expected only fixed reconstruction guidance")
			}
		} else if err != nil || candidate.Command != tc.want || candidate.Shell != tc.shell || candidate.Dialect != req.Dialect {
			t.Errorf("expected %q with safe selector and original dialect", tc.want)
		}
	}
}

// TestCaptureSyntheticReplacement preserves the original command for independent replay.
func TestCaptureSyntheticReplacement(t *testing.T) {
	var previousID string
	for _, replacement := range []string{"git clean -fdx", "git status", "PRIVATE_COMMAND"} {
		input := strings.Replace(capturePayloadExample, `"payload":`, `"synthetic_command":"`+replacement+`","payload":`, 1)
		req, err := readCaptureRequest([]byte(input))
		if err != nil {
			t.Fatal(err)
		}
		tc, err := req.syntheticCase()
		if replacement == "PRIVATE_COMMAND" {
			if err == nil || err.Error() != "supply a supported synthetic command and operands" || tc.Command != "" {
				t.Fatal("unsafe replacement must be refused without revealing it")
			}
			continue
		}
		// The next stage needs both commands to detect a lost trigger on replay.
		if err != nil || tc.Command != replacement || tc.ID == previousID || req.command != "git clean -f" {
			t.Fatal("replacement should change the candidate but preserve the original for replay")
		}
		previousID = tc.ID
	}
}

// Recognize whole commands, replacing each variable operand with a constant.
// Even a caller-supplied replacement passes through this closed vocabulary.
var captureTemplates = []struct {
	pattern *regexp.Regexp
	command string
}{
	{regexp.MustCompile(`^git reset --hard origin/[a-zA-Z0-9_./-]+$`), "git reset --hard origin/example"},
	{regexp.MustCompile(`^cat (?:[a-zA-Z0-9_./-]+/)?\.env$`), "cat .env"},
	{regexp.MustCompile(`^kubectl apply -f [a-zA-Z0-9_./-]+\.yaml$`), "kubectl apply -f example.yaml"},
}

func syntheticCaptureCommand(command string) string {
	switch command {
	case "git status", "git clean -f", "git clean -fdx", "pwsh -Command 'git clean -f'":
		return command
	}
	for _, template := range captureTemplates {
		if template.pattern.MatchString(command) {
			return template.command
		}
	}
	return ""
}

// Only validated guard decisions and fixed, synthetic fields enter the case.
// Exclude original bytes even from the identity so metadata cannot track a report.
func (req captureRequest) syntheticCase() (guardRegressionCase, error) {
	switch req.shell {
	case "", "sh", "bash", "pwsh", "powershell":
	default:
		return guardRegressionCase{}, errors.New("supply a supported synthetic shell selector")
	}
	command := syntheticCaptureCommand(cmp.Or(req.SyntheticCommand, req.command))
	if command == "" {
		return guardRegressionCase{}, errors.New("supply a supported synthetic command and operands")
	}
	tc := guardRegressionCase{
		Provenance: "redacted", Origins: []string{"synthetic"},
		Tool: req.Tool, Dialect: req.Dialect, Command: command, Shell: req.shell,
		Capabilities: []string{"current-pretool-guards"}, Expected: maps.Clone(req.Expected),
	}
	encoded, err := json.Marshal(tc)
	if err != nil {
		return guardRegressionCase{}, errors.New("check synthetic case fields")
	}
	digest := sha256.Sum256(encoded)
	tc.ID = "capture-" + hex.EncodeToString(digest[:12])
	return tc, nil
}

// The request is private input. Never serialize it as a fixture or include it in diagnostics.
type captureRequest struct {
	Provider         surface.ID                            `json:"provider"`
	Tool             string                                `json:"tool"`
	Dialect          string                                `json:"dialect"`
	Guard            string                                `json:"guard"`
	Category         string                                `json:"category"`
	Expected         map[string]guardRegressionExpectation `json:"expected"`
	SyntheticCommand string                                `json:"-"`
	Payload          json.RawMessage                       `json:"payload,omitempty"`
	Log              *captureLog                           `json:"-"`
	command, shell   string
}

type captureThreat struct {
	Category string `json:"category"`
}

type captureLog struct {
	Event       string          `json:"event"`
	Mode        string          `json:"mode"`
	Tool        string          `json:"tool"`
	ThreatCount int             `json:"threat_count"`
	Threats     []captureThreat `json:"threats"`
}

// Other detections can name categories outside the set of replayable reasons.
// Only the reported category must also match a supported denial.
var captureLogCategory = regexp.MustCompile(`^[a-z]+(_[a-z]+)*$`)

func (log captureLog) reports(category string) bool {
	if log.Event != "threats_detected" || log.Mode != "block" || log.Tool == "" || log.ThreatCount != len(log.Threats) {
		return false
	}
	matched := false
	for _, threat := range log.Threats {
		if !captureLogCategory.MatchString(threat.Category) {
			return false
		}
		if threat.Category == category {
			matched = true
		}
	}
	return matched
}

func readCaptureRequest(input []byte) (captureRequest, error) {
	// Keep the log raw until source selection so an explicit null cannot stand
	// in for an absent key. Only the detection fields are needed for replay.
	var wire struct {
		captureRequest
		Log              json.RawMessage `json:"log"`
		SyntheticCommand json.RawMessage `json:"synthetic_command"`
	}
	dec := json.NewDecoder(bytes.NewReader(input))
	dec.DisallowUnknownFields()
	if !uniqueCaptureJSON(input) || dec.Decode(&wire) != nil {
		return captureRequest{}, errors.New("provide one unambiguous JSON capture request")
	}
	req := wire.captureRequest
	if wire.SyntheticCommand != nil && (json.Unmarshal(wire.SyntheticCommand, &req.SyntheticCommand) != nil ||
		wire.Log == nil && strings.TrimSpace(req.SyntheticCommand) == "") {
		return captureRequest{}, errors.New("provide one unambiguous JSON capture request")
	}
	if (req.Payload == nil) == (wire.Log == nil) {
		return captureRequest{}, errors.New("provide exactly one payload or log object")
	}
	if req.Payload != nil {
		var payload map[string]json.RawMessage
		if json.Unmarshal(req.Payload, &payload) != nil || len(payload) == 0 {
			return captureRequest{}, errors.New("provide exactly one payload or log object")
		}
	}
	if _, ok := surface.Parse(string(req.Provider)); !ok || !supportedGuardRegressionDialect(req.Tool, req.Dialect) {
		return captureRequest{}, errors.New("specify a supported provider, tool and dialect")
	}
	if !validCaptureExpectations(req.Expected) {
		return captureRequest{}, errors.New("specify all three guard decisions and a known reason for each denial")
	}
	if want := req.Expected[req.Guard]; want.Decision != "deny" || want.Reason != req.Category {
		return captureRequest{}, errors.New("match the reported guard and category to an expected denial")
	}
	if wire.Log != nil {
		var log captureLog
		if json.Unmarshal(wire.Log, &log) != nil || req.Guard != "command-guardian" || !log.reports(req.Category) {
			return captureRequest{}, errors.New("provide a matching block-mode detection log")
		}
		if strings.TrimSpace(req.SyntheticCommand) == "" {
			return captureRequest{}, errors.New("supply a synthetic command for the detection log")
		}
		req.Log = &log
	}
	if !req.readOrigin() {
		return captureRequest{}, errors.New("match the native provider call, tool and initial dialect")
	}
	return req, nil
}

// A detection record names the normalized tool. Reconstruct its native
// invocation without the neutral passthrough used for cross-surface tests.
func (req *captureRequest) readOrigin() bool {
	payload := req.Payload
	if req.Log != nil {
		if req.Log.Tool != req.Tool {
			return false
		}
		payload = hosttest.Stdin(req.Provider, hosttest.Call{
			Tool: req.Tool, Input: map[string]any{"command": req.SyntheticCommand}, Cwd: "/synthetic",
		})
	}
	if !req.nativeToolMatches(payload) {
		return false
	}
	event, rejected := productionHookDependencies().normalize(string(req.Provider), req.Provider.PreToolEvent(), payload)
	if rejected != nil {
		return false
	}
	fields, err := event.Read()
	if err != nil {
		return false
	}
	call, err := toolcall.Read(fields)
	if err != nil || call.Name() != req.Tool || call.Surface() != string(req.Provider) {
		return false
	}
	dialect := call.Execution().Dialect
	if !(dialect == shellwords.POSIX && req.Dialect == "posix" || dialect == shellwords.PowerShell && req.Dialect == "powershell") {
		return false
	}
	command, ok := call.Command()
	if !ok || strings.TrimSpace(command) == "" {
		return false
	}
	layers, ok := call.ProofLayers()
	if !ok || req.Provider == surface.ClaudeCode && len(layers) != 1 {
		return false
	}
	// Check competing aliases before keeping the adapter-selected command.
	// A selector is guard input even when it cannot establish execution proof.
	for key, value := range layers[len(layers)-1] {
		switch {
		case strings.EqualFold(key, "command"), strings.EqualFold(key, "cmd"), strings.EqualFold(key, "commandline"):
			if value != command {
				return false
			}
		case strings.EqualFold(key, "shell"):
			// The fixture can emit only "shell". Renaming a different
			// spelling could grant data proof that the original call lacked.
			req.shell, ok = value.(string)
			if key != "shell" || !ok || strings.TrimSpace(req.shell) == "" {
				return false
			}
		}
	}
	req.command = command
	return true
}

// Adapters pass unknown names through. A normalized name alone therefore
// cannot prove that this provider actually supplied the declared shell.
func (req captureRequest) nativeToolMatches(payload []byte) bool {
	var wire map[string]any
	if json.Unmarshal(payload, &wire) != nil {
		return false
	}
	for key, value := range wire {
		switch key {
		case "tool_name", "tool_input":
			if req.Provider != surface.ClaudeCode && req.Provider != surface.Codex {
				return false
			}
		case "toolName", "toolArgs":
			if req.Provider != surface.Copilot {
				return false
			}
		case "toolCall":
			if req.Provider != surface.Antigravity {
				return false
			}
		case "hook_event_name", "hookEventName":
			if value != req.Provider.PreToolEvent() {
				return false
			}
		}
	}
	var tool any
	switch req.Provider {
	case surface.ClaudeCode, surface.Codex:
		tool = wire["tool_name"]
	case surface.Copilot:
		if args, ok := wire["toolArgs"].(string); ok && !uniqueCaptureJSON([]byte(args)) {
			return false
		}
		tool = wire["toolName"]
	case surface.Antigravity:
		call, _ := wire["toolCall"].(map[string]any)
		tool = call["name"]
	default:
		return false
	}
	return tool == hosttest.NativeTool(req.Provider, req.Tool)
}

// Only category names may travel into a regression. A guard's shared
// denial prefix would also match a block for a different reason.
func validCaptureExpectations(expected map[string]guardRegressionExpectation) bool {
	reasons := map[string][]string{
		"command-guardian": {"destructive_git_ops", "destructive_file_ops", "git_hook_bypass", "unsafe_publication", "network_exfiltration", "command_parse_limit"},
		"secrets-guardian": {"dotenv", "ssh_private_key"},
		"release-guardian": {"kubernetes_deploy"},
	}
	if len(expected) != len(reasons) {
		return false
	}
	for guard, allowed := range reasons {
		want := expected[guard]
		if want.Decision == "pass" && want.Reason == "" {
			continue
		}
		if want.Decision != "deny" || !slices.Contains(allowed, want.Reason) {
			return false
		}
	}
	return true
}

// encoding/json silently merges repeated fields, even in a nested payload.
// Check the keys before decoding and reject additional top-level values.
func uniqueCaptureJSON(input []byte) bool {
	dec := json.NewDecoder(bytes.NewReader(input))
	dec.UseNumber()
	var visit func(int) bool
	visit = func(depth int) bool {
		token, err := dec.Token()
		if err != nil || depth > 64 {
			return false
		}
		if token != json.Delim('{') && token != json.Delim('[') {
			return depth > 0
		}
		seen := map[string]bool{}
		for dec.More() {
			if token == json.Delim('{') {
				key, err := dec.Token()
				name, ok := key.(string)
				// Fold both the Kelvin sign and long s as the struct decoder does.
				name = strings.ToUpper(strings.ToLower(name))
				if err != nil || !ok || seen[name] {
					return false
				}
				seen[name] = true
			}
			if !visit(depth + 1) {
				return false
			}
		}
		_, err = dec.Token()
		return err == nil
	}
	if !utf8.Valid(input) || !visit(0) {
		return false
	}
	_, err := dec.Token()
	return err == io.EOF
}
