package flow

import (
	"path/filepath"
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
// never borrows history from a path in the worktree.
func approvedPointer(dir string, loc locatedFlow, artifact, key, want string) (string, []byte) {
	const notFound = "approved content not found in the last 20 commits touching the file"
	if loc.stored.store == storageLocal {
		return localPointer, nil
	}
	if want == "" {
		return notFound, nil
	}
	path := loc.dir
	prefix, err := gitBytes(path, nil, "rev-parse", "--show-prefix")
	if err != nil {
		return notFound, nil
	}
	rel := strings.TrimRight(string(prefix), "\n") + artifact
	shas, err := gitBytes(path, nil, "log", "-n", "20", "--format=%H", "--", ":(top)"+rel)
	if err != nil {
		return notFound, nil
	}
	for _, sha := range strings.Fields(string(shas)) {
		body, err := gitBytes(path, nil, "show", sha+":"+rel)
		if err != nil {
			// A deletion has no file revision, but an older commit can match.
			continue
		}
		if !matchesApproval(dir, path, artifact, key, want, body) {
			continue
		}
		short, err := gitBytes(path, nil, "rev-parse", "--short", sha)
		if err != nil {
			break
		}
		id := strings.TrimRight(string(short), "\n")
		return "compare with commit " + id + " (from the repository root): git diff " + id + " -- " + quotePointerPath(rel), body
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
