package flow

import (
	"bufio"
	"io"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

// localPointer is the pointer of a stale approval in the local store, whose
// files no commit holds, so no revision can be compared.
const localPointer = "the work folder is local to this clone; no commit holds it"

// matchesApproval checks a candidate copy under the original hash rule.
func matchesApproval(dir, folder, artifact, key, want string, body []byte) bool {
	if want == "" {
		return false
	}
	if key == "text" {
		return textHash(artifact, body) == want
	}
	return hashApprovedBytes(dir, filepath.Join(folder, artifact), artifact, body) == want
}

// approvedPointer returns the display pointer and the verified bytes from
// the same search of the last 20 commits touching artifact. A local flow
// never borrows history from a path in the worktree. The path searched for
// starts at the root of the repository that holds the folder, which loc.rel does
// only when that is the repository of repo.
func approvedPointer(repo *repoView, loc locatedFlow, artifact, key, want string) (string, []byte) {
	const notFound = "approved content not found in the last 20 commits touching the file"
	if loc.stored.store == storageLocal {
		return localPointer, nil
	}
	if want == "" {
		return notFound, nil
	}
	path := loc.dir
	var rel string
	if loc.inside && repo.holds(path) {
		trimmed := strings.TrimSuffix(loc.rel, "/")
		if trimmed == "" || trimmed == "." {
			rel = artifact
		} else {
			rel = trimmed + "/" + artifact
		}
	} else {
		prefix, err := gitBytes(path, nil, "rev-parse", "--show-prefix")
		if err != nil {
			return notFound, nil
		}
		rel = strings.TrimRight(string(prefix), "\n") + artifact
	}
	out, err := gitBytes(path, nil, "log", "-n", "20", "--format=%H %h", "--", ":(top)"+rel)
	if err != nil {
		return notFound, nil
	}
	type candidate struct{ sha, short string }
	var candidates []candidate
	for line := range strings.SplitSeq(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 2 {
			candidates = append(candidates, candidate{fields[0], fields[1]})
		}
	}
	if len(candidates) == 0 {
		return notFound, nil
	}

	// Stream revisions through one cat-file --batch process and close stdin on
	// the first matching revision so shallow matches read only what they need.
	batchArgs := []string{"cat-file", "--batch"}
	countGit(batchArgs)
	cmd := exec.Command("git", batchArgs...)
	cmd.Dir = path
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return notFound, nil
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return notFound, nil
	}
	if err := cmd.Start(); err != nil {
		return notFound, nil
	}
	defer func() {
		_ = stdin.Close()
		_ = cmd.Wait()
	}()

	reader := bufio.NewReader(stdout)
	for _, c := range candidates {
		if _, err := io.WriteString(stdin, c.sha+":"+rel+"\n"); err != nil {
			break
		}
		headerLine, err := reader.ReadString('\n')
		if err != nil {
			break
		}
		header := strings.Fields(headerLine)
		if len(header) > 0 && (header[len(header)-1] == "missing" || header[len(header)-1] == "ambiguous") {
			// A deletion has no file revision, but an older commit can match.
			continue
		}
		if len(header) < 3 {
			break
		}
		size, err := strconv.Atoi(header[len(header)-1])
		if err != nil || size < 0 {
			break
		}
		body := make([]byte, size)
		if _, err := io.ReadFull(reader, body); err != nil {
			break
		}
		if _, err := reader.ReadByte(); err != nil {
			break
		}
		if header[len(header)-2] != "blob" {
			continue
		}
		if !matchesApproval(repo.dir, path, artifact, key, want, body) {
			continue
		}
		return "compare with commit " + c.short + " (from the repository root): git diff " + c.short + " -- " + quotePointerPath(rel), body
	}
	return notFound, nil
}

func quotePointerPath(path string) string {
	for _, b := range []byte(path) {
		if !(b >= 'A' && b <= 'Z' || b >= 'a' && b <= 'z' || b >= '0' && b <= '9' || strings.ContainsRune("._/@%+=:,-", rune(b))) {
			return "'" + strings.ReplaceAll(path, "'", "'\\''") + "'"
		}
	}
	return path
}
