package secretsguard

import (
	"fmt"
	"net/url"
	"slices"
	"strings"

	"github.com/muehz/agentics/hooks/go/internal/argv"
	"github.com/muehz/agentics/hooks/go/internal/shellwords"
)

type flagState uint8

const (
	flagAbsent flagState = iota
	flagTrue
	flagFalse
	flagUnknown
	flagConflict
)

// literalTexts preserves the parsed token text, including dynamic tokens.
// Policy helpers then distinguish literal values from unknown projections by
// the option shape, while retaining joined option identity (for example
// --raw=$MODE) instead of erasing the safety-relevant flag.
func literalTexts(words []shellwords.Word) []string {
	texts := make([]string, len(words))
	for i, word := range words {
		texts[i] = word.Text
	}
	return texts
}

func containsWord(words []string, values ...string) bool {
	return slices.ContainsFunc(words, func(word string) bool {
		return slices.ContainsFunc(values, func(value string) bool {
			return strings.EqualFold(word, value)
		})
	})
}

func sequenceIndex(words []string, sequence ...string) int {
	for i := 0; i+len(sequence) <= len(words); i++ {
		matched := true
		for j, want := range sequence {
			if !strings.EqualFold(words[i+j], want) {
				matched = false
				break
			}
		}
		if matched {
			return i
		}
	}
	return -1
}

func firstOperation(words []string, operations ...string) (string, int) {
	for i := 1; i < len(words); i++ {
		for _, operation := range operations {
			if strings.EqualFold(words[i], operation) {
				return operation, i
			}
		}
	}
	return "", -1
}

func helpProbe(executable string, words []shellwords.Word) bool {
	// A help word after the first `--` is an operand, never a help request.
	probe := literalTexts(words)
	if end := slices.Index(probe, "--"); end >= 0 {
		probe = probe[:end]
	}
	if executable == "aws" {
		return awsHelpProbe(probe)
	}
	return standaloneHelpWord(words[:len(probe)])
}

// standaloneHelpWord reports whether a --help word cannot be the value of the
// option before it. An option not known to be boolean may take the next word,
// and an expansion may be such an option.
func standaloneHelpWord(words []shellwords.Word) bool {
	for i := 1; i < len(words); i++ {
		if !strings.EqualFold(words[i].Text, "--help") || !words[i-1].Literal {
			continue
		}
		previous := words[i-1].Text
		if !strings.HasPrefix(previous, "-") || strings.Contains(previous, "=") ||
			containsWord([]string{previous}, "-json", "--json", "-raw", "--raw", "-no-color", "--no-color") {
			return true
		}
	}
	return false
}

func awsHelpProbe(words []string) bool {
	if len(words) <= 1 || !strings.EqualFold(words[len(words)-1], "help") {
		return false
	}
	if len(words) == 2 {
		return true
	}
	previous := words[len(words)-2]
	if !strings.HasPrefix(previous, "-") {
		return true
	}
	// A final help token after a known boolean option is the AWS help
	// subcommand. An option with an unknown or value-taking shape may have
	// consumed that token, so it cannot grant the help exemption.
	for _, boolean := range []string{
		"--debug", "--no-verify-ssl", "--no-paginate", "--no-sign-request",
		"--no-cli-pager", "--cli-auto-prompt", "--no-cli-auto-prompt",
		"--color", "--no-color",
	} {
		if strings.EqualFold(previous, boolean) {
			return true
		}
	}
	return false
}

type kubernetesResourceKind uint8

const (
	kubernetesResourceUnknown kubernetesResourceKind = iota
	kubernetesResourceNonSecret
	kubernetesResourceSecret
)

type kubernetesRawKind uint8

const (
	kubernetesRawAbsent kubernetesRawKind = iota
	kubernetesRawMetadata
	kubernetesRawSecret
	kubernetesRawUnknown
)

func mustKubectlSubcommandSpec(operation string) argv.Spec {
	spec, ok := argv.KubectlSubcommandSpec(operation)
	if !ok {
		panic("argv: missing kubectl subcommand spec: " + operation)
	}
	return spec.With(argv.FoldNames, argv.ReadNonLiteral, argv.AttachedShort)
}

