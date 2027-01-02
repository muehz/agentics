// Package registration reads provider hook registrations and models how hosts
// select commands. HostCommand formats shell input or names a program, so
// callers that execute it must first verify the complete registration against
// a trusted contract.
package registration

import (
	"encoding/json/v2"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/surface"
)

// runHookMarker ends the dispatcher's path in a shell command string. The
// surface, hook, and arguments follow it; a Windows prefix such as Copilot's
// `& ` or Codex's `cmd /c ` falls in front of it.
const runHookMarker = `run-hook.cmd"`

// guardMarkers end the guard's own path in a shell command string, in the
// POSIX and the Windows spelling.
var guardMarkers = []string{`bin/agx"`, `bin\agx.exe"`}

// claudeStartText runs the dispatcher from Bash, POSIX sh, and PowerShell:
// each shell reads the other's launch as a string or a comment.
const claudeStartText = "echo --% >/dev/null;: ' | out-null\n" +
	"<#'\n" +
	`"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd" claude-code startup` + "\n" +
	"exit\n" +
	"#>\n" +
	`& "$env:CLAUDE_PLUGIN_ROOT\hooks\run-hook.cmd" claude-code startup`

// launchTexts are the only shell texts that may go on to another command after
// the first launch, or start the guard without the dispatcher, by surface and
// hook. They are compared whole, because Hook and Args describe only the first
// launch in a text.
var launchTexts = map[surface.ID]map[string]string{
	surface.ClaudeCode: {"startup": claudeStartText},
	surface.Codex: {"pre-tool": `& "$env:PLUGIN_ROOT\bin\agx.exe" codex pre-tool; ` +
		`if (-not $?) { & "$env:PLUGIN_ROOT\hooks\run-hook.cmd" codex pre-tool; if (-not $?) { exit 2 } }; exit 0`},
	// POSIX shells stop at `command printf`. Windows has no command program,
	// so cmd goes on to echo.
	surface.Antigravity: {"pre-tool": `"./bin/agx" antigravity pre-tool || "./hooks/run-hook.cmd" antigravity pre-tool` +
		` || command printf '{"decision":"deny","reason":"agx: guard unavailable - failing closed"}'` +
		` || echo {"decision":"deny","reason":"agx: guard unavailable - failing closed"}`},
}

// directPrograms are the programs a host starts without a shell when the
// command object also has args, with the field that names each.
var directPrograms = map[surface.ID]struct{ field, program string }{
	surface.ClaudeCode: {"command", "${CLAUDE_PLUGIN_ROOT}/bin/agx"},
	surface.Copilot:    {"exec", "${COPILOT_PLUGIN_ROOT}/bin/agx"},
}

// commandFields are the keys a config command can come from, in the order a
// registration list reports them.
var commandFields = []string{"command", "commandWindows", "bash", "powershell", "exec"}

// configShape is how one shipped config file nests its commands.
type configShape struct {
	name     string
	provider surface.ID
	rootKey  string
	// inParent is true when the config sits in hooksDir's parent directory
	// (repository-root hooks.json for Antigravity).
	inParent bool
	// grouped is true when each event entry is a group holding a nested
	// hooks array of commands (Claude Code, Codex, and Antigravity); Copilot's
	// entries and Antigravity's SessionStart entries are the commands themselves.
	grouped    bool
	timeoutKey string
	otherKey   string
}

// configShapes fixes the order of files in the inventory.
var configShapes = []configShape{
	{"hooks.claude.json", surface.ClaudeCode, "hooks", false, true, "timeout", "timeoutSec"},
	{"hooks.copilot.json", surface.Copilot, "hooks", false, false, "timeoutSec", "timeout"},
	{"hooks.codex.json", surface.Codex, "hooks", false, true, "timeout", "timeoutSec"},
	{"hooks.json", surface.Antigravity, "agentics", true, true, "timeout", "timeoutSec"},
}

// ProviderForConfig returns the provider that owns a shipped config path,
// or the zero ID for an unknown file.
func ProviderForConfig(path string) surface.ID {
	name := filepath.Base(path)
	for _, shape := range configShapes {
		if name == shape.name {
			return shape.provider
		}
	}
	return ""
}

