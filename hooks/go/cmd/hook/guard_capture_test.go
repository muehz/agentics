package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/muehz/agentics/hooks/go/internal/hosttest"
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
	for _, tc := range []struct{ name, input, want string }{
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
		{"unknown decision", payload("pass", "PRIVATE"), badExpected},
		{"reason on pass", payload(`"decision":"pass"`, `"decision":"pass","reason":"PRIVATE"`), badExpected},
		{"missing reason", payload(`,"reason":"destructive_git_ops"`, ""), badExpected},
		{"weak reason", strings.ReplaceAll(capturePayloadExample, "destructive_git_ops", "git"), badExpected},
		{"opaque reason", strings.ReplaceAll(capturePayloadExample, "destructive_git_ops", "PRIVATE"), badExpected},
		{"wrong guard reason", payload(`"decision":"pass"`, `"decision":"deny","reason":"destructive_git_ops"`), badExpected},
		{"fragment alone", log(`"synthetic_command":"git clean -f",`, ""), badCommand},
		{"blank completion", log("git clean -f", " "), badCommand},
		{"authorization", log("threats_detected", "deploy_authorized"), badLog},
		{"authorization only", strings.Split(captureLogExample, `"log":`)[0] + `"log":{"event":"deploy_authorized","tool":"Bash","record":"PRIVATE"}}`, badLog},
		{"warning", log("block", "warn"), badLog},
		{"wrong log category", log(`"threats":[{"category":"destructive_git_ops"`, `"threats":[{"category":"PRIVATE"`), badLog},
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

func (log captureLog) reports(category string) bool {
	if log.Event != "threats_detected" || log.Mode != "block" || log.Tool == "" || log.ThreatCount != len(log.Threats) {
		return false
	}
	return slices.ContainsFunc(log.Threats, func(t captureThreat) bool {
		return t.Category == category
	})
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
		switch strings.ToLower(key) {
		case "command", "cmd", "commandline":
			if value != command {
				return false
			}
		case "shell":
			req.shell, ok = value.(string)
			if !ok || strings.TrimSpace(req.shell) == "" {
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
	native := hosttest.NativeTool(req.Provider, req.Tool)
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
	switch req.Provider {
	case surface.Copilot:
		if args, ok := wire["toolArgs"].(string); ok && !uniqueCaptureJSON([]byte(args)) {
			return false
		}
		return wire["toolName"] == native
	case surface.Antigravity:
		call, _ := wire["toolCall"].(map[string]any)
		return call["name"] == native
	default:
		return wire["tool_name"] == native
	}
}

// Only fixed, guard-specific denial fragments may travel into a regression.
func validCaptureExpectations(expected map[string]guardRegressionExpectation) bool {
	reasons := map[string][]string{
		"command-guardian": {"destructive_git_ops", "destructive_file_ops", "git_hook_bypass", "unsafe_publication", "network_exfiltration", "command_parse_limit"},
		"secrets-guardian": {"dotenv", "ssh_private_key", "credential file read"},
		"release-guardian": {"production-shaped deploy command"},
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
