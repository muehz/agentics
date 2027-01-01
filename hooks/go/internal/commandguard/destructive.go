package commandguard

import (
	"strconv"
	"strings"

	"github.com/muehz/agentics/hooks/go/internal/pathshape"
	"github.com/muehz/agentics/hooks/go/internal/shellwords"
)

const (
	destructiveFileSuggestion = "Remove only specific, verified paths. Broad recursive deletion is blocked; target one known child path instead."
	deletionTargetSuggestion  = "The guard could not verify every deletion target. List the intended files first. For a deletion, use one verified literal path and supported options."
	findDeleteSuggestion      = "Use find against one specific child path, inspect the matches, and delete only that bounded result."
)

func protectedDeletionComponent(component string) bool {
	component = strings.ToLower(component)
	return component == ".git" || component == ".env" || strings.HasPrefix(component, ".env.")
}

// checkProtectedDeletion returns true only when the legacy protected-path
// rules have no remaining executable context to inspect.
func checkProtectedDeletion(invocations []shellwords.Invocation, report reportFunc) bool {
	return checkProtectedDeletionWithContext(invocations, nil, true, report)
}

func checkProtectedDeletionWithContext(invocations []shellwords.Invocation, cache *runCache, needComplete bool, report reportFunc) bool {
	if !needComplete && cache != nil && cache.unionFlags&exeProtectedDel == 0 {
		return false
	}
	complete := needComplete
	for idx, inv := range invocations {
		// Assignments may configure executable consumers. This classifier
		// establishes operand roles only, not the meaning of environment data.
		if len(inv.Assignments) != 0 {
			complete = false
		}
		if !inv.Inspectable || !inv.Complete || len(inv.Words) == 0 {
			complete = false
			continue
		}
		var exe string
		var isProtectedDel bool
		if cache != nil {
			meta := cache.meta[idx]
			exe = meta.exe
			isProtectedDel = meta.flags&exeProtectedDel != 0
		} else {
			exe = strings.ToLower(shellwords.ExecutableName(inv.Words[0].Text))
			isProtectedDel = exeDispatch[exe]&exeProtectedDel != 0
		}
		if !isProtectedDel {
			if complete {
				complete = protectedDeletionInertContext(inv)
			}
			continue
		}
		if inv.Dialect == shellwords.PowerShell && exe != "unlink" {
			edit := cache.fileEdit(idx, exe, inv)
			understood := !edit.unknown && !edit.preview && len(edit.targets) > 0 && literalRemovalArgs(inv.Words[1:])
			for i, word := range edit.targets {
				environment := environmentRemoval(inv.Words[0], word)
				if !powerShellRemovalLiteral(word) || (!environment && !powerShellRemovalPathKnown(word.Text)) ||
					(!(edit.literalPath && i == 0) && strings.ContainsAny(word.Text, "*?[]")) {
					understood = false
				}
				if environment {
					// Env: removal has its own consumer and cannot establish
					// completeness for the fallback filesystem checks.
					complete = false
					continue
				}
				reportProtectedDeletion(exe, word, report)
			}
			if !understood {
				complete = false
				if _, broad := broadProviderRemoval(edit); edit.unknown || !broad {
					report(ruleUninspectableDeletion, inv.Raw, deletionTargetSuggestion)
				}
			}
			if complete {
				redirects, ok := inv.OwnRedirects()
				complete = ok && len(redirects) == 0 && len(inv.Wrappers) == 0 && inv.Parent < 0 && !inv.PipelineInput && !inv.PipelineOutput
			}
			continue
		}
		if inv.Dialect != shellwords.POSIX || exe == "remove-item" || exe == "ri" {
			complete = false
			continue
		}
		args := inv.Words[1:]
		if exe == "del" || exe == "erase" {
			// Keep the raw CMD rules active for slash switches and other
			// spellings whose roles the POSIX parser cannot establish.
			if len(args) == 0 {
				complete = false
			}
			for _, word := range args {
				if !word.Literal || hasActiveDataExpansion(word.Raw) || strings.HasPrefix(word.Text, "/") || strings.HasPrefix(word.Text, "-") {
					complete = false
				}
				reportProtectedDeletion(exe, word, report)
			}
			continue
		}
		rm := cache.fileEdit(idx, exe, inv)
		understood := !rm.unknown && len(rm.targets) > 0 && (exe != "unlink" || len(rm.targets) == 1)
		for _, word := range rm.targets {
			if !word.Literal || hasActiveDataExpansion(word.Raw) {
				understood = false
			}
			reportProtectedDeletion(exe, word, report)
		}
		if !understood {
			complete = false
			if _, broad, _ := classifyRMTargets(rm); !broad {
				report(ruleUninspectableDeletion, inv.Raw, deletionTargetSuggestion)
			}
		}
	}
	return complete
}

