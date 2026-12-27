package argv

import (
	"slices"
	"strings"
)

// BSD and GNU disagree about whether these short options consume a value.
// Keep the long options and the rest of each clustered grammar identical.
func bsdSwitches(spec Spec, letters string) Spec {
	rows := spec.Options()
	for i, row := range rows {
		if len(row.Name) == 2 && strings.IndexByte(letters, row.Name[1]) >= 0 {
			rows[i].Arity = ArityFlag
		}
	}
	return NewSpec(rows...).With(Clusters)
}

func shortFlagOptions(letters string) []Option {
	rows := make([]Option, len(letters))
	for i := 0; i < len(letters); i++ {
		rows[i] = Option{Name: "-" + letters[i:i+1], Arity: ArityFlag}
	}
	return rows
}

func joinedOptions(names ...string) []Option {
	rows := make([]Option, len(names))
	for i, name := range names {
		rows[i] = Option{Name: name, Arity: ArityJoined}
	}
	return rows
}

func flagWithJoinedValue(spec Spec, arg Arg) bool {
	if arg.Role != RoleOption || !arg.HasValue {
		return false
	}
	arity, ok := spec.OptionArity(arg.Name)
	return ok && arity == ArityFlag
}

func hasLetter(arg Arg, target byte) bool {
	if strings.IndexByte(arg.Letters, target) >= 0 {
		return true
	}
	return len(arg.Name) == 2 && arg.Name[0] == '-' && arg.Name[1] == target
}

// booleanCopyFlags are the value-free short options shared by cp, mv, install,
// and ln on GNU and BSD systems. BSD install also treats -S as a switch.
const booleanCopyFlags = "abcCdDfFHiLlnNPpRrsTuvXxZ"

var copyBaseRows = combineOptions(
	shortFlagOptions(booleanCopyFlags),
	valueOptions("-t", "--target-directory", "-S", "--suffix"),
	joinedOptions("--backup", "--context", "--preserve", "--no-preserve", "--reflink", "--sparse", "--update"),
	flagOptions(
		"--archive", "--attributes-only", "--copy-contents", "--dereference",
		"--force", "--interactive", "--link", "--no-clobber", "--no-dereference",
		"--no-target-directory", "--one-file-system", "--parents", "--recursive",
		"--remove-destination", "--strip-trailing-slashes", "--symbolic-link",
		"--verbose", "--debug", "--exchange", "--relative", "--logical",
		"--physical", "--help", "--version",
	),
)

var (
	copySpec    = NewSpec(copyBaseRows...).With(Clusters)
	installSpec = NewSpec(combineOptions(
		copyBaseRows,
		valueOptions("-m", "--mode", "-o", "--owner", "-g", "--group", "--strip-program"),
		flagOptions("--compare", "--directory", "--strip", "--preserve-timestamps", "--preserve-context"),
	)...).With(Clusters)
	bsdInstallSpec = bsdSwitches(installSpec, "S")
)

// CopyDest describes the source and destination operands of cp, mv, install, or ln.
type CopyDest struct {
	// Alternate holds a distinct BSD install write when both readings apply.
	Alternate        *CopyDest
	Sources          []Word
	Destination      Word
	HasDestination   bool
	TargetDir        Word
	HasTargetDir     bool
	DynamicTargetDir bool
	Operands         []Word
	Unknown          bool
}

func isCopyTarget(name string) bool {
	return name == "-t" || name == "--target-directory"
}

// ReadCopyDest parses arguments for cp, mv, install, or ln, preserving dynamic
// operand positions and explicit target directories.
func ReadCopyDest(verb string, args []Word) CopyDest {
	switch strings.ToLower(verb) {
	case "cp", "mv", "ln":
		return readCopyDest(copySpec, args)
	case "install":
		gnu := readCopyDest(installSpec, args)
		bsd := readCopyDest(bsdInstallSpec, args)
		if !bsd.Unknown && bsd.HasDestination {
			if !gnu.Unknown && !gnu.HasDestination {
				return bsd
			}
			if gnu.Unknown || gnu.Destination != bsd.Destination || !slices.Equal(gnu.Sources, bsd.Sources) {
				gnu.Alternate = &bsd
			}
		}
		return gnu
	default:
		return CopyDest{Unknown: true}
	}
}

