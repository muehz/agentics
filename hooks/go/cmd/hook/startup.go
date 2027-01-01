package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/muehz/agentics/hooks/go/internal/flow"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

const startupStdinLimit = 1 << 20

// The dispatcher supplies the installed root. The executable running this
// code may reside in the versioned user cache, outside the installation.
func writeStartupHint(provider, root string, stdin io.Reader, stdout io.Writer) {
	id, known := surface.Parse(provider)
	if !known {
		return
	}
	data, ok := readStartupStdin(stdin)
	if id == surface.Copilot && (!ok || !isFreshCopilotPayload(data)) {
		return
	}
	path := installedLauncher(root)
	if path == "" {
		return
	}
	bash := "'" + strings.ReplaceAll(filepath.ToSlash(path), "'", "'\\''") + "' help"
	// PowerShell recognizes curly single quotes as string delimiters too.
	quote := strings.NewReplacer("'", "''", "‘", "'‘", "’", "'’", "‚", "'‚", "‛", "'‛")
	hint := "For agx commands, run PowerShell: & '" + quote.Replace(path) + "' help or Bash: " + bash + "."
	if wd := startupWorkingDir(data, ok); wd != "" {
		if summary := flow.StartupSummary(wd, os.Getenv); summary != "" {
			hint += "\n" + summary
		}
	}
	var response any
	switch id {
	case surface.ClaudeCode, surface.Codex:
		response = map[string]any{"hookSpecificOutput": map[string]string{"hookEventName": "SessionStart", "additionalContext": hint}}
	case surface.Copilot:
		response = map[string]string{"additionalContext": hint}
	case surface.Antigravity:
		response = map[string]any{"injectSteps": []any{map[string]any{"systemMessage": map[string]string{"systemMessage": hint}}}}
	}
	_ = json.NewEncoder(stdout).Encode(response)
}

func installedLauncher(root string) string {
	if !startupRootAllowed(root) {
		return ""
	}
	root = filepath.Clean(root)
	bin := filepath.Join(root, "bin")
	hooks := filepath.Join(root, "hooks")
	name := "agx"
	dirs := []string{root, bin, hooks}
	scripts := []string{filepath.Join(hooks, "run-hook.cmd")}
	if runtime.GOOS == "windows" {
		// The native launcher provisions through both scripts and rejects
		// redirected directories anywhere between its install and the drive.
		name = "agx.exe"
		for dir := root; filepath.Dir(dir) != dir; {
			dir = filepath.Dir(dir)
			dirs = append(dirs, dir)
		}
		scripts = append(scripts, filepath.Join(hooks, "fetch-hook.ps1"))
	}
	for _, dir := range dirs {
		info, err := os.Lstat(dir)
		if err != nil || info.Mode().Type() != os.ModeDir {
			return ""
		}
	}
	path := filepath.Join(bin, name)
	for _, file := range append(scripts, path) {
		info, err := os.Lstat(file)
		if err != nil || !info.Mode().IsRegular() {
			return ""
		}
	}
	if _, err := exec.LookPath(path); err != nil {
		return ""
	}
	return path
}

func startupRootAllowed(root string) bool {
	return filepath.IsAbs(root) && utf8.ValidString(root) && strings.IndexFunc(root, unicode.IsControl) < 0 &&
		(runtime.GOOS != "windows" || len(filepath.VolumeName(root)) == 2)
}

func readStartupStdin(stdin io.Reader) ([]byte, bool) {
	if stdin == nil {
		return nil, true
	}
	data, err := io.ReadAll(io.LimitReader(stdin, startupStdinLimit+1))
	if err != nil || len(data) > startupStdinLimit {
		return nil, false
	}
	return data, true
}

func isFreshCopilotPayload(data []byte) bool {
	var event struct{ Source string }
	return json.Unmarshal(data, &event) == nil && (event.Source == "startup" || event.Source == "new")
}

// Copilot exposes the start source on stdin and has no sessionStart matcher.
func freshCopilotSession(stdin io.Reader) bool {
	data, ok := readStartupStdin(stdin)
	return ok && isFreshCopilotPayload(data)
}

type startupPathKind int

const (
	startupPathFallback startupPathKind = iota
	startupPathUse
	startupPathUnsafe
)

