package flow

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
)

// FlowError carries a command exit code and a printable diagnostic.
type FlowError struct {
	Code    int
	Message string
}

func (e *FlowError) Error() string { return e.Message }

func failure(code int, format string, args ...any) *FlowError {
	return &FlowError{code, "flow: " + fmt.Sprintf(format, args...)}
}

type binding struct {
	folder string
	slices []string
}

var folderPart = regexp.MustCompile("^[A-Za-z0-9._-]+$")
var sliceID = regexp.MustCompile("^[Ss][0-9]+$")

func validateFolder(folder string) *FlowError {
	for part := range strings.SplitSeq(folder, "/") {
		// Win32 trims final dots and interprets device names independently
		// of the containing directory. Neither can identify a unique folder.
		alias := runtime.GOOS == "windows" && (strings.HasSuffix(part, ".") || !filepath.IsLocal(part))
		if alias || !folderPart.MatchString(part) || part == "." || part == ".." || strings.EqualFold(part, ".git") {
			return failure(2, "invalid work folder %q", folder)
		}
	}
	return nil
}

func parseBinding(value string) (binding, *FlowError) {
	folder, list, hasSlices := strings.Cut(value, "#")
	if e := validateFolder(folder); e != nil {
		return binding{}, e
	}
	b := binding{folder: folder}
	if hasSlices {
		seen := map[string]bool{}
		for id := range strings.SplitSeq(list, ",") {
			if !sliceID.MatchString(id) {
				return binding{}, failure(2, "invalid slice %q", id)
			}
			id = strings.ToUpper(id)
			if !seen[id] {
				b.slices = append(b.slices, id)
				seen[id] = true
			}
		}
	}
	return b, nil
}

type folderPaths struct{ live, approved, approvedRoot, folder, top string }

const foldFolders = runtime.GOOS == "windows" || runtime.GOOS == "darwin"

func inside(base, path string) bool {
	rel, err := filepath.Rel(base, path)
	return err == nil && filepath.IsLocal(rel)
}

type directoryTree struct {
	root    string
	private bool
	exclude []string
}

// walk checks every existing ancestor before creating its child. The root
// itself is physical so links above the checkout or common directory are fine.
func (d directoryTree) walk(relative string, create bool) (string, *FlowError) {
	path := d.root
	for part := range strings.SplitSeq(relative, "/") {
		path = filepath.Join(path, part)
		for _, gitDir := range d.exclude {
			if inside(gitDir, path) {
				return "", failure(2, "work folder is inside a Git directory: %s", path)
			}
		}
		info, err := os.Lstat(path)
		if os.IsNotExist(err) {
			if !create {
				return filepath.Join(d.root, relative), nil
			}
			if err = os.Mkdir(path, 0o700); err != nil && !os.IsExist(err) {
				return "", failure(1, "create directory: %v", err)
			}
			info, err = os.Lstat(path)
		}
		if err != nil || !info.IsDir() || redirected(info) {
			return "", failure(2, "unsafe directory: %s", path)
		}
		real, plain := physicalDir(path)
		if !plain || !inside(d.root, real) {
			return "", failure(2, "unsafe directory: %s", path)
		}
		for _, gitDir := range d.exclude {
			if inside(gitDir, real) {
				return "", failure(2, "work folder is inside a Git directory: %s", real)
			}
		}
		if d.private && create && runtime.GOOS != "windows" {
			if err := os.Chmod(path, 0o700); err != nil {
				return "", failure(1, "set directory mode: %v", err)
			}
		}
	}
	return path, nil
}

func (v *repoView) cloneRoot(create bool) (string, *FlowError) {
	if v.top() == "" || v.common() == "" {
		return "", failure(2, "no Git worktree")
	}
	common, _ := physicalDir(v.common())
	if common == "" {
		return "", failure(2, "cannot resolve common Git directory")
	}
	tree := directoryTree{root: common, private: true}
	for _, name := range []string{"", "agentics", "agentics/approved", "agentics/locks", "agentics/work"} {
		path := common
		if name != "" {
			var e *FlowError
			path, e = tree.walk(name, create)
			if e != nil {
				return "", e
			}
		}
		if runtime.GOOS == "windows" {
			if _, err := os.Lstat(path); os.IsNotExist(err) {
				continue
			}
			if !ownedByCurrentUser(path) {
				return "", failure(2, "clone-local directory is not owned by the current user")
			}
		}
	}
	return filepath.Join(common, "agentics"), nil
}

// regularFile rejects redirected files and special devices before any open.
func regularFile(path string) (bool, *FlowError) {
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return false, nil
	}
	if err != nil {
		return false, failure(1, "inspect file: %v", err)
	}
	if redirected(info) || !info.Mode().IsRegular() {
		return false, failure(2, "unsafe file: %s", path)
	}
	return true, nil
}

func hasArtifacts(dir string) (bool, *FlowError) {
	found := false
	for _, name := range []string{"intent.md", "spec.md", "plan.md", "brief.md", "divergences.md"} {
		exists, e := regularFile(filepath.Join(dir, name))
		if e != nil {
			return false, e
		}
		found = found || exists
	}
	return found, nil
}

