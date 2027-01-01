package flow

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
)

// repoView answers the Git facts a flow command needs about the repository of
// one directory. Each fact is resolved at most once per view, and an empty or
// failed answer is kept too, so a directory outside a repository never repeats
// discovery. Building a view starts no Git process; facts are resolved when
// first read.
//
// In standard repositories that the current user owns, without Git environment
// overrides or complex config directives, discovery, ref inspection, and
// unset-config detection read Git metadata files directly with zero
// subprocesses; any other owner, non-standard environment, config, bare
// repository, or reftable layout falls back to Git.
//
// The view holds no fact that a flow command changes during its run: the top
// level, the common directory, the Git directory, the branch name, the default
// branch, the packed refs and the storage setting. A reading that depends on
// HEAD, such as rev-parse of a revision, a range listing or a patch-id, stays a
// direct call, because a command can move HEAD.
//
// A view is not safe for concurrent use.
type repoView struct {
	dir    string
	getenv func(string) string

	discovered, branchDone, refDone, storageDone bool
	resolvedTopDone, resolvedCommonDone          bool
	filesBackendChecked, filesBackend            bool
	localConfigChecked, localConfigHasStorage    bool
	envConfigChecked, envConfigOK                bool
	envConfigSafeDiscovery, envConfigHasStorage  bool

	topText, branchText, refText, commonText, gitDirText, storageText string
	resolvedTopText, resolvedCommonText                               string
	storageErr                                                        error

	packedRead, packedOK, packedSorted bool
	packed                             []byte

	// native reports that discoverFast found the repository, so that the
	// files on disk also tell which directories belong to it.
	native bool
	held   map[string]bool

	// Startup alone needs the exact local binding and storage values during
	// discovery. CLI commands ask Git for the full binding registry.
	startup *startupConfig
}

// newRepoView returns the view of the repository holding dir. getenv supplies
// FLOW_STORAGE for the storage setting.
func newRepoView(dir string, getenv func(string) string) *repoView {
	return &repoView{dir: dir, getenv: getenv}
}

// discover resolves topText, commonText, and gitDirText once, trying the
// pure-Go filesystem fast path before falling back to a single combined
// git rev-parse invocation.
func (v *repoView) discover() {
	if v.discovered {
		return
	}
	v.discovered = true
	if v.discoverFast() {
		return
	}
	v.discoverWithGit()
}

// discoverWithGit resolves repository directories via one rev-parse call,
// falling back to --git-common-dir --git-dir alone when inside a bare
// repository or .git directory where --show-toplevel is rejected.
func (v *repoView) discoverWithGit() {
	// Git answers relative to the directory it runs in, whose parent is not the
	// one a link to it lies in.
	base := v.dir
	if physical, _ := physicalDir(v.dir); physical != "" {
		base = physical
	}
	out, err := runGit(v.dir, nil, "rev-parse", "--show-toplevel", "--git-common-dir", "--git-dir")
	if err == nil {
		lines := splitTrimLines(string(out))
		if len(lines) >= 3 {
			v.topText = lines[0]
			v.commonText = cleanGitPath(base, lines[1])
			v.gitDirText = cleanGitPath(base, lines[2])
			return
		}
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) && bytes.Contains(exit.Stderr, []byte("work tree")) {
		out2, err2 := runGit(v.dir, nil, "rev-parse", "--git-common-dir", "--git-dir")
		if err2 == nil {
			lines := splitTrimLines(string(out2))
			if len(lines) >= 2 {
				v.commonText = cleanGitPath(base, lines[0])
				v.gitDirText = cleanGitPath(base, lines[1])
			}
		}
	}
}

func splitTrimLines(s string) []string {
	s = strings.TrimRight(s, "\r\n")
	if s == "" {
		return nil
	}
	lines := strings.Split(s, "\n")
	for i := range lines {
		lines[i] = strings.TrimSuffix(lines[i], "\r")
	}
	return lines
}

func cleanGitPath(base, raw string) string {
	if raw == "" {
		return ""
	}
	p := filepath.FromSlash(raw)
	if !filepath.IsAbs(p) {
		p = filepath.Join(base, p)
	}
	return filepath.Clean(p)
}

// plainGitEnviron reports whether environ holds no GIT_ variable but ones known
// to leave discovery, configuration and refs as the files on disk state them.
// Git keeps adding variables, so an unknown one, even an empty one, counts as a
// change of Git's answer.
func plainGitEnviron(environ []string) bool {
	for _, entry := range environ {
		name, _, _ := strings.Cut(entry, "=")
		// Windows finds a variable whatever its letter case.
		name = strings.ToUpper(name)
		if !strings.HasPrefix(name, "GIT_") {
			continue
		}
		switch name {
		case "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_GLOBAL":
			// scanEnvGitConfigs reads the files these name.
			continue
		case "GIT_EDITOR", "GIT_SEQUENCE_EDITOR", "GIT_PAGER", "GIT_ASKPASS", "GIT_TERMINAL_PROMPT",
			"GIT_SSH", "GIT_SSH_COMMAND", "GIT_OPTIONAL_LOCKS", "GIT_MERGE_AUTOEDIT", "GIT_INSTALL_ROOT":
			continue
		}
		if strings.HasPrefix(name, "GIT_AUTHOR_") || strings.HasPrefix(name, "GIT_COMMITTER_") ||
			strings.HasPrefix(name, "GIT_TRACE") || strings.HasPrefix(name, "GIT_PS1_") {
			continue
		}
		return false
	}
	return true
}

// ownedByCurrentUser is pathOwnedByCurrentUser, held in a variable so that a
// test can stand in for a file of another user.
var ownedByCurrentUser = pathOwnedByCurrentUser

// deviceOf is filesystemOf, held in a variable so that a test can stand in for
// a mount.
var deviceOf = filesystemOf

