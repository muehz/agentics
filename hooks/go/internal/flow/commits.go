package flow

import (
	"bytes"
	"strconv"
	"strings"
)

// inspectCommit resolves revision to a commit, determines whether it is a
// merge, and lists the repository-relative paths a commit other than a merge
// changes, in one git diff-tree invocation. git log would shape the paths by the
// user's diff settings, such as diff.relative, which diff-tree does not read.
// Ranges, negations, and option-like spellings are rejected before invoking Git,
// matching rev-parse --verify semantics.
func inspectCommit(dir, revision string) (sha string, merge bool, paths []string, ok bool) {
	if revision == "" || strings.HasPrefix(revision, "-") || strings.HasPrefix(revision, "^") ||
		strings.Contains(revision, "..") || strings.Contains(revision, "^@") ||
		strings.Contains(revision, "^!") || strings.Contains(revision, "^-") {
		return "", false, nil, false
	}
	out, err := gitBytes(dir, nil, "diff-tree", "--always", "--root", "-r", "--name-only", "-z", "--format=%H%x00%P", revision+"^{commit}", "--")
	if err != nil || len(out) == 0 {
		return "", false, nil, false
	}
	tokens := bytes.Split(out, []byte{0})
	if len(tokens) < 2 || len(tokens[0]) == 0 {
		return "", false, nil, false
	}
	sha = string(tokens[0])
	parents := string(tokens[1])
	merge = strings.Contains(parents, " ")
	for _, raw := range tokens[2:] {
		if len(raw) == 0 {
			continue
		}
		if len(paths) == 0 {
			raw = bytes.TrimPrefix(raw, []byte{'\n'})
		}
		paths = append(paths, string(raw))
	}
	return sha, merge, paths, true
}

// rangeCommit is one non-merge commit of a branch's range: its full sha, the
// repository-relative paths it changes, its subject line, and its patch-id,
// empty for a commit that changes nothing or before lazy patch-id resolution.
type rangeCommit struct {
	sha     string
	paths   []string
	subject string
	patchID string
}

// rangeScan holds the commits of tip --not base read in a single git log pass:
// non-merge commits (with paths and subjects, oldest first), merge commit SHAs
// (oldest first), and every commit SHA in the range.
type rangeScan struct {
	commits []rangeCommit
	merges  []string
	all     []string
}

// scanRangeCommits reads non-merge commits (paths + subjects), merge commits,
// and the full commit list of tip --not base in one git log invocation.
func scanRangeCommits(dir, tip, base string) (rangeScan, error) {
	revs := []string{tip, "--not", base, "--"}
	args := append([]string{"log", "--reverse", "--root", "--no-renames", "--no-show-signature", "-z", "--format=%x00%H%x00%P%x00%s", "--name-only"}, revs...)
	listing, err := gitBytes(dir, nil, args...)
	if err != nil {
		return rangeScan{}, err
	}
	// Each commit starts with an empty token, which no path can be, followed
	// by three fixed tokens (sha, parents, subject); the first path after the
	// header carries the newline git puts between the header and the path list.
	var scan rangeScan
	tokens := bytes.Split(listing, []byte{0})
	for i := 0; i < len(tokens); i++ {
		if len(tokens[i]) > 0 || i+3 >= len(tokens) {
			continue
		}
		sha := string(tokens[i+1])
		parents := string(tokens[i+2])
		subject := string(tokens[i+3])
		i += 3
		var paths []string
		for i+1 < len(tokens) && len(tokens[i+1]) > 0 {
			i++
			p := tokens[i]
			if len(paths) == 0 {
				p = bytes.TrimPrefix(p, []byte{'\n'})
			}
			paths = append(paths, string(p))
		}
		scan.all = append(scan.all, sha)
		if strings.Contains(parents, " ") {
			scan.merges = append(scan.merges, sha)
			continue
		}
		scan.commits = append(scan.commits, rangeCommit{sha: sha, paths: paths, subject: subject})
	}
	return scan, nil
}