func readCopyDest(spec Spec, args []Word) CopyDest {
	var out CopyDest
	scan := spec.Scan(args)
	hasTargetDirValue := false
	for _, arg := range scan.Args {
		// An attached expansion makes the whole word nonliteral. Read that
		// word in isolation so a dynamic flag cannot consume the next operand
		// or end option parsing.
		if arg.Role == RoleUnknown && !arg.Word.Literal {
			candidate := spec.With(ReadNonLiteral).Scan(args[arg.At : arg.At+1]).Args[0]
			if candidate.Joined && isCopyTarget(candidate.Name) {
				arg = candidate
			}
		}
		switch arg.Role {
		case RoleOperand:
			out.Operands = append(out.Operands, arg.Word)
		case RoleUnknown:
			out.Unknown = true
		case RoleOption:
			if scan.MissingValue(arg) || flagWithJoinedValue(spec, arg) {
				out.Unknown = true
			}
			if isCopyTarget(arg.Name) {
				out.HasTargetDir = true
				if scan.MissingValue(arg) {
					out.DynamicTargetDir = true
					out.TargetDir = Word{}
					hasTargetDirValue = false
				} else {
					out.TargetDir = arg.Value
					out.DynamicTargetDir = !arg.Value.Literal
					hasTargetDirValue = true
				}
			}
		case RoleValue, RoleEnd:
			continue
		default:
			panic("argv: unexpected argument role")
		}
	}

	if out.HasTargetDir {
		out.Sources = out.Operands
		if hasTargetDirValue {
			out.Destination = out.TargetDir
			out.HasDestination = true
		}
	} else if len(out.Operands) >= 2 {
		out.Sources = out.Operands[:len(out.Operands)-1]
		out.Destination = out.Operands[len(out.Operands)-1]
		out.HasDestination = true
	}
	return out
}

// SedDest describes the in-place state, operands, and modified files of sed.
type SedDest struct {
	InPlace      bool
	HasScriptOpt bool
	Operands     []Word
	Files        []Word
	Unknown      bool
}

// ReadSedDest parses sed arguments using an explicit short-cluster walk so
// -i[SUFFIX] consumes only the remainder of its own word and never the next word.
func ReadSedDest(args []Word) SedDest {
	var out SedDest
	ended := false
	for i := 0; i < len(args); i++ {
		w := args[i]
		if !ended && w.Literal && w.Text == "--" {
			ended = true
			continue
		}
		if ended || !strings.HasPrefix(w.Text, "-") || w.Text == "-" {
			out.Operands = append(out.Operands, w)
			continue
		}
		if !w.Literal {
			out.Unknown = true
			continue
		}
		if strings.HasPrefix(w.Text, "--") {
			name, _, hasEq := strings.Cut(w.Text, "=")
			switch name {
			case "--in-place":
				out.InPlace = true
			case "--expression", "--file":
				out.HasScriptOpt = true
				if !hasEq {
					if i+1 >= len(args) {
						out.Unknown = true
					} else {
						i++
					}
				}
			case "--line-length":
				if !hasEq {
					if i+1 >= len(args) {
						out.Unknown = true
					} else {
						i++
					}
				}
			case "--quiet", "--silent", "--regexp-extended", "--extended-regexp",
				"--separate", "--unbuffered", "--null-data", "--posix",
				"--sandbox", "--follow-symlinks", "--debug", "--help", "--version":
				if hasEq {
					out.Unknown = true
				}
			default:
				out.Unknown = true
			}
			continue
		}
		for j := 1; j < len(w.Text); j++ {
			switch w.Text[j] {
			case 'a', 'n', 'r', 'E', 's', 'u', 'z':
				continue
			case 'i':
				out.InPlace = true
				j = len(w.Text)
			case 'e', 'f', 'l':
				if w.Text[j] == 'e' || w.Text[j] == 'f' {
					out.HasScriptOpt = true
				}
				if j+1 == len(w.Text) {
					if i+1 >= len(args) {
						out.Unknown = true
					} else {
						i++
					}
				}
				j = len(w.Text)
			default:
				out.Unknown = true
				j = len(w.Text)
			}
		}
	}

	if out.HasScriptOpt {
		out.Files = out.Operands
	} else if len(out.Operands) > 1 {
		out.Files = out.Operands[1:]
	}
	return out
}