// discoverFast walks upward from v.dir for a standard .git directory or
// gitdir: pointer file when no Git environment override or discovery-altering
// config directive is active. Returns false whenever Git must be consulted.
func (v *repoView) discoverFast() bool {
	if v.dir == "" || v.getenv == nil || !plainGitEnviron(os.Environ()) {
		return false
	}
	gitBin, err := exec.LookPath("git")
	if err != nil {
		return false
	}
	safeDisc, _, ok := v.checkEnvConfigs(gitBin)
	if !ok || !safeDisc {
		return false
	}
	cur, plain := physicalDir(v.dir)
	device, known := deviceOf(cur)
	if !plain || !known {
		return false
	}
	for {
		// Inside a .git directory or bare repository, --show-toplevel fails
		// while --git-common-dir may succeed (subject to safe.bareRepository).
		if _, err := os.Lstat(filepath.Join(cur, "HEAD")); err == nil {
			return false
		}
		dotGit := filepath.Join(cur, ".git")
		info, err := os.Lstat(dotGit)
		if err != nil {
			if !errors.Is(err, fs.ErrNotExist) {
				return false
			}
			parent := filepath.Dir(cur)
			if parent == cur {
				// Reached filesystem root without finding a repository.
				v.localConfigChecked = true
				v.localConfigHasStorage = false
				return true
			}
			// Git goes no further than the filesystem it started on.
			if above, known := deviceOf(parent); !known || above != device {
				return false
			}
			cur = parent
			continue
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return false
		}
		var gitDir, commonDir string
		if info.IsDir() {
			gitDir = dotGit
			commonDir = dotGit
			// Git follows a commondir file in any Git directory, but only a
			// linked worktree has one.
			if _, err := os.Lstat(filepath.Join(gitDir, "commondir")); !errors.Is(err, fs.ErrNotExist) {
				return false
			}
		} else if info.Mode().IsRegular() {
			target, _, ok := v.startup.readPointer(dotGit, "gitdir: ")
			if !ok {
				return false
			}
			if gitDir, plain = physicalDir(cleanGitPath(cur, target)); !plain {
				return false
			}
			commonDir = gitDir
			target, absent, ok := v.startup.readPointer(filepath.Join(gitDir, "commondir"), "")
			if ok {
				if commonDir, plain = physicalDir(cleanGitPath(gitDir, target)); !plain {
					return false
				}
			} else if !absent {
				return false
			}
		} else {
			return false
		}
		// Git refuses a repository when another user owns one of these paths and
		// safe.directory does not allow it. Everything read below, the approval
		// ledger included, is the owner's to forge, so Git decides about any path
		// that is not plainly the current user's.
		checked := []string{cur, gitDir}
		if gitDir != dotGit {
			checked = append(checked, dotGit)
		}
		for _, path := range checked {
			if !ownedByCurrentUser(path) {
				return false
			}
		}
		// Git takes a directory for a repository only when it holds a HEAD it can
		// read, objects and refs, and otherwise walks on.
		branch, ok := v.startup.readHead(gitDir)
		if !ok {
			return false
		}
		for _, name := range []string{"objects", "refs"} {
			if info, err := os.Stat(filepath.Join(commonDir, name)); err != nil || !info.IsDir() {
				return false
			}
		}
		if _, err := os.Stat(filepath.Join(commonDir, "reftable")); err == nil {
			return false
		}
		config := filepath.Join(commonDir, "config")
		var cfgData []byte
		if v.startup != nil {
			if cfgData, _, ok = v.startup.readPlainFile(config); !ok {
				return false
			}
			v.startup.branch = branch
			v.startup.envStorage, v.startup.storage = v.startup.storage, ""
		} else {
			cfgData, err = os.ReadFile(config)
			if err != nil && !errors.Is(err, fs.ErrNotExist) {
				return false
			}
		}
		facts := scanGitConfig(cfgData, v.startup)
		if !facts.plainDiscovery || !facts.plainRefs {
			return false
		}
		if facts.worktreeConfig && !v.startup.readWorktreeConfig(gitDir) {
			return false
		}
		v.topText = filepath.ToSlash(cur)
		v.commonText = filepath.Clean(commonDir)
		v.gitDirText = filepath.Clean(gitDir)
		v.localConfigChecked = true
		v.localConfigHasStorage = facts.mayHoldStorage
		v.native = true
		return true
	}
}

// checkEnvConfigs inspects system and global Git config files once per view.
func (v *repoView) checkEnvConfigs(gitBin string) (safeDiscovery, hasStorage, ok bool) {
	if v.envConfigChecked {
		return v.envConfigSafeDiscovery, v.envConfigHasStorage, v.envConfigOK
	}
	v.envConfigChecked = true
	safeDisc, hasStor, valid := scanEnvGitConfigs(gitBin, v.getenv, v.startup)
	v.envConfigSafeDiscovery = safeDisc
	v.envConfigHasStorage = hasStor
	v.envConfigOK = valid
	return safeDisc, hasStor, valid
}

// scanEnvGitConfigs scans the system and global Git configuration files
// that Git would read for the current environment. If any config path cannot
// be determined reliably or fails to read, ok is false so callers fall back
// to Git.
func scanEnvGitConfigs(gitBin string, getenv func(string) string, startup *startupConfig) (safeDiscovery, hasStorage, ok bool) {
	if getenv == nil {
		return false, true, false
	}
	safeDiscovery = true
	scanFile := func(path string, mustExist bool) bool {
		// Git reads a relative path below the directory it runs in, not below
		// that of this process.
		if !filepath.IsAbs(path) {
			return false
		}
		data, err := startup.readFile(path)
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) && !mustExist {
				return true
			}
			return false
		}
		facts := scanGitConfig(data, startup)
		safeDiscovery = safeDiscovery && facts.plainDiscovery
		hasStorage = hasStorage || facts.mayHoldStorage
		return true
	}

	// System config.
	skipSystem := false
	if nosys := getenv("GIT_CONFIG_NOSYSTEM"); nosys != "" {
		switch strings.ToLower(nosys) {
		case "1", "true", "yes":
			skipSystem = true
		case "0", "false", "no":
		default:
			return false, true, false
		}
	}
	paths, known := systemGitConfigPaths(gitBin, skipSystem, getenv("GIT_CONFIG_SYSTEM"), getenv)
	if !known {
		return false, true, false
	}
	for _, p := range paths {
		if !scanFile(p.path, p.mustExist) {
			return false, true, false
		}
	}

	// Global config.
	if globPath := getenv("GIT_CONFIG_GLOBAL"); globPath != "" {
		if globPath != os.DevNull {
			if !scanFile(globPath, true) {
				return false, true, false
			}
		}
	} else {
		homes := gitHomeDirs(getenv)
		if len(homes) == 0 {
			return false, true, false
		}
		// One file too many costs a call to Git at most, so every place Git may
		// choose between is read.
		var paths []string
		for _, home := range homes {
			paths = append(paths, filepath.Join(home, ".config", "git", "config"), filepath.Join(home, ".gitconfig"))
		}
		if xdg := getenv("XDG_CONFIG_HOME"); xdg != "" {
			paths = append(paths, filepath.Join(xdg, "git", "config"))
		}
		if data := getenv("APPDATA"); data != "" && runtime.GOOS == "windows" {
			paths = append(paths, filepath.Join(data, "Git", "config"))
		}
		for _, path := range paths {
			if !scanFile(path, false) {
				return false, true, false
			}
		}
	}
	return safeDiscovery, hasStorage, true
}