// populateRangePatchIDs streams git log -p into git patch-id --stable and
// populates patchID on each commit in commits.
func populateRangePatchIDs(dir, tip, base string, commits []rangeCommit) error {
	if len(commits) == 0 {
		return nil
	}
	// The patches are read with the diff options patchIDOf reads the one whose
	// patch-id a row records with, so equal changes give equal ids. The
	// header is pinned because patch-id finds each commit by its "commit <sha>"
	// line, which a user's format.pretty would otherwise replace.
	revs := []string{tip, "--not", base, "--"}
	args := make([]string, 0, 5+len(patchDiffOptions)+len(revs))
	args = append(args, "log", "--no-merges", "--no-show-signature", "--format="+patchHeader, "-p")
	args = append(args, patchDiffOptions...)
	args = append(args, revs...)
	ids, err := streamPatchIDsRaw(dir, args...)
	if err != nil {
		return err
	}
	byCommit := parsePatchIDLines(ids)
	for i := range commits {
		commits[i].patchID = byCommit[commits[i].sha]
	}
	return nil
}

// rangeCommits returns the non-merge commits of tip that base cannot reach,
// oldest first, with their paths and patch-ids. Renames are listed as a
// deletion and an addition, so that a file moved into the work folder does not
// make its commit look artifact-only. A git failure, such as an unborn HEAD,
// yields no commits, and a failed patch pass yields commits without patch-ids;
// checkedRangeCommits reports either failure instead.
func rangeCommits(dir, tip, base string) []rangeCommit {
	commits, _ := checkedRangeCommits(dir, tip, base)
	return commits
}

// checkedRangeCommits is rangeCommits that also returns the error of a failed
// Git call, with the commits read before it: none when the listing failed,
// and every commit without its patch-id when the patch pass failed.
func checkedRangeCommits(dir, tip, base string) ([]rangeCommit, error) {
	scan, err := scanRangeCommits(dir, tip, base)
	if err != nil {
		return nil, err
	}
	if len(scan.commits) == 0 {
		return nil, nil
	}
	if err := populateRangePatchIDs(dir, tip, base, scan.commits); err != nil {
		return scan.commits, err
	}
	return scan.commits, nil
}

// batchResolveCommits resolves HEAD and every unique safe revision in revs to
// full commit SHAs in one git cat-file --batch-check invocation. When HEAD is
// unborn or Git cannot run, ok is false.
func batchResolveCommits(dir string, revs []string) (headSHA string, resolved map[string]string, ok bool) {
	unique := make([]string, 0, len(revs))
	seen := make(map[string]bool, len(revs))
	for _, rev := range revs {
		if rev == "" || strings.HasPrefix(rev, "-") || strings.ContainsAny(rev, "\r\n") || seen[rev] {
			continue
		}
		seen[rev] = true
		unique = append(unique, rev)
	}
	var input strings.Builder
	input.WriteString("HEAD^{commit}\n")
	for _, rev := range unique {
		input.WriteString(rev + "^{commit}\n")
	}
	out, err := runGit(dir, []byte(input.String()), "cat-file", "--batch-check=%(objectname) %(objecttype)")
	if err != nil {
		return "", nil, false
	}
	lines := strings.Split(strings.ReplaceAll(string(out), "\r", ""), "\n")
	if len(lines) == 0 {
		return "", nil, false
	}
	headFields := strings.Fields(lines[0])
	if len(headFields) != 2 || headFields[1] != "commit" {
		return "", nil, false
	}
	headSHA = headFields[0]
	resolved = make(map[string]string, len(unique))
	for i, rev := range unique {
		if i+1 >= len(lines) {
			break
		}
		fields := strings.Fields(lines[i+1])
		if len(fields) == 2 && fields[1] == "commit" {
			resolved[rev] = fields[0]
		}
	}
	return headSHA, resolved, true
}

const ancestryChunkSize = 200

// ancestryRevListCap bounds the rev-list used on mixed/rebased ancestry
// batches; tests may override it to exercise the per-SHA fallback without
// building thousands of commits.
var ancestryRevListCap = 2000

