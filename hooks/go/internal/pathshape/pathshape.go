// Package pathshape owns the rules that call a path's spelling hazardous: a spelling that names a different file than
// its cleaned form, or that cannot be a plain local file at all. The rules read the spelling only and touch no
// filesystem.
//
// The package is a leaf: it imports nothing from this module, so every package that reads paths can depend on it
// without forming a cycle.
//
// A path is not readable here when [LocalFileProblem] returns a non-empty [Problem]. Every Problem other than
// [NoProblem] is non-empty, so a refusal is never mistaken for a clean path. Each consumer keeps its own posture
// toward a hazardous spelling:
//   - the script reader refuses `script-unreadable` when [LocalFileProblem] names a Problem, when
//     [Host.DrivePathOffHost] reports, or when [Host.ParentAfterNameOffHost] reports;
//   - the script parser refuses `script-path-not-literal` when [Host.ChangedByCleaning] reports;
//   - the write-target check counts a write to a word as a match on an inspected script when
//     [Host.MayNameAnotherFile] reports.
//
// The drive and parent-after-name rules stay outside LocalFileProblem because each is a hazard only off Windows;
// folding either in would refuse every Windows drive path.
package pathshape

import (
	"path"
	"runtime"
	"strings"
)

// Host is the operating system whose path rules apply. The zero value means the running host, resolved at each call.
// Any system other than Windows and macOS follows the Linux rules.
type Host struct {
	goos string
}

// Current returns the running host.
func Current() Host { return For(runtime.GOOS) }

// For returns the host named by a GOOS value, so a test can apply another host's rules. An empty name means the
// running host.
func For(goos string) Host { return Host{goos: goos} }

func (h Host) os() string {
	if h.goos == "" {
		return runtime.GOOS
	}
	return h.goos
}

// Windows reports a Windows host.
func (h Host) Windows() bool { return h.os() == "windows" }

// FoldsCase reports a host whose default file system treats names that differ only in case as one file: Windows or
// macOS.
func (h Host) FoldsCase() bool { return h.Windows() || h.os() == "darwin" }

// Native maps a Git Bash style /c/dir to c:/dir on Windows and returns p unchanged elsewhere.
func (h Host) Native(p string) string {
	if h.Windows() && len(p) >= 3 && p[0] == '/' && p[2] == '/' &&
		((p[1] >= 'a' && p[1] <= 'z') || (p[1] >= 'A' && p[1] <= 'Z')) {
		return p[1:2] + ":" + p[2:]
	}
	return p
}

// ChangedByCleaning reports a word whose cleaned form would name a different file than the shell opens, judged as
// written, before any cleaning. It covers three spellings:
//   - a leading backslash or double slash, a network or device namespace that is never the local path it cleans to,
//     on every host;
//   - a backslash anywhere, off Windows, where it is an ordinary file name character and cleaning would turn it into
//     a separator;
//   - a .. after a named component, off Windows (see [Host.ParentAfterNameOffHost]).
//
// A leading run of .. is not covered: whether it is safe depends on the directory it starts from.
func (h Host) ChangedByCleaning(word string) bool {
	if len(word) > 0 && (word[0] == '\\' || (word[0] == '/' && len(word) >= 2 && (word[1] == '/' || word[1] == '\\'))) {
		return true
	}
	if h.Windows() {
		return false
	}
	return strings.IndexByte(word, '\\') >= 0 || parentAfterName(word)
}

// MayNameAnotherFile reports a word that may name another file than it shows: one [Host.ChangedByCleaning] reports,
// or on Windows a colon past the drive (a stream name), a component ending in a dot or a space, or a short 8.3 name
// (NAME~1), each of which Windows resolves to a different name than it shows.
func (h Host) MayNameAnotherFile(word string) bool {
	return h.ChangedByCleaning(word) || h.Windows() && windowsNameHazard(word)
}

