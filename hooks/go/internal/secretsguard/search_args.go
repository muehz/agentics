package secretsguard

import (
	"context"
	"os"
	"strings"

	"github.com/muehz/agentics/hooks/go/internal/shellwords"
	"github.com/muehz/agentics/hooks/go/internal/toolcall"
)

type searchArguments struct {
	patterns    map[int]bool
	joinedPaths []searchPath
	reason      shellwords.GuardReason
	// File arguments remain reportable when a later word invalidates the
	// pattern exemption. These indices never grant an exemption.
	files map[int]bool
}

func (s *searchArguments) recordFile(index int) {
	if s.files == nil {
		s.files = make(map[int]bool)
	}
	s.files[index] = true
}

// Joined suffixes have different wildcard and exemption rules from whole words.
type searchPathRole uint8

const (
	searchLiteralPath searchPathRole = iota + 1
	searchFilePath
	searchFilterData
)

type searchPath struct {
	text string
	role searchPathRole
	// POSIX filters and file options can share a literal suffix policy.
	// Only an option bound to an actual file warrants displaying its value.
	knownFile bool
}

// searchReadArguments exempts proven patterns and PowerShell filter data. Unknown arity
// discards all exemptions, while already recognized file options remain reads.
func searchReadArguments(ctx context.Context, verb string, words []shellwords.Word, dialect shellwords.Dialect, configUnknown bool) (result searchArguments) {
	if verb != "grep" && verb != "rg" {
		return result
	}
	result.patterns = map[int]bool{}
	// Cancellation is an incomplete inspection, not ordinary unknown arity:
	// even harmless fallback text must not turn a canceled proof into a pass.
	defer func() {
		if ctx.Err() != nil {
			result.patterns = nil
			result.reason = shellwords.GuardSearchCanceled
		}
	}()
	valid, options, explicit, noConfig := true, true, false, false
	var operands []int
	for i := 0; i < len(words); i++ {
		if ctx.Err() != nil {
			return result
		}
		word := words[i]
		if dialect == shellwords.POSIX && searchBraceExpansion(word.Raw) {
			result.reason = shellwords.GuardSearchBraceExpansion
		}
		bound := valid
		if !searchLiteralArgument(ctx, word, dialect) {
			valid = false
		}
		if options && word.Text == "--" {
			options = false
			continue
		}
		if !options || word.Text == "-" || !strings.HasPrefix(word.Text, "-") {
			// A known pattern establishes the next file role even when
			// that file's wildcard invalidates the pattern exemption.
			if bound && word.Literal && (explicit || len(operands) > 0) {
				result.recordFile(i)
			}
			operands = append(operands, i)
			continue
		}
		// GNU grep can stop parsing options at the first operand under
		// POSIXLY_CORRECT. No later option value has a stable data role.
		if verb == "grep" && len(operands) > 0 {
			valid = false
		}
		consume := func(role searchOptionRole, name, value string, joined bool) {
			if !searchTakesValue(role) {
				valid = false
				return
			}
			file := searchOptionReadsFile(verb, name)
			if joined {
				if role == searchFile || role == searchFilter {
					pathRole := searchLiteralPath
					if role == searchFile || dialect == shellwords.PowerShell && file {
						pathRole = searchFilePath
					} else if dialect == shellwords.PowerShell {
						pathRole = searchFilterData
					}
					result.joinedPaths = append(result.joinedPaths, searchPath{text: value, role: pathRole, knownFile: valid && file})
				}
			} else if i+1 >= len(words) {
				valid = false
			} else {
				i++
				if valid && file {
					result.recordFile(i)
				}
				if dialect == shellwords.POSIX && searchBraceExpansion(words[i].Raw) {
					result.reason = shellwords.GuardSearchBraceExpansion
				}
				if !searchLiteralArgument(ctx, words[i], dialect) {
					valid = false
				}
				if role == searchPattern || dialect == shellwords.PowerShell && role == searchFilter && !file {
					result.patterns[i] = true
				}
			}
			if role == searchPattern || role == searchFile {
				// An explicit pattern settles the first operand's file role
				// before later arguments can invalidate pattern exemptions.
				if valid && !explicit && len(operands) > 0 {
					result.recordFile(operands[0])
				}
				explicit = true
			}
		}
		if strings.HasPrefix(word.Text, "--") {
			name, value, joined := word.Text, "", false
			for j := 0; j < len(word.Text); j++ {
				if j%1024 == 0 && ctx.Err() != nil {
					return result
				}
				if word.Text[j] == '=' {
					name, value, joined = word.Text[:j], word.Text[j+1:], true
					break
				}
			}
			// A preprocessor executes code. Retain its executable without
			// granting the command any data proof.
			if verb == "rg" && name == "--pre" {
				if joined {
					result.joinedPaths = append(result.joinedPaths, searchPath{text: value, role: searchFilePath, knownFile: valid})
				} else if valid && i+1 < len(words) {
					result.recordFile(i + 1)
				}
			}
			role := searchLongOption(verb, name)
			if verb == "rg" && name == "--no-config" && !joined {
				noConfig = true
			}
			if role == searchBoolean {
				if joined {
					valid = false
				}
			} else {
				consume(role, name, value, joined)
			}
			continue
		}
		for j := 1; j < len(word.Text); j++ {
			if j%1024 == 0 && ctx.Err() != nil {
				return result
			}
			role := searchShortOption(verb, word.Text[j])
			if role == searchBoolean {
				continue
			}
			consume(role, "-"+string(word.Text[j]), word.Text[j+1:], j+1 < len(word.Text))
			break
		}
	}
	if !explicit && len(operands) > 0 {
		result.patterns[operands[0]] = true
	}
	// A config ending with a value-taking flag can consume even a visible
	// -e, so configuration uncertainty affects explicit patterns too.
	if verb == "rg" && (configUnknown || dialect == shellwords.PowerShell) && !noConfig {
		valid = false
		result.files = nil
		for i := range result.joinedPaths {
			result.joinedPaths[i].knownFile = false
		}
	}
	if !valid {
		result.patterns = nil
	}
	return result
}