type configCandidate struct {
	path      string
	mustExist bool
}

// xcodeSelectLink is the symlink xcode-select writes for the active developer
// directory on macOS, held in a variable so tests can stand in for it.
var xcodeSelectLink = "/var/db/xcode_select_link"

// systemGitConfigPaths returns the system-level Git configuration files that
// gitBin reads. On macOS, Apple Git always reads <devDir>/usr/share/git-core/gitconfig
// whenever GIT_CONFIG_NOSYSTEM is unset or false, even when GIT_CONFIG_SYSTEM
// is set (including /dev/null).
func systemGitConfigPaths(gitBin string, skipSystem bool, sysPath string, getenv func(string) string) ([]configCandidate, bool) {
	return systemGitConfigPathsForOS(runtime.GOOS, gitBin, skipSystem, sysPath, getenv)
}

func systemGitConfigPathsForOS(goos, gitBin string, skipSystem bool, sysPath string, getenv func(string) string) ([]configCandidate, bool) {
	if skipSystem {
		if goos == "darwin" && resolvedPath(gitBin) == "/usr/bin/git" && getenv("DEVELOPER_DIR") != "" {
			// Even with GIT_CONFIG_NOSYSTEM, /usr/bin/git still dispatches through
			// DEVELOPER_DIR and fails if it is relative, missing, or unreadable.
			if _, ok := darwinDeveloperDir(getenv); !ok {
				return nil, false
			}
		}
		return nil, true
	}
	if goos == "windows" {
		if sysPath != "" {
			if sysPath == os.DevNull {
				return nil, true
			}
			return []configCandidate{{path: sysPath, mustExist: true}}, true
		}
		resolved := resolvedPath(gitBin)
		var paths []configCandidate
		if pd := getenv("ProgramData"); pd != "" {
			paths = append(paths, configCandidate{path: filepath.Join(pd, "Git", "config")})
		}
		dir := filepath.Dir(resolved)
		base := strings.ToLower(filepath.Base(dir))
		parent := filepath.Dir(dir)
		parentBase := strings.ToLower(filepath.Base(parent))
		switch {
		case base == "cmd" || (base == "bin" && parentBase != "mingw64" && parentBase != "mingw32"):
			paths = append(paths, configCandidate{path: filepath.Join(parent, "etc", "gitconfig"), mustExist: true})
			return paths, true
		case base == "bin" && (parentBase == "mingw64" || parentBase == "mingw32"):
			paths = append(paths,
				configCandidate{path: filepath.Join(parent, "etc", "gitconfig")},
				configCandidate{path: filepath.Join(filepath.Dir(parent), "etc", "gitconfig")},
			)
			// At least one etc/gitconfig must exist for a standard Git for Windows layout.
			found := false
			for _, c := range paths {
				if _, err := os.Stat(c.path); err == nil {
					found = true
					break
				}
			}
			return paths, found
		}
		return nil, false
	}
	resolved := resolvedPath(gitBin)
	if goos == "darwin" {
		var extra, defaults []configCandidate
		switch {
		case strings.HasPrefix(resolved, "/opt/homebrew/"):
			defaults = []configCandidate{{path: "/opt/homebrew/etc/gitconfig"}, {path: "/etc/gitconfig"}}
		case strings.HasPrefix(resolved, "/usr/local/bin/") || strings.HasPrefix(resolved, "/usr/local/Cellar/git/"):
			defaults = []configCandidate{{path: "/usr/local/etc/gitconfig"}, {path: "/etc/gitconfig"}}
		case resolved == "/usr/bin/git":
			devDir, ok := darwinDeveloperDir(getenv)
			if !ok {
				return nil, false
			}
			extra = []configCandidate{{path: filepath.Join(devDir, "usr", "share", "git-core", "gitconfig")}}
			defaults = []configCandidate{{path: "/etc/gitconfig"}}
		default:
			devDir, ok := directAppleGitDeveloperDir(gitBin, resolved)
			if !ok {
				return nil, false
			}
			extra = []configCandidate{{path: path.Join(devDir, "usr", "share", "git-core", "gitconfig")}}
			defaults = []configCandidate{{path: "/etc/gitconfig"}}
		}
		if sysPath != "" {
			if sysPath != "/dev/null" {
				extra = append(extra, configCandidate{path: sysPath, mustExist: true})
			}
			return extra, true
		}
		return append(extra, defaults...), true
	}
	if sysPath != "" {
		if sysPath == "/dev/null" {
			return nil, true
		}
		return []configCandidate{{path: sysPath, mustExist: true}}, true
	}
	switch {
	case resolved == "/usr/bin/git":
		return []configCandidate{{path: "/etc/gitconfig"}}, true
	case strings.HasPrefix(resolved, "/usr/local/bin/"):
		return []configCandidate{{path: "/usr/local/etc/gitconfig"}, {path: "/etc/gitconfig"}}, true
	case strings.HasPrefix(resolved, "/opt/homebrew/"):
		return []configCandidate{{path: "/opt/homebrew/etc/gitconfig"}, {path: "/etc/gitconfig"}}, true
	}
	return nil, false
}

