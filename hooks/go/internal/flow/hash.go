package flow

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"slices"
	"strings"
)

// gitBytes keeps artifact and pipeline bytes intact and distinguishes an empty
// successful answer from failure, such as rev-parse at the repository root.
func gitBytes(dir string, input []byte, args ...string) ([]byte, error) {
	return runGit(dir, input, args...)
}

// contentHashAt is the first-rule hash of artifact read from the directory
// files, with Git attributes taken as if it lay in named. A flow in the local
// store is read there but named by its work-root path, so that it hashes as
// the same text committed under the work root would.
func contentHashAt(dir, files, named, artifact string) string {
	hash, _ := blobAndBytes(dir, files, named, artifact)
	return hash
}

func blobAndBytes(dir, files, named, artifact string) (string, []byte) {
	body, err := os.ReadFile(filepath.Join(files, artifact))
	if err != nil {
		return "", nil
	}
	return hashApprovedBytes(dir, filepath.Join(named, artifact), artifact, body), body
}

func hashApprovedBytes(dir, path, artifact string, body []byte) string {
	out, err := gitBytes(dir, approvedText(artifact, body), "hash-object", "--stdin", "--path="+filepath.ToSlash(path))
	if err != nil {
		return ""
	}
	return strings.TrimRight(string(out), "\n")
}

func approvedText(artifact string, body []byte) []byte {
	if artifact != "plan.md" && artifact != "intent.md" && artifact != "spec.md" {
		return body
	}
	var kept [][]byte
	skip := false
	for len(body) > 0 {
		line, rest, _ := bytes.Cut(body, []byte{'\n'})
		body = rest
		heading := bytes.TrimSuffix(line, []byte{'\r'})
		if bytes.HasPrefix(heading, []byte("## ")) {
			skip = bytes.Equal(heading, []byte("## Divergences")) || (artifact == "plan.md" && bytes.Equal(heading, []byte("## Standing orders")))
		}
		if !skip {
			kept = append(kept, line)
		}
	}
	if artifact != "plan.md" {
		for len(kept) > 0 && len(bytes.TrimSuffix(kept[len(kept)-1], []byte{'\r'})) == 0 {
			kept = kept[:len(kept)-1]
		}
	}
	var out bytes.Buffer
	for _, line := range kept {
		out.Write(line)
		// awk print terminates even an originally unterminated final record.
		out.WriteByte('\n')
	}
	return out.Bytes()
}

// textArtifacts are the artifacts the second approval rule binds, in the order
// status prints their hashes.
var textArtifacts = []string{"intent.md", "spec.md", "plan.md", "brief.md"}

// fileTextHash returns the second-rule hash of artifact in dir, and false when
// the artifact is not a readable regular file.
func fileTextHash(dir, artifact string) (string, bool) {
	hash, _ := textHashAndBytes(dir, artifact)
	return hash, hash != ""
}

// textHashAndBytes returns the bytes the guard hashed so a later edit cannot
// supply a different provenance header. An unavailable hash is empty.
func textHashAndBytes(dir, artifact string) (string, []byte) {
	file := filepath.Join(dir, artifact)
	if info, err := os.Stat(file); err != nil || !info.Mode().IsRegular() {
		return "", nil
	}
	body, err := os.ReadFile(file)
	if err != nil {
		return "", nil
	}
	return textHash(artifact, body), body
}

// textHash is the second approval rule. It runs no Git process and applies no
// Git attribute, so one text hashes the same on every platform and under any
// core.autocrlf value; the first rule, approvedText with git hash-object, is
// kept unchanged so rows written under it still verify.
func textHash(artifact string, body []byte) string {
	return textHashLines(artifact, artifactLines(body))
}

func textHashLines(artifact string, lines []artifactLine) string {
	name := path.Base(filepath.ToSlash(artifact))
	known := slices.Contains(textArtifacts, name)
	var kept [][]byte
	skip := false
	for _, line := range lines {
		// A heading line inside a fenced code block is code, so it neither starts
		// nor ends a section.
		if known && line.section {
			skip = string(line.text) == "## Divergences" || (name == "plan.md" && string(line.text) == "## Standing orders")
		}
		if !skip {
			kept = append(kept, line.text)
		}
	}
	for len(kept) > 0 && len(kept[len(kept)-1]) == 0 {
		kept = kept[:len(kept)-1]
	}
	sum := sha256.New()
	for _, line := range kept {
		sum.Write(line)
		sum.Write([]byte{'\n'})
	}
	return hex.EncodeToString(sum.Sum(nil))
}