func reportProtectedDeletion(exe string, word shellwords.Word, report reportFunc) {
	if !word.Literal {
		return
	}
	parts := strings.Split(normalizeDotSegments(word.Text), "/")
	for i, part := range parts {
		if !protectedDeletionComponent(part) || (i != len(parts)-1 && !strings.EqualFold(part, ".git")) {
			continue
		}
		suggestion := "Move the .env file to a backup location instead of removing it."
		if strings.EqualFold(part, ".git") {
			suggestion = "Do not delete the .git directory. Use Git commands to manage repository state."
		}
		report(ruleProtectedDeletion, exe+" "+word.Raw, suggestion)
		break
	}
}

func environmentRemoval(command, word shellwords.Word) bool {
	if !strings.EqualFold(command.Text, "Remove-Item") || len(word.Text) <= len("Env:") || !strings.EqualFold(word.Text[:len("Env:")], "Env:") {
		return false
	}
	name := strings.TrimPrefix(word.Text[len("Env:"):], `\`)
	return name != "" && !strings.ContainsAny(name, `:/\`)
}

func powerShellRemovalPathKnown(path string) bool {
	path = strings.ReplaceAll(path, `\`, "/")
	// Provider namespaces, PSDrives, UNC/device paths and drive-relative paths
	// require resolution beyond ordinary lexical filesystem components. Keep
	// their evidence instead of treating a familiar suffix as a complete path.
	if strings.HasPrefix(path, "//") {
		return false
	}
	if colon := strings.IndexByte(path, ':'); colon >= 0 {
		return colon == 1 && len(path) >= 3 && path[2] == '/' &&
			(path[0] >= 'A' && path[0] <= 'Z' || path[0] >= 'a' && path[0] <= 'z') &&
			!strings.ContainsRune(path[2:], ':')
	}
	return true
}

// The provider binder normalizes parameter names and consumes switch values.
// Deletion also requires the original spelling to be inspectable.
func literalRemovalArgs(args []shellwords.Word) bool {
	options := true
	for _, word := range args {
		if !powerShellRemovalLiteral(word) {
			return false
		}
		if options && !word.Quoted && word.Text == "--" {
			options = false
		} else if options && strings.IndexAny(word.Raw, "-–—―") == 0 {
			head, _, _ := strings.Cut(word.Raw, ":")
			if strings.ContainsRune(head, '`') {
				return false
			}
		}
	}
	return true
}

func powerShellRemovalLiteral(word shellwords.Word) bool {
	if !word.Literal {
		return false
	}
	if !strings.ContainsAny(word.Raw, "@,") {
		return true
	}
	// Arrays and splats have argument-mode meaning outside a complete quoted
	// scalar. Mixed quoting remains unproven rather than flattening that role.
	return len(word.Raw) >= 2 && (word.Raw[0] == '\'' || word.Raw[0] == '"') &&
		word.Raw[len(word.Raw)-1] == word.Raw[0] && !strings.ContainsRune(word.Raw[1:len(word.Raw)-1], rune(word.Raw[0]))
}

// protectedDeletionInertContext proves a closed consumer contract. Arbitrary
// executable arguments remain evidence even when deletion names are embedded
// inside another language's punctuation or an option value.
func protectedDeletionInertContext(inv shellwords.Invocation) bool {
	if inv.Dialect != shellwords.POSIX || len(inv.Words) == 0 || len(inv.Wrappers) != 0 || len(inv.Assignments) != 0 ||
		inv.Parent >= 0 || inv.Before == shellwords.Group || inv.Before == shellwords.Substitution || inv.Before == shellwords.Background {
		return false
	}
	for _, word := range inv.Words {
		if !word.Literal || hasActiveDataExpansion(word.Raw) {
			return false
		}
	}
	redirects, ok := inv.OwnRedirects()
	if !ok || len(redirects) != 0 {
		return false
	}
	words := inv.Words
	if words[0].Text == "docker" {
		// Only this bounded run form has known option roles and an explicit
		// inert child. An image's default command or entrypoint overrides
		// cannot borrow the --rm option's harmlessness.
		if len(words) < 4 || words[1].Text != "run" {
			return false
		}
		i := 2
		for i < len(words) && strings.HasPrefix(words[i].Text, "-") {
			switch words[i].Text {
			case "--rm":
				i++
			case "--mount":
				i += 2
			default:
				return false
			}
		}
		if i+1 >= len(words) {
			return false
		}
		words = words[i+1:]
		inv.Words = words
	}
	if words[0].Text == "ls" {
		return isInertLsArgs(words)
	}
	return fullInertInvocationProof(inv.Raw, shellwords.Result{Invocations: []shellwords.Invocation{inv}}, nil, nil)
}