// darwinDeveloperDir resolves the active macOS developer directory that
// /usr/bin/git dispatches into. It returns ok=false whenever the target cannot
// be proven unambiguously, so callers fail closed to exec git.
func darwinDeveloperDir(getenv func(string) string) (string, bool) {
	// xcrun lookup overrides can redirect /usr/bin/git outside <devDir>/usr/bin/git.
	for _, key := range []string{
		"TOOLCHAINS",
		"XCODE_DEVELOPER_USR_PATH",
		"EXTERNAL_TOOLCHAINS_DIR",
		"XCODE_OVERRIDING_SDKS_DIRECTORY",
		"xcrun_db",
	} {
		if getenv(key) != "" {
			return "", false
		}
	}
	devDir := getenv("DEVELOPER_DIR")
	if devDir == "" {
		target, err := os.Readlink(xcodeSelectLink)
		if err != nil || !filepath.IsAbs(target) {
			return "", false
		}
		devDir = target
	} else if !filepath.IsAbs(devDir) {
		return "", false
	}
	devDir = filepath.Clean(devDir)
	// xcode-select accepts an Xcode .app bundle path (e.g. /Applications/Xcode.app)
	// and automatically resolves it to <path>/Contents/Developer when present.
	bundleDev := filepath.Join(devDir, "Contents", "Developer")
	if info, err := os.Stat(bundleDev); err == nil {
		if info.IsDir() {
			devDir = bundleDev
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return "", false
	}
	// Require a regular git binary inside the resolved developer directory so
	// invalid, missing, unreadable, or symlink-redirected paths fail closed.
	info, err := os.Lstat(filepath.Join(devDir, "usr", "bin", "git"))
	if err != nil || !info.Mode().IsRegular() {
		return "", false
	}
	return devDir, true
}

// directAppleGitDeveloperDir returns the macOS developer directory when gitBin
// directly invokes Apple's Command Line Tools or Xcode Git binary (not the
// /usr/bin/git xcselect shim and not symlinked into another prefix, which
// would shift Apple Git's runtime-prefix share/git-core/gitconfig lookup).
func directAppleGitDeveloperDir(gitBin, resolved string) (string, bool) {
	var devDir string
	switch {
	case resolved == "/Library/Developer/CommandLineTools/usr/bin/git":
		devDir = "/Library/Developer/CommandLineTools"
	case strings.HasPrefix(resolved, "/Applications/") && strings.HasSuffix(resolved, ".app/Contents/Developer/usr/bin/git"):
		app := strings.TrimPrefix(resolved, "/Applications/")
		app = strings.TrimSuffix(app, ".app/Contents/Developer/usr/bin/git")
		if app == "" || strings.Contains(app, "/") {
			return "", false
		}
		devDir = strings.TrimSuffix(resolved, "/usr/bin/git")
	default:
		return "", false
	}
	// Apple Git computes share/git-core/gitconfig from the invoked binary path
	// (via RUNTIME_PREFIX), not the symlink target. Only accept an invocation
	// whose prefix resolves to the same <devDir>/usr directory.
	if clean := path.Clean(gitBin); clean != resolved {
		prefix := path.Dir(path.Dir(clean))
		if resolvedPath(prefix) != path.Join(devDir, "usr") {
			return "", false
		}
	}
	return devDir, true
}

// gitHomeDirs returns the directories Git may take for the user's home: HOME,
// and on Windows, where Git looks further only when HOME is unset, the home
// drive's directory if it exists, else the user profile.
func gitHomeDirs(getenv func(string) string) []string {
	if home := getenv("HOME"); home != "" || runtime.GOOS != "windows" {
		if home == "" {
			return nil
		}
		return []string{home}
	}
	var homes []string
	if drive, path := getenv("HOMEDRIVE"), getenv("HOMEPATH"); drive != "" && path != "" {
		homes = append(homes, drive+path)
	}
	if profile := getenv("USERPROFILE"); profile != "" && !slices.Contains(homes, profile) {
		homes = append(homes, profile)
	}
	return homes
}

// gitConfigFacts is what a configuration file leaves open. The zero value is
// the answer for a file inspectGitConfig does not read as Git would.
type gitConfigFacts struct {
	// plainDiscovery: no setting in the file changes where Git finds the
	// repository or whether it accepts it.
	plainDiscovery bool
	// plainRefs: the file names neither a ref format nor an object format.
	plainRefs bool
	// mayHoldStorage: the file, or another one it makes Git read, may set
	// agentics.flowStorage.
	mayHoldStorage bool
	// Only startup follows an explicit repository-level worktreeConfig.
	worktreeConfig bool
}

// startupConfig captures only values the hint can use without asking Git.
// Only the common config scan has a branch, so only it can supply a binding.
type startupConfig struct {
	branch, binding, storage, envStorage string
	budget                               *startupBudget
}

// readWorktreeConfig scans a separate scope so a single assignment overrides
// common storage while duplicate assignments within either file stay invalid.
func (s *startupConfig) readWorktreeConfig(gitDir string) bool {
	data, absent, ok := s.readPlainFile(filepath.Join(gitDir, "config.worktree"))
	if !ok {
		return absent
	}
	var worktree startupConfig
	facts := scanGitConfig(data, &worktree)
	if !facts.plainDiscovery || !facts.plainRefs {
		return false
	}
	if worktree.storage != "" {
		s.storage = worktree.storage
	}
	return true
}

// startupBinding settles discovery and storage before resolveFolder reads
// either cached fact. Any uncertainty here must suppress the optional hint,
// since the CLI's Git fallbacks are too expensive for session startup.
func (v *repoView) startupBinding() (binding, bool) {
	cfg := &startupConfig{budget: newStartupBudget()}
	v.startup = cfg
	if !v.discoverFast() || !v.native || cfg.branch == "" || cfg.binding == "" {
		return binding{}, false
	}
	v.discovered = true
	if _, state := v.readRef("refs/heads/" + cfg.branch); state != refHeld || !v.shortensTo("refs/heads/", cfg.branch) {
		return binding{}, false
	}
	ref, ok := v.defaultRefFast()
	if !ok || isDefaultBranch(cfg.branch, ref) {
		return binding{}, false
	}
	b, err := parseBinding(cfg.binding)
	if err != nil {
		return binding{}, false
	}
	value := cfg.storage
	if value == "" {
		value = cfg.envStorage
	}
	v.setStorage(value)
	return b, v.storageErr == nil
}

// record accepts a single explicit assignment, optionally quoted as Git does
// for a slice binding containing '#'. Escapes and mixed quoting are ambiguous
// here and are rejected by the binding and storage validators.
func (s *startupConfig) record(section, subsection, key, raw string) bool {
	var dst *string
	switch {
	case section == "branch" && key == "agentics-flow" && s.branch != "" && subsection == `"`+s.branch+`"`:
		dst = &s.binding
	case section == "agentics" && subsection == "" && key == "flowstorage":
		dst = &s.storage
	default:
		return true
	}
	if len(raw) >= 2 && raw[0] == '"' && raw[len(raw)-1] == '"' {
		raw = raw[1 : len(raw)-1]
	}
	if *dst != "" || raw == "" {
		return false
	}
	*dst = raw
	return true
}

func inspectGitConfig(data []byte) gitConfigFacts {
	return scanGitConfig(data, nil)
}

// scanGitConfig reads only plain forms: a section header alone on its line, a
// key with a value, a key alone, and comments. Git refuses a file for an error
// in any line, so a line in no plain form leaves everything open.
func scanGitConfig(data []byte, startup *startupConfig) gitConfigFacts {
	unread := gitConfigFacts{mayHoldStorage: true}
	facts := gitConfigFacts{plainDiscovery: true, plainRefs: true}
	var section, subsection string
	var seenWorktreeConfig bool
	for raw := range bytes.SplitSeq(data, []byte{'\n'}) {
		line := strings.TrimLeft(string(bytes.TrimSuffix(raw, []byte{'\r'})), " \t")
		if line == "" || line[0] == '#' || line[0] == ';' {
			continue
		}
		if strings.ContainsAny(line, "\r\x00") {
			return unread
		}
		if line[0] == '[' {
			name, sub, ok := configSection(line)
			if !ok {
				return unread
			}
			section, subsection = name, sub
			if section == "include" || section == "includeif" {
				facts.plainDiscovery, facts.mayHoldStorage = false, true
			}
			continue
		}
		key, value, rawValue, ok := configSetting(line)
		if !ok || section == "" {
			return unread
		}
		if startup != nil && !startup.record(section, subsection, key, rawValue) {
			return unread
		}
		switch section + "." + key {
		case "core.bare":
			facts.plainDiscovery = facts.plainDiscovery && value == "false"
		case "core.repositoryformatversion":
			facts.plainDiscovery = facts.plainDiscovery && (value == "0" || value == "1")
		case "core.worktree", "safe.barerepository":
			facts.plainDiscovery = false
		case "extensions.partialclone":
		case "extensions.preciousobjects":
			if !gitBoolean(value) {
				facts.plainDiscovery, facts.plainRefs, facts.mayHoldStorage = false, false, true
			}
		case "extensions.worktreeconfig":
			if startup != nil && startup.branch != "" {
				if seenWorktreeConfig || subsection != "" || rawValue == "" {
					return unread
				}
				seenWorktreeConfig = true
				switch value {
				case "true", "yes", "on", "1":
					facts.worktreeConfig = true
				case "false":
				default:
					return unread
				}
			} else if value != "false" {
				facts.plainDiscovery, facts.mayHoldStorage = false, true
			}
		case "agentics.flowstorage":
			facts.mayHoldStorage = true
		default:
			// An extension changes the repository format, and Git refuses the
			// repository over one it does not know.
			if section == "extensions" {
				facts.plainDiscovery = false
				facts.plainRefs = facts.plainRefs && key != "refstorage" && key != "objectformat"
			}
		}
	}
	return facts
}

// gitBoolean reports whether value is one of the plain spellings Git reads as a
// boolean.
func gitBoolean(value string) bool {
	switch value {
	case "true", "yes", "on", "1", "false", "no", "off", "0":
		return true
	default:
		return false
	}
}

// configSection returns the lower-case section and the case-sensitive
// subsection including its quotes, so even an empty subsection is distinct.
func configSection(line string) (name, subsection string, ok bool) {
	end := 1
	for end < len(line) && configNameByte(line[end]) {
		end++
	}
	name, rest := strings.ToLower(line[1:end]), line[end:]
	if sub := strings.TrimLeft(rest, " \t"); sub != rest {
		quoted, isSub := strings.CutPrefix(sub, "\"")
		text, after, closed := strings.Cut(quoted, "\"")
		if !isSub || !closed || strings.Contains(text, "\\") {
			return "", "", false
		}
		subsection = sub[:len(sub)-len(after)]
		rest = after
	}
	rest, closed := strings.CutPrefix(rest, "]")
	rest = strings.TrimLeft(rest, " \t")
	return name, subsection, closed && name != "" && (rest == "" || rest[0] == '#' || rest[0] == ';')
}

// configSetting splits a setting line into its key, in lower case, and its
// value, in lower case with the comment cut off. A key alone is a true boolean.
// The value is "?" when it holds a quote or an escape. ok is false for a line
// Git continues on the next one, and for one it refuses, which includes a key
// alone with a comment after it.
// raw preserves the case and quoting of an explicit value.
func configSetting(line string) (key, value, raw string, ok bool) {
	end := 0
	for end < len(line) && configNameByte(line[end]) {
		end++
	}
	key = strings.ToLower(line[:end])
	if key == "" || key[0] < 'a' || key[0] > 'z' {
		return "", "", "", false
	}
	rest := strings.TrimLeft(line[end:], " \t")
	if rest == "" {
		return key, "true", "", true
	}
	rest, assigned := strings.CutPrefix(rest, "=")
	if !assigned {
		return "", "", "", false
	}
	quoted, plain := false, true
	stop := len(rest)
scan:
	for i := 0; i < len(rest); i++ {
		switch c := rest[i]; {
		case c == '\\':
			i++
			if i == len(rest) || strings.IndexByte("\"\\nbt", rest[i]) < 0 {
				return "", "", "", false
			}
			plain = false
		case c == '"':
			quoted, plain = !quoted, false
		case !quoted && (c == '#' || c == ';'):
			stop = i
			break scan
		}
	}
	if quoted {
		return "", "", "", false
	}
	raw = strings.Trim(rest[:stop], " \t")
	if !plain {
		return key, "?", raw, true
	}
	return key, strings.ToLower(raw), raw, true
}

// configNameByte reports whether c may stand in a section name or a key.
func configNameByte(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-'
}

// usesFilesRefs reports whether the repository uses Git's standard files ref
// backend and SHA-1: no other format in the environment or the configuration, no
// reftable directory, and a HEAD that readHead reads, which the stub of the
// reftable backend is not. Only the repository's own configuration file can name
// a format, not the files it includes, so this holds for a repository Git had to
// discover too.
func (v *repoView) usesFilesRefs() bool {
	if v.filesBackendChecked {
		return v.filesBackend
	}
	v.filesBackendChecked = true
	v.discover()
	if v.gitDirText == "" || v.commonText == "" {
		return false
	}
	if !plainGitEnviron(os.Environ()) {
		return false
	}
	if _, err := os.Stat(filepath.Join(v.commonText, "reftable")); err == nil {
		return false
	}
	config, err := v.startup.readFile(filepath.Join(v.commonText, "config"))
	if err != nil && !errors.Is(err, fs.ErrNotExist) || !inspectGitConfig(config).plainRefs {
		return false
	}
	_, v.filesBackend = v.startup.readHead(v.gitDirText)
	return v.filesBackend
}

func isFullHexSHA(s string) bool {
	if len(s) != 40 && len(s) != 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

// top returns the repository's top-level directory, or "" outside a repository
// or when Git cannot run.
func (v *repoView) top() string {
	v.discover()
	return v.topText
}

// resolvedTop returns resolvedPath(filepath.FromSlash(v.top())), cached for
// the lifetime of the view.
func (v *repoView) resolvedTop() string {
	if !v.resolvedTopDone {
		v.resolvedTopDone = true
		if top := v.top(); top != "" {
			v.resolvedTopText = resolvedPath(filepath.FromSlash(top))
		}
	}
	return v.resolvedTopText
}

// holds reports whether Git run in dir answers for this view's checkout. A path
// below the top level does not settle that: a submodule or another checkout
// there has its own history. False means only that it is not proven.
func (v *repoView) holds(dir string) bool {
	top := v.top()
	if top == "" || dir == "" {
		return false
	}
	if filepath.ToSlash(dir) == top {
		return true
	}
	held, known := v.held[dir]
	if !known {
		if v.native {
			held = v.holdsNatively(dir)
		} else {
			held = v.holdsByGit(dir)
		}
		if v.held == nil {
			v.held = make(map[string]bool)
		}
		v.held[dir] = held
	}
	return held
}

// holdsNatively walks from dir to the top level as Git does, and finds nothing
// on the way that Git might take for a repository.
func (v *repoView) holdsNatively(dir string) bool {
	top := filepath.FromSlash(v.topText)
	cur, plain := physicalDir(dir)
	device, known := deviceOf(cur)
	if !plain || !known {
		return false
	}
	for cur != top {
		for _, name := range []string{".git", "HEAD"} {
			if _, err := os.Lstat(filepath.Join(cur, name)); !errors.Is(err, fs.ErrNotExist) {
				return false
			}
		}
		parent := filepath.Dir(cur)
		if above, known := deviceOf(parent); parent == cur || !known || above != device {
			return false
		}
		cur = parent
	}
	return true
}

func (v *repoView) holdsByGit(dir string) bool {
	physical, _ := physicalDir(dir)
	lines := splitTrimLines(gitText(dir, "rev-parse", "--show-toplevel", "--git-dir"))
	return physical != "" && len(lines) == 2 && lines[0] == v.topText && cleanGitPath(physical, lines[1]) == v.gitDirText
}

// root returns the directory a relative flow folder resolves against: the top
// level, or the view's directory outside a repository.
func (v *repoView) root() string {
	if top := v.top(); top != "" {
		return filepath.FromSlash(top)
	}
	return v.dir
}

// branch returns the current branch name, or "" for a detached HEAD or outside
// a repository.
func (v *repoView) branch() string {
	if v.branchDone {
		return v.branchText
	}
	v.branchDone = true
	top := v.top()
	if top == "" {
		return ""
	}
	if v.usesFilesRefs() {
		if b, ok := v.startup.readHead(v.gitDirText); ok && (b == "" || v.shortensTo("refs/heads/", b)) {
			v.branchText = b
			return b
		}
	}
	v.branchText = gitText(top, "symbolic-ref", "--quiet", "--short", "HEAD")
	return v.branchText
}

// readHead returns the branch HEAD of gitDir names, or "" when HEAD holds a
// SHA-1 commit. ok is false for a HEAD that is not a regular file in one of the two
// forms Git writes, such as the symbolic link of core.preferSymlinkRefs, which
// opening would follow to the commit of the branch.
func (s *startupConfig) readHead(gitDir string) (branch string, ok bool) {
	data, _, ok := s.readPlainFile(filepath.Join(gitDir, "HEAD"))
	if !ok {
		return "", false
	}
	line := strings.TrimSuffix(string(data), "\n")
	if branch, named := strings.CutPrefix(line, "ref: refs/heads/"); named {
		return branch, plainRefName(branch)
	}
	return "", len(line) == 40 && isFullHexSHA(line)
}

// readPointer returns the path that the file at path names after prefix, as Git
// writes it: one line, with no blank at its ends, which Git would take for a
// part of the path. absent reports that there is no file.
func (s *startupConfig) readPointer(path, prefix string) (target string, absent, ok bool) {
	data, absent, ok := s.readPlainFile(path)
	if !ok {
		return "", absent, false
	}
	target, ok = strings.CutPrefix(strings.TrimSuffix(string(data), "\n"), prefix)
	return target, false, ok && target != "" && target == strings.TrimSpace(target) && !strings.ContainsAny(target, "\r\n")
}

// readPlainFile returns the bytes of the regular file at path. absent reports
// that nothing exists there; a link, a directory or an unreadable file gives
// neither.
func (s *startupConfig) readPlainFile(path string) (data []byte, absent, ok bool) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, errors.Is(err, fs.ErrNotExist), false
	}
	if !info.Mode().IsRegular() {
		return nil, false, false
	}
	data, err = s.readFile(path)
	return data, false, err == nil
}