// Registration is one shipped hook command: one command field of one config
// entry. Event is the key as declared (Copilot spells it preToolUse), Surface
// and Hook are the first two words the launched program receives, and Args the
// words after those, empty when there are none. ProgramArgs is every argument
// of a direct program, which the host starts without a shell, and nil for a
// shell command. OnFailure is the command object's onFailure string, empty
// when the key is absent. Matcher is the entry's matcher string and HasMatcher
// whether the key is present, because Copilot reads an omitted matcher
// differently from an empty one.
type Registration struct {
	Surface     surface.ID
	Event       string
	Matcher     string
	HasMatcher  bool
	Field       string
	Command     string
	Hook        string
	Args        []string
	ProgramArgs []string
	OnFailure   string
	Timeout     time.Duration
}

// Read reads hooks.claude.json, hooks.copilot.json, and
// hooks.codex.json in hooksDir, plus hooks.json in hooksDir's parent
// directory, and returns every command field in them: files in that order,
// then events sorted, then entries as declared, then fields in the order
// command, commandWindows, bash, powershell, exec. It fails, with an error that
// starts with the file path, on a shape it does not recognise, on a command
// object or file that yields no command, on a duplicate key, on a command
// targeting another provider, on args without a known direct program or that
// are not all strings, on a direct program beside another command field, on a
// shell command without a quoted dispatcher or guard path, and on one that
// starts the guard, or goes on past the first launch's line, `;`, or `||`, in
// any text but the known ones. It does not judge text before the first launch:
// Command holds the whole string, and a caller that needs the exact command
// must compare all of it.
func Read(hooksDir string) ([]Registration, error) {
	var all []Registration
	for _, shape := range configShapes {
		base := hooksDir
		if shape.inParent {
			base = filepath.Dir(hooksDir)
		}
		path := filepath.Join(base, shape.name)
		found, err := readConfig(path, shape)
		if err != nil {
			return nil, fmt.Errorf("%s: %s: %w", path, shape.provider, err)
		}
		if len(found) == 0 {
			return nil, fmt.Errorf("%s: %s: no registrations", path, shape.provider)
		}
		all = append(all, found...)
	}
	return all, nil
}

func readConfig(path string, shape configShape) ([]Registration, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var document any
	// A duplicate command key would collapse two registrations into one with encoding/json v1.
	if err := json.Unmarshal(raw, &document); err != nil {
		return nil, err
	}
	root, ok := document.(map[string]any)
	if !ok {
		return nil, errors.New("the document is not an object")
	}
	for key := range root {
		if key != shape.rootKey && !(shape.provider == surface.Copilot && key == "version") {
			return nil, fmt.Errorf("unexpected top-level key %q", key)
		}
	}
	events, ok := root[shape.rootKey].(map[string]any)
	if !ok {
		return nil, fmt.Errorf("`%s` is missing or not an object", shape.rootKey)
	}
	if len(events) == 0 {
		return nil, fmt.Errorf("`%s` is empty", shape.rootKey)
	}
	names := make([]string, 0, len(events))
	for name := range events {
		names = append(names, name)
	}
	sort.Strings(names)
	var found []Registration
	for _, event := range names {
		entries, ok := events[event].([]any)
		if !ok {
			return nil, fmt.Errorf("event %s is not an array", event)
		}
		for i, value := range entries {
			entry, ok := value.(map[string]any)
			if !ok {
				return nil, fmt.Errorf("%s entry %d is not an object", event, i)
			}
			matcher, hasMatcher, err := readMatcher(entry)
			if err != nil {
				return nil, fmt.Errorf("%s entry %d: %w", event, i, err)
			}
			commands := []any{entry}
			if shape.grouped && !(shape.rootKey == "agentics" && event == "SessionStart") {
				if commands, ok = entry["hooks"].([]any); !ok {
					return nil, fmt.Errorf("%s entry %d has no hooks array", event, i)
				}
			}
			for j, value := range commands {
				command, ok := value.(map[string]any)
				if !ok {
					return nil, fmt.Errorf("%s entry %d command %d is not an object", event, i, j)
				}
				read, err := readCommand(command, shape)
				if err != nil {
					return nil, fmt.Errorf("%s entry %d command %d: %w", event, i, j, err)
				}
				for _, r := range read {
					r.Event, r.Matcher, r.HasMatcher = event, matcher, hasMatcher
					found = append(found, r)
				}
			}
		}
	}
	return found, nil
}