// DrivePathOffHost reports a drive prefix on a host that is not Windows, where it is no drive and the path names a
// relative file whose first component holds a colon.
func (h Host) DrivePathOffHost(p string) bool { return !h.Windows() && HasDrive(p) }

// ParentAfterNameOffHost reports a .. component after a named component, on a host that is not Windows. There the
// shell resolves such a .. against the real directory, so when the named component is a symlink the path names
// another file than its cleaned form does.
func (h Host) ParentAfterNameOffHost(p string) bool { return !h.Windows() && parentAfterName(p) }

// Problem names why a path cannot be a plain local file. Its text is the detail a refusal shows.
type Problem string

// The problems [LocalFileProblem] reports.
const (
	NoProblem                 Problem = ""
	ProblemNamespace          Problem = "network or device namespace path"
	ProblemDriveRelative      Problem = "drive-relative path"
	ProblemStream             Problem = "alternate data stream"
	ProblemProcessOrDevice    Problem = "process or device object"
	ProblemReservedName       Problem = "reserved device name"
	ProblemTrailingDotOrSpace Problem = "trailing dot or space"
)

func isPathSep(c byte) bool { return c == '/' || c == '\\' }

func asciiLowerByte(c byte) byte {
	if c >= 'A' && c <= 'Z' {
		return c + ('a' - 'A')
	}
	return c
}

func isProcOrDevComponent(part string) bool {
	switch len(part) {
	case 3:
		return asciiLowerByte(part[0]) == 'd' && asciiLowerByte(part[1]) == 'e' && asciiLowerByte(part[2]) == 'v'
	case 4:
		return asciiLowerByte(part[0]) == 'p' && asciiLowerByte(part[1]) == 'r' && asciiLowerByte(part[2]) == 'o' && asciiLowerByte(part[3]) == 'c'
	default:
		return false
	}
}