func mustHelmSubcommandSpec(verb string) argv.Spec {
	spec, ok := argv.HelmSubcommandSpec(verb)
	if !ok {
		panic("argv: missing helm subcommand spec: " + verb)
	}
	return spec.With(argv.FoldNames, argv.ReadNonLiteral, argv.AttachedShort)
}

// The shared kubectl and helm specs are configured with FoldNames, ReadNonLiteral,
// and AttachedShort because this guard matches option names case-insensitively,
// reads non-literal option tokens by text rather than skipping them, and reads
// attached short values such as -oyaml.
var (
	kubectlGlobalSecretSpec     = argv.KubectlGlobalSpec().With(argv.FoldNames, argv.ReadNonLiteral, argv.AttachedShort)
	kubectlGetSecretSpec        = mustKubectlSubcommandSpec("get")
	kubectlConfigViewSecretSpec = mustKubectlSubcommandSpec("config view")
	helmGlobalSecretSpec        = argv.HelmGlobalSpec().With(argv.FoldNames, argv.ReadNonLiteral, argv.AttachedShort)
	helmInstallSecretSpec       = mustHelmSubcommandSpec("install")
	helmUpgradeSecretSpec       = mustHelmSubcommandSpec("upgrade")
)

func isStandaloneHelpFlag(word argv.Word) bool {
	if !word.Literal {
		return false
	}
	lower := strings.ToLower(word.Text)
	return lower == "--help" || lower == "--help=true" || lower == "-h"
}

// leadingCommandFromScanWithHelp interprets a pre-scanned global option pass
// over words[start:] and returns the slice from the first literal operand
// onward. When allowHelp is true, standalone help flags are skipped so help
// probing can select the subcommand grammar when --help or -h precedes the
// verb.
func leadingCommandFromScanWithHelp(words []argv.Word, start int, scan argv.Scan, allowHelp bool) (rest []argv.Word, sawHelp, allLiteral bool, reason string) {
	allLiteral = true
	for _, arg := range scan.Args {
		if !arg.Word.Literal {
			allLiteral = false
		}
		switch {
		case arg.Role == argv.RoleOperand:
			if !arg.Word.Literal {
				return nil, false, false, "non-literal option or operation"
			}
			return words[start+arg.At:], sawHelp, allLiteral, ""
		case arg.Role == argv.RoleEnd:
			return words[start+arg.At+1:], false, allLiteral, ""
		case arg.Role == argv.RoleUnknown:
			if allowHelp && isStandaloneHelpFlag(arg.Word) {
				sawHelp = true
				continue
			}
			return nil, false, allLiteral, "unknown option before subcommand"
		case scan.MissingValue(arg):
			return nil, false, allLiteral, "missing value for option before subcommand"
		}
	}
	return nil, false, allLiteral, ""
}

// noOptionGrammar has no rows, so it consumes no value and only marks the
// first `--`. The readers that test word text themselves use it.
var noOptionGrammar = argv.NewSpec().With(argv.ReadNonLiteral)

// wordsBeforeDoubleDash cuts at the first word whose text is `--` before any
// scan: a value option must not carry the reading past that word by taking it
// as its value.
func wordsBeforeDoubleDash(words []argv.Word) []argv.Word {
	for i, word := range words {
		if word.Text == "--" {
			return words[:i]
		}
	}
	return words
}

// argsBeforeEnd returns one arg per word before the first `--`.
func argsBeforeEnd(words []argv.Word) []argv.Arg {
	scan := noOptionGrammar.Scan(words)
	if end := scan.End(); end >= 0 {
		return scan.Args[:end]
	}
	return scan.Args
}

// scanPastEnds reads words with grammar and goes on reading options after each
// `--`, because kubectl's get index and resource rules skip that word rather
// than stop at it. The scan holds no state from one word to the next except
// the end of options, and a `--` is never a row, so reading each stretch that
// ends in a `--` on its own gives the same args as rescanning the rest after
// every end, in linear time. Each At and ValueAt counts from words[0].
func scanPastEnds(grammar argv.Spec, words []argv.Word) []argv.Arg {
	args := make([]argv.Arg, 0, len(words))
	start := 0
	for i, word := range words {
		if word.Text != "--" && i != len(words)-1 {
			continue
		}
		for _, arg := range grammar.Scan(words[start : i+1]).Args {
			arg.At += start
			if arg.ValueAt >= 0 {
				arg.ValueAt += start
			}
			args = append(args, arg)
		}
		start = i + 1
	}
	return args
}

