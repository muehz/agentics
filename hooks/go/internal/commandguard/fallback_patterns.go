package commandguard

import (
	"math/bits"
	"strings"
)

// Row indices matching buildThreatPatterns() in patterns.go.
// TestBankPrefilterIndicesMatchRows pins every constant against threatPatternBank().
const (
	bankRmRfRoot = iota
	bankRmRfHome
	bankRmRfCurrentDir
	bankRmRfParentDir
	bankEnvDeletion
	bankGitDirDeletion
	bankDropTable
	bankDropDatabase
	bankTruncateTable
	bankUnboundedDeleteFrom
	bankChmod777
	bankRecursiveChmod777
	bankCurlPipeBash
	bankWgetPipeShell
	bankCurlDataUpload
	bankSudo
	bankNpmPublish
	bankRdDriveRoot
	bankDelDriveRoot
	bankFormatVolume
	bankClearDisk
	bankFormatDrive
	bankRegDeleteMachineKey
	bankRemoveRegistryKey
	bankRemoveMachineRegistryValue
	bankServiceDelete
	bankAddLocalAdministrator
	bankAddUser
	bankDisableFirewall
	bankSystemExecutionPolicy
	bankFullControlGrant
	bankInvokeExpressionDownload
	bankBootConfiguration
	bankDisableComputer
	bankForceRestart
	bankForceShutdown
	bankResolveReviewThread
	bankAlertDismissedState
	bankAlertDismissedReason
	bankFindExecGrep
	bankFindExecCat
	bankFindExecWc
	bankFindExecHead
	bankFindExecSed
	bankFindDelete
	bankRecursiveForceRm
	bankRowCount
)

const (
	bankAllMask        uint64 = (uint64(1) << bankRowCount) - 1
	bankSupersededMask uint64 = (1 << bankEnvDeletion) | (1 << bankGitDirDeletion)
	bankFallbackMask   uint64 = (1 << bankRmRfRoot) |
		(1 << bankRmRfHome) |
		(1 << bankRmRfCurrentDir) |
		(1 << bankRmRfParentDir) |
		(1 << bankTruncateTable) |
		(1 << bankUnboundedDeleteFrom) |
		(1 << bankChmod777) |
		(1 << bankRecursiveChmod777) |
		(1 << bankCurlPipeBash) |
		(1 << bankWgetPipeShell) |
		(1 << bankCurlDataUpload) |
		(1 << bankNpmPublish) |
		(1 << bankInvokeExpressionDownload) |
		(1 << bankFindDelete) |
		(1 << bankRecursiveForceRm)
	bankRmDashMask   uint64 = (1 << bankRmRfRoot) | (1 << bankRmRfHome) | (1 << bankRmRfCurrentDir) | (1 << bankRmRfParentDir) | (1 << bankRecursiveForceRm)
	bankFindExecMask uint64 = (1 << bankFindExecGrep) | (1 << bankFindExecCat) | (1 << bankFindExecWc) | (1 << bankFindExecHead) | (1 << bankFindExecSed)
)

const (
	bankTagNone uint8 = iota
	bankTagDot
	bankTagBackslash
	bankTagColon
	bankTagDash
	bankTagV
	bankTagB
	bankTagM
	bankTagU
	bankTagW
	bankTagC
)

// bankAnchorTable dispatches single-pass raw text scanning without allocating
// an asciifold copy. Neither 's' nor 'k' is an anchor byte, so U+017F ('s')
// and U+212A ('k') are always matched through matchFoldedFwd/matchFoldedRev.
var bankAnchorTable [256]uint8