// batchIsAncestor returns, for each resolved full commit SHA in shas, whether
// it is an ancestor of targetSHA. Every chunk runs one
// `git merge-base --independent targetSHA <chunk...>`: when the independent
// set is {targetSHA}, every commit in the chunk is an ancestor in 1 Git call.
// When non-ancestors M = I \ {targetSHA} exist, any remaining commit in the
// chunk is a non-ancestor iff reachable from M without passing through
// targetSHA, resolved in one bounded rev-list (with per-SHA fallback only if
// the 2000-commit cap is exceeded on a deep orphan history).
func batchIsAncestor(dir string, shas []string, targetSHA string) map[string]bool {
	ans := map[string]bool{targetSHA: true}
	if targetSHA == "" {
		return ans
	}
	unique := make([]string, 0, len(shas))
	seen := map[string]bool{targetSHA: true}
	for _, sha := range shas {
		if sha == "" || seen[sha] {
			continue
		}
		seen[sha] = true
		unique = append(unique, sha)
	}
	checkSingle := func(sha string) bool {
		_, err := gitBytes(dir, nil, "merge-base", "--is-ancestor", sha, targetSHA)
		return err == nil
	}
	for start := 0; start < len(unique); start += ancestryChunkSize {
		end := min(start+ancestryChunkSize, len(unique))
		chunk := unique[start:end]
		args := make([]string, 0, 3+len(chunk))
		args = append(args, "merge-base", "--independent", targetSHA)
		args = append(args, chunk...)
		out, err := gitBytes(dir, nil, args...)
		if err != nil {
			for _, sha := range chunk {
				ans[sha] = checkSingle(sha)
			}
			continue
		}
		indepList := strings.Fields(string(out))
		if len(indepList) == 1 && indepList[0] == targetSHA {
			for _, sha := range chunk {
				ans[sha] = true
			}
			continue
		}
		indep := make(map[string]bool, len(indepList))
		nonAncTips := make([]string, 0, len(indepList))
		for _, sha := range indepList {
			indep[sha] = true
			if sha != targetSHA {
				nonAncTips = append(nonAncTips, sha)
				ans[sha] = false
			}
		}
		unresolved := make([]string, 0, len(chunk))
		for _, sha := range chunk {
			if !indep[sha] {
				unresolved = append(unresolved, sha)
			}
		}
		if len(unresolved) == 0 {
			continue
		}
		rlArgs := make([]string, 0, 4+len(nonAncTips))
		rlArgs = append(rlArgs, "rev-list", "--max-count="+strconv.Itoa(ancestryRevListCap+1))
		rlArgs = append(rlArgs, nonAncTips...)
		rlArgs = append(rlArgs, "--not", targetSHA)
		rlOut, rlErr := gitBytes(dir, nil, rlArgs...)
		if rlErr != nil {
			for _, sha := range unresolved {
				ans[sha] = checkSingle(sha)
			}
			continue
		}
		listed := strings.Fields(string(rlOut))
		notAnc := make(map[string]bool, len(listed))
		for _, sha := range listed {
			notAnc[sha] = true
		}
		if len(listed) <= ancestryRevListCap {
			for _, sha := range unresolved {
				ans[sha] = !notAnc[sha]
			}
			continue
		}
		// Exceeded cap on a deep diverged/orphan history: commits already
		// seen in rev-list are proven non-ancestors; fall back only for the rest.
		for _, sha := range unresolved {
			if notAnc[sha] {
				ans[sha] = false
			} else {
				ans[sha] = checkSingle(sha)
			}
		}
	}
	return ans
}

// unaccountedCommits returns the shas of commits, in their order, that change
// something outside workFolder and that no row names. An empty commit changes
// nothing and no row can name it, since auto evidence refuses one, so it is
// never returned. Every row it is given counts, of any event and at any
// position, since a commit stays accounted for once any record names it; the
// caller passes only rows that fit a form, because an invalid row is no
// record, and of commit rows only those this clone's ledger attests, because a
// commit row that arrived by merge or was written by hand records nothing this
// clone did. A commit= or integrated= value names a commit when it is at least
// four hex characters and starts that commit's sha and no other's; a patch-id=
// value names the commits with that patch-id; and a row's base= and head= pair
// names the commits of base..head, which inRange lists. A no-commit verify
// cell quotes a failing command and its output, so the words of that quote
// name no commit, even ones that read as these pairs. inRange is called only
// while some commit is still unnamed.
func unaccountedCommits(commits []rangeCommit, rows []trailRow, workFolder string, inRange func(base, head string) map[string]bool) []string {
	return unnamedCommits(commits, rows, func(commit rangeCommit) bool {
		return len(commit.paths) > 0 && !onlyUnder(commit.paths, workFolder)
	}, inRange)
}