func isProcOrDevPath(p string) bool {
	if len(p) == 0 || !isPathSep(p[0]) {
		return false
	}
	if !strings.Contains(p, "..") {
		// Without "..", path.Clean only drops empty and "." segments, so the
		// first cleaned component is the first segment other than "" or ".".
		for i := 1; i < len(p); {
			for i < len(p) && isPathSep(p[i]) {
				i++
			}
			start := i
			for i < len(p) && !isPathSep(p[i]) {
				i++
			}
			part := p[start:i]
			if part == "" || part == "." {
				continue
			}
			return isProcOrDevComponent(part)
		}
		return false
	}
	slash := p
	if strings.IndexByte(p, '\\') >= 0 {
		slash = strings.ReplaceAll(p, `\`, "/")
	}
	clean := strings.ToLower(path.Clean(slash))
	return clean == "/proc" || strings.HasPrefix(clean, "/proc/") || clean == "/dev" || strings.HasPrefix(clean, "/dev/")
}

// LocalFileProblem names why p cannot be a plain local file, or returns [NoProblem]. The rules are host-independent,
// so a spelling hazardous on any host is refused everywhere. The named-pipe namespace (`\\.\pipe\x`) and the NT
// object namespace (`\??\`) are covered by the namespace rule.
func LocalFileProblem(p string) Problem {
	if len(p) >= 2 && isPathSep(p[0]) && isPathSep(p[1]) {
		return ProblemNamespace
	}
	if len(p) >= 3 && isPathSep(p[0]) && p[1] == '?' && p[2] == '?' && (len(p) == 3 || isPathSep(p[3])) {
		return ProblemNamespace
	}
	rest := p
	drive := HasDrive(p)
	if drive {
		rest = p[2:]
		if rest == "" || !isPathSep(rest[0]) {
			return ProblemDriveRelative
		}
	}
	if strings.IndexByte(rest, ':') >= 0 {
		return ProblemStream
	}
	if !drive && isProcOrDevPath(p) {
		return ProblemProcessOrDevice
	}
	for i := 0; i < len(rest); {
		start := i
		for i < len(rest) && !isPathSep(rest[i]) {
			i++
		}
		part := rest[start:i]
		if i < len(rest) {
			i++
		}
		if part == "" || part == "." || part == ".." {
			continue
		}
		if ReservedDeviceName(part) {
			return ProblemReservedName
		}
		if last := part[len(part)-1]; last == '.' || last == ' ' {
			return ProblemTrailingDotOrSpace
		}
	}
	return NoProblem
}

// HasDrive reports a leading drive letter and colon.
func HasDrive(p string) bool {
	if len(p) < 2 || p[1] != ':' {
		return false
	}
	c := p[0] | 0x20
	return c >= 'a' && c <= 'z'
}

// ReservedDeviceName reports one path element whose base, the text before its first dot with trailing spaces
// trimmed, is a Windows legacy device name in any letter case.
//
// Matches the closed Windows legacy device set (CON, PRN, AUX, NUL, CONIN$, CONOUT$, and COM/LPT followed by ASCII
// 0-9 or Unicode superscripts U+00B9/U+00B2/U+00B3). Folding is strictly ASCII A-Z -> a-z (matching simple regexp
// folding, since no non-ASCII rune simple-folds to any letter in these names; strings.ToUpper would map dotless i).
func ReservedDeviceName(element string) bool {
	base := element
	if i := strings.IndexByte(base, '.'); i >= 0 {
		base = base[:i]
	}
	for len(base) > 0 && base[len(base)-1] == ' ' {
		base = base[:len(base)-1]
	}
	n := len(base)
	if n < 3 || n > 7 {
		return false
	}
	var lo [7]byte
	for i := 0; i < n; i++ {
		lo[i] = asciiLowerByte(base[i])
	}
	switch n {
	case 3:
		s := string(lo[:3])
		return s == "con" || s == "prn" || s == "aux" || s == "nul"
	case 4:
		s := string(lo[:3])
		return (s == "com" || s == "lpt") && base[3] >= '0' && base[3] <= '9'
	case 5:
		s := string(lo[:3])
		return (s == "com" || s == "lpt") && base[3] == 0xC2 && (base[4] == 0xB9 || base[4] == 0xB2 || base[4] == 0xB3)
	case 6:
		return string(lo[:6]) == "conin$"
	case 7:
		return string(lo[:7]) == "conout$"
	}
	return false
}

// parentAfterName reports a .. component that follows a named component, splitting on / only.
func parentAfterName(p string) bool {
	named := false
	for i := 0; i < len(p); {
		j := strings.IndexByte(p[i:], '/')
		var part string
		if j < 0 {
			part = p[i:]
			i = len(p)
		} else {
			part = p[i : i+j]
			i += j + 1
		}
		switch part {
		case "", ".":
		case "..":
			if named {
				return true
			}
		default:
			named = true
		}
	}
	return false
}

// windowsNameHazard reports a spelling Windows resolves to a different name than it shows: a component with a
// trailing dot or space, a short 8.3 name (NAME~1), or a colon past the drive (a stream name).
func windowsNameHazard(text string) bool {
	rest := text
	if HasDrive(rest) {
		rest = rest[2:]
	}
	if strings.IndexByte(rest, ':') >= 0 {
		return true
	}
	for i := 0; i < len(rest); {
		for i < len(rest) && isPathSep(rest[i]) {
			i++
		}
		start := i
		for i < len(rest) && !isPathSep(rest[i]) {
			i++
		}
		part := rest[start:i]
		if part == "" || part == "." || part == ".." {
			continue
		}
		if last := part[len(part)-1]; last == '.' || last == ' ' {
			return true
		}
		if tilde := strings.IndexByte(part, '~'); tilde >= 0 && tilde+1 < len(part) && part[tilde+1] >= '0' && part[tilde+1] <= '9' {
			return true
		}
	}
	return false
}