// recordSelectStringFiles labels file operands for messages only. Once a
// pattern is supplied, the next positional value is a path. Unrecognized
// options and dynamic values make that positional inference unreliable.
func (s *searchArguments) recordSelectStringFiles(args []shellwords.Word) {
	pattern, positional := false, true
	// PowerShell binds named parameters before positional ones, so beside a
	// named -Pattern a lone positional value is the path wherever it appears.
	// An argument that is not understood leaves that binding unproved.
	named, understood, operands, operand := false, true, 0, 0
	for i := 0; i < len(args); i++ {
		word := args[i]
		flag, _, literalPath := shellwords.PowerShellReadPathFlag(word)
		switch flag {
		case "":
			if !word.Literal || word.Text == "--" {
				positional, understood = false, false
				continue
			}
			operands, operand = operands+1, i
			if !pattern {
				pattern = true
			} else if positional {
				s.recordFile(i)
				positional = false
			}
			continue
		case "-simplematch", "-casesensitive", "-allmatches", "-notmatch", "-quiet", "-list", "-raw", "-noemphasis":
			if _, value, joined := strings.Cut(word.Text, ":"); joined && !strings.EqualFold(value, "$true") && !strings.EqualFold(value, "$false") {
				positional, understood = false, false
			}
			continue
		case "-pattern", "-path":
		default:
			// Every abbreviated prefix of Path also matches Pattern.
			if !literalPath {
				positional, understood = false, false
				continue
			}
		}
		_, value, joined := strings.Cut(word.Text, ":")
		if !joined {
			if i+1 == len(args) {
				return
			}
			if next, _, _ := shellwords.PowerShellReadPathFlag(args[i+1]); next != "" {
				positional, understood = false, false
				continue
			}
			i++
			value = args[i].Text
		}
		if flag == "-pattern" {
			literal := args[i].Literal && value != ""
			positional = positional && !pattern && literal
			understood = understood && !named && literal
			named, pattern = true, true
		} else {
			s.recordFile(i)
			// A named path leaves no parameter for a positional value.
			positional, understood = false, false
		}
	}
	if named && understood && operands == 1 {
		s.recordFile(operand)
	}
}

func searchOptionReadsFile(verb, name string) bool {
	if name == "-f" || name == "--file" {
		return true
	}
	return verb == "rg" && name == "--ignore-file" || verb == "grep" && name == "--exclude-from"
}

func searchLiteralArgument(ctx context.Context, word shellwords.Word, dialect shellwords.Dialect) bool {
	if ctx.Err() != nil {
		return false
	}
	if !word.Literal || strings.HasPrefix(word.Raw, "~") {
		return false
	}
	if dialect == shellwords.POSIX {
		return !posixExpandsPattern(word.Raw) && !searchBraceExpansion(word.Raw)
	}
	// The shared lexer preserves array/splat syntax as words. Only literal
	// scalar arguments have the external command's stable argument roles.
	var quote byte
	for i := 0; i < len(word.Raw); i++ {
		if i%1024 == 0 && ctx.Err() != nil {
			return false
		}
		c := word.Raw[i]
		if quote != 0 {
			if c == quote {
				quote = 0
			}
			continue
		}
		if c == '\'' || c == '"' {
			quote = c
		} else if strings.ContainsRune("`$@,(){}", rune(c)) {
			return false
		}
	}
	return dialect == shellwords.PowerShell && quote == 0 && word.Text != "--%" && ctx.Err() == nil
}

