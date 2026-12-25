package secretpatterns

import (
	"math/bits"
	"strings"
)

// Pattern indices matching buildAll() in patterns.go. TestScanAnchorIndicesMatchAll
// pins every constant against All() so table edits cannot drift silently.
const (
	patAWSAccessKey = iota
	patAWSSecretKey
	patGCPServiceAccount
	patGCPAPIKey
	patAzureClientSecret
	patGitHubPAT
	patGitHubOAuth
	patGitHubAppToken
	patGitHubRefreshToken
	patGitHubFineGrainedPAT
	patPrivateKey
	patPGPPrivateBlock
	patGenericSecret
	patConnectionString
	patBearerToken
	patSlackToken
	patSlackWebhook
	patDiscordToken
	patTwilioAPIKey
	patSendgridAPIKey
	patStripeSecretKey
	patStripeRestrictedKey
	patNPMToken
	patJWTToken
	patInternalIPPort
	patAWSAccessTokenGitleaks
	patOpenAIAPIKey
	patAnthropicAPIKey
	patAnthropicAdminAPIKey
	patGitLabPAT
	patGitLabPATRoutable
	patHashicorpTFAPIToken
	patAgeSecretKey
)

const (
	tagNone uint8 = iota
	tagK
	tagA
	tagG
	tagJ
	tag1
	tag3
	tagz
	tagx
	tagv
	tagUnderscore
	tagDash
	tagB
	tagDot
	tagColon
	tagEq
)

var (
	secretAnchorTable [256]uint8
	isHexASCII        [256]bool
	isAlnumASCII      [256]bool
	isDiscordTail     [256]bool
	isGenericValASCII [256]bool
	isRegexpSpaceByte [256]bool
)

func init() {
	secretAnchorTable['K'] = tagK
	secretAnchorTable['A'] = tagA
	secretAnchorTable['G'] = tagG
	secretAnchorTable['J'] = tagJ
	secretAnchorTable['1'] = tag1
	secretAnchorTable['3'] = tag3
	secretAnchorTable['z'] = tagz
	secretAnchorTable['x'] = tagx
	secretAnchorTable['v'] = tagv
	secretAnchorTable['_'] = tagUnderscore
	secretAnchorTable['-'] = tagDash
	secretAnchorTable['b'] = tagB
	secretAnchorTable['B'] = tagB
	secretAnchorTable['.'] = tagDot
	secretAnchorTable[':'] = tagColon
	secretAnchorTable['='] = tagEq

	for c := byte('0'); c <= '9'; c++ {
		isHexASCII[c] = true
		isAlnumASCII[c] = true
		isDiscordTail[c] = true
		isGenericValASCII[c] = true
	}
	for c := byte('A'); c <= 'Z'; c++ {
		isAlnumASCII[c] = true
		isDiscordTail[c] = true
		isGenericValASCII[c] = true
	}
	for c := byte('a'); c <= 'z'; c++ {
		isAlnumASCII[c] = true
		isDiscordTail[c] = true
		isGenericValASCII[c] = true
	}
	for c := byte('A'); c <= 'F'; c++ {
		isHexASCII[c] = true
	}
	for c := byte('a'); c <= 'f'; c++ {
		isHexASCII[c] = true
	}
	isDiscordTail['_'] = true
	isDiscordTail['-'] = true

	for _, c := range []byte{'_', '/', '+', '=', '~', '.', '$', ':', '{', '}', '-'} {
		isGenericValASCII[c] = true
	}
	for _, c := range []byte{' ', '\t', '\n', '\v', '\f', '\r'} {
		isRegexpSpaceByte[c] = true
	}
}

// ScanAll runs every pattern in All() over input in exact pattern-major order
// using a single-pass byte-dispatch prefilter and zero-fold exact scanners for
// DISCORD_TOKEN and GENERIC_SECRET. It returns nil with zero allocations when
// no candidate anchor appears in input.
func ScanAll(input string) []Match {
	if input == "" {
		return nil
	}
	mask, firstGenericOp, firstDiscordDot := prefilterSecretMask(input)
	if mask == 0 {
		return nil
	}
	rows := All()
	var out []Match
	for m := mask; m != 0; m &= m - 1 {
		idx := bits.TrailingZeros64(m)
		pattern := rows[idx]
		var indices [][]int
		switch idx {
		case patGenericSecret:
			indices = findGenericSecretIndicesFrom(input, firstGenericOp)
		case patDiscordToken:
			indices = findDiscordTokenIndicesFrom(input, firstDiscordDot)
		default:
			indices = pattern.RE.FindAllStringSubmatchIndex(input, -1)
		}
		if len(indices) == 0 {
			continue
		}
		out = appendFilteredMatches(out, pattern, input, indices)
	}
	return out
}