// isInertLsArgs validates the closed boolean-only ls option set without
// constructing a per-invocation argv.Spec. Every word in words is already
// verified literal by protectedDeletionInertContext.
func isInertLsArgs(words []shellwords.Word) bool {
	for _, word := range words[1:] {
		text := word.Text
		if text == "--" {
			return true
		}
		if len(text) <= 1 || text[0] != '-' {
			continue
		}
		if text[1] == '-' {
			switch text {
			case "--all", "--almost-all", "--directory", "--human-readable", "--recursive":
				continue
			default:
				return false
			}
		}
		for i := 1; i < len(text); i++ {
			switch text[i] {
			case 'a', 'A', 'l', 'd', 'h', 'R':
			default:
				return false
			}
		}
	}
	return true
}

// checkDestructiveCommands applies C01 and C08 to literal shell invocations.
// The shared parser has already removed supported wrappers and kept quote and
// expansion provenance on every word.
func checkDestructiveCommands(invocations []shellwords.Invocation, report reportFunc) {
	checkDestructiveCommandsWithCache(invocations, nil, report)
}

func checkDestructiveCommandsWithCache(invocations []shellwords.Invocation, cache *runCache, report reportFunc) {
	if cache != nil && cache.unionFlags&exeDestructive == 0 {
		return
	}
	for idx, inv := range invocations {
		if !inv.Inspectable || len(inv.Words) == 0 {
			continue
		}
		var exe string
		if cache != nil {
			meta := cache.meta[idx]
			if meta.flags&exeDestructive == 0 {
				continue
			}
			exe = meta.exe
		} else {
			exe = strings.ToLower(shellwords.ExecutableName(inv.Words[0].Text))
		}
		if inv.Dialect == shellwords.PowerShell && (exe == "remove-item" || exe == "rm" || exe == "ri" || exe == "del" || exe == "erase") {
			if match, ok := broadProviderRemoval(cache.fileEdit(idx, exe, inv)); ok {
				report(ruleBroadRemoveItem, match, destructiveFileSuggestion)
			}
			continue
		}
		switch exe {
		case "rm":
			if match, broad, active := classifyRMTargets(cache.fileEdit(idx, exe, inv)); active {
				if broad {
					report(ruleBroadRm, match, rmBroadSuggestion(match))
				} else {
					report(ruleTargetedRmAdvice, match,
						"In a git repo, prefer 'git clean -f <path>' for non-ignored untracked files; targeted rm remains appropriate for ignored build artifacts.")
				}
			}
		case "remove-item":
			if match, ok := broadRemoveItem(inv.Words); ok {
				report(ruleBroadRemoveItem, match, destructiveFileSuggestion)
			}
		case "find":
			if match, broad, active := classifyFindDelete(inv.Words); active {
				if broad {
					report(ruleBroadFindDelete, match, findDeleteSuggestion)
				} else {
					report(ruleFindDeleteAdvice, match,
						"Use targeted removal on specific known paths instead of 'find -delete'.")
				}
			}
		case "chmod":
			if match, ok := worldWritableChmod(inv.Words); ok {
				report(ruleWorldWritableChmod, match, chmodSuggestion(inv.Words))
			}
		}
	}
}

func rmBroadSuggestion(match string) string {
	target := strings.TrimSpace(strings.TrimPrefix(match, "rm"))
	target = strings.Trim(target, `"'`)
	target = normalizeDotSegments(target)
	switch {
	case strings.HasPrefix(target, "/"):
		return "Remove only specific, verified paths instead of the filesystem root. If the user still wants to delete the root, tell the user that agents cannot perform this action and ask them to run it manually in their own terminal."
	case target == "." || strings.HasPrefix(target, "./"):
		return "Remove only specific, verified paths instead of the current directory. If the user still wants to delete the entire current directory, tell the user that agents cannot perform this action and ask them to run it manually in their own terminal."
	case target == ".." || strings.HasPrefix(target, "../"):
		return "Remove only specific, verified paths instead of a parent directory. If the user still wants to delete the parent directory recursively, tell the user that agents cannot perform this action and ask them to run it manually in their own terminal."
	default:
		return "Remove only specific, verified paths instead of the home directory. If the user still wants to delete the entire home directory, tell the user that agents cannot perform this action and ask them to run it manually in their own terminal."
	}
}