func init() {
	bankAnchorTable['.'] = bankTagDot
	bankAnchorTable['\\'] = bankTagBackslash
	bankAnchorTable[':'] = bankTagColon
	bankAnchorTable['-'] = bankTagDash
	bankAnchorTable['v'] = bankTagV
	bankAnchorTable['V'] = bankTagV
	bankAnchorTable['b'] = bankTagB
	bankAnchorTable['B'] = bankTagB
	bankAnchorTable['m'] = bankTagM
	bankAnchorTable['M'] = bankTagM
	bankAnchorTable['u'] = bankTagU
	bankAnchorTable['U'] = bankTagU
	bankAnchorTable['w'] = bankTagW
	bankAnchorTable['W'] = bankTagW
	bankAnchorTable['c'] = bankTagC
	bankAnchorTable['C'] = bankTagC
}

// scanThreatPatternBank scans every text in texts (plus any unappended script
// texts when provided via scanThreatPatternBankTexts) in exact pattern-major
// order without allocating folded copies of the inputs.
func scanThreatPatternBank(texts []string, commandPresent, protectedDeletionComplete bool, report reportFunc) {
	scanThreatPatternBankTexts(texts, nil, commandPresent, protectedDeletionComplete, 0, report)
}

// scanThreatPatternBankTexts skips the disregarded rows, a bit mask, for texts
// only. That judgment was made on the typed command, so scripts keep every row.
func scanThreatPatternBankTexts(texts []string, scripts []string, commandPresent, protectedDeletionComplete bool, disregarded uint64, report reportFunc) {
	total := len(texts) + len(scripts)
	if total == 0 {
		return
	}
	wantMask := bankAllMask
	if commandPresent {
		wantMask &^= bankFallbackMask
		if protectedDeletionComplete {
			wantMask &^= bankSupersededMask
		}
	}

	var stackMasks [8]uint64
	var masks []uint64
	if total <= len(stackMasks) {
		masks = stackMasks[:total]
	} else {
		masks = make([]uint64, total)
	}

	var anyMask uint64
	for i, text := range texts {
		m := prefilterBankText(text, wantMask&^disregarded)
		masks[i] = m
		anyMask |= m
	}
	for i, script := range scripts {
		m := prefilterBankText(script, wantMask)
		masks[len(texts)+i] = m
		anyMask |= m
	}
	if anyMask == 0 {
		return
	}

	rows := threatPatternBank()
	for m := anyMask; m != 0; m &= m - 1 {
		idx := bits.TrailingZeros64(m)
		pattern := rows[idx]
		bit := uint64(1) << idx
		matched := false
		for i, text := range texts {
			if masks[i]&bit == 0 {
				continue
			}
			if !matchesSecondaryGates(text, pattern.gates[1:]) {
				continue
			}
			if match := pattern.find(text); match != "" {
				report(pattern.rule, match, pattern.suggestion)
				matched = true
				break
			}
		}
		if matched {
			continue
		}
		for i, script := range scripts {
			if masks[len(texts)+i]&bit == 0 {
				continue
			}
			if !matchesSecondaryGates(script, pattern.gates[1:]) {
				continue
			}
			scanText := script
			if len(scanText) == 0 || scanText[len(scanText)-1] != '\n' {
				scanText = script + "\n"
			}
			if match := pattern.find(scanText); match != "" {
				report(pattern.rule, match, pattern.suggestion)
				break
			}
		}
	}
}

// textsHaveEnvOrGit reports whether any bank text or script text contains
// folded ".env" or ".git". checkProtectedDeletion only needs inert-context
// proofs when at least one superseded bank row could otherwise match.
func textsHaveEnvOrGit(texts []string, scripts []string) bool {
	for _, text := range texts {
		if hasFoldedEnvOrGit(text) {
			return true
		}
	}
	for _, script := range scripts {
		if hasFoldedEnvOrGit(script) {
			return true
		}
	}
	return false
}

func hasFoldedEnvOrGit(s string) bool {
	for pos := 0; pos+4 <= len(s); {
		rel := strings.IndexByte(s[pos:], '.')
		if rel < 0 {
			return false
		}
		dot := pos + rel
		if dot+4 > len(s) {
			return false
		}
		a, b, c := s[dot+1]|0x20, s[dot+2]|0x20, s[dot+3]|0x20
		if (a == 'e' && b == 'n' && c == 'v') || (a == 'g' && b == 'i' && c == 't') {
			return true
		}
		pos = dot + 1
	}
	return false
}