func flagStateOf(state argv.FlagState) flagState {
	switch state {
	case argv.FlagTrue:
		return flagTrue
	case argv.FlagFalse:
		return flagFalse
	case argv.FlagUnknown:
		return flagUnknown
	case argv.FlagConflict:
		return flagConflict
	}
	return flagAbsent
}

// optionPresentScan reports whether a word before the first `--` names one of
// the options, alone or with `=value`, in any letter case. It skips no value,
// so a word that is only an option's value still counts.
func optionPresentScan(words []argv.Word, names ...string) bool {
	for _, arg := range argsBeforeEnd(words) {
		word := arg.Word.Text
		for _, name := range names {
			if strings.EqualFold(word, name) || strings.HasPrefix(strings.ToLower(word), strings.ToLower(name)+"=") {
				return true
			}
		}
	}
	return false
}

// standaloneHelpProbeFromScan reports whether a standalone help flag appears in
// a pre-`--` scan, with no unknown options or missing option values. Shared
// kubectl and helm specs omit --help and -h so unconsumed help flags arrive as
// RoleUnknown while consumed values arrive as RoleValue.
func standaloneHelpProbeFromScan(scan argv.Scan) bool {
	found := false
	for _, arg := range scan.Args {
		switch arg.Role {
		case argv.RoleOption:
			if scan.MissingValue(arg) {
				return false
			}
		case argv.RoleUnknown:
			if isStandaloneHelpFlag(arg.Word) {
				found = true
				continue
			}
			return false
		}
	}
	return found
}

var awsDecryptionSpec = argv.NewSpec(
	argv.Option{Name: "--with-decryption", Arity: argv.ArityFlag},
	argv.Option{Name: "--no-with-decryption", Arity: argv.ArityFlag},
).With(argv.FoldNames, argv.ReadNonLiteral)

// booleanFlagScan reads a boolean option and its bare negative before the
// first `--`, skipping no value.
func booleanFlagScan(words []argv.Word, positive, negative string) flagState {
	var grammar argv.Spec
	if positive == "--with-decryption" && negative == "--no-with-decryption" {
		grammar = awsDecryptionSpec
	} else {
		rows := []argv.Option{{Name: positive, Arity: argv.ArityFlag}}
		if negative != "" {
			rows = append(rows, argv.Option{Name: negative, Arity: argv.ArityFlag})
		}
		grammar = argv.NewSpec(rows...).With(argv.FoldNames, argv.ReadNonLiteral)
	}
	return booleanFlagFromScan(grammar.Scan(wordsBeforeDoubleDash(words)), positive, negative)
}

// booleanFlagFromScan reads positive from a pre-`--` scan whose grammar holds a
// row for it. An unreadable value reads unknown, and true beside false reads
// conflict; the caller treats both as true. Only a bare negative reads false: a
// negative with a value is not a spelling the rule knows, and it is ignored.
func booleanFlagFromScan(scan argv.Scan, positive, negative string) flagState {
	state := flagStateOf(scan.Flag(positive, ""))
	if negative == "" || state == flagUnknown || state == flagConflict {
		return state
	}
	for _, arg := range scan.Args {
		if arg.Role != argv.RoleOption || arg.Name != negative || arg.HasValue {
			continue
		}
		if state == flagTrue {
			return flagConflict
		}
		state = flagFalse
	}
	return state
}