// unnamedCommits returns the shas of the commits, in their order, that keep
// reports and that no row names, by the naming rules unaccountedCommits
// documents. A prefix is matched against every commit, kept or not, so a
// value that starts two of them names neither. A quoted no-commit cell has no
// pairs, so it names no commit. Every word of any other cell is read, a bare
// base or head among them, which clears that value: skipping a bare word
// would let an earlier value form a range the cell does not state.
func unnamedCommits(commits []rangeCommit, rows []trailRow, keep func(rangeCommit) bool, inRange func(base, head string) map[string]bool) []string {
	return unnamedCommitsLazy(commits, rows, keep, inRange, nil)
}

// unnamedCommitsLazy is unnamedCommits that invokes ensurePatchIDs at most
// once, and only when at least one kept commit remains unnamed after SHA
// prefix matching and some row carries a patch-id= pair.
func unnamedCommitsLazy(commits []rangeCommit, rows []trailRow, keep func(rangeCommit) bool, inRange func(base, head string) map[string]bool, ensurePatchIDs func()) []string {
	var prefixes []string
	seenPrefix := make(map[string]bool)
	var ranges [][2]string
	patchIDs := make(map[string]bool)
	for _, row := range rows {
		var base, head string
		for _, token := range row.cell.pairs() {
			key, value := token.key, token.value
			switch key {
			case "commit", "integrated":
				if hexAtLeast4(value) {
					lower := strings.ToLower(value)
					if !seenPrefix[lower] {
						seenPrefix[lower] = true
						prefixes = append(prefixes, lower)
					}
				}
			case "patch-id":
				patchIDs[value] = true
			case "base":
				base = value
			case "head":
				head = value
			}
		}
		// Only hex values reach git, so a cell cannot pass it an option.
		if hexAtLeast4(base) && hexAtLeast4(head) {
			ranges = append(ranges, [2]string{base, head})
		}
	}
	exact := make(map[string]int, len(commits))
	maxLen := 0
	for _, commit := range commits {
		exact[commit.sha]++
		if len(commit.sha) > maxLen {
			maxLen = len(commit.sha)
		}
	}
	named := make(map[string]bool)
	for _, value := range prefixes {
		if len(value) >= maxLen {
			if exact[value] == 1 {
				named[value] = true
			}
			continue
		}
		match := ""
		for _, commit := range commits {
			if strings.HasPrefix(commit.sha, value) {
				if match != "" {
					match = ""
					break
				}
				match = commit.sha
			}
		}
		if match != "" {
			named[match] = true
		}
	}
	var openIdx []int
	for i, commit := range commits {
		if !keep(commit) || named[commit.sha] {
			continue
		}
		openIdx = append(openIdx, i)
	}
	if len(openIdx) > 0 && len(patchIDs) > 0 {
		if ensurePatchIDs != nil {
			ensurePatchIDs()
		}
		kept := openIdx[:0]
		for _, i := range openIdx {
			commit := commits[i]
			if commit.patchID != "" && patchIDs[commit.patchID] {
				continue
			}
			kept = append(kept, i)
		}
		openIdx = kept
	}
	open := make([]string, len(openIdx))
	for j, i := range openIdx {
		open[j] = commits[i].sha
	}
	for _, r := range ranges {
		if len(open) == 0 {
			break
		}
		held := inRange(r[0], r[1])
		kept := open[:0]
		for _, sha := range open {
			if !held[sha] {
				kept = append(kept, sha)
			}
		}
		open = kept
	}
	return open
}

// hexAtLeast4 reports whether value is at least four hex digits, the shortest
// abbreviation git accepts.
func hexAtLeast4(value string) bool {
	if len(value) < 4 {
		return false
	}
	for i := 0; i < len(value); i++ {
		c := value[i]
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F') {
			return false
		}
	}
	return true
}

// onlyUnder reports whether every path in paths lies inside folder, a
// repository-relative path with forward slashes. No paths is not "only under":
// a commit that changes nothing is empty, not an artifact commit.
func onlyUnder(paths []string, folder string) bool {
	if len(paths) == 0 || folder == "" {
		return false
	}
	prefix := strings.TrimSuffix(folder, "/") + "/"
	for _, path := range paths {
		if !strings.HasPrefix(path, prefix) {
			return false
		}
	}
	return true
}