// TeeDest describes tee operands and append mode.
type TeeDest struct {
	Operands []Word
	Append   bool
	Unknown  bool
}

var teeSpec = NewSpec(combineOptions(
	flagOptions("-a", "--append", "-i", "--ignore-interrupts", "--help", "--version"),
	joinedOptions("-p", "--output-error"),
)...).With(Clusters)

// ReadTeeDest parses tee arguments and stops option reading at --.
func ReadTeeDest(args []Word) TeeDest {
	var out TeeDest
	scan := teeSpec.Scan(args)
	for _, arg := range scan.Args {
		switch arg.Role {
		case RoleOperand:
			out.Operands = append(out.Operands, arg.Word)
		case RoleUnknown:
			out.Unknown = true
		case RoleOption:
			if scan.MissingValue(arg) || flagWithJoinedValue(teeSpec, arg) {
				out.Unknown = true
				continue
			}
			if arg.Name == "--append" || hasLetter(arg, 'a') {
				out.Append = true
			}
		case RoleValue, RoleEnd:
			continue
		default:
			panic("argv: unexpected argument role")
		}
	}
	return out
}

// RMDest describes operands and mode flags of rm, unlink, shred, and truncate.
type RMDest struct {
	Operands  []Word
	Recursive bool
	Force     bool
	Unknown   bool
}

var (
	rmSpec = NewSpec(flagOptions(
		"-f", "--force", "-r", "-R", "--recursive", "-i", "--interactive", "-v", "--verbose",
	)...).With(Clusters)
	unlinkSpec = NewSpec()
	shredSpec  = NewSpec(combineOptions(
		flagOptions("-f", "--force", "-v", "--verbose", "-x", "--exact", "-z", "--zero"),
		joinedOptions("-u", "--remove"),
		valueOptions("-n", "--iterations", "-s", "--size", "--random-source"),
	)...).With(Clusters)
	truncateSpec = NewSpec(combineOptions(
		flagOptions("-c", "--no-create", "-o", "--io-blocks"),
		valueOptions("-r", "--reference", "-s", "--size"),
	)...).With(Clusters)
)

// ReadRMDest parses arguments for rm, unlink, shred, or truncate.
func ReadRMDest(verb string, args []Word) RMDest {
	var spec Spec
	lower := strings.ToLower(verb)
	switch lower {
	case "rm":
		spec = rmSpec
	case "unlink":
		spec = unlinkSpec
	case "shred":
		spec = shredSpec
	case "truncate":
		spec = truncateSpec
	default:
		return RMDest{Unknown: true}
	}

	var out RMDest
	scan := spec.Scan(args)
	for _, arg := range scan.Args {
		switch arg.Role {
		case RoleOperand:
			out.Operands = append(out.Operands, arg.Word)
		case RoleUnknown:
			out.Unknown = true
		case RoleOption:
			if scan.MissingValue(arg) || flagWithJoinedValue(spec, arg) {
				out.Unknown = true
				continue
			}
			switch lower {
			case "rm":
				if arg.Name == "--recursive" || hasLetter(arg, 'r') || hasLetter(arg, 'R') {
					out.Recursive = true
				}
				if arg.Name == "--force" || hasLetter(arg, 'f') {
					out.Force = true
				}
			case "shred":
				if arg.Name == "--force" || hasLetter(arg, 'f') {
					out.Force = true
				}
			}
		case RoleValue, RoleEnd:
			continue
		default:
			panic("argv: unexpected argument role")
		}
	}
	return out
}

// GitRMDest describes operands and mode flags of git rm (words after `git rm`).
type GitRMDest struct {
	Operands         []Word
	DryRun           bool
	Cached           bool
	PathspecFromFile bool
	Unknown          bool
}

var gitRMSpec = NewSpec(combineOptions(
	flagOptions("-f", "--force", "-n", "--dry-run", "-r", "-q", "--quiet",
		"--cached", "--ignore-unmatch", "--sparse", "--pathspec-file-nul"),
	valueOptions("--pathspec-from-file"),
)...).With(Clusters)