func prefilterBankText(text string, wantMask uint64) uint64 {
	n := len(text)
	var mask uint64
	var verbs deleteVerbScan
	for i := 0; i < n; i++ {
		tag := bankAnchorTable[text[i]]
		if tag == bankTagNone {
			continue
		}
		switch tag {
		case bankTagDot:
			if wantMask&bankSupersededMask == 0 || i+4 > n {
				continue
			}
			a, b, c := text[i+1]|0x20, text[i+2]|0x20, text[i+3]|0x20
			if a == 'e' && b == 'n' && c == 'v' {
				if mask&(1<<bankEnvDeletion) == 0 && verbs.before(text, i) {
					mask |= (1 << bankEnvDeletion) & wantMask
				}
			} else if a == 'g' && b == 'i' && c == 't' {
				if mask&(1<<bankGitDirDeletion) == 0 && verbs.before(text, i) {
					mask |= (1 << bankGitDirDeletion) & wantMask
				}
			}
		case bankTagBackslash:
			if i >= 1 && i+1 < n && text[i-1] == ':' && text[i+1] == '\\' {
				mask |= ((1 << bankRdDriveRoot) | (1 << bankDelDriveRoot)) & wantMask
			}
		case bankTagColon:
			if mask&(1<<bankFormatDrive) == 0 && hasFormatDriveBeforeColon(text, i) {
				mask |= (1 << bankFormatDrive) & wantMask
			}
			if mask&(1<<bankRemoveRegistryKey) == 0 && i+2 < n && text[i+1] == ':' && text[i+2] == ' ' {
				if _, ok := matchFoldedRev(text, i, "registry"); ok {
					mask |= (1 << bankRemoveRegistryKey) & wantMask
				}
			}
		case bankTagDash:
			if wantMask&bankRmDashMask != 0 && i >= 3 && text[i-1] == ' ' {
				if _, ok := matchFoldedRev(text, i-1, "rm"); ok {
					mask |= (1 << bankRecursiveForceRm) & wantMask
					if i+4 < n && text[i+1]|0x20 == 'r' && text[i+2]|0x20 == 'f' && text[i+3] == ' ' {
						switch text[i+4] {
						case '/':
							mask |= (1 << bankRmRfRoot) & wantMask
						case '~':
							mask |= (1 << bankRmRfHome) & wantMask
						case '.':
							mask |= (1 << bankRmRfCurrentDir) & wantMask
							if i+5 < n && text[i+5] == '.' {
								mask |= (1 << bankRmRfParentDir) & wantMask
							}
						}
					}
				}
			}
			if wantMask&(1<<bankRecursiveChmod777) != 0 && mask&(1<<bankRecursiveChmod777) == 0 &&
				i >= 6 && i+5 < n && text[i+1]|0x20 == 'r' && text[i+2] == ' ' &&
				text[i+3] == '7' && text[i+4] == '7' && text[i+5] == '7' {
				if _, ok := matchFoldedRev(text, i, "chmod "); ok {
					mask |= 1 << bankRecursiveChmod777
				}
			}
			if i+1 < n {
				switch text[i+1] | 0x20 {
				case 'v':
					if mask&(1<<bankFormatVolume) == 0 {
						if _, ok := matchFoldedRev(text, i, "format"); ok {
							if _, ok := matchFoldedFwd(text, i+1, "volume"); ok {
								mask |= (1 << bankFormatVolume) & wantMask
							}
						}
					}
				case 'd':
					if mask&(1<<bankClearDisk) == 0 {
						if _, ok := matchFoldedRev(text, i, "clear"); ok {
							if _, ok := matchFoldedFwd(text, i+1, "disk"); ok {
								mask |= (1 << bankClearDisk) & wantMask
							}
						}
					}
					if wantMask&(1<<bankFindDelete) != 0 && mask&(1<<bankFindDelete) == 0 {
						if _, ok := matchFoldedFwd(text, i+1, "delete"); ok {
							mask |= 1 << bankFindDelete
						}
					}
				case 'e':
					if mask&bankFindExecMask != bankFindExecMask&wantMask {
						if _, ok := matchFoldedFwd(text, i+1, "exec"); ok {
							mask |= bankFindExecMask & wantMask
						}
					}
					if mask&(1<<bankSystemExecutionPolicy) == 0 {
						if _, ok := matchFoldedRev(text, i, "set"); ok {
							if _, ok := matchFoldedFwd(text, i+1, "executionpolicy"); ok {
								mask |= (1 << bankSystemExecutionPolicy) & wantMask
							}
						}
					}
					if wantMask&(1<<bankInvokeExpressionDownload) != 0 && mask&(1<<bankInvokeExpressionDownload) == 0 {
						if _, ok := matchFoldedRev(text, i, "invoke"); ok {
							if _, ok := matchFoldedFwd(text, i+1, "expression"); ok {
								mask |= 1 << bankInvokeExpressionDownload
							}
						}
					}
				case 'c':
					if _, ok := matchFoldedFwd(text, i+1, "computer"); ok {
						if mask&(1<<bankDisableComputer) == 0 {
							if _, ok := matchFoldedRev(text, i, "disable"); ok {
								mask |= (1 << bankDisableComputer) & wantMask
							}
						}
						if mask&(1<<bankForceRestart) == 0 {
							if _, ok := matchFoldedRev(text, i, "restart"); ok {
								mask |= (1 << bankForceRestart) & wantMask
							}
						}
						if mask&(1<<bankForceShutdown) == 0 {
							if _, ok := matchFoldedRev(text, i, "stop"); ok {
								mask |= (1 << bankForceShutdown) & wantMask
							}
						}
					}
				}
			}
		case bankTagV:
			if mask&(1<<bankDisableFirewall) == 0 && i+8 < n && text[i+1]|0x20 == 'f' {
				if _, ok := matchFoldedRev(text, i, "netsh ad"); ok {
					if _, ok := matchFoldedFwd(text, i+1, "firewall"); ok {
						mask |= (1 << bankDisableFirewall) & wantMask
					}
				}
			}
			if mask&(1<<bankResolveReviewThread) == 0 && i+13 < n && text[i+1]|0x20 == 'e' {
				if _, ok := matchFoldedRev(text, i, "resol"); ok {
					if _, ok := matchFoldedFwd(text, i+1, "ereviewthread"); ok {
						mask |= (1 << bankResolveReviewThread) & wantMask
					}
				}
			}
		case bankTagB:
			if mask&(1<<bankDropTable) == 0 && i >= 7 && i+2 < n && text[i+1]|0x20 == 'l' && text[i+2]|0x20 == 'e' &&
				text[i-1]|0x20 == 'a' && text[i-2]|0x20 == 't' && hasDropGapBefore(text, i-2) {
				mask |= (1 << bankDropTable) & wantMask
			}
			if mask&(1<<bankDropDatabase) == 0 && i >= 9 && i+3 < n && text[i+1]|0x20 == 'a' {
				if _, ok := matchFoldedRev(text, i, "data"); ok {
					if _, ok := matchFoldedFwd(text, i+1, "ase"); ok && hasDropGapBefore(text, i-4) {
						mask |= (1 << bankDropDatabase) & wantMask
					}
				}
			}
			if mask&(1<<bankBootConfiguration) == 0 && i+6 < n && text[i+1]|0x20 == 'c' {
				if _, ok := matchFoldedFwd(text, i+1, "cdedit"); ok {
					mask |= (1 << bankBootConfiguration) & wantMask
				}
			}
		case bankTagM:
			if mask&((1<<bankRegDeleteMachineKey)|(1<<bankRemoveMachineRegistryValue)) != ((1<<bankRegDeleteMachineKey)|(1<<bankRemoveMachineRegistryValue))&wantMask &&
				i >= 3 && text[i-1]|0x20 == 'l' {
				if _, ok := matchFoldedRev(text, i, "hkl"); ok {
					mask |= ((1 << bankRegDeleteMachineKey) | (1 << bankRemoveMachineRegistryValue)) & wantMask
				}
			}
			if mask&((1<<bankAlertDismissedState)|(1<<bankAlertDismissedReason)) != ((1<<bankAlertDismissedState)|(1<<bankAlertDismissedReason))&wantMask &&
				i >= 3 && i+5 < n && text[i+1]|0x20 == 'i' {
				if _, ok := matchFoldedRev(text, i, "dis"); ok {
					if end, ok := matchFoldedFwd(text, i+1, "issed"); ok {
						mask |= (1 << bankAlertDismissedState) & wantMask
						if _, ok := matchFoldedFwd(text, end, "_reason"); ok {
							mask |= (1 << bankAlertDismissedReason) & wantMask
						}
					}
				}
			}
			if wantMask&(1<<bankUnboundedDeleteFrom) != 0 && mask&(1<<bankUnboundedDeleteFrom) == 0 &&
				i >= 3 && text[i-1]|0x20 == 'o' && text[i-2]|0x20 == 'r' && text[i-3]|0x20 == 'f' {
				mask |= 1 << bankUnboundedDeleteFrom
			}
			if wantMask&(1<<bankChmod777) != 0 && mask&(1<<bankChmod777) == 0 && i >= 2 && i+6 < n && text[i+1]|0x20 == 'o' {
				if _, ok := matchFoldedRev(text, i, "ch"); ok {
					if _, ok := matchFoldedFwd(text, i+1, "od 777"); ok {
						mask |= 1 << bankChmod777
					}
				}
			}
			if wantMask&(1<<bankNpmPublish) != 0 && mask&(1<<bankNpmPublish) == 0 && i >= 2 && i+8 < n && text[i+1] == ' ' {
				if _, ok := matchFoldedRev(text, i, "np"); ok {
					if _, ok := matchFoldedFwd(text, i+1, " publish"); ok {
						mask |= 1 << bankNpmPublish
					}
				}
			}
		case bankTagU:
			if mask&(1<<bankSudo) == 0 && i >= 1 && i+2 < n && text[i+1]|0x20 == 'd' && text[i+2]|0x20 == 'o' {
				if _, ok := matchFoldedRev(text, i, "s"); ok {
					mask |= (1 << bankSudo) & wantMask
				}
			}
			if mask&(1<<bankAddUser) == 0 && i >= 4 && text[i-1] == ' ' {
				if _, ok := matchFoldedRev(text, i, "net "); ok {
					if _, ok := matchFoldedFwd(text, i+1, "ser"); ok {
						mask |= (1 << bankAddUser) & wantMask
					}
				}
			}
			if mask&(1<<bankAddLocalAdministrator) == 0 && i >= 12 && i+16 < n && text[i+1]|0x20 == 'p' {
				if _, ok := matchFoldedRev(text, i, "net localgro"); ok {
					if _, ok := matchFoldedFwd(text, i+1, "p administrators"); ok {
						mask |= (1 << bankAddLocalAdministrator) & wantMask
					}
				}
			}
			if wantMask&(1<<bankTruncateTable) != 0 && mask&(1<<bankTruncateTable) == 0 && i >= 2 && i+5 < n && text[i+1]|0x20 == 'n' {
				if _, ok := matchFoldedRev(text, i, "tr"); ok {
					if _, ok := matchFoldedFwd(text, i+1, "ncate"); ok {
						mask |= 1 << bankTruncateTable
					}
				}
			}
			if wantMask&((1<<bankCurlPipeBash)|(1<<bankCurlDataUpload)) != 0 &&
				mask&((1<<bankCurlPipeBash)|(1<<bankCurlDataUpload)) != ((1<<bankCurlPipeBash)|(1<<bankCurlDataUpload))&wantMask &&
				i >= 1 && i+2 < n && text[i-1]|0x20 == 'c' && text[i+1]|0x20 == 'r' && text[i+2]|0x20 == 'l' {
				mask |= ((1 << bankCurlPipeBash) | (1 << bankCurlDataUpload)) & wantMask
			}
		case bankTagW:
			if wantMask&(1<<bankWgetPipeShell) != 0 && mask&(1<<bankWgetPipeShell) == 0 &&
				i+3 < n && text[i+1]|0x20 == 'g' && text[i+2]|0x20 == 'e' && text[i+3]|0x20 == 't' {
				mask |= 1 << bankWgetPipeShell
			}
		case bankTagC:
			if mask&(1<<bankServiceDelete) == 0 && i >= 1 && i+7 < n && text[i+1] == ' ' {
				if _, ok := matchFoldedRev(text, i, "s"); ok {
					if _, ok := matchFoldedFwd(text, i+2, "delete"); ok {
						mask |= (1 << bankServiceDelete) & wantMask
					}
				}
			}
			if mask&(1<<bankFullControlGrant) == 0 && i >= 1 && i+4 < n && text[i+1]|0x20 == 'a' {
				if _, ok := matchFoldedRev(text, i, "i"); ok {
					if _, ok := matchFoldedFwd(text, i+1, "acls"); ok {
						mask |= (1 << bankFullControlGrant) & wantMask
					}
				}
			}
		}
	}
	return mask
}