// outputModeScan reads kubectl's output mode before the first `--`. A
// separate -o or --output matches only in that spelling, while the joined
// forms match in any case, so `-O yaml` stays unread as it always was. A
// missing, empty, dashed, or expanded mode, or two different modes, read as
// present and invalid.
func outputModeScan(words []argv.Word) (present bool, value string, valid bool) {
	args := argsBeforeEnd(words)
	for i := 0; i < len(args); i++ {
		word := args[i].Word.Text
		var candidate string
		switch {
		case word == "-o" || word == "--output":
			present = true
			if i+1 >= len(args) || args[i+1].Word.Text == "" || strings.HasPrefix(args[i+1].Word.Text, "-") {
				return true, "", false
			}
			candidate = args[i+1].Word.Text
			i++
		case strings.HasPrefix(strings.ToLower(word), "--output="):
			present = true
			candidate = word[len("--output="):]
		case strings.HasPrefix(strings.ToLower(word), "-o="):
			present = true
			candidate = word[len("-o="):]
		case len(word) > 2 && strings.HasPrefix(strings.ToLower(word), "-o"):
			present = true
			candidate = word[2:]
		default:
			continue
		}
		candidate = strings.ToLower(candidate)
		if candidate == "" || strings.Contains(candidate, "$") {
			return true, "", false
		}
		if value != "" && value != candidate {
			return true, "", false
		}
		value = candidate
	}
	return present, value, true
}

// classifyKubernetesRawTarget classifies the path that kubectl requests for a
// --raw value. kubectl parses the value as a URL, so percent escapes are
// decoded and the query and fragment are not part of the path.
func classifyKubernetesRawTarget(target string) kubernetesRawKind {
	parsed, err := url.Parse(target)
	if err != nil {
		return kubernetesRawUnknown
	}
	clean := strings.ToLower(parsed.Path)
	for _, segment := range strings.Split(clean, "/") {
		if segment == "secret" || segment == "secrets" {
			return kubernetesRawSecret
		}
	}
	parts := strings.Split(strings.Trim(clean, "/"), "/")
	if clean == "/version" || (len(parts) <= 2 && parts[0] == "api") ||
		(len(parts) <= 3 && parts[0] == "apis") {
		return kubernetesRawMetadata
	}
	return kubernetesRawUnknown
}

// kubernetesRawReadFromScan classifies every --raw endpoint after the
// executable using preScan (for words before the first `--` under preEndSpec)
// and postEnd (words after the first `--`, scanned with noOptionGrammar because
// kubectl still reads --raw there).
func kubernetesRawReadFromScan(preScan argv.Scan, postEnd []argv.Word, preEndSpec argv.Spec) kubernetesRawKind {
	result := kubernetesRawAbsent
	arity, ok := preEndSpec.OptionArity("--raw")
	rawTakesValue := ok && arity == argv.ArityValue
	preArgs := preScan.Args
	for i := 0; i < len(preArgs); i++ {
		arg := preArgs[i]
		var target string
		switch arg.Role {
		case argv.RoleValue, argv.RoleOperand:
			continue
		case argv.RoleOption:
			if !rawTakesValue || arg.Name != "--raw" {
				continue
			}
			if !arg.HasValue || !arg.Value.Literal {
				return kubernetesRawUnknown
			}
			target = arg.Value.Text
		case argv.RoleUnknown:
			text := strings.ToLower(arg.Word.Text)
			switch {
			case text == "--raw":
				if i+1 >= len(preArgs) || !preArgs[i+1].Word.Literal {
					return kubernetesRawUnknown
				}
				target = preArgs[i+1].Word.Text
				i++
			case strings.HasPrefix(text, "--raw="):
				if !arg.Word.Literal {
					return kubernetesRawUnknown
				}
				target = arg.Word.Text[len("--raw="):]
			default:
				continue
			}
		default:
			continue
		}
		switch classifyKubernetesRawTarget(target) {
		case kubernetesRawSecret:
			return kubernetesRawSecret
		case kubernetesRawMetadata:
			if result == kubernetesRawAbsent {
				result = kubernetesRawMetadata
			}
		case kubernetesRawUnknown:
			result = kubernetesRawUnknown
		}
	}
	if len(postEnd) == 0 {
		return result
	}
	postArgs := noOptionGrammar.Scan(postEnd).Args
	for i := 0; i < len(postArgs); i++ {
		text := strings.ToLower(postArgs[i].Word.Text)
		var target string
		switch {
		case text == "--raw":
			if i+1 >= len(postArgs) || !postArgs[i+1].Word.Literal {
				return kubernetesRawUnknown
			}
			target = postArgs[i+1].Word.Text
			i++
		case strings.HasPrefix(text, "--raw="):
			if !postArgs[i].Word.Literal {
				return kubernetesRawUnknown
			}
			target = postArgs[i].Word.Text[len("--raw="):]
		default:
			continue
		}
		switch classifyKubernetesRawTarget(target) {
		case kubernetesRawSecret:
			return kubernetesRawSecret
		case kubernetesRawMetadata:
			if result == kubernetesRawAbsent {
				result = kubernetesRawMetadata
			}
		case kubernetesRawUnknown:
			result = kubernetesRawUnknown
		}
	}
	return result
}