// ReadGitRMDest parses words after `git rm`.
func ReadGitRMDest(args []Word) GitRMDest {
	var out GitRMDest
	scan := gitRMSpec.Scan(args)
	for _, arg := range scan.Args {
		switch arg.Role {
		case RoleOperand:
			out.Operands = append(out.Operands, arg.Word)
		case RoleUnknown:
			out.Unknown = true
		case RoleOption:
			if scan.MissingValue(arg) || flagWithJoinedValue(gitRMSpec, arg) {
				out.Unknown = true
				if arg.Name == "--pathspec-from-file" {
					out.PathspecFromFile = true
				}
				continue
			}
			if arg.Name == "--dry-run" || hasLetter(arg, 'n') {
				out.DryRun = true
			}
			if arg.Name == "--cached" {
				out.Cached = true
			}
			if arg.Name == "--pathspec-from-file" {
				out.PathspecFromFile = true
			}
		case RoleValue, RoleEnd:
			continue
		default:
			panic("argv: unexpected argument role")
		}
	}
	return out
}

// TarDest describes extraction state, -C/--directory targets, and operands of tar.
type TarDest struct {
	Extracts bool
	Dirs     []Word
	Operands []Word
	Unknown  bool
}

var tarSpec = NewSpec(combineOptions(
	valueOptions(
		"-C", "--directory", "-f", "--file", "-T", "--files-from",
		"-X", "--exclude-from", "-I", "--use-compress-program",
		"-b", "--blocking-factor", "-g", "--listed-incremental", "-V", "--label",
		"-K", "--starting-file", "-L", "--tape-length", "-N", "--newer",
		"--after-date", "--newer-mtime", "-H", "--format", "-F", "--info-script",
		"--exclude",
		"--exclude-tag", "--exclude-tag-all", "--exclude-tag-under",
		"--strip-components", "--transform", "--xform", "--owner", "--group",
		"--mode", "--mtime", "--suffix", "--checkpoint-action",
		"--add-file", "--sparse-version", "--record-size", "--new-volume-script",
		"--sort", "--quoting-style", "--pax-option", "--level",
	),
	joinedOptions("--backup", "--checkpoint", "--occurrence"),
	shortFlagOptions("xctruAdvzjJapkhmOPSwolBDiMnRUWZGEq?"),
	flagOptions(
		"--extract", "--get", "--create", "--list", "--append", "--update",
		"--exclude-caches", "--exclude-caches-all", "--exclude-caches-under",
		"--concatenate", "--catenate", "--diff", "--compare", "--delete",
		"--verbose", "--gzip", "--gunzip", "--ungzip", "--bzip2", "--xz",
		"--zstd", "--auto-compress", "--no-auto-compress",
		"--preserve-permissions", "--same-permissions", "--keep-old-files",
		"--overwrite", "--overwrite-dir", "--unlink-first", "--recursive-unlink",
		"--dereference", "--to-stdout", "--absolute-names", "--sparse",
		"--confirmation", "--interactive", "--same-owner", "--no-same-owner",
		"--no-same-permissions", "--numeric-owner", "--one-file-system",
		"--preserve-order", "--same-order", "--totals", "--utc", "--verify",
		"--ignore-zeros", "--read-full-records", "--check-device",
		"--no-check-device", "--keep-newer-files", "--keep-directory-symlink",
		"--skip-old-files", "--ignore-failed-read", "--no-anchored", "--anchored",
		"--no-ignore-case", "--ignore-case", "--wildcards", "--no-wildcards",
		"--wildcards-match-slash", "--no-wildcards-match-slash",
		"--no-recursion", "--recursion", "--remove-files", "--multi-volume",
		"--compress", "--uncompress", "--help", "--version", "--usage",
	),
)...).With(Clusters)

var bsdTarSpec = bsdSwitches(tarSpec, "HL")

// ReadTarDest preserves extraction directories from both tar grammars,
// including old-style bundled flags in args[0]. Operands follow GNU syntax
// unless only BSD recognizes extraction.
func ReadTarDest(args []Word) TarDest {
	gnu, _ := readTarDest(tarSpec, args)
	bsd, otherMode := readTarDest(bsdTarSpec, args)
	// A GNU format such as -Hposix can look like a BSD cluster ending
	// in x. A list or create mode rules out that extraction reading.
	if bsd.Extracts && !bsd.Unknown && !otherMode {
		if !gnu.Extracts {
			return bsd
		}
		if !slices.Equal(gnu.Dirs, bsd.Dirs) {
			gnu.Dirs = append(gnu.Dirs, bsd.Dirs...)
		}
	}
	return gnu
}