func prefilterSecretMask(input string) (mask uint64, firstGenericOp, firstDiscordDot int) {
	n := len(input)
	firstGenericOp = -1
	firstDiscordDot = -1
	for i := 0; i < n; i++ {
		tag := secretAnchorTable[input[i]]
		if tag == tagNone {
			continue
		}
		switch tag {
		case tagK:
			if i >= 1 && i+3 <= n && input[i-1] == 'A' && input[i+1] == 'I' && input[i+2] == 'A' {
				mask |= (1 << patAWSAccessKey) | (1 << patAWSAccessTokenGitleaks)
			}
			if i >= 1 && i+33 <= n && input[i-1] == 'S' && isHexASCII[input[i+1]] {
				mask |= 1 << patTwilioAPIKey
			}
			if i >= 8 && i+8 <= n && input[i-8:i+8] == "PRIVATE KEY-----" {
				mask |= 1 << patPrivateKey
			}
			if i >= 23 && i+14 <= n && input[i-23:i+14] == "-----BEGIN PGP PRIVATE KEY BLOCK-----" {
				mask |= 1 << patPGPPrivateBlock
			}
			if i >= 11 && i+5 <= n && input[i-11:i+5] == "AGE-SECRET-KEY-1" {
				mask |= 1 << patAgeSecretKey
			}
		case tagA:
			if mask&(1<<patAWSAccessTokenGitleaks) == 0 {
				if i+3 <= n && input[i+1] == '3' && input[i+2] == 'T' {
					mask |= 1 << patAWSAccessTokenGitleaks
				} else if i+4 <= n && input[i+3] == 'A' &&
					((input[i+2] == 'I' && (input[i+1] == 'S' || input[i+1] == 'B')) ||
						(input[i+1] == 'C' && input[i+2] == 'C')) {
					mask |= 1 << patAWSAccessTokenGitleaks
				}
			}
		case tagG:
			if i >= 1 && i+2 <= n && input[i-1] == 'S' && input[i+1] == '.' {
				mask |= 1 << patSendgridAPIKey
			}
		case tagJ:
			if i >= 3 && input[i-3] == '.' && input[i-2] == 'e' && input[i-1] == 'y' {
				mask |= 1 << patJWTToken
			}
			if i >= 7 && input[i-7:i+1] == "T3BlbkFJ" {
				mask |= 1 << patOpenAIAPIKey
			}
		case tag1:
			if mask&(1<<patInternalIPPort) == 0 {
				if (i+3 <= n && input[i+1] == '0' && input[i+2] == '.') ||
					(i+4 <= n && input[i+1] == '7' && input[i+2] == '2' && input[i+3] == '.') ||
					(i+8 <= n && input[i:i+8] == "192.168.") {
					mask |= 1 << patInternalIPPort
				}
			}
			if i >= 13 && i+2 <= n && input[i-13:i+2] == "sk-ant-admin01-" {
				mask |= 1 << patAnthropicAdminAPIKey
			}
		case tag3:
			if i >= 11 && i+2 <= n && input[i-11:i+2] == "sk-ant-api03-" {
				mask |= 1 << patAnthropicAPIKey
			}
		case tagz:
			if i >= 2 && i+2 <= n && input[i-2] == 'A' && input[i-1] == 'I' && input[i+1] == 'a' {
				mask |= 1 << patGCPAPIKey
			}
			if i >= 1 && i+4 <= n && input[i-1:i+4] == "azure" {
				mask |= 1 << patAzureClientSecret
			}
		case tagx:
			if i+5 <= n && input[i+1] == 'o' && input[i+2] == 'x' && input[i+4] == '-' {
				mask |= 1 << patSlackToken
			}
		case tagv:
			if i >= 4 && i+13 <= n && input[i-4:i+13] == "\"service_account\"" {
				mask |= 1 << patGCPServiceAccount
			}
			if i >= 5 && i+3 <= n {
				switch input[i-5 : i+3] {
				case "sk_live_":
					mask |= 1 << patStripeSecretKey
				case "rk_live_":
					mask |= 1 << patStripeRestrictedKey
				}
			}
			if i >= 6 && i+3 <= n && input[i-6:i+3] == ".atlasv1." {
				mask |= 1 << patHashicorpTFAPIToken
			}
		case tagUnderscore:
			if i >= 3 {
				if input[i-3] == 'g' && input[i-2] == 'h' {
					switch input[i-1] {
					case 'p':
						mask |= 1 << patGitHubPAT
					case 'o':
						mask |= 1 << patGitHubOAuth
					case 's':
						mask |= 1 << patGitHubAppToken
					case 'r':
						mask |= 1 << patGitHubRefreshToken
					}
				} else if input[i-3] == 'n' && input[i-2] == 'p' && input[i-1] == 'm' {
					mask |= 1 << patNPMToken
				} else if i+18 <= n && input[i-3:i+18] == "aws_secret_access_key" {
					mask |= 1 << patAWSSecretKey
				}
			}
			if i >= 6 && i+5 <= n && input[i-6:i+5] == "github_pat_" {
				mask |= 1 << patGitHubFineGrainedPAT
			}
		case tagDash:
			if i >= 5 && input[i-5:i+1] == "glpat-" {
				mask |= (1 << patGitLabPAT) | (1 << patGitLabPATRoutable)
			}
		case tagB:
			if mask&(1<<patBearerToken) == 0 && i+7 <= n &&
				input[i+1] == 'e' && input[i+2] == 'a' && input[i+3] == 'r' &&
				input[i+4] == 'e' && input[i+5] == 'r' && isRegexpSpaceByte[input[i+6]] {
				mask |= 1 << patBearerToken
			}
		case tagDot:
			if firstDiscordDot < 0 && i >= 24 && i+35 <= n && input[i+7] == '.' {
				mask |= 1 << patDiscordToken
				firstDiscordDot = i
			}
		case tagColon:
			if i+3 <= n && input[i+1] == '/' && input[i+2] == '/' {
				if i >= 5 && i+29 <= n && input[i-5:i+29] == "https://hooks.slack.com/services/T" {
					mask |= 1 << patSlackWebhook
				}
				if mask&(1<<patConnectionString) == 0 && i >= 4 && hasConnectionScheme(input, i) {
					mask |= 1 << patConnectionString
				}
			}
			if firstGenericOp < 0 && hasGenericKeywordBefore(input, i) {
				mask |= 1 << patGenericSecret
				firstGenericOp = i
			}
		case tagEq:
			if firstGenericOp < 0 && hasGenericKeywordBefore(input, i) {
				mask |= 1 << patGenericSecret
				firstGenericOp = i
			}
		}
	}
	return mask, firstGenericOp, firstDiscordDot
}