// plainRefName reports whether name is a ref name, below its refs/heads/ or
// other prefix, that Git accepts and that no filesystem spells in another way.
func plainRefName(name string) bool {
	for part := range strings.SplitSeq(name, "/") {
		if part == "" || part[0] == '.' || strings.HasSuffix(part, ".") || strings.HasSuffix(part, ".lock") || strings.Contains(part, "..") {
			return false
		}
		for i := 0; i < len(part); i++ {
			c := part[i]
			if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.IndexByte("._-+#@=", c) >= 0) {
				return false
			}
		}
	}
	return true
}

// defaultRef returns the default branch: the branch origin/HEAD names, else
// main or master when that local branch exists, else "".
func (v *repoView) defaultRef() string {
	if v.refDone {
		return v.refText
	}
	v.refDone = true
	top := v.top()
	if top == "" {
		return ""
	}
	if v.usesFilesRefs() {
		if ref, ok := v.defaultRefFast(); ok {
			v.refText = ref
			return ref
		}
	}
	if ref := gitText(top, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"); ref != "" {
		v.refText = ref
		return ref
	}
	for _, branch := range []string{"main", "master"} {
		if gitText(top, "show-ref", "--verify", "refs/heads/"+branch) != "" {
			v.refText = branch
			break
		}
	}
	return v.refText
}

