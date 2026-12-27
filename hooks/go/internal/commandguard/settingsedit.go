package commandguard

import (
	"path"
	"strings"

	"github.com/muehz/agentics/hooks/go/internal/argv"
	"github.com/muehz/agentics/hooks/go/internal/shellwords"
	"github.com/muehz/agentics/hooks/go/internal/toolcall"
)

// An agent that could write .agentics/hooks.json could switch a workflow rule off
// and then do what the rule blocks, so the settings files are fixed-safety
// territory: only the user changes them. This is a guard against a mistake or
// a steered agent, not against one set on bypassing it. An interpreter run
// from a script (python -c, node -e, perl -pi), dd of=, a path built from a
// variable, an apply_patch rename onto the path (a *** Move to: header with no
// hunk records no write target), an apply_patch that only deletes the file (a
// *** Delete File: header) or updates it with removal-only hunks (neither
// records a write target), or other MCP file-writing tools (non-GitHub MCP
// servers) can still write the file, because the shell forms below are a
// closed list. The same list leaves a bare
// redirect, or a redirect on a group or subshell, when the line has no command
// before it (the parser hands such a redirect to the last command parsed before
// it, and a script call whose script runs nothing leaves none), git
// checkout, git restore, or git rm of the file, a hard or symbolic link written
// through later, and .NET file APIs.
const (
	settingsEditCategory   = "hook_settings_edit"
	settingsEditSuggestion = "Do not edit the Agentics hook settings files. Tell the user that agents cannot change hook settings and ask them to edit .agentics/hooks.json themselves."
)

// isSettingsPath reports whether p0 names an Agentics hook settings file: its
// last two segments are .agentics/hooks.json. Either separator counts, case is
// ignored, the trailing dots and spaces Windows drops from each component are
// ignored, and the path is cleaned so ./, // and .. segments cannot disguise it.
func isSettingsPath(p0 string) bool {
	p := cleanSettingsPath(p0)
	return p == ".agentics/hooks.json" || strings.HasSuffix(p, "/.agentics/hooks.json")
}