// hasDropGapBefore reports whether s[:pos] ends with `(?i)DROP(?:[[:space:]]|\\[nrt])+`.
func hasDropGapBefore(s string, pos int) bool {
	p := pos
	sawGap := false
	for p > 0 {
		c := s[p-1]
		if c == ' ' || c == '\t' || c == '\n' || c == '\v' || c == '\f' || c == '\r' {
			p--
			sawGap = true
			continue
		}
		if p >= 2 && s[p-2] == '\\' {
			if cl := c | 0x20; cl == 'n' || cl == 'r' || cl == 't' {
				p -= 2
				sawGap = true
				continue
			}
		}
		break
	}
	if !sawGap || p < 4 {
		return false
	}
	return s[p-1]|0x20 == 'p' && s[p-2]|0x20 == 'o' && s[p-3]|0x20 == 'r' && s[p-4]|0x20 == 'd'
}

// deleteVerbScan finds deletion verbs for the ".env" and ".git" candidates of
// one text. It keeps the position it has read up to and whether the current
// line holds a verb, so a line with many candidates is still read once.
type deleteVerbScan struct {
	next int
	seen bool
}

// before reports whether the line holding s[dot], which is a '.', contains
// folded "rm", "del", or "unlink" (handling U+212A for 'k') ahead of it. Calls
// for one text must not go back to an earlier dot. No verb contains a '.', so
// one that starts before dot also ends before it. RE2's `.*` never crosses
// `\n`, so a deletion verb on an earlier line cannot match.
func (v *deleteVerbScan) before(s string, dot int) bool {
	for ; v.next < dot; v.next++ {
		i := v.next
		if s[i] == '\n' {
			v.seen = false
			continue
		}
		if v.seen {
			continue
		}
		switch s[i] | 0x20 {
		case 'r':
			v.seen = s[i+1]|0x20 == 'm'
		case 'd':
			v.seen = s[i+1]|0x20 == 'e' && s[i+2]|0x20 == 'l'
		case 'u':
			_, v.seen = matchFoldedFwd(s, i+1, "nlink")
		}
	}
	return v.seen
}