func hasConnectionScheme(s string, colon int) bool {
	switch s[colon-1] {
	case 'b':
		return colon >= 7 && s[colon-7:colon] == "mongodb"
	case 'v':
		return colon >= 11 && s[colon-11:colon] == "mongodb+srv"
	case 's':
		return (colon >= 5 && s[colon-5:colon] == "redis") || (colon >= 8 && s[colon-8:colon] == "postgres")
	case 'l':
		return (colon >= 5 && (s[colon-5:colon] == "mysql" || s[colon-5:colon] == "mssql")) || (colon >= 10 && s[colon-10:colon] == "postgresql")
	case 'p':
		return colon >= 4 && s[colon-4:colon] == "amqp"
	}
	return false
}

// findDiscordTokenIndices matches `[MN][A-Za-z0-9]{23,}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}`
// with exact POSIX leftmost-longest non-overlapping semantics.
func findDiscordTokenIndices(input string) [][]int {
	if len(input) < 59 {
		return nil
	}
	return findDiscordTokenIndicesFrom(input, 24)
}

func findDiscordTokenIndicesFrom(input string, pos int) [][]int {
	n := len(input)
	if n < 59 || pos < 0 {
		return nil
	}
	if pos < 24 {
		pos = 24
	}
	var out [][]int
	minPos := 0
	for pos+35 <= n {
		rel := strings.IndexByte(input[pos:], '.')
		if rel < 0 {
			break
		}
		dot := pos + rel
		if dot+35 > n {
			break
		}
		if input[dot+7] != '.' || dot-minPos < 24 {
			pos = dot + 1
			continue
		}
		if !isDiscordTail[input[dot+1]] || !isDiscordTail[input[dot+2]] || !isDiscordTail[input[dot+3]] ||
			!isDiscordTail[input[dot+4]] || !isDiscordTail[input[dot+5]] || !isDiscordTail[input[dot+6]] {
			pos = dot + 1
			continue
		}
		end := dot + 8
		for end < n && isDiscordTail[input[end]] {
			end++
		}
		if end-(dot+8) < 27 {
			pos = dot + 1
			continue
		}
		bestStart := -1
		for i := dot - 1; i >= minPos; i-- {
			b := input[i]
			if !isAlnumASCII[b] {
				break
			}
			if dot-i >= 24 && (b == 'M' || b == 'N') {
				bestStart = i
			}
		}
		if bestStart < 0 {
			pos = dot + 1
			continue
		}
		out = append(out, []int{bestStart, end})
		minPos = end
		pos = end + 24
	}
	return out
}