// readMatcher reads a present matcher only as a string, so a null or other
// value is never mistaken for an omitted matcher.
func readMatcher(entry map[string]any) (string, bool, error) {
	value, present := entry["matcher"]
	if !present {
		return "", false, nil
	}
	matcher, ok := value.(string)
	if !ok {
		return "", false, fmt.Errorf("matcher %v is not a string", value)
	}
	return matcher, true, nil
}

func readCommand(command map[string]any, shape configShape) ([]Registration, error) {
	if _, present := command[shape.otherKey]; present {
		return nil, fmt.Errorf("timeout is under %q, not %q", shape.otherKey, shape.timeoutKey)
	}
	seconds, ok := command[shape.timeoutKey].(float64)
	if !ok || seconds <= 0 {
		return nil, fmt.Errorf("%q is missing or not a positive number", shape.timeoutKey)
	}
	onFailure, ok := command["onFailure"].(string)
	if _, present := command["onFailure"]; present && !ok {
		return nil, errors.New("onFailure is not a string")
	}
	direct := directPrograms[shape.provider]
	args, hasArgs := command["args"]
	isDirect := hasArgs && direct.field != "" && command[direct.field] == direct.program
	if hasArgs && !isDirect {
		return nil, errors.New("args without a direct program")
	}
	var found []Registration
	for _, field := range commandFields {
		value, present := command[field]
		if !present {
			continue
		}
		literal, ok := value.(string)
		if !ok {
			return nil, fmt.Errorf("field %s is not a string", field)
		}
		var words, programArgs []string
		var err error
		switch {
		case isDirect && field != direct.field:
			return nil, fmt.Errorf("direct program beside field %s", field)
		case isDirect:
			words, err = stringList(args)
			programArgs = words
		case field == "exec":
			return nil, errors.New("exec is not the direct program with args")
		default:
			words, err = shellWords(literal, shape.provider)
		}
		if err != nil {
			return nil, fmt.Errorf("field %s value %q %w", field, literal, err)
		}
		if len(words) < 2 || words[1] == "" {
			return nil, fmt.Errorf("field %s value %q names no surface and hook", field, literal)
		}
		id, ok := surface.Parse(words[0])
		if !ok {
			return nil, fmt.Errorf("field %s value %q names the unknown surface %q", field, literal, words[0])
		}
		if id != shape.provider {
			return nil, fmt.Errorf("field %s targets provider %s, want %s", field, id, shape.provider)
		}
		found = append(found, Registration{
			Surface:     id,
			Field:       field,
			Command:     literal,
			Hook:        words[1],
			Args:        words[2:],
			ProgramArgs: programArgs,
			OnFailure:   onFailure,
			Timeout:     time.Duration(seconds * float64(time.Second)),
		})
	}
	if len(found) == 0 {
		return nil, fmt.Errorf("has none of the fields %s", strings.Join(commandFields, ", "))
	}
	return found, nil
}

// stringList reads args as the strings a host passes to a direct program.
func stringList(args any) ([]string, error) {
	values, ok := args.([]any)
	if !ok {
		return nil, errors.New("args is not an array")
	}
	words := make([]string, len(values))
	for i, value := range values {
		if words[i], ok = value.(string); !ok {
			return nil, fmt.Errorf("args entry %d is not a string", i)
		}
	}
	return words, nil
}