// startupWorkingDir resolves the working directory for the optional flow
// orientation hint: cwd -> workspacePaths[0] -> os.Getwd(). Fallback to the
// next candidate happens only for missing, empty, or plain relative values.
// Unreadable, oversized, malformed, wrong-typed, unsafe, or unresolvable
// inputs omit the hint instead of leaking a bound process working directory.
func startupWorkingDir(data []byte, ok bool) string {
	if !ok {
		return ""
	}
	if len(data) == 0 {
		return processStartupWorkingDir()
	}
	if !utf8.Valid(data) {
		return ""
	}
	var obj map[string]json.RawMessage
	if json.Unmarshal(data, &obj) != nil || obj == nil {
		return ""
	}
	cwd, valid := parseStartupOptionalString(obj, "cwd")
	if !valid {
		return ""
	}
	workspacePaths, valid := parseStartupOptionalStringSlice(obj, "workspacePaths")
	if !valid {
		return ""
	}
	switch classifyStartupPath(cwd) {
	case startupPathUse:
		return resolveStartupDir(cwd)
	case startupPathUnsafe:
		return ""
	}
	if len(workspacePaths) > 0 {
		switch classifyStartupPath(workspacePaths[0]) {
		case startupPathUse:
			return resolveStartupDir(workspacePaths[0])
		case startupPathUnsafe:
			return ""
		}
	}
	return processStartupWorkingDir()
}

func processStartupWorkingDir() string {
	wd, err := os.Getwd()
	if err != nil || classifyStartupPath(wd) != startupPathUse {
		return ""
	}
	return resolveStartupDir(wd)
}

// resolveStartupDir resolves an absolute candidate before any lexical cleaning
// can collapse missing or redirected parent components. Windows additionally
// requires the resolved path to match the cleaned input so junctions and
// symlinks cannot bypass reparse checks.
func resolveStartupDir(p string) string {
	resolved, err := filepath.EvalSymlinks(p)
	if err != nil {
		return ""
	}
	if runtime.GOOS == "windows" && !strings.EqualFold(resolved, filepath.Clean(p)) {
		return ""
	}
	info, err := os.Lstat(resolved)
	if err != nil || info.Mode().Type() != os.ModeDir {
		return ""
	}
	return resolved
}

func parseStartupOptionalString(obj map[string]json.RawMessage, key string) (string, bool) {
	raw, present := obj[key]
	if !present {
		return "", true
	}
	trimmed := bytes.TrimSpace(raw)
	if bytes.Equal(trimmed, []byte("null")) {
		return "", true
	}
	if len(trimmed) == 0 || trimmed[0] != '"' {
		return "", false
	}
	var value string
	if json.Unmarshal(trimmed, &value) != nil {
		return "", false
	}
	return value, true
}

func parseStartupOptionalStringSlice(obj map[string]json.RawMessage, key string) ([]string, bool) {
	raw, present := obj[key]
	if !present {
		return nil, true
	}
	trimmed := bytes.TrimSpace(raw)
	if bytes.Equal(trimmed, []byte("null")) {
		return nil, true
	}
	var items []json.RawMessage
	if json.Unmarshal(trimmed, &items) != nil || items == nil {
		return nil, false
	}
	values := make([]string, len(items))
	for i, item := range items {
		elem := bytes.TrimSpace(item)
		if len(elem) == 0 || elem[0] != '"' {
			return nil, false
		}
		if json.Unmarshal(elem, &values[i]) != nil {
			return nil, false
		}
	}
	return values, true
}

func classifyStartupPath(p string) startupPathKind {
	if p == "" {
		return startupPathFallback
	}
	if !utf8.ValidString(p) || strings.ContainsRune(p, utf8.RuneError) || strings.IndexFunc(p, unicode.IsControl) >= 0 {
		return startupPathUnsafe
	}
	// Reject UNC and Windows extended/device prefixes on every platform so
	// unsafe supplied paths never fall back to another workspace.
	if len(p) >= 2 && (p[0] == '/' || p[0] == '\\') && (p[1] == '/' || p[1] == '\\') {
		return startupPathUnsafe
	}
	if runtime.GOOS == "windows" {
		vol := filepath.VolumeName(p)
		if len(vol) > 2 {
			return startupPathUnsafe
		}
		if filepath.IsAbs(p) {
			if len(vol) == 2 && windowsPathSegmentsSafe(p[len(vol):]) {
				return startupPathUse
			}
			return startupPathUnsafe
		}
		// Drive-relative (C:dir) and root-relative (\dir, /dir) paths are
		// ambiguous on Windows; omit the hint instead of falling back.
		if vol != "" || p[0] == '/' || p[0] == '\\' || !windowsPathSegmentsSafe(p) {
			return startupPathUnsafe
		}
		return startupPathFallback
	}
	if filepath.IsAbs(p) {
		return startupPathUse
	}
	return startupPathFallback
}

func windowsPathSegmentsSafe(p string) bool {
	for _, seg := range strings.FieldsFunc(p, func(r rune) bool { return r == '/' || r == '\\' }) {
		if seg != "." && seg != ".." && !filepath.IsLocal(seg) {
			return false
		}
	}
	return true
}