// findGenericSecretIndices matches GENERIC_SECRET with exact Perl leftmost-first
// semantics, including U+017F/U+212A case folding and 6-int submatch spans.
func findGenericSecretIndices(input string) [][]int {
	return findGenericSecretIndicesFrom(input, 0)
}

func findGenericSecretIndicesFrom(input string, pos int) [][]int {
	n := len(input)
	if pos < 0 {
		pos = 0
	}
	var out [][]int
	var body templateBody
	minPos := 0
	for i := pos; i < n; i++ {
		c := input[i]
		if c != ':' && c != '=' {
			continue
		}
		kwEnd := genericKeywordEnd(input, i, minPos)
		kwStart, ok := matchGenericKeywordRev(input, kwEnd, minPos)
		if !ok {
			continue
		}
		vStart := i + 1
		for vStart < n && isRegexpSpaceByte[input[vStart]] {
			vStart++
		}
		if vStart < n && (input[vStart] == '\'' || input[vStart] == '"') {
			vStart++
		}
		vEnd, ok := matchGenericValue(input, vStart, &body)
		if !ok {
			continue
		}
		out = append(out, []int{kwStart, vEnd, kwStart, kwEnd, vStart, vEnd})
		minPos = vEnd
		i = vEnd - 1
	}
	return out
}

func genericKeywordEnd(s string, opIdx, minPos int) int {
	p := opIdx
	for p > minPos && isRegexpSpaceByte[s[p-1]] {
		p--
	}
	if p > minPos && (s[p-1] == '\'' || s[p-1] == '"') {
		p--
		for p > minPos && isRegexpSpaceByte[s[p-1]] {
			p--
		}
	}
	return p
}

func hasGenericKeywordBefore(s string, opIdx int) bool {
	kwEnd := genericKeywordEnd(s, opIdx, 0)
	_, ok := matchGenericKeywordRev(s, kwEnd, 0)
	return ok
}

// matchGenericKeywordRev matches the longest (leftmost-starting) GENERIC_SECRET
// keyword ending at kwEnd with start >= minPos, honoring Go (?i) Unicode folds.
func matchGenericKeywordRev(s string, kwEnd, minPos int) (int, bool) {
	if kwEnd <= minPos {
		return 0, false
	}
	// Every keyword branch ends in t, n, d, or y, none of which has a non-ASCII fold.
	switch s[kwEnd-1] | 0x20 {
	case 't':
		mid, ok := matchFoldedRev(s, kwEnd, minPos, "secret")
		if !ok {
			return 0, false
		}
		if mid > minPos && (s[mid-1] == '_' || s[mid-1] == '-') {
			if start, ok := matchFoldedRev(s, mid-1, minPos, "client"); ok {
				return start, true
			}
		} else if start, ok := matchFoldedRev(s, mid, minPos, "client"); ok {
			return start, true
		}
		return mid, true
	case 'n':
		mid, ok := matchFoldedRev(s, kwEnd, minPos, "token")
		if !ok {
			return 0, false
		}
		if mid > minPos && (s[mid-1] == '_' || s[mid-1] == '-') {
			if start, ok := matchFoldedRev(s, mid-1, minPos, "auth"); ok {
				return start, true
			}
		} else if start, ok := matchFoldedRev(s, mid, minPos, "auth"); ok {
			return start, true
		}
		return mid, true
	case 'd':
		if kwEnd-1 <= minPos {
			return 0, false
		}
		switch s[kwEnd-2] | 0x20 {
		case 'r':
			return matchFoldedRev(s, kwEnd, minPos, "password")
		case 'w':
			if start, ok := matchFoldedRev(s, kwEnd, minPos, "passwd"); ok {
				return start, true
			}
			return matchFoldedRev(s, kwEnd, minPos, "pwd")
		}
		return 0, false
	case 'y':
		mid, ok := matchFoldedRev(s, kwEnd, minPos, "key")
		if !ok {
			return 0, false
		}
		prefixEnd := mid
		if mid > minPos && (s[mid-1] == '_' || s[mid-1] == '-') {
			prefixEnd = mid - 1
		}
		if start, ok := matchFoldedRev(s, prefixEnd, minPos, "api"); ok {
			return start, true
		}
		if start, ok := matchFoldedRev(s, prefixEnd, minPos, "access"); ok {
			return start, true
		}
		return 0, false
	default:
		return 0, false
	}
}

