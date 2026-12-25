package commandguard

import (
	"strings"

	"github.com/muehz/agentics/hooks/go/internal/argv"
	"github.com/muehz/agentics/hooks/go/internal/contract"
	"github.com/muehz/agentics/hooks/go/internal/shellwords"
	"github.com/muehz/agentics/hooks/go/internal/toolcall"
)

// exeFlags classifies an invocation's normalized executable name so per-rule
// passes can skip irrelevant invocations in one bit test instead of repeating
// ExecutableName + ToLower + map lookups.
type exeFlags uint16

const (
	exeGit exeFlags = 1 << iota
	exeDestructive
	exeProtectedDel
	exeSettingsWrite
	exeHookEdit
	exePublication
	exeSQL
	exeDownloadProducer
	exeCurl
	exePSDownload
	exeEnvExport
)

var exeDispatch map[string]exeFlags

func init() {
	exeDispatch = make(map[string]exeFlags, 64)
	add := func(name string, f exeFlags) {
		exeDispatch[name] |= f
	}
	add("git", exeGit|exeHookEdit)
	for _, name := range []string{"rm", "remove-item", "ri", "del", "find", "chmod"} {
		add(name, exeDestructive)
	}
	for _, name := range []string{"rm", "unlink", "del", "remove-item", "ri"} {
		add(name, exeProtectedDel)
	}
	for name := range settingsWriteVerbs {
		add(name, exeSettingsWrite)
	}
	for name := range hookRemoveVerbs {
		add(name, exeHookEdit)
	}
	for name := range hookMoveVerbs {
		add(name, exeHookEdit)
	}
	for name := range hookNullVerbs {
		add(name, exeHookEdit)
	}
	for name := range publicationClients {
		add(name, exePublication)
	}
	for name := range sqlClients {
		add(name, exeSQL)
	}
	for name := range downloadProducers {
		add(name, exeDownloadProducer)
	}
	add("curl", exeCurl)
	add("invoke-webrequest", exePSDownload)
	add("iwr", exePSDownload)
	for _, name := range []string{"export", "declare", "typeset", "unset"} {
		add(name, exeEnvExport)
	}
}

type invMeta struct {
	exe   string
	flags exeFlags
}

// runCache memoizes normalized executable names, dispatch bitmasks, and
// argv.ReadGit results across all rule passes for one command-guardian Run.
// An inline metaBuf avoids heap allocations for common 1-8 segment commands;
// git caching allocates lazily only when a git invocation is actually read.
type runCache struct {
	invocations []shellwords.Invocation
	metaBuf     [8]invMeta
	meta        []invMeta
	gitIdx      []int
	gitVal      []argv.Git
	unionFlags  exeFlags
	hasOutRedir bool
	hasGitEnv   bool
}

func (c *runCache) init(invocations []shellwords.Invocation) {
	c.invocations = invocations
	n := len(invocations)
	if n == 0 {
		return
	}
	if n <= len(c.metaBuf) {
		c.meta = c.metaBuf[:n]
	} else {
		c.meta = make([]invMeta, n)
	}
	for i := range invocations {
		inv := &invocations[i]
		if len(inv.OutputRedirects) > 0 {
			c.hasOutRedir = true
		}
		if len(inv.Assignments) > 0 || len(inv.EnvironmentResets) > 0 || inv.Dialect == shellwords.PowerShell {
			c.hasGitEnv = true
		}
		if len(inv.Words) == 0 {
			continue
		}
		headText := inv.Words[0].Text
		exe := normalizedExeName(headText)
		flags := exeDispatch[exe]
		c.meta[i] = invMeta{exe: exe, flags: flags}
		c.unionFlags |= flags
		if flags&(exeGit|exeEnvExport) != 0 || isEnvironmentDeclaration(headText) {
			c.hasGitEnv = true
		} else if len(headText) > len("$env:") && strings.EqualFold(headText[:len("$env:")], "$env:") {
			c.hasGitEnv = true
		}
	}
}

func normalizedExeName(word string) string {
	return strings.ToLower(shellwords.ExecutableName(word))
}

// gitInvocation is readGitInvocation over the cache. exeGit is set from a
// ToLower name, which also turns U+0130 into "i", so the head is tested again
// with the EqualFold that readGitInvocation uses.
func (c *runCache) gitInvocation(idx int) (argv.Git, bool) {
	words := c.invocations[idx].Words
	if len(words) == 0 || !strings.EqualFold(shellwords.ExecutableName(words[0].Text), "git") {
		return argv.Git{}, false
	}
	return c.readGit(idx)
}

func (c *runCache) readGit(idx int) (argv.Git, bool) {
	inv := c.invocations[idx]
	if len(inv.Words) < 2 || !inv.Words[0].Literal || c.meta[idx].flags&exeGit == 0 {
		return argv.Git{}, false
	}
	for i, cachedIdx := range c.gitIdx {
		if cachedIdx == idx {
			return c.gitVal[i], true
		}
	}
	g := argv.ReadGit(inv.Words[1:])
	c.gitIdx = append(c.gitIdx, idx)
	c.gitVal = append(c.gitVal, g)
	return g, true
}

func sameInvocationSlice(a, b []shellwords.Invocation) bool {
	if len(a) != len(b) {
		return false
	}
	return len(a) == 0 || &a[0] == &b[0]
}

// lazyGitPager evaluates emptyGitPager(call) at most once, only when a git
// grep invocation without --no-pager/-P needs to prove the effective pager.
type lazyGitPager struct {
	call   toolcall.Call
	loaded bool
	value  bool
}

func (p *lazyGitPager) disabled() bool {
	if !p.loaded {
		p.value = emptyGitPager(p.call)
		p.loaded = true
	}
	return p.value
}

// encodeCompactCommand renders {"command":command} as compact JSON with HTML
// escaping disabled, matching encoding/json.Encoder with SetEscapeHTML(false)
// byte-for-byte without allocating a map, buffer, or encoder.
func encodeCompactCommand(command string) string {
	const prefix = `{"command":`
	buf := make([]byte, 0, len(prefix)+len(command)+3)
	buf = append(buf, prefix...)
	buf = contract.AppendJSONString(buf, command)
	return string(append(buf, '}'))
}