func (v *repoView) resolveFolder(folder string, create bool) (folderPaths, *FlowError) {
	if e := validateFolder(folder); e != nil {
		return folderPaths{}, e
	}
	base, e := v.cloneRoot(create)
	if e != nil {
		return folderPaths{}, e
	}
	mode, err := v.storage()
	if err != nil {
		return folderPaths{}, &FlowError{2, err.Error()}
	}
	top, _ := physicalDir(v.root())
	gitDir, _ := physicalDir(v.gitDirText)
	if top == "" || gitDir == "" {
		return folderPaths{}, failure(2, "cannot resolve Git paths")
	}
	committed := directoryTree{root: top, exclude: []string{filepath.Dir(base), gitDir}}
	local := directoryTree{root: filepath.Join(base, "work"), private: true}
	approved := directoryTree{root: filepath.Join(base, "approved"), private: true}
	saved, e := approved.walk(folder, false)
	if e != nil {
		return folderPaths{}, e
	}
	a, e := committed.walk(folder, false)
	if e != nil {
		return folderPaths{}, e
	}
	b, e := local.walk(folder, false)
	if e != nil {
		return folderPaths{}, e
	}
	inRepo, e := hasArtifacts(a)
	if e != nil {
		return folderPaths{}, e
	}
	inLocal, e := hasArtifacts(b)
	if e != nil {
		return folderPaths{}, e
	}
	if inRepo && inLocal {
		return folderPaths{}, failure(2, "work folder exists in both %s and %s", a, b)
	}
	tree := committed
	if inLocal || !inRepo && mode == storageLocal {
		tree = local
	}
	live, e := tree.walk(folder, create)
	if e != nil {
		return folderPaths{}, e
	}
	return folderPaths{live, saved, approved.root, folder, top}, nil
}

// activeBindings ignores stale config only after confirming which local
// branches still exist. A branch name may itself contain dots.
func (v *repoView) activeBindings() (map[string]binding, *FlowError) {
	refs, err := runGit(v.dir, nil, "for-each-ref", "--format=%(refname:strip=2)", "refs/heads/")
	if err != nil {
		return nil, failure(1, "list local branches: %v", err)
	}
	active := map[string]bool{}
	for _, branch := range splitTrimLines(string(refs)) {
		active[branch] = true
	}
	data, err := runGit(v.dir, nil, "config", "--local", "--null", "--get-regexp", "^branch\\..*\\.agentics-flow$")
	var exit *exec.ExitError
	if err != nil && (!errors.As(err, &exit) || exit.ExitCode() != 1) {
		return nil, failure(1, "read bindings: %v", err)
	}
	bindings := map[string]binding{}
	for rec := range strings.SplitSeq(string(data), "\x00") {
		key, value, _ := strings.Cut(rec, "\n")
		branch := strings.TrimSuffix(strings.TrimPrefix(key, "branch."), ".agentics-flow")
		if !active[branch] {
			continue
		}
		if _, exists := bindings[branch]; exists {
			return nil, failure(2, "multiple bindings for %s", branch)
		}
		b, e := parseBinding(value)
		if e != nil {
			return nil, e
		}
		bindings[branch] = b
	}
	return bindings, nil
}

// ValidateSlices checks the selected IDs against the live plan under both locks.
// It may reorder the IDs in place to reflect plan order.
type ValidateSlices func(planPath string, ids []string) *FlowError

type boundAction func(binding, folderPaths) *FlowError

func sameFolder(a, b string) bool { return a == b || foldFolders && strings.EqualFold(a, b) }

func (b binding) value() string {
	if len(b.slices) == 0 {
		return b.folder
	}
	return b.folder + "#" + strings.Join(b.slices, ",")
}

type branchState struct {
	branch, base string
	active       map[string]binding
}

// withBindings keeps the registry stable until the folder lock has been
// released. All config reads and writes for a mutation go through this scope.
func (v *repoView) withBindings(fn func(branchState) *FlowError) *FlowError {
	base, e := v.cloneRoot(true)
	if e != nil {
		return e
	}
	lock, e := acquireLock(filepath.Join(base, "locks", "bindings.lock"), realClock)
	if e != nil {
		return e
	}
	defer lock.release()
	branch := v.branch()
	if branch == "" {
		return failure(2, "detached HEAD")
	}
	// Git may disambiguate a tag of the same name as heads/<branch>.
	if strings.HasPrefix(branch, "heads/") {
		branch = strings.TrimPrefix(gitText(v.dir, "symbolic-ref", "--quiet", "HEAD"), "refs/heads/")
		if branch == "" {
			return failure(2, "detached HEAD")
		}
	}
	if isDefaultBranch(branch, v.defaultRef()) {
		return failure(2, "cannot mutate flow on default branch %s", branch)
	}
	active, e := v.activeBindings()
	if e != nil {
		return e
	}
	return fn(branchState{branch, base, active})
}