// matchFoldedRev matches lowercase ASCII letters want backwards ending at end,
// with start >= minPos, accepting ASCII case and U+017F ('s') / U+212A ('k').
func matchFoldedRev(s string, end, minPos int, want string) (int, bool) {
	p := end
	for i := len(want) - 1; i >= 0; i-- {
		if p <= minPos {
			return 0, false
		}
		w := want[i]
		b := s[p-1]
		if b < 0x80 {
			if b|0x20 != w {
				return 0, false
			}
			p--
			continue
		}
		if w == 's' && p-2 >= minPos && s[p-2] == 0xC5 && s[p-1] == 0xBF {
			p -= 2
			continue
		}
		if w == 'k' && p-3 >= minPos && s[p-3] == 0xE2 && s[p-2] == 0x84 && s[p-1] == 0xAA {
			p -= 3
			continue
		}
		return 0, false
	}
	return p, true
}

// templateBody finds where the `[^\r\n}]+` body of a template value stops. It
// keeps the last stop, because every candidate before an unclosed template's
// stop shares it: reading on from each opener again would be quadratic.
type templateBody struct{ stop int }

// end returns the first '\r', '\n', or '}' at or after start, or len(s). Calls
// for one text must not go back to an earlier start.
func (b *templateBody) end(s string, start int) int {
	if b.stop < start {
		b.stop = start
		for b.stop < len(s) && s[b.stop] != '\r' && s[b.stop] != '\n' && s[b.stop] != '}' {
			b.stop++
		}
	}
	return b.stop
}

func matchGenericValue(s string, vStart int, body *templateBody) (int, bool) {
	n := len(s)
	if vStart >= n {
		return 0, false
	}
	// Alt 1: \$\{\{[^\r\n}]+\}\}[A-Za-z0-9_/+=~.$:{}-]*
	if vStart+5 <= n && s[vStart] == '$' && s[vStart+1] == '{' && s[vStart+2] == '{' {
		j := body.end(s, vStart+3)
		if j > vStart+3 && j+1 < n && s[j] == '}' && s[j+1] == '}' {
			end, _ := scanGenericValChars(s, j+2)
			return end, true
		}
	}
	// Alt 2: \{\{[^\r\n}]+\}\}[A-Za-z0-9_/+=~.$:{}-]*
	if vStart+4 <= n && s[vStart] == '{' && s[vStart+1] == '{' {
		j := body.end(s, vStart+2)
		if j > vStart+2 && j+1 < n && s[j] == '}' && s[j+1] == '}' {
			end, _ := scanGenericValChars(s, j+2)
			return end, true
		}
	}
	// Alt 3: [A-Za-z0-9_/+=~.$:{}-]{8,} (counting runes, including U+017F/U+212A under (?i)).
	end, runes := scanGenericValChars(s, vStart)
	if runes >= 8 {
		return end, true
	}
	return 0, false
}

func scanGenericValChars(s string, pos int) (end, runes int) {
	n := len(s)
	end = pos
	for end < n {
		b := s[end]
		if isGenericValASCII[b] {
			end++
			runes++
		} else if b == 0xC5 && end+1 < n && s[end+1] == 0xBF {
			end += 2
			runes++
		} else if b == 0xE2 && end+2 < n && s[end+1] == 0x84 && s[end+2] == 0xAA {
			end += 3
			runes++
		} else {
			break
		}
	}
	return end, runes
}
