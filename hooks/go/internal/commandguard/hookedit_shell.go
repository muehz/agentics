package commandguard

import (
	"strings"

	"github.com/muehz/agentics/hooks/go/internal/argv"
	"github.com/muehz/agentics/hooks/go/internal/shellwords"
)

// hookRemoveVerbs delete, shred or empty their operands. The list is closed, as settingsWriteVerbs is, and covers the
// PowerShell spellings of the same commands.
var hookRemoveVerbs = map[string]bool{
	"rm": true, "del": true, "erase": true, "unlink": true, "shred": true, "truncate": true,
	"remove-item": true, "ri": true, "clear-content": true, "clc": true,
}

// hookMoveVerbs move their source away. A protected destination is a modification, so only a source counts.
var hookMoveVerbs = map[string]bool{"mv": true, "move": true, "move-item": true, "mi": true}

// hookNullVerbs run nothing and write nothing themselves, so only their redirect can truncate a protected file.
var hookNullVerbs = map[string]bool{":": true}

// checkHookFileEdits reports the first command that deletes, moves away or truncates a protected Git hook path.
// It reads the parsed invocations, which include the commands of every inspected script, so a script that removes a
// hook is judged like the same line typed. A redirect that writes a command's output is a modification and is not
// judged, and a script call redirected onto a hook passes for the same reason.
func checkHookFileEdits(invocations []shellwords.Invocation, report reportFunc) {
	checkHookFileEditsWithCache(invocations, nil, report)
}

func checkHookFileEditsWithCache(invocations []shellwords.Invocation, cache *runCache, report reportFunc) {
	if cache != nil && cache.unionFlags&exeHookEdit == 0 {
		return
	}
	for idx, inv := range invocations {
		if !inv.Inspectable {
			continue
		}
		if cache != nil && cache.meta[idx].flags&exeHookEdit == 0 {
			continue
		}
		if target, ok := hookShellTarget(inv, idx, cache); ok {
			report(ruleGitHookFileEdit, target, hookEditSuggestion)
			return
		}
	}
}

func hookShellTarget(inv shellwords.Invocation, idx int, cache *runCache) (string, bool) {
	if len(inv.Words) == 0 || !inv.Words[0].Literal {
		return "", false
	}
	var name string
	if cache != nil {
		name = cache.meta[idx].exe
	} else {
		name = strings.ToLower(shellwords.ExecutableName(inv.Words[0].Text))
	}
	switch {
	case hookNullVerbs[name]:
		return hookTruncatingRedirect(inv)
	case name == "git":
		return hookGitRemoveTarget(inv, idx, cache)
	case hookRemoveVerbs[name], hookMoveVerbs[name]:
		edit := cache.fileEdit(idx, name, inv)
		return firstProtectedPath(edit.targets, isHookPath)
	}
	return "", false
}

// hookGitRemoveTarget returns the protected path a git rm removes from the working tree and the index. A dry run
// changes nothing; --cached does not pass, because it drops the tracked hook for everyone at the next commit.
func hookGitRemoveTarget(inv shellwords.Invocation, idx int, cache *runCache) (string, bool) {
	var g argv.Git
	var isGit bool
	if cache != nil {
		g, isGit = cache.gitInvocation(idx)
	} else {
		g, isGit = readGitInvocation(inv)
	}
	if !isGit || !inv.Inspectable || g.Subcommand() != "rm" {
		return "", false
	}
	rm := argv.ReadGitRMDest(g.Args)
	if rm.Unknown {
		return firstProtectedPath(ambiguousFileEdit(g.Args).targets, isHookPath)
	}
	if rm.DryRun {
		return "", false
	}
	return firstProtectedPath(rm.Operands, isHookPath)
}

// hookTruncatingRedirect returns the protected file that the : command truncates. Only a truncating redirect counts;
// an append leaves the content in place.
func hookTruncatingRedirect(inv shellwords.Invocation) (string, bool) {
	return hookTruncatingTarget(inv.OutputRedirects)
}

// hookTruncatingTarget returns the first protected Git hook file that a truncating redirect opens.
func hookTruncatingTarget(redirects []shellwords.Redirection) (string, bool) {
	for _, redirect := range redirects {
		if strings.Contains(redirect.Operator, ">") && !strings.Contains(redirect.Operator, ">>") &&
			redirect.Target.Literal && isHookFilePath(redirect.Target.Text) {
			return redirect.Target.Text, true
		}
	}
	return "", false
}