// shellWords returns the words after the first launch in a shell text, up to
// the end of its command.
func shellWords(literal string, id surface.ID) ([]string, error) {
	start, end, guard := strings.Index(literal, runHookMarker), 0, false
	if start >= 0 {
		end = start + len(runHookMarker)
	}
	for _, marker := range guardMarkers {
		if at := strings.Index(literal, marker); at >= 0 && (start < 0 || at < start) {
			start, end, guard = at, at+len(marker), true
		}
	}
	if start < 0 {
		return nil, fmt.Errorf("lacks the quoted %q marker or a guard path", runHookMarker)
	}
	launch, more := literal[end:], false
	for _, separator := range []string{"\n", ";", "||"} {
		if before, _, found := strings.Cut(launch, separator); found {
			launch, more = before, true
		}
	}
	words := strings.Fields(launch)
	if (guard || more) && len(words) >= 2 && literal != launchTexts[id][words[1]] {
		return nil, errors.New("is not a known launch text")
	}
	return words, nil
}

// Selected returns the pre-tool registrations the surface's host runs on goos
// for nativeTool, using the tool name as that host sends it without translation.
// Claude Code runs its command field on every OS, Codex
// commandWindows on Windows and command elsewhere, and Copilot powershell on
// Windows and bash elsewhere, plus exec on every OS. Each matcher is applied
// with its vendor's rules.
func Selected(all []Registration, id surface.ID, nativeTool, goos string) ([]Registration, error) {
	windows := goos == "windows"
	var field string
	switch id {
	case surface.Antigravity, surface.ClaudeCode:
		field = "command"
	case surface.Codex:
		field = map[bool]string{true: "commandWindows", false: "command"}[windows]
	case surface.Copilot:
		field = map[bool]string{true: "powershell", false: "bash"}[windows]
	default:
		return nil, fmt.Errorf("unknown surface %q", string(id))
	}
	var selected []Registration
	for _, r := range all {
		runs := r.Field == field || id == surface.Copilot && r.Field == "exec"
		if r.Surface != id || !runs || r.Event == "" || strings.ToUpper(r.Event[:1])+r.Event[1:] != "PreToolUse" {
			continue
		}
		ok, err := r.matches(nativeTool)
		if err != nil {
			return nil, err
		}
		if ok {
			selected = append(selected, r)
		}
	}
	return selected, nil
}

// matches applies the matcher with the rules of r's surface. Claude Code reads
// a pattern of names, spaces, commas, and bars as a list of exact names and
// anything else as an unanchored expression; Copilot anchors its expression;
// Codex also tries an apply_patch call as Edit and Write.
func (r Registration) matches(tool string) (bool, error) {
	pattern := r.Matcher
	if r.Surface == surface.Copilot {
		if !r.HasMatcher {
			return true, nil
		}
		// An explicit empty Copilot matcher is read as matching nothing. This
		// is an assumed reading, pending the vendor documentation, which does
		// not yet say whether it means every tool or none.
		if pattern == "" {
			return false, nil
		}
	} else if pattern == "" || pattern == "*" {
		return true, nil
	}
	if r.Surface == surface.ClaudeCode && simpleMatcher(pattern) {
		for _, name := range strings.FieldsFunc(pattern, func(c rune) bool { return c == '|' || c == ',' }) {
			if strings.TrimSpace(name) == tool {
				return true, nil
			}
		}
		return false, nil
	}
	expression := pattern
	if r.Surface == surface.Copilot {
		expression = "^(?:" + expression + ")$"
	}
	// Captures are unused, so ordinary groups serve the declared subset.
	compiled, err := regexp.Compile(strings.ReplaceAll(expression, "(?:", "("))
	if err != nil {
		return false, fmt.Errorf("%s matcher %q: %w", string(r.Surface), pattern, err)
	}
	candidates := []string{tool}
	if r.Surface == surface.Codex && tool == "apply_patch" {
		candidates = append(candidates, "Edit", "Write")
	}
	for _, candidate := range candidates {
		if compiled.MatchString(candidate) {
			return true, nil
		}
	}
	return false, nil
}

func simpleMatcher(pattern string) bool {
	for _, c := range pattern {
		if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || strings.ContainsRune("_- ,|", c)) {
			return false
		}
	}
	return true
}