func chmodSuggestion(words []shellwords.Word) string {
	for _, word := range words[1:] {
		if word.Text == "-R" || len(word.Text) > 1 && word.Text[0] == '-' && strings.ContainsRune(word.Text[1:], 'R') {
			return "Use specific permissions such as 'chmod -R 755' and limit the operation to verified paths."
		}
	}
	return "Use 'chmod 755' for directories or 'chmod 644' for files instead."
}

func classifyRM(words []shellwords.Word) (match string, broad, active bool) {
	return classifyRMTargets(bindFileEdit("rm", words[1:], shellwords.POSIX))
}

func classifyRMTargets(rm fileEdit) (match string, broad, active bool) {
	if !rm.recursive || !rm.force {
		return "", false, false
	}
	targets := rm.targets
	for _, target := range targets {
		if isBroadTarget(target) {
			return "rm " + target.Raw, true, true
		}
	}
	if len(targets) > 0 {
		return "rm " + targets[0].Raw, false, true
	}
	return "", false, false
}

func broadRemoveItem(words []shellwords.Word) (string, bool) {
	return broadProviderRemoval(bindProviderEdit("remove-item", words[1:]))
}

func broadProviderRemoval(edit fileEdit) (string, bool) {
	for i, word := range edit.targets {
		if edit.literalPath && i == 0 && strings.ContainsAny(word.Text, "*?[]") {
			continue
		}
		if isLiteralRemovalRoot(word) || edit.recursive && isBroadTarget(word) {
			return "Remove-Item " + word.Raw, true
		}
	}
	return "", false
}

func isLiteralRemovalRoot(word shellwords.Word) bool {
	if !word.Literal {
		return false
	}
	text := normalizeDotSegments(word.Text)
	return text == "/" || pathshape.HasDrive(text) && len(text) == 3 && text[2] == '/'
}

func classifyFindDelete(words []shellwords.Word) (match string, broad, active bool) {
	deleteSeen := false
	for _, word := range words[1:] {
		if word.Text == "-delete" {
			deleteSeen = true
			break
		}
	}
	if !deleteSeen {
		return "", false, false
	}
	var roots []shellwords.Word
	options := true
	for i := 1; i < len(words); i++ {
		text := words[i].Text
		if options && len(roots) == 0 {
			switch text {
			case "-H", "-L", "-P":
				continue
			case "--":
				options = false
				continue
			case "-D", "-O":
				if i+1 < len(words) {
					i++
					continue
				}
				return "find -delete", true, true
			}
			if strings.HasPrefix(text, "-D") || strings.HasPrefix(text, "-O") {
				continue
			}
			if strings.HasPrefix(text, "-") {
				break
			}
		}
		if text == "!" || text == "(" || text == ")" {
			break
		}
		if strings.HasPrefix(text, "-") {
			break
		}
		roots = append(roots, words[i])
	}
	if len(roots) == 0 {
		return "find -delete", true, true
	}
	for _, root := range roots {
		if isBroadTarget(root) {
			return "find " + root.Raw + " -delete", true, true
		}
	}
	return "find " + roots[0].Raw + " -delete", false, true
}

func worldWritableChmod(words []shellwords.Word) (string, bool) {
	options := true
	for i := 1; i < len(words); i++ {
		text := words[i].Text
		if options && text == "--" {
			options = false
			continue
		}
		if options && text == "--reference" {
			i++
			continue
		}
		if options && strings.HasPrefix(text, "--reference=") {
			continue
		}
		if options && strings.HasPrefix(text, "-") {
			continue
		}
		if numericWorldWrite(text) || symbolicWorldWrite(text) {
			return "chmod " + words[i].Raw, true
		}
		return "", false
	}
	return "", false
}

func numericWorldWrite(mode string) bool {
	mode = strings.TrimLeft(mode, "0")
	if mode == "" {
		mode = "0"
	}
	if len(mode) > 4 {
		return false
	}
	value, err := strconv.ParseUint(mode, 8, 16)
	return err == nil && value&0002 != 0
}

func symbolicWorldWrite(mode string) bool {
	for _, clause := range strings.Split(mode, ",") {
		operator := strings.IndexAny(clause, "+-=")
		if operator <= 0 || operator+1 >= len(clause) {
			continue
		}
		classes, op, permissions := clause[:operator], clause[operator], clause[operator+1:]
		if (op == '+' || op == '=') && strings.ContainsAny(classes, "ao") && strings.ContainsRune(permissions, 'w') {
			return true
		}
	}
	return false
}