// patchHeader is the commit header of every patch handed to git patch-id: the
// form it recognizes, fixed so that no format.pretty setting changes it.
const patchHeader = "commit %H"

// patchDiffOptions keep a user's diff settings out of every patch handed to git
// patch-id. Color codes leave patch-id no diff to read, so it prints no id, and
// an external diff driver or a textconv filter rewrites the diff, so one change
// would get a different id under another user's configuration.
var patchDiffOptions = []string{"--no-color", "--no-ext-diff", "--no-textconv"}

// streamPatchIDsRaw streams the stdout of git <gitArgs...> directly into
// git patch-id --stable using an OS pipe, overlapping both processes and
// avoiding buffering large diffs in memory.
func streamPatchIDsRaw(dir string, gitArgs ...string) (string, error) {
	pr, pw, err := os.Pipe()
	if err != nil {
		return "", err
	}
	countGit(gitArgs)
	cmd1 := exec.Command("git", gitArgs...)
	cmd1.Dir = dir
	cmd1.Stdout = pw
	var err1 bytes.Buffer
	cmd1.Stderr = &err1

	patchArgs := []string{"patch-id", "--stable"}
	countGit(patchArgs)
	cmd2 := exec.Command("git", patchArgs...)
	cmd2.Dir = dir
	cmd2.Stdin = pr
	var out2, err2 bytes.Buffer
	cmd2.Stdout = &out2
	cmd2.Stderr = &err2

	if err := cmd1.Start(); err != nil {
		_ = pw.Close()
		_ = pr.Close()
		return "", err
	}
	_ = pw.Close()

	if err := cmd2.Start(); err != nil {
		_ = pr.Close()
		_ = cmd1.Wait()
		return "", err
	}
	_ = pr.Close()

	errWait2 := cmd2.Wait()
	errWait1 := cmd1.Wait()
	if errWait1 != nil {
		var exitErr *exec.ExitError
		if errors.As(errWait1, &exitErr) {
			exitErr.Stderr = err1.Bytes()
		}
		return "", errWait1
	}
	if errWait2 != nil {
		var exitErr *exec.ExitError
		if errors.As(errWait2, &exitErr) {
			exitErr.Stderr = err2.Bytes()
		}
		return "", errWait2
	}
	return out2.String(), nil
}

func parsePatchIDLines(out string) map[string]string {
	byCommit := make(map[string]string)
	for line := range strings.SplitSeq(out, "\n") {
		if fields := strings.Fields(line); len(fields) == 2 {
			byCommit[fields[1]] = fields[0]
		}
	}
	return byCommit
}

func patchIDOf(dir, sha string) string {
	args := append([]string{"show", "--format=" + patchHeader}, patchDiffOptions...)
	args = append(args, sha)
	out, err := streamPatchIDsRaw(dir, args...)
	if err != nil {
		return ""
	}
	fields := strings.Fields(out)
	if len(fields) == 0 {
		return ""
	}
	return fields[0]
}

// patchIDChunkSize keeps the command line of one git show well below the 32,767
// characters Windows allows, with SHA-256 names too.
const patchIDChunkSize = 200

// batchPatchIDsOf computes the patch-ids of multiple full commit SHAs, each
// chunk in one streaming git show | git patch-id --stable pipeline. A SHA this
// clone lacks gets "". If git show fails on a chunk, that chunk falls back
// per-SHA so valid commits still resolve.
func batchPatchIDsOf(dir string, shas []string) map[string]string {
	result := make(map[string]string, len(shas))
	for chunk := range slices.Chunk(shas, patchIDChunkSize) {
		if len(chunk) == 1 {
			result[chunk[0]] = strings.ToLower(patchIDOf(dir, chunk[0]))
			continue
		}
		args := make([]string, 0, 3+len(patchDiffOptions)+len(chunk))
		args = append(args, "show", "--ignore-missing", "--format="+patchHeader)
		args = append(args, patchDiffOptions...)
		args = append(args, chunk...)
		out, err := streamPatchIDsRaw(dir, args...)
		if err != nil {
			for _, sha := range chunk {
				result[sha] = strings.ToLower(patchIDOf(dir, sha))
			}
			continue
		}
		parsed := parsePatchIDLines(out)
		for _, sha := range chunk {
			result[sha] = strings.ToLower(parsed[sha])
		}
	}
	return result
}