// cleanSettingsPath applies the normalization isSettingsPath compares against.
// Windows drops the trailing dots and spaces of every path component, not only
// of the last one, so each component is trimmed before the path is cleaned. The
// "." and ".." components keep their meaning.
func cleanSettingsPath(p0 string) string {
	p := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(p0), `\`, "/"))
	components := strings.Split(p, "/")
	for i, component := range components {
		if component != "." && component != ".." {
			components[i] = strings.TrimRight(component, " .")
		}
	}
	return path.Clean(strings.Join(components, "/"))
}

// isSettingsDirectory reports whether p0 names a .agentics directory, the
// destination that makes a copy or move of a hooks.json file land on a
// settings file.
func isSettingsDirectory(p0 string) bool {
	p := cleanSettingsPath(p0)
	return p == ".agentics" || strings.HasSuffix(p, "/.agentics")
}

// namesHooksFile reports whether any source is a file called hooks.json, the
// only name that becomes a settings file when it is copied into .agentics.
func namesHooksFile(sources []shellwords.Word) bool {
	for _, source := range sources {
		if source.Literal && path.Base(cleanSettingsPath(source.Text)) == "hooks.json" {
			return true
		}
	}
	return false
}

// writesIntoSettingsDirectory reports whether copying or moving sources into
// destination creates a settings file.
func writesIntoSettingsDirectory(destination string, sources []shellwords.Word) bool {
	return isSettingsDirectory(destination) && namesHooksFile(sources)
}

// settingsEditTarget returns the settings file a file-writing tool call names.
// Their content is prose or code, so the check reads the path and never the
// content. It reads the call's argument layers, never its proof layers, and
// does not read the write-parse-error flag: a call the adapter could not read
// is judged on the targets that can be seen.
func settingsEditTarget(fields normalizedFields) (string, bool) {
	if !toolcall.IsFileWrite(fields.toolName) {
		return "", false
	}
	for _, target := range fields.call.Writes().Targets {
		if isSettingsPath(target) {
			return target, true
		}
	}
	return "", false
}

// settingsEditMCPTarget returns the first settings file targeted by a
// validated GitHub MCP file operation batch.
func settingsEditMCPTarget(ops []toolcall.GitHubMCPFileOp) (string, bool) {
	for _, op := range ops {
		if isSettingsPath(op.Path) {
			return op.Path, true
		}
	}
	return "", false
}

// Some PowerShell aliases name unrelated programs outside PowerShell.
const (
	notFileWriter = iota
	fileWriter
	providerOnly
)

// settingsWriteVerbs is the closed list of commands checkSettingsFileWrites
// understands, keyed by lower-case executable name. PowerShell aliases are
// listed beside the cmdlets they stand for.
var settingsWriteVerbs = map[string]int{
	"tee": fileWriter, "rm": fileWriter, "del": fileWriter, "erase": fileWriter,
	"unlink": fileWriter, "truncate": fileWriter, "shred": fileWriter, "mv": fileWriter,
	"move": fileWriter, "move-item": fileWriter, "mi": fileWriter,
	"remove-item": fileWriter, "ri": fileWriter,
	"set-content": providerOnly, "sc": providerOnly, "add-content": providerOnly, "ac": providerOnly,
	"clear-content": providerOnly, "clc": providerOnly, "out-file": providerOnly,
	"rename-item": fileWriter, "rni": fileWriter, "ren": fileWriter,
	"new-item": providerOnly, "ni": providerOnly,
	"cp": fileWriter, "copy": fileWriter, "copy-item": fileWriter, "cpi": fileWriter,
	"install": fileWriter, "ln": fileWriter,
	"sed": fileWriter,
}

// settingsDirectoryVerbs copy, link, or move their sources into a destination
// directory, so a hooks.json source aimed at .agentics writes a settings file.
var settingsDirectoryVerbs = map[string]bool{
	"cp": true, "copy": true, "copy-item": true, "cpi": true, "install": true, "ln": true,
	"mv": true, "move": true, "move-item": true, "mi": true,
}

// powershellCopyVerbs take -Path and -Destination in PowerShell, where cp and
// copy are aliases of Copy-Item.
var powershellCopyVerbs = map[string]bool{"copy-item": true, "cpi": true, "copy": true, "cp": true}

// checkSettingsFileWrites reports the first command that writes a settings file
// through a redirect or one of the commands in settingsWriteVerbs. Dynamic
// words retain their operand slots. The redirects of an expanded script call
// are judged on the call as well as on its commands,
// because a script that runs no command leaves no invocation to carry them
// while the shell still opens, and may truncate, the target.
func checkSettingsFileWrites(invocations []shellwords.Invocation, scriptCalls []shellwords.ScriptCall, report reportFunc) {
	checkSettingsFileWritesWithCache(invocations, nil, scriptCalls, report)
}

func checkSettingsFileWritesWithCache(invocations []shellwords.Invocation, cache *runCache, scriptCalls []shellwords.ScriptCall, report reportFunc) {
	if cache == nil || cache.unionFlags&exeSettingsWrite != 0 || cache.hasOutRedir {
		for idx, inv := range invocations {
			if !inv.Inspectable {
				continue
			}
			if cache != nil && len(inv.OutputRedirects) == 0 && cache.meta[idx].flags&exeSettingsWrite == 0 {
				continue
			}
			if target, ok := settingsShellTarget(inv, idx, cache); ok {
				report(ruleSettingsFileEdit, target, settingsEditSuggestion)
				return
			}
		}
	}
	for _, call := range scriptCalls {
		if target, ok := settingsRedirectTarget(call.OutputRedirects); ok {
			report(ruleSettingsFileEdit, target, settingsEditSuggestion)
			return
		}
	}
}

// settingsRedirectTarget returns the settings file a write redirect opens.
func settingsRedirectTarget(redirects []shellwords.Redirection) (string, bool) {
	for _, redirect := range redirects {
		if strings.Contains(redirect.Operator, ">") && redirect.Target.Literal && isSettingsPath(redirect.Target.Text) {
			return redirect.Target.Text, true
		}
	}
	return "", false
}

func settingsShellTarget(inv shellwords.Invocation, idx int, cache *runCache) (string, bool) {
	// OutputRedirects carries the command's own write redirects as well as those of the wrapper, script call, or group
	// it runs under.
	if target, ok := settingsRedirectTarget(inv.OutputRedirects); ok {
		return target, true
	}
	if len(inv.Words) == 0 {
		return "", false
	}
	var name string
	if cache != nil {
		name = cache.meta[idx].exe
	} else {
		name = strings.ToLower(shellwords.ExecutableName(inv.Words[0].Text))
	}
	if settingsWriteVerbs[name] == notFileWriter {
		return "", false
	}
	edit := cache.fileEdit(idx, name, inv)
	if edit.preview {
		return "", false
	}
	if target, ok := firstProtectedPath(edit.targets, isSettingsPath); ok {
		return target, true
	}
	if edit.unknown && settingsDirectoryVerbs[name] && namesHooksFile(edit.targets) {
		if target, ok := firstProtectedPath(edit.targets, isSettingsDirectory); ok {
			return target, true
		}
	}
	if alt := edit.alternate; alt != nil {
		if target, ok := settingsCopyTarget(alt.Destination, alt.Sources, alt.DynamicTargetDir); ok {
			return target, true
		}
	}
	return settingsCopyTarget(edit.destination, edit.sources, edit.dynamicDir)
}

func settingsCopyTarget(dst shellwords.Word, sources []shellwords.Word, dynamicDir bool) (string, bool) {
	if dynamicDir && namesHooksFile(sources) {
		return ".agentics/hooks.json", true
	}
	if dst.Literal && (isSettingsPath(dst.Text) || writesIntoSettingsDirectory(dst.Text, sources)) {
		return dst.Text, true
	}
	return "", false
}

// A move changes its sources as well as its destination. Keep the destination
// separate because Git hook protection permits replacing an existing hook.
type fileEdit struct {
	alternate                     *argv.CopyDest
	targets, sources              []shellwords.Word
	destination                   shellwords.Word
	dynamicDir, unknown, preview  bool
	recursive, force, literalPath bool
}

func firstProtectedPath(words []shellwords.Word, protected func(string) bool) (string, bool) {
	for _, word := range words {
		if word.Literal && protected(word.Text) {
			return word.Text, true
		}
	}
	return "", false
}

// When binding fails, any visible path could be a target, including a value
// attached to an unrecognized option. No preview can be proven in this case.
func ambiguousFileEdit(args []shellwords.Word) fileEdit {
	targets := args[:len(args):len(args)]
	for _, w := range args {
		if !w.Literal || strings.IndexAny(w.Text, "-–—―") != 0 {
			continue
		}
		if i := strings.IndexAny(w.Text, ":="); i >= 0 {
			w.Text = w.Text[i+1:]
			targets = append(targets, w)
		}
	}
	return fileEdit{targets: targets, unknown: true}
}

func bindFileEdit(name string, args []shellwords.Word, dialect shellwords.Dialect) fileEdit {
	switch name {
	case "sed":
		s := argv.ReadSedDest(args)
		if s.Unknown {
			return ambiguousFileEdit(args)
		}
		if s.InPlace {
			return fileEdit{targets: s.Files}
		}
		return fileEdit{}
	case "tee":
		if dialect == shellwords.PowerShell {
			return bindProviderEdit("tee-object", args)
		}
		t := argv.ReadTeeDest(args)
		if t.Unknown {
			return ambiguousFileEdit(args)
		}
		return fileEdit{targets: t.Operands}
	case "unlink", "truncate", "shred", "install", "ln":
		// External tools retain their POSIX syntax in PowerShell.
	default:
		if dialect == shellwords.PowerShell {
			return bindProviderEdit(name, args)
		}
	}
	if settingsWriteVerbs[name] == providerOnly {
		// A PowerShell cmdlet alias such as sc can name another program in Bash.
		return fileEdit{}
	}
	if settingsDirectoryVerbs[name] {
		switch {
		case hookMoveVerbs[name]:
			name = "mv"
		case powershellCopyVerbs[name]:
			name = "cp"
		}
		c := argv.ReadCopyDest(name, args)
		if c.Unknown {
			edit := ambiguousFileEdit(args)
			edit.alternate = c.Alternate
			// The reader may still have identified an attached -tDIR.
			if c.HasTargetDir {
				edit.targets = append(edit.targets, c.TargetDir)
				edit.sources, edit.dynamicDir = c.Sources, c.DynamicTargetDir
			}
			return edit
		}
		edit := fileEdit{sources: c.Sources, destination: c.Destination, dynamicDir: c.DynamicTargetDir, alternate: c.Alternate}
		if name == "mv" {
			edit.targets = c.Sources
		}
		return edit
	}
	switch name {
	case "rm", "unlink", "truncate", "shred":
		r := argv.ReadRMDest(name, args)
		if r.Unknown {
			return ambiguousFileEdit(args)
		}
		return fileEdit{targets: r.Operands, recursive: r.Recursive, force: r.Force}
	}
	// CMD deletions and non-native spellings have no POSIX grammar.
	return fileEdit{targets: args}
}

func bindProviderEdit(name string, args []shellwords.Word) fileEdit {
	b := shellwords.BindPSProviderOptions(name, args)
	if b.Unknown {
		return ambiguousFileEdit(shellwords.PSPathElements(args))
	}
	edit := fileEdit{preview: b.WhatIf, recursive: b.Recurse, literalPath: b.LiteralPath}
	var paths []shellwords.Word
	if src, ok := b.Slot("path", 0); ok {
		paths = []shellwords.Word{src}
	}
	switch {
	case hookMoveVerbs[name], powershellCopyVerbs[name]:
		edit.destination, _ = b.Slot("destination", 1)
		if _, named := b.Named["destination"]; named {
			paths = providerPaths(b)
		}
		edit.sources = shellwords.PSPathElements(paths)
		if hookMoveVerbs[name] {
			edit.targets = edit.sources
		}
		return edit
	case hookRemoveVerbs[name]:
		paths = providerPaths(b)
	case name == "rename-item" || name == "ren" || name == "rni":
		edit.destination, _ = b.Slot("newname", 1)
	}
	edit.targets = shellwords.PSPathElements(paths)
	return edit
}

// Commands with no positional content or destination slot can target every
// positional path in addition to an explicitly named one.
func providerPaths(b shellwords.PSProviderBinding) []shellwords.Word {
	if _, named := b.Named["path"]; named || b.LiteralPath {
		path, _ := b.Slot("path", 0)
		return append([]shellwords.Word{path}, b.Positional...)
	}
	return b.Positional
}
