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
	for _, name := range []string{"rm", "remove-item", "ri", "del", "erase", "find", "chmod"} {
		add(name, exeDestructive)
	}
	for _, name := range []string{"rm", "unlink", "del", "erase", "remove-item", "ri"} {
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
	edit  *fileEdit
	// gitSlot is one more than the index of this invocation's reading in
	// runCache.gitReads, or 0 before the first read. Keeping it here makes a
	// repeated read one lookup, however many git invocations the command has.
	gitSlot int32
}

// runCache memoizes normalized executable names, dispatch bitmasks, file edits,
// heredoc scan state, and argv.ReadGit results across all rule passes for one
// command-guardian Run. An inline metaBuf avoids heap allocations for common
// 1-8 segment commands; git and heredoc caches allocate lazily only when used.
type runCache struct {
	invocations []shellwords.Invocation
	metaBuf     [8]invMeta
	meta        []invMeta
	gitReads    []argv.Git
	heredoc     *heredocStripCache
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

// A removal can reach four rules. Read its arguments once, but leave the
// disposition of unknown options and previews to each rule.
func (c *runCache) fileEdit(idx int, name string, inv shellwords.Invocation) fileEdit {
	if c == nil || c.meta[idx].flags&exeHookEdit == 0 {
		return bindFileEdit(name, inv.Words[1:], inv.Dialect)
	}
	if c.meta[idx].edit == nil {
		edit := bindFileEdit(name, inv.Words[1:], inv.Dialect)
		c.meta[idx].edit = &edit
	}
	return *c.meta[idx].edit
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
	words, meta := c.invocations[idx].Words, &c.meta[idx]
	if len(words) < 2 || !words[0].Literal || meta.flags&exeGit == 0 {
		return argv.Git{}, false
	}
	if meta.gitSlot == 0 {
		c.gitReads = append(c.gitReads, argv.ReadGit(words[1:]))
		meta.gitSlot = int32(len(c.gitReads))
	}
	return c.gitReads[meta.gitSlot-1], true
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