// kubernetesGetIndexFromArgs returns the index in invocation.Words of a leading
// get verb from pre-scanned kubectlGlobalSecretSpec args (past any `--`).
func kubernetesGetIndexFromArgs(args []argv.Arg) (index int, ambiguous bool) {
	for _, arg := range args {
		switch arg.Role {
		case argv.RoleEnd, argv.RoleValue:
			continue
		case argv.RoleOption:
			if arity, ok := kubectlGlobalSecretSpec.OptionArity(arg.Name); ok && arity == argv.ArityValue && !arg.HasValue {
				return -1, true
			}
			continue
		case argv.RoleUnknown:
			return -1, true
		}
		if strings.EqualFold(arg.Word.Text, "get") {
			return arg.At + 1, false
		}
		return -1, false
	}
	return -1, false
}

// kubernetesSecretResourceScan classifies the resource operand after the get
// at getIndex. An unknown option may be boolean or may take the next word, and
// a value option may lack its value, so either before the resource leaves it
// unknown; so does a resource from an expansion. Unknown never authorizes
// structured output. After a type/name operand every later operand names its
// own type, so all of them are read; after a bare type they are object names.
func kubernetesSecretResourceScan(words []argv.Word, getIndex int) kubernetesResourceKind {
	typeNames := false
	for _, arg := range scanPastEnds(kubectlGetSecretSpec, words[getIndex+1:]) {
		switch arg.Role {
		case argv.RoleEnd, argv.RoleValue:
			continue
		case argv.RoleOption:
			if arity, ok := kubectlGetSecretSpec.OptionArity(arg.Name); ok && arity == argv.ArityValue && !arg.HasValue {
				return kubernetesResourceUnknown
			}
			continue
		case argv.RoleUnknown:
			// An expansion here can add further type/name operands.
			if typeNames && arg.Word.Literal {
				continue
			}
			return kubernetesResourceUnknown
		}
		if !arg.Word.Literal {
			return kubernetesResourceUnknown
		}
		lower := strings.ToLower(arg.Word.Text)
		for _, resource := range strings.Split(lower, ",") {
			resourceType := strings.SplitN(resource, "/", 2)[0]
			resourceBase := strings.SplitN(resourceType, ".", 2)[0]
			if resourceBase == "secret" || resourceBase == "secrets" {
				return kubernetesResourceSecret
			}
		}
		if strings.HasPrefix(lower, "$") {
			return kubernetesResourceUnknown
		}
		if !typeNames && !strings.Contains(lower, "/") {
			return kubernetesResourceNonSecret
		}
		typeNames = true
	}
	if typeNames {
		return kubernetesResourceNonSecret
	}
	return kubernetesResourceUnknown
}

func terraformOutputHasName(words []string, operationIndex int) bool {
	afterDoubleDash := false
	for _, word := range words[operationIndex+1:] {
		if word == "--" {
			afterDoubleDash = true
			continue
		}
		if word == "" {
			continue
		}
		if afterDoubleDash || !strings.HasPrefix(word, "-") {
			return true
		}
	}
	return false
}

// awsOperation reports whether one of operations follows service. Global
// options and their values may sit between the two.
func awsOperation(words []string, service string, operations ...string) bool {
	i := sequenceIndex(words, service)
	return i >= 0 && containsWord(words[i+1:], operations...)
}

