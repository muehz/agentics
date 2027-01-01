package flow

import (
	"bytes"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
)

// costCounter records Git subprocess starts when a test installs it.
type costCounter struct {
	mu        sync.Mutex
	gitStarts map[string]int
}

var cost *costCounter

func countGit(args []string) {
	if cost == nil {
		return
	}
	sub := ""
	for _, arg := range args {
		if !strings.HasPrefix(arg, "-") {
			sub = arg
			break
		}
	}
	cost.mu.Lock()
	cost.gitStarts[sub]++
	cost.mu.Unlock()
}

// runGit starts every Git process of the package, so that one place bounds and
// counts them.
func runGit(dir string, input []byte, args ...string) ([]byte, error) {
	countGit(args)
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	if input != nil {
		cmd.Stdin = bytes.NewReader(input)
	}
	return cmd.Output()
}

// gitText mirrors shell command substitution: discard a failed answer and
// remove trailing LF only. Artifact and pipeline bytes must not use this path.
func gitText(dir string, args ...string) string {
	out, err := runGit(dir, nil, args...)
	if err != nil {
		return ""
	}
	return strings.TrimRight(string(out), "\n")
}

const (
	storageCommitted = "committed"
	storageLocal     = "local"
)

func isDefaultBranch(branch, defaultRef string) bool {
	branch = strings.TrimPrefix(branch, "refs/heads/")
	if local, ok := strings.CutPrefix(defaultRef, "refs/heads/"); ok {
		return branch == local
	}
	if remote, ok := strings.CutPrefix(defaultRef, "refs/remotes/"); ok {
		defaultRef = remote
	} else {
		defaultRef = strings.TrimPrefix(defaultRef, "remotes/")
	}
	return branch == strings.TrimPrefix(defaultRef, "origin/")
}

func resolvedPath(path string) string {
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		return resolved
	}
	return path
}