// defaultRefFast is defaultRef read from the ref files. ok is false when they
// do not settle the answer, and Git must give it.
func (v *repoView) defaultRefFast() (ref string, ok bool) {
	const remotes = "refs/remotes/"
	data, absent, read := v.startup.readPlainFile(filepath.Join(v.commonText, "refs", "remotes", "origin", "HEAD"))
	if read {
		short, named := strings.CutPrefix(strings.TrimSuffix(string(data), "\n"), "ref: "+remotes)
		// Git shortens the HEAD of a remote to the name of the remote.
		if !named || !plainRefName(short) || strings.HasSuffix(short, "/HEAD") || !v.shortensTo(remotes, short) {
			return "", false
		}
		return short, true
	}
	// Git gives no answer at all while the packed refs are unreadable.
	if _, readable := v.packedRefs(); !absent || !readable {
		return "", false
	}
	for _, branch := range []string{"main", "master"} {
		switch _, state := v.readRef("refs/heads/" + branch); state {
		case refHeld:
			return branch, true
		case refUnclear:
			return "", false
		}
	}
	return "", true
}

// refNamespaces are the prefixes Git tries, in its order, to complete a short
// ref name.
var refNamespaces = []string{"", "refs/", "refs/tags/", "refs/heads/", "refs/remotes/"}