// hasFormatDriveBeforeColon checks in-place whether s[:colon] ends with
// `(?i)format [A-Z]` (handling U+017F and U+212A as drive letters under (?i)).
func hasFormatDriveBeforeColon(s string, colon int) bool {
	if colon >= 8 {
		c := s[colon-1]
		if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')) && s[colon-2] == ' ' {
			if _, ok := matchFoldedRev(s, colon-2, "format"); ok {
				return true
			}
		}
	}
	if colon >= 9 && s[colon-2] == 0xC5 && s[colon-1] == 0xBF && s[colon-3] == ' ' {
		if _, ok := matchFoldedRev(s, colon-3, "format"); ok {
			return true
		}
	}
	if colon >= 10 && s[colon-3] == 0xE2 && s[colon-2] == 0x84 && s[colon-1] == 0xAA && s[colon-4] == ' ' {
		if _, ok := matchFoldedRev(s, colon-4, "format"); ok {
			return true
		}
	}
	return false
}

func matchesSecondaryGates(text string, gates []string) bool {
	for _, gate := range gates {
		if !containsFolded(text, gate) {
			return false
		}
	}
	return true
}

// containsFolded reports whether asciifold.String(s) contains want (which must
// already be folded lowercase ASCII) without allocating.
func containsFolded(s, want string) bool {
	if want == "" {
		return true
	}
	anchor := -1
	for i := 0; i < len(want); i++ {
		if want[i] != 's' && want[i] != 'k' {
			anchor = i
			break
		}
	}
	if anchor < 0 {
		for i := 0; i < len(s); i++ {
			if _, ok := matchFoldedFwd(s, i, want); ok {
				return true
			}
		}
		return false
	}
	ch := want[anchor]
	isLetter := ch >= 'a' && ch <= 'z'
	prefix := want[:anchor]
	suffix := want[anchor+1:]
	n := len(s)
	for i := 0; i < n; i++ {
		b := s[i]
		if isLetter {
			if b|0x20 != ch {
				continue
			}
		} else if b != ch {
			continue
		}
		if len(prefix) > 0 {
			if _, ok := matchFoldedRev(s, i, prefix); !ok {
				continue
			}
		}
		if len(suffix) > 0 {
			if _, ok := matchFoldedFwd(s, i+1, suffix); !ok {
				continue
			}
		}
		return true
	}
	return false
}