func readTarDest(spec Spec, args []Word) (TarDest, bool) {
	var out TarDest
	otherMode := false
	if len(args) == 0 {
		return out, false
	}

	rest := args
	if !args[0].Literal && !strings.HasPrefix(args[0].Text, "-") {
		out.Unknown = true
	} else if args[0].Literal && len(args[0].Text) > 0 && args[0].Text[0] != '-' {
		bundle := args[0].Text
		pos := 1
		for i := 0; i < len(bundle); i++ {
			c := bundle[i]
			opt, ok := spec.letter(c)
			if !ok {
				out.Unknown = true
				continue
			}
			if c == 'x' {
				out.Extracts = true
			}
			if strings.IndexByte("ctruAd", c) >= 0 {
				otherMode = true
			}
			if opt.Arity == ArityValue {
				if pos >= len(args) {
					out.Unknown = true
					continue
				}
				val := args[pos]
				pos++
				if c == 'C' {
					out.Dirs = append(out.Dirs, val)
				}
			}
		}
		rest = args[pos:]
	}

	scan := spec.Scan(rest)
	end := scan.End()
	for _, arg := range scan.Args {
		switch arg.Role {
		case RoleOperand:
			out.Operands = append(out.Operands, arg.Word)
		case RoleUnknown:
			out.Unknown = true
		case RoleOption:
			if end >= 0 && arg.At >= end {
				continue
			}
			if scan.MissingValue(arg) || flagWithJoinedValue(spec, arg) {
				out.Unknown = true
			}
			if arg.Name == "--extract" || arg.Name == "--get" || hasLetter(arg, 'x') {
				out.Extracts = true
			}
			if strings.ContainsAny(arg.Letters, "ctruAd") {
				otherMode = true
			}
			switch arg.Name {
			case "-c", "-t", "-r", "-u", "-A", "-d", "--create", "--list", "--append", "--update",
				"--concatenate", "--catenate", "--diff", "--compare", "--delete":
				otherMode = true
			}
			if (arg.Name == "-C" || arg.Name == "--directory") && arg.HasValue {
				out.Dirs = append(out.Dirs, arg.Value)
			}
		case RoleValue, RoleEnd:
			continue
		default:
			panic("argv: unexpected argument role")
		}
	}
	return out, otherMode
}

// UnzipDest describes extraction state, -d directories, and archive operand of unzip.
type UnzipDest struct {
	Extracts   bool
	Dirs       []Word
	Archive    Word
	HasArchive bool
	Unknown    bool
}

var unzipSpec = NewSpec(combineOptions(
	valueOptions("-d", "-P"),
	shortFlagOptions("lvtpZoqnjaCLKXBMufUcbDWx"),
	flagOptions("-aa"),
)...).With(Clusters)

// ReadUnzipDest parses unzip arguments, honoring non-extract modes (-l, -v, -t,
// -p, -Z), clustered flags (-qod/ws), and multi-arg -x exclude lists.
func ReadUnzipDest(args []Word) UnzipDest {
	out := UnzipDest{Extracts: true}
	scan := unzipSpec.Scan(args)
	end := scan.End()
	sawExclude := false

	for _, arg := range scan.Args {
		switch arg.Role {
		case RoleOperand:
			if !sawExclude && !out.HasArchive {
				out.Archive = arg.Word
				out.HasArchive = true
			}
		case RoleUnknown:
			out.Unknown = true
		case RoleOption:
			if end >= 0 && arg.At >= end {
				continue
			}
			if scan.MissingValue(arg) || flagWithJoinedValue(unzipSpec, arg) {
				out.Unknown = true
			}
			if arg.Name == "-d" && arg.HasValue {
				out.Dirs = append(out.Dirs, arg.Value)
			}
			for _, nonExtract := range []byte{'l', 'v', 't', 'p', 'Z'} {
				if hasLetter(arg, nonExtract) {
					out.Extracts = false
				}
			}
			if hasLetter(arg, 'x') {
				sawExclude = true
			}
		case RoleValue, RoleEnd:
			continue
		default:
			panic("argv: unexpected argument role")
		}
	}
	return out
}