// shortensTo reports whether "git symbolic-ref --short" shortens the ref
// prefix+short to short: no namespace it tries before prefix holds that name
// too, and the ref itself is no symbolic one, which Git would follow to another
// name first. That command asks for no strict check, so a later namespace and
// core.warnAmbiguousRefs change nothing.
func (v *repoView) shortensTo(prefix, short string) bool {
	for _, namespace := range refNamespaces {
		_, state := v.readRef(namespace + short)
		if namespace == prefix {
			return state != refUnclear
		}
		if state != refAbsent {
			return false
		}
	}
	return false
}

// refSHA returns the object ref, a short name such as "main" or "origin/main",
// stands for, or "" when the ref files do not settle it.
func (v *repoView) refSHA(ref string) string {
	if !plainRefName(ref) || !v.usesFilesRefs() {
		return ""
	}
	for _, namespace := range refNamespaces {
		if sha, state := v.readRef(namespace + ref); state != refAbsent {
			return sha
		}
	}
	return ""
}

// refState is what the ref files say about one full ref name.
type refState int

const (
	// refUnclear covers every ref but a plain one: a symbolic or broken ref, a
	// directory or link in its place, or ref files in an unknown form.
	refUnclear refState = iota
	refAbsent
	refHeld
)

// readRef looks up a full ref name among the loose refs, then the packed ones,
// and returns its SHA-1 when it is held.
func (v *repoView) readRef(name string) (sha string, state refState) {
	rel := filepath.FromSlash(name)
	// Some refs belong to one linked worktree alone and lie in its own directory.
	if v.gitDirText != v.commonText {
		if _, err := os.Lstat(filepath.Join(v.gitDirText, rel)); !errors.Is(err, fs.ErrNotExist) {
			return "", refUnclear
		}
	}
	data, absent, ok := v.startup.readPlainFile(filepath.Join(v.commonText, rel))
	if ok {
		if sha = strings.TrimSuffix(string(data), "\n"); len(sha) == 40 && isFullHexSHA(sha) {
			return sha, refHeld
		}
		return "", refUnclear
	}
	if !absent {
		return "", refUnclear
	}
	packed, ok := v.packedRefs()
	if !ok {
		return "", refUnclear
	}
	if len(packed) == 0 || !strings.HasPrefix(name, "refs/") {
		return "", refAbsent
	}
	if v.packedSorted {
		return lookupPackedRefSorted(packed, name)
	}
	return lookupPackedRefLinear(packed, name)
}

// packedRefs returns the packed-refs file, read once per view and empty when
// the repository has none. ok is false for malformed content, in which a name
// could not be found reliably.
func (v *repoView) packedRefs() (packed []byte, ok bool) {
	if !v.packedRead {
		v.packedRead = true
		data, absent, read := v.startup.readPlainFile(filepath.Join(v.commonText, "packed-refs"))
		if read {
			if valid, sorted := validatePackedRefs(data); valid {
				v.packed, v.packedOK, v.packedSorted = data, true, sorted
			}
		}
		v.packedOK = v.packedOK || absent
	}
	return v.packed, v.packedOK
}

var hexLowerByte = func() [256]bool {
	var t [256]bool
	for c := '0'; c <= '9'; c++ {
		t[c] = true
	}
	for c := 'a'; c <= 'f'; c++ {
		t[c] = true
	}
	return t
}()

func isHexSHA40Bytes(b []byte) bool {
	if len(b) != 40 {
		return false
	}
	for i := 0; i < 40; i++ {
		if !hexLowerByte[b[i]] {
			return false
		}
	}
	return true
}

func compareBytesString(b []byte, s string) int {
	n := min(len(b), len(s))
	for i := 0; i < n; i++ {
		if b[i] != s[i] {
			if b[i] < s[i] {
				return -1
			}
			return 1
		}
	}
	switch {
	case len(b) < len(s):
		return -1
	case len(b) > len(s):
		return 1
	default:
		return 0
	}
}

// lookupPackedRefSorted binary-searches a validated, strictly sorted
// packed-refs buffer for name in O(log N) time with zero search allocations.
func lookupPackedRefSorted(packed []byte, name string) (string, refState) {
	lo, hi := 0, len(packed)
	for lo < hi {
		mid := lo + (hi-lo)/2
		lineStart := lo
		if prevNL := bytes.LastIndexByte(packed[lo:mid], '\n'); prevNL >= 0 {
			lineStart = lo + prevNL + 1
		}
		// Advance past any comment (#) or peeled (^) lines starting at lineStart.
		p := lineStart
		for p < hi && (packed[p] == '#' || packed[p] == '^') {
			nl := bytes.IndexByte(packed[p:hi], '\n')
			if nl < 0 {
				p = hi
				break
			}
			p += nl + 1
		}
		if p >= hi {
			if lineStart <= lo {
				return "", refAbsent
			}
			hi = lineStart
			continue
		}
		nl := bytes.IndexByte(packed[p:hi], '\n')
		if nl < 0 {
			return "", refAbsent
		}
		lineEnd := p + nl
		cmp := compareBytesString(packed[p+41:lineEnd], name)
		if cmp == 0 {
			return string(packed[p : p+40]), refHeld
		}
		if cmp < 0 {
			lo = lineEnd + 1
		} else {
			if lineStart <= lo {
				return "", refAbsent
			}
			hi = lineStart
		}
	}
	return "", refAbsent
}