func isBroadTarget(word shellwords.Word) bool {
	text := normalizeDotSegments(strings.TrimSpace(strings.ReplaceAll(word.Text, `\`, "/")))
	lower := strings.ToLower(text)
	if text == "" {
		return false
	}
	if !word.Literal && !isLiteralHomeExpression(text) {
		return false
	}
	if lower == "/" || strings.HasPrefix(lower, "/") && onlyBroadSuffix(strings.TrimPrefix(lower, "/")) {
		return true
	}
	if strings.HasPrefix(lower, "/") {
		suffix := strings.TrimPrefix(lower, "/")
		if len(suffix) > 0 && suffix[0] < ' ' {
			return true
		}
	}
	if len(lower) >= 3 && lower[1] == ':' && lower[2] == '/' && onlyBroadSuffix(lower[3:]) {
		return true
	}
	bases := []string{"${userprofile}", "$userprofile", "%userprofile%", "${home}", "$home", "$env:userprofile", "${env:userprofile}", "$env:home", "${env:home}", "~", "..", "."}
	for _, base := range bases {
		if lower == base || lower == base+"/" {
			return true
		}
		if strings.HasPrefix(lower, base+"/") && onlyBroadSuffix(strings.TrimPrefix(lower, base+"/")) {
			return true
		}
	}
	return false
}

// normalizeDotSegments performs bounded lexical normalization for literal
// paths. It never consults the filesystem, follows symlinks, or expands a
// variable; it only removes . and collapses .. where a preceding segment is
// available. Absolute roots clamp attempts to walk above the root.
func normalizeDotSegments(text string) string {
	text = strings.ReplaceAll(text, `\`, "/")
	if text == "" {
		return text
	}
	if text == "." || text == "./" {
		return "."
	}
	prefix, rest := "", text
	if strings.HasPrefix(rest, "/") {
		prefix, rest = "/", strings.TrimPrefix(rest, "/")
	} else if len(rest) >= 3 && rest[1] == ':' && rest[2] == '/' {
		prefix, rest = rest[:3], rest[3:]
	} else {
		for _, base := range []string{"${HOME}", "$HOME", "%USERPROFILE%", "${USERPROFILE}", "$USERPROFILE", "$env:HOME", "${env:HOME}", "$env:USERPROFILE", "${env:USERPROFILE}"} {
			if strings.EqualFold(rest, base) {
				return rest
			}
			if len(rest) > len(base) && strings.EqualFold(rest[:len(base)], base) && rest[len(base)] == '/' {
				prefix, rest = rest[:len(base)+1], rest[len(base)+1:]
				break
			}
		}
	}
	parts := strings.Split(rest, "/")
	stack := make([]string, 0, len(parts))
	for _, part := range parts {
		switch part {
		case "", ".":
			continue
		case "..":
			if len(stack) > 0 && stack[len(stack)-1] != ".." {
				stack = stack[:len(stack)-1]
			} else if prefix == "" {
				stack = append(stack, part)
			}
		default:
			stack = append(stack, part)
		}
	}
	if prefix == "/" || strings.HasSuffix(prefix, "/") {
		return prefix + strings.Join(stack, "/")
	}
	if len(stack) == 0 {
		if prefix == "" {
			return "."
		}
		return prefix
	}
	if prefix == "" && onlyBroadSuffix(strings.Join(stack, "/")) {
		return "./" + strings.Join(stack, "/")
	}
	return prefix + strings.Join(stack, "/")
}

func isLiteralHomeExpression(text string) bool {
	lower := strings.ToLower(text)
	for _, prefix := range []string{"$home", "${home}", "$userprofile", "${userprofile}", "%userprofile%", "$env:home", "${env:home}", "$env:userprofile", "${env:userprofile}"} {
		if lower == prefix || strings.HasPrefix(lower, prefix+"/") {
			return true
		}
	}
	return false
}

func onlyBroadSuffix(suffix string) bool {
	for i := 0; i < len(suffix); i++ {
		if suffix[i] == '[' {
			// Range and character-class bytes belong to the glob, not a fixed child name.
			if end := strings.IndexByte(suffix[i+1:], ']'); end >= 0 {
				body := suffix[i+1 : i+1+end]
				if strings.ContainsAny(body, "/\\") {
					return false
				}
				i += end + 1
				continue
			}
		}
		if !strings.ContainsRune("/*?[]!", rune(suffix[i])) {
			return false
		}
	}
	return true
}