func (s branchState) lockFolder(folder string) (*fileLock, *FlowError) {
	return acquireLock(filepath.Join(s.base, "locks", folderLockName(folder)), realClock)
}

func (s branchState) checkCollision(b binding) *FlowError {
	for name, other := range s.active {
		if name == s.branch || !sameFolder(b.folder, other.folder) {
			continue
		}
		if b.folder != other.folder {
			return failure(2, "folder spelling conflicts with %s on %s", other.folder, name)
		}
		for _, id := range b.slices {
			if slices.Contains(other.slices, id) {
				return failure(2, "slice %s is already bound to %s", id, name)
			}
		}
	}
	return nil
}

func checkSpelling(root, folder string) *FlowError {
	if !foldFolders {
		return nil
	}
	for part := range strings.SplitSeq(folder, "/") {
		entries, err := os.ReadDir(root)
		if os.IsNotExist(err) {
			break
		}
		if err != nil {
			return failure(1, "check folder spelling: %v", err)
		}
		for _, entry := range entries {
			if part != entry.Name() && strings.EqualFold(part, entry.Name()) {
				return failure(2, "folder spelling %q differs from %q", part, entry.Name())
			}
		}
		root = filepath.Join(root, part)
	}
	return nil
}

func (v *repoView) enter(value string, validate ValidateSlices) *FlowError {
	b, e := parseBinding(value)
	if e != nil {
		return e
	}
	return v.mutate(&b, validate, nil)
}

func (v *repoView) withBound(validate ValidateSlices, fn boundAction) *FlowError {
	return v.mutate(nil, validate, fn)
}

func (v *repoView) mutate(request *binding, validate ValidateSlices, fn boundAction) *FlowError {
	return v.withBindings(func(s branchState) *FlowError {
		b, ok := s.active[s.branch]
		if request != nil {
			b = *request
		} else if !ok {
			return failure(2, "no active flow bound to %s", s.branch)
		}
		if e := s.checkCollision(b); e != nil {
			return e
		}
		lock, e := s.lockFolder(b.folder)
		if e != nil {
			return e
		}
		defer lock.release()
		p, e := v.resolveFolder(b.folder, false)
		if e != nil {
			return e
		}
		if request != nil {
			for _, root := range []string{p.top, filepath.Join(s.base, "work"), p.approvedRoot} {
				if e := checkSpelling(root, b.folder); e != nil {
					return e
				}
			}
		}
		if len(b.slices) > 0 {
			if validate == nil {
				return failure(2, "slice validation required")
			}
			if e := validate(filepath.Join(p.live, "plan.md"), b.slices); e != nil {
				return e
			}
		}
		if request == nil {
			return fn(b, p)
		}
		if _, e = v.resolveFolder(b.folder, true); e != nil {
			return e
		}
		if _, err := runGit(v.dir, nil, "config", "--local", "branch."+s.branch+".agentics-flow", b.value()); err != nil {
			return failure(1, "set binding: %v", err)
		}
		return nil
	})
}

// Close releases the current branch's binding. A discarded approval stays
// available until its last active branch is closed.
func (v *repoView) Close(discard bool) (string, *FlowError) {
	var message string
	e := v.withBindings(func(s branchState) *FlowError {
		b, ok := s.active[s.branch]
		if !ok {
			message = "no active flow bound to " + s.branch
			return nil
		}
		lock, e := s.lockFolder(b.folder)
		if e != nil {
			return e
		}
		defer lock.release()
		for name, other := range s.active {
			if name != s.branch && sameFolder(other.folder, b.folder) {
				discard = false
				break
			}
		}
		if discard {
			if e := discardSnapshots(filepath.Join(s.base, "approved"), b.folder); e != nil {
				return e
			}
		}
		if _, err := runGit(v.dir, nil, "config", "--local", "--unset", "branch."+s.branch+".agentics-flow"); err != nil {
			return failure(1, "unset binding: %v", err)
		}
		message = fmt.Sprintf("closed: %s on %s", b.folder, s.branch)
		return nil
	})
	return message, e
}

func discardSnapshots(base, folder string) *FlowError {
	dir, e := (directoryTree{root: base, private: true}).walk(folder, false)
	if e != nil {
		return e
	}
	entries, err := os.ReadDir(dir)
	if err != nil && !os.IsNotExist(err) {
		return failure(1, "list snapshots: %v", err)
	}
	for _, entry := range entries {
		name := entry.Name()
		prefix, _, temp := strings.Cut(name, ".tmp.")
		if temp && entry.IsDir() {
			continue
		}
		switch prefix {
		case "intent.md", "spec.md", "spec.superseded.md", "brief.md", "plan.md":
		default:
			continue
		}
		if e := removeSnapshot(filepath.Join(dir, name)); e != nil {
			return e
		}
	}
	for path := dir; path != base; path = filepath.Dir(path) {
		err := os.Remove(path)
		if errors.Is(err, os.ErrExist) {
			break
		}
		if err != nil && !os.IsNotExist(err) {
			return failure(1, "prune snapshots: %v", err)
		}
	}
	return nil
}