// isConfigView reports whether rest, which starts at the leading operation, is
// config view. Global options may sit between the two words.
func isConfigView(rest []argv.Word) bool {
	if len(rest) == 0 || !strings.EqualFold(rest[0].Text, "config") {
		return false
	}
	scan := kubectlGlobalSecretSpec.Scan(rest[1:])
	nested, _, _, reason := leadingCommandFromScanWithHelp(rest, 1, scan, true)
	return reason == "" && len(nested) > 0 && strings.EqualFold(nested[0].Text, "view")
}

// secretCommands are the executable names commandSecretReason has a branch for. Each name must be Classified in argv,
// so the vocabulary names every command the guard dispatches on, and a name is added here before its branch.
var secretCommands = map[string]bool{
	"helm": true, "aws": true, "kubectl": true, "terraform": true, "tofu": true,
}

// commandSecretReason returns a denial only for the frozen R06/R07 command
// families. It never searches substrings or evaluates JMESPath/templates.
func commandSecretReason(invocation shellwords.Invocation) (string, bool) {
	if !invocation.Inspectable {
		return "secrets-guardian could not safely inspect a recognized command wrapper: " + invocation.Reason.String(), true
	}
	if len(invocation.Words) == 0 || !invocation.Words[0].Literal {
		return "", false
	}
	executable := strings.ToLower(shellwords.ExecutableName(invocation.Words[0].Text))
	if !secretCommands[executable] {
		return "", false
	}
	words := literalTexts(invocation.Words)
	if executable != "kubectl" && executable != "helm" && invocation.Complete && helpProbe(executable, invocation.Words) {
		return "", false
	}

	switch executable {
	case "helm":
		restWords := invocation.Words[1:]
		if len(restWords) == 0 {
			return "", false
		}
		preEnd := wordsBeforeDoubleDash(restWords)
		globalScan := helmGlobalSecretSpec.Scan(restWords)
		// Track any subcommand pre-`--` scan performed for help probing so the
		// dry-run and hide-secret checks reuse it without scanning twice.
		var cachedOp string
		var cachedPreScan argv.Scan
		if invocation.Complete {
			helpRest, sawHelp, allLiteral, helpReason := leadingCommandFromScanWithHelp(invocation.Words, 1, globalScan, true)
			spec := helmGlobalSecretSpec
			op := ""
			if helpReason == "" && len(helpRest) > 0 {
				switch strings.ToLower(helpRest[0].Text) {
				case "install":
					op = "install"
					spec = helmInstallSecretSpec
				case "upgrade":
					op = "upgrade"
					spec = helmUpgradeSecretSpec
				default:
					// Only helm install and upgrade are secret-reading verbs. When
					// every pre-verb token is literal and a leading standalone help
					// flag precedes a non-install/upgrade subcommand (before `--`),
					// helm cannot execute install or upgrade.
					if sawHelp && allLiteral {
						return "", false
					}
				}
			}
			var helpScan argv.Scan
			if op == "" && len(preEnd) == len(restWords) {
				helpScan = globalScan
			} else if len(preEnd) > 0 {
				helpScan = spec.Scan(preEnd)
				if op != "" {
					cachedOp = op
					cachedPreScan = helpScan
				}
			}
			if standaloneHelpProbeFromScan(helpScan) {
				return "", false
			}
		}
		rest, _, _, reason := leadingCommandFromScanWithHelp(invocation.Words, 1, globalScan, false)
		if reason == "" {
			if len(rest) == 0 {
				return "", false
			}
			var operation string
			var spec argv.Spec
			switch strings.ToLower(rest[0].Text) {
			case "install":
				operation = "install"
				spec = helmInstallSecretSpec
			case "upgrade":
				operation = "upgrade"
				spec = helmUpgradeSecretSpec
			default:
				return "", false
			}
			subScan := cachedPreScan
			if cachedOp != operation {
				subScan = spec.Scan(preEnd)
			}
			dryRun := flagStateOf(subScan.Flag("--dry-run", ""))
			if dryRun == flagTrue || dryRun == flagUnknown || dryRun == flagConflict {
				hideSecret := booleanFlagFromScan(subScan, "--hide-secret", "")
				safeHide := invocation.Complete && hideSecret == flagTrue
				if safeHide {
					for _, arg := range subScan.Args {
						// An expansion can add a later --hide-secret=false.
						if !arg.Word.Literal || arg.Role == argv.RoleUnknown || subScan.MissingValue(arg) {
							safeHide = false
							break
						}
					}
				}
				if !safeHide {
					return fmt.Sprintf("helm %s dry-run can print Kubernetes Secret data; add --hide-secret=true", operation), true
				}
			}
		} else if containsWord(words[1:], "install", "upgrade") {
			operation := "install"
			spec := helmInstallSecretSpec
			if containsWord(words[1:], "upgrade") {
				operation = "upgrade"
				spec = helmUpgradeSecretSpec
			}
			subScan := cachedPreScan
			if cachedOp != operation {
				subScan = spec.Scan(preEnd)
			}
			dryRun := flagStateOf(subScan.Flag("--dry-run", ""))
			dryRunPresent := optionPresentScan(restWords, "--dry-run")
			if dryRun == flagTrue || dryRun == flagUnknown || dryRun == flagConflict || (dryRunPresent && dryRun != flagFalse) {
				return fmt.Sprintf("helm %s dry-run can print Kubernetes Secret data; add --hide-secret=true", operation), true
			}
		}

	case "aws":
		if awsOperation(words, "secretsmanager", "get-secret-value", "batch-get-secret-value") {
			return "AWS Secrets Manager value reads print secret material; use describe-secret or list-secrets for metadata", true
		}
		if awsOperation(words, "ssm", "get-parameter", "get-parameters", "get-parameters-by-path", "get-parameter-history") {
			decryption := booleanFlagScan(invocation.Words, "--with-decryption", "--no-with-decryption")
			if !invocation.Complete || decryption == flagTrue || decryption == flagUnknown || decryption == flagConflict ||
				optionPresentScan(invocation.Words, "--cli-input-json", "--cli-input-yaml") {
				return "AWS SSM decrypted parameter reads print secret material; use describe-parameters for metadata", true
			}
		}

	case "kubectl":
		restWords := invocation.Words[1:]
		if len(restWords) == 0 {
			return "", false
		}
		preEnd := wordsBeforeDoubleDash(restWords)
		var postEnd []argv.Word
		if len(preEnd) < len(restWords) {
			postEnd = restWords[len(preEnd)+1:]
		}
		globalScan := kubectlGlobalSecretSpec.Scan(restWords)
		const (
			kSpecNone = iota
			kSpecGlobal
			kSpecGet
			kSpecConfigView
		)
		cachedKind := kSpecNone
		var cachedPreScan argv.Scan
		// leading is nil when the words before the operation cannot be read.
		leading, _, _, _ := leadingCommandFromScanWithHelp(invocation.Words, 1, globalScan, true)
		leadsConfigView := isConfigView(leading)
		if invocation.Complete {
			kind := kSpecGlobal
			spec := kubectlGlobalSecretSpec
			switch {
			case leadsConfigView:
				kind = kSpecConfigView
				spec = kubectlConfigViewSecretSpec
			case len(leading) > 0 && strings.EqualFold(leading[0].Text, "get"):
				kind = kSpecGet
				spec = kubectlGetSecretSpec
			}
			var helpScan argv.Scan
			if kind == kSpecGlobal && len(preEnd) == len(restWords) {
				helpScan = globalScan
				cachedKind = kSpecGlobal
				cachedPreScan = globalScan
			} else if len(preEnd) > 0 {
				helpScan = spec.Scan(preEnd)
				cachedKind = kind
				cachedPreScan = helpScan
			}
			if standaloneHelpProbeFromScan(helpScan) {
				return "", false
			}
		}
		// The adjacent pair still counts where the leading operation is unreadable.
		configView := leadsConfigView || sequenceIndex(words, "config", "view") >= 0
		if configView {
			if !invocation.Complete {
				return "kubectl config view has dynamically appended arguments; omit dynamic execution and use the redacted form", true
			}
			if cachedKind != kSpecConfigView {
				cachedPreScan = kubectlConfigViewSecretSpec.Scan(preEnd)
				cachedKind = kSpecConfigView
			}
			raw := booleanFlagFromScan(cachedPreScan, "--raw", "")
			if raw == flagTrue || raw == flagUnknown || raw == flagConflict {
				return "kubectl config view --raw prints credential material; omit --raw for redacted output", true
			}
		}
		var getIndex int
		var getAmbiguous bool
		if len(preEnd) == len(restWords) {
			getIndex, getAmbiguous = kubernetesGetIndexFromArgs(globalScan.Args)
		} else {
			getIndex, getAmbiguous = kubernetesGetIndexFromArgs(scanPastEnds(kubectlGlobalSecretSpec, restWords))
		}
		wantKind := kSpecGlobal
		preEndSpec := kubectlGlobalSecretSpec
		switch {
		case configView:
			wantKind = kSpecConfigView
			preEndSpec = kubectlConfigViewSecretSpec
		case getIndex >= 0:
			wantKind = kSpecGet
			preEndSpec = kubectlGetSecretSpec
		}
		var preScan argv.Scan
		switch {
		case cachedKind == wantKind:
			preScan = cachedPreScan
		case wantKind == kSpecGlobal && len(preEnd) == len(restWords):
			preScan = globalScan
		default:
			preScan = preEndSpec.Scan(preEnd)
		}
		switch kubernetesRawReadFromScan(preScan, postEnd, preEndSpec) {
		case kubernetesRawSecret:
			return "kubectl raw Secret API reads print credential material; use a metadata endpoint or -o name", true
		case kubernetesRawUnknown:
			return "kubectl raw output has an unknown endpoint; use a redacted metadata endpoint", true
		}
		if getIndex < 0 && getAmbiguous && containsWord(words, "get") {
			present, mode, valid := outputModeScan(invocation.Words)
			if present && (!valid || (mode != "name" && mode != "wide")) {
				return "kubectl get has an ambiguous option before its resource; use -o name or the default redacted table", true
			}
		}
		if getIndex >= 0 {
			resourceKind := kubernetesSecretResourceScan(invocation.Words, getIndex)
			if resourceKind == kubernetesResourceUnknown {
				if !invocation.Complete {
					return "kubectl Secret read has dynamically appended arguments; use -o name or the default redacted table", true
				}
				present, mode, valid := outputModeScan(invocation.Words)
				if !present || (valid && (mode == "name" || mode == "wide")) {
					return "", false
				}
				return "kubectl secret read has an unknown resource or output mode; use -o name or the default redacted table", true
			}
			if resourceKind != kubernetesResourceSecret {
				return "", false
			}
			if !invocation.Complete {
				return "kubectl Secret read has dynamically appended arguments; use -o name or the default redacted table", true
			}
			present, mode, valid := outputModeScan(invocation.Words)
			if !present {
				return "", false
			}
			if !valid {
				return "kubectl secret read has an uninspectable output mode; use -o name or the default redacted table", true
			}
			if mode != "name" && mode != "wide" {
				return "kubectl structured Secret output can print data; use -o name or the default redacted table", true
			}
		}

	case "terraform", "tofu":
		operation, operationIndex := firstOperation(words, "output", "show", "state")
		switch operation {
		case "output":
			if !invocation.Complete || optionPresentScan(invocation.Words, "-json", "--json", "-raw", "--raw") || terraformOutputHasName(words, operationIndex) {
				return executable + " output by name, -json, or -raw can print sensitive values; run unnamed `" + executable + " output` for redacted output", true
			}
		case "show":
			if !invocation.Complete || optionPresentScan(invocation.Words, "-json", "--json") {
				return executable + " show -json can print resolved sensitive values; use the human-readable redacted form", true
			}
		case "state":
			if !invocation.Complete {
				return executable + " state has dynamically appended arguments; use `" + executable + " state list` for structure", true
			}
			if operationIndex+1 < len(words) && strings.EqualFold(words[operationIndex+1], "pull") {
				return executable + " state pull prints the complete state; use `" + executable + " state list` for structure", true
			}
		}
	}
	return "", false
}