// searchConfigUncertain reports whether ripgrep may load a configuration file
// that could prepend --regexp and turn the apparent implicit pattern into a
// file. It reads the process environment and the call's override containers,
// and never reads configuration contents.
//
// A null or malformed container, a null entry, and a container or name in
// another letter case cannot show that no configuration is set, since the
// executor may still apply them. Each counts as uncertain, so the exemption
// for a pattern that merely looks like a credential path is withheld.
func searchConfigUncertain(o toolcall.Overrides) bool {
	if os.Getenv("RIPGREP_CONFIG_PATH") != "" {
		return true
	}
	values, uncertain := o.Values("RIPGREP_CONFIG_PATH")
	if uncertain {
		return true
	}
	for _, value := range values {
		if value != "" {
			return true
		}
	}
	return false
}

func searchConfigAssignment(word shellwords.Word) bool {
	name, value, found := strings.Cut(word.Text, "=")
	return found && name == "RIPGREP_CONFIG_PATH" && (value != "" || !word.Literal)
}

// Brace expansion changes argv before option decoding, even when the shared
// lexer can represent the original word literally.
func searchBraceExpansion(raw string) bool {
	var quote byte
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if quote != 0 {
			if c == quote {
				quote = 0
			} else if c == '\\' && quote == '"' {
				i++
			}
			continue
		}
		if c == '\\' {
			i++
			continue
		}
		if c == '\'' || c == '"' {
			quote = c
			continue
		}
		if c == '{' || c == '}' {
			return true
		}
	}
	return false
}

type searchOptionRole byte

const (
	searchUnknown searchOptionRole = 0
	searchBoolean searchOptionRole = 'b'
	searchPattern searchOptionRole = 'e'
	searchFile    searchOptionRole = 'f'
	searchFilter  searchOptionRole = 'p'
	searchValue   searchOptionRole = 'v'
)

// An unrecognized role cannot consume a word and shift the implicit pattern.
func searchTakesValue(role searchOptionRole) bool {
	switch role {
	case searchUnknown, searchBoolean:
		return false
	case searchPattern, searchFile, searchFilter, searchValue:
		return true
	default:
		// The consumer must discard all exemptions for an invalid role.
		return false
	}
}

// The tools intentionally have separate arity tables.
func searchShortOption(verb string, option byte) searchOptionRole {
	switch option {
	case 'e':
		return searchPattern
	case 'f':
		return searchFile
	}
	if verb == "grep" {
		if strings.ContainsRune("EFGPivwxzcLlnHhsoqrsRIaUbZV", rune(option)) {
			return searchBoolean
		}
		if strings.ContainsRune("ABCm", rune(option)) {
			return searchValue
		}
		if option == 'd' || option == 'D' {
			return searchValue
		}
	} else {
		if strings.ContainsRune("FPUivwxzcLlnoqsaHhNIuS0", rune(option)) {
			return searchBoolean
		}
		if strings.ContainsRune("ABCEjmrM", rune(option)) {
			return searchValue
		}
		if strings.ContainsRune("gtT", rune(option)) {
			return searchFilter
		}
	}
	return searchUnknown
}

func searchLongOption(verb, option string) searchOptionRole {
	switch option {
	case "--regexp":
		return searchPattern
	case "--file":
		return searchFile
	case "--after-context", "--before-context", "--context", "--max-count":
		return searchValue
	case "--fixed-strings", "--ignore-case", "--invert-match", "--word-regexp", "--line-regexp", "--count", "--files-with-matches", "--files-without-match", "--line-number", "--with-filename", "--no-filename", "--only-matching", "--quiet", "--text", "--null":
		return searchBoolean
	}
	if verb == "grep" {
		switch option {
		case "--extended-regexp", "--basic-regexp", "--perl-regexp", "--recursive", "--dereference-recursive", "--no-messages", "--line-buffered", "--null-data", "--initial-tab", "--byte-offset", "--unix-byte-offsets", "--binary":
			return searchBoolean
		case "--include", "--exclude", "--exclude-dir", "--exclude-from":
			return searchFilter
		case "--binary-files", "--devices", "--directories", "--label", "--group-separator":
			return searchValue
		}
	} else {
		switch option {
		case "--hidden", "--no-ignore", "--no-ignore-vcs", "--no-config", "--smart-case", "--case-sensitive", "--pcre2", "--multiline", "--multiline-dotall", "--no-messages", "--stats", "--trim", "--heading", "--no-heading", "--line-buffered", "--block-buffered", "--search-zip", "--follow":
			return searchBoolean
		case "--glob", "--iglob", "--type", "--type-not", "--ignore-file":
			return searchFilter
		case "--encoding", "--replace", "--threads", "--max-columns", "--max-depth", "--max-filesize", "--color", "--colors", "--sort", "--sortr", "--path-separator", "--context-separator":
			return searchValue
		}
	}
	return searchUnknown
}