// lookupPackedRefLinear scans a validated unsorted packed-refs buffer for name.
func lookupPackedRefLinear(packed []byte, name string) (string, refState) {
	for pos := 0; pos < len(packed); {
		nl := bytes.IndexByte(packed[pos:], '\n')
		if nl < 0 {
			break
		}
		line := packed[pos : pos+nl]
		pos += nl + 1
		if len(line) < 46 || line[0] == '#' || line[0] == '^' {
			continue
		}
		if len(line)-41 == len(name) && compareBytesString(line[41:], name) == 0 {
			return string(line[:40]), refHeld
		}
	}
	return "", refAbsent
}

// validatePackedRefs reports whether every line of data has a form of
// packed-refs this package relies on and whether its ref names are strictly
// sorted. It checks no name further than that: Git reads a file holding names
// that are not plain, and no lookup here asks for one. While ref names remain
// strictly sorted (Git's default packed-refs layout), validation makes a single
// zero-allocation pass, falling back to a hash set only if an out-of-order ref
// line is encountered.
func validatePackedRefs(data []byte) (ok, sorted bool) {
	if len(data) == 0 {
		return true, true
	}
	if data[len(data)-1] != '\n' || bytes.IndexByte(data, '\r') >= 0 {
		return false, false
	}
	peelable := false
	sorted = true
	var prevName []byte
	var seen map[string]struct{}

	for pos := 0; pos < len(data); {
		lineStart := pos
		nl := bytes.IndexByte(data[pos:], '\n')
		line := data[pos : pos+nl]
		pos += nl + 1
		if len(line) == 0 {
			return false, false
		}
		switch line[0] {
		case '#':
			continue
		case '^':
			if !peelable || len(line) != 41 || !isHexSHA40Bytes(line[1:]) {
				return false, false
			}
			peelable = false
		default:
			if len(line) < 46 || line[40] != ' ' || !isHexSHA40Bytes(line[:40]) {
				return false, false
			}
			name := line[41:]
			if name[0] != 'r' || name[1] != 'e' || name[2] != 'f' || name[3] != 's' || name[4] != '/' {
				return false, false
			}
			for _, b := range name[5:] {
				if b == ' ' || b == '\t' || b == 0 {
					return false, false
				}
			}
			if sorted {
				if prevName != nil {
					cmp := bytes.Compare(prevName, name)
					if cmp == 0 {
						return false, false
					}
					if cmp > 0 {
						sorted = false
						seen = make(map[string]struct{}, 64)
						for p := 0; p < lineStart; {
							lEnd := bytes.IndexByte(data[p:lineStart], '\n')
							if lEnd < 0 {
								break
							}
							l := data[p : p+lEnd]
							p += lEnd + 1
							if len(l) >= 46 && l[0] != '#' && l[0] != '^' {
								seen[string(l[41:])] = struct{}{}
							}
						}
					}
				}
				prevName = name
			}
			if !sorted {
				s := string(name)
				if _, duplicate := seen[s]; duplicate {
					return false, false
				}
				seen[s] = struct{}{}
			}
			// Git peels any ref that points at a tag object, wherever it lies.
			peelable = true
		}
	}
	return true, sorted
}

// onDefault reports whether the repository is on its default branch. A
// detached HEAD counts as on it, as it has no branch of its own.
func (v *repoView) onDefault() bool {
	branch := v.branch()
	return branch == "" || isDefaultBranch(branch, v.defaultRef())
}

// common returns the Git directory every worktree of the repository shares, or
// "" outside a repository or when Git cannot run. Git may answer with a path
// relative to the view's directory, never to the process directory.
func (v *repoView) common() string {
	v.discover()
	return v.commonText
}

// resolvedCommon returns resolvedPath(v.common()), cached for the lifetime of
// the view.
func (v *repoView) resolvedCommon() string {
	if !v.resolvedCommonDone {
		v.resolvedCommonDone = true
		if common := v.common(); common != "" {
			v.resolvedCommonText = resolvedPath(common)
		}
	}
	return v.resolvedCommonText
}

// storageConfigUnsetFast proves that agentics.flowStorage is unset in Git's
// effective configuration without spawning Git. Returns false whenever the
// setting might be defined (or config cannot be fully inspected), in which
// case storage() falls back to git config --get.
func (v *repoView) storageConfigUnsetFast() bool {
	if v.getenv == nil || !plainGitEnviron(os.Environ()) {
		return false
	}
	gitBin, err := exec.LookPath("git")
	if err != nil {
		return false
	}
	_, envHasStorage, ok := v.checkEnvConfigs(gitBin)
	if !ok || envHasStorage {
		return false
	}
	if !v.discovered {
		if !v.discoverFast() {
			return false
		}
		v.discovered = true
	}
	if !v.localConfigChecked {
		return false
	}
	return !v.localConfigHasStorage
}

// storage returns the storage setting. The Git config value comes first
// because it holds the user's own choice; FLOW_STORAGE carries the
// repository's default from a skill, so it yields to that choice.
func (v *repoView) storage() (string, error) {
	if v.storageDone {
		return v.storageText, v.storageErr
	}
	var value string
	if !v.storageConfigUnsetFast() {
		value = gitText(v.dir, "config", "--get", "agentics.flowStorage")
	}
	v.setStorage(value)
	return v.storageText, v.storageErr
}

func (v *repoView) setStorage(value string) {
	v.storageDone = true
	source := "Git config agentics.flowStorage"
	if value == "" {
		value, source = v.getenv("FLOW_STORAGE"), "FLOW_STORAGE"
	}
	switch value {
	case "":
		v.storageText = storageCommitted
	case storageCommitted, storageLocal:
		v.storageText = value
	default:
		v.storageErr = fmt.Errorf("flow: storage setting %q from %s is invalid; use %s or %s", value, source, storageCommitted, storageLocal)
	}
}