// gitBash is a variable so that tests can stand in for the machine's Git.
var gitBash = findGitBash

// findGitBash returns the path of Git for Windows' bash.exe, or "" when there
// is none. It never looks bash itself up on PATH, where the system folder's
// bash.exe, which starts WSL, can come first.
func findGitBash() string {
	var roots []string
	if git, err := exec.LookPath("git"); err == nil {
		bin := filepath.Dir(git)
		roots = append(roots, filepath.Dir(bin), filepath.Dir(filepath.Dir(bin)))
	}
	if dir := os.Getenv("ProgramFiles"); dir != "" {
		roots = append(roots, filepath.Join(dir, "Git"))
	}
	if dir := os.Getenv("LOCALAPPDATA"); dir != "" {
		roots = append(roots, filepath.Join(dir, "Programs", "Git"))
	}
	for _, root := range roots {
		bash := filepath.Join(root, "bin", "bash.exe")
		if info, err := os.Stat(bash); err == nil && info.Mode().IsRegular() {
			return bash
		}
	}
	return ""
}

// HostCommand returns the program and arguments that start r's command as the
// host does on goos. A direct program starts without a shell: name is
// bin/agx under root, the plugin root, with .exe on Windows, and args is
// ProgramArgs. root is used for nothing else.
//
// For a shell command name is a bare program name, not resolved on PATH,
// except for Git Bash. On Windows a command field has its
// ${CLAUDE_PLUGIN_ROOT}, ${PLUGIN_ROOT}, and ${COPILOT_PLUGIN_ROOT} rewritten
// to cmd's %NAME% form, and every field runs under cmd.exe /d /s /c but for
// three cases: powershell, a commandWindows that starts with PowerShell's call
// operator, and Claude Code's known session-start text, which runs unchanged
// under the full path of Git Bash, or under PowerShell when Git Bash is
// absent. Elsewhere bash runs under bash -c and the rest under sh -c. A
// powershell field runs under powershell.exe on every OS, and every PowerShell
// launch exits with the hook's exit code. It fails on an unknown field, an
// empty command, a direct program without root, and an exec field without
// ProgramArgs.
func (r Registration) HostCommand(goos, root string) (name string, args []string, err error) {
	if !slices.Contains(commandFields, r.Field) {
		return "", nil, fmt.Errorf("registration field %q is not a command field", r.Field)
	}
	if r.Command == "" {
		return "", nil, fmt.Errorf("registration field %s has an empty command", r.Field)
	}
	windows := goos == "windows"
	if r.ProgramArgs != nil {
		if root == "" {
			return "", nil, fmt.Errorf("registration field %s is a direct program and needs the plugin root", r.Field)
		}
		name = root + "/bin/agx"
		if windows {
			name += ".exe"
		}
		return name, slices.Clone(r.ProgramArgs), nil
	}
	powershell := []string{"-NoLogo", "-NoProfile", "-NonInteractive", "-Command", r.Command + "; exit $LASTEXITCODE"}
	switch {
	case r.Field == "exec":
		return "", nil, errors.New("registration field exec has no program arguments")
	case r.Field == "powershell", windows && r.Field == "commandWindows" && strings.HasPrefix(r.Command, "&"):
		return "powershell.exe", powershell, nil
	case windows && r.Field == "command" && r.Command == claudeStartText:
		if bash := gitBash(); bash != "" {
			return bash, []string{"-c", r.Command}, nil
		}
		return "powershell.exe", powershell, nil
	case windows:
		literal := r.Command
		if r.Field == "command" {
			for _, key := range []string{"CLAUDE_PLUGIN_ROOT", "PLUGIN_ROOT", "COPILOT_PLUGIN_ROOT"} {
				literal = strings.ReplaceAll(literal, "${"+key+"}", "%"+key+"%")
			}
		}
		return "cmd.exe", []string{"/d", "/s", "/c", literal}, nil
	case r.Field == "bash":
		return "bash", []string{"-c", r.Command}, nil
	}
	return "sh", []string{"-c", r.Command}, nil
}