// matchFoldedFwd matches folded lowercase ASCII want starting at start,
// accepting ASCII case and U+017F ('s') / U+212A ('k').
func matchFoldedFwd(s string, start int, want string) (int, bool) {
	p := start
	n := len(s)
	for i := 0; i < len(want); i++ {
		if p >= n {
			return 0, false
		}
		w := want[i]
		b := s[p]
		if w >= 'a' && w <= 'z' {
			if b < 0x80 {
				if b|0x20 != w {
					return 0, false
				}
				p++
				continue
			}
			if w == 's' && p+1 < n && b == 0xC5 && s[p+1] == 0xBF {
				p += 2
				continue
			}
			if w == 'k' && p+2 < n && b == 0xE2 && s[p+1] == 0x84 && s[p+2] == 0xAA {
				p += 3
				continue
			}
			return 0, false
		}
		if b != w {
			return 0, false
		}
		p++
	}
	return p, true
}

// matchFoldedRev matches folded lowercase ASCII want backward ending at end,
// accepting ASCII case and U+017F ('s') / U+212A ('k').
func matchFoldedRev(s string, end int, want string) (int, bool) {
	p := end
	for i := len(want) - 1; i >= 0; i-- {
		if p <= 0 {
			return 0, false
		}
		w := want[i]
		b := s[p-1]
		if w >= 'a' && w <= 'z' {
			if b < 0x80 {
				if b|0x20 != w {
					return 0, false
				}
				p--
				continue
			}
			if w == 's' && p >= 2 && s[p-2] == 0xC5 && s[p-1] == 0xBF {
				p -= 2
				continue
			}
			if w == 'k' && p >= 3 && s[p-3] == 0xE2 && s[p-2] == 0x84 && s[p-1] == 0xAA {
				p -= 3
				continue
			}
			return 0, false
		}
		if b != w {
			return 0, false
		}
		p--
	}
	return p, true
}
