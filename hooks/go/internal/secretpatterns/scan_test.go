package secretpatterns

import (
	"math"
	"math/rand"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestScanAnchorIndicesMatchAll(t *testing.T) {
	rows := All()
	wantNames := []struct {
		idx  int
		name string
	}{
		{patAWSAccessKey, "AWS_ACCESS_KEY"},
		{patAWSSecretKey, "AWS_SECRET_KEY"},
		{patGCPServiceAccount, "GCP_SERVICE_ACCOUNT"},
		{patGCPAPIKey, "GCP_API_KEY"},
		{patAzureClientSecret, "AZURE_CLIENT_SECRET"},
		{patGitHubPAT, "GITHUB_PAT"},
		{patGitHubOAuth, "GITHUB_OAUTH"},
		{patGitHubAppToken, "GITHUB_APP_TOKEN"},
		{patGitHubRefreshToken, "GITHUB_REFRESH_TOKEN"},
		{patGitHubFineGrainedPAT, "GITHUB_FINE_GRAINED_PAT"},
		{patPrivateKey, "PRIVATE_KEY"},
		{patPGPPrivateBlock, "PGP_PRIVATE_BLOCK"},
		{patGenericSecret, "GENERIC_SECRET"},
		{patConnectionString, "CONNECTION_STRING"},
		{patBearerToken, "BEARER_TOKEN"},
		{patSlackToken, "SLACK_TOKEN"},
		{patSlackWebhook, "SLACK_WEBHOOK"},
		{patDiscordToken, "DISCORD_TOKEN"},
		{patTwilioAPIKey, "TWILIO_API_KEY"},
		{patSendgridAPIKey, "SENDGRID_API_KEY"},
		{patStripeSecretKey, "STRIPE_SECRET_KEY"},
		{patStripeRestrictedKey, "STRIPE_RESTRICTED_KEY"},
		{patNPMToken, "NPM_TOKEN"},
		{patJWTToken, "JWT_TOKEN"},
		{patInternalIPPort, "INTERNAL_IP_PORT"},
		{patAWSAccessTokenGitleaks, "AWS_ACCESS_TOKEN_GITLEAKS"},
		{patOpenAIAPIKey, "OPENAI_API_KEY"},
		{patAnthropicAPIKey, "ANTHROPIC_API_KEY"},
		{patAnthropicAdminAPIKey, "ANTHROPIC_ADMIN_API_KEY"},
		{patGitLabPAT, "GITLAB_PAT"},
		{patGitLabPATRoutable, "GITLAB_PAT_ROUTABLE"},
		{patHashicorpTFAPIToken, "HASHICORP_TF_API_TOKEN"},
		{patAgeSecretKey, "AGE_SECRET_KEY"},
	}
	if len(rows) != len(wantNames) {
		t.Fatalf("All() has %d rows, want %d", len(rows), len(wantNames))
	}
	for _, want := range wantNames {
		if rows[want.idx].Name != want.name {
			t.Errorf("All()[%d].Name = %q, want %q", want.idx, rows[want.idx].Name, want.name)
		}
	}
}

// referenceScanAll runs every pattern's RE ungated in exact All() order.
func referenceScanAll(input string) []Match {
	var out []Match
	for _, p := range All() {
		indices := p.RE.FindAllStringSubmatchIndex(input, -1)
		if len(indices) == 0 {
			continue
		}
		out = appendFilteredMatches(out, p, input, indices)
	}
	return out
}

func TestDiscordTokenScannerMatchesPOSIXRE(t *testing.T) {
	discordRE := All()[patDiscordToken].RE
	alnum23 := strings.Repeat("a", 23)
	alnum24 := strings.Repeat("b", 24)
	alnum25 := strings.Repeat("c", 25)
	mid6 := "Ab3_d-"
	tail26 := strings.Repeat("x", 26)
	tail27 := strings.Repeat("y", 27)
	tail30 := "Ab3_d-Ef5_h-Ij7_l-Mn9_p-Qr2_t0"

	cases := []string{
		"",
		"short",
		"M" + alnum23 + "." + mid6 + "." + tail27,
		"N" + alnum23 + "." + mid6 + "." + tail27,
		"M" + strings.Repeat("a", 22) + "." + mid6 + "." + tail27,
		"M" + alnum23 + ".12345." + tail27,
		"M" + alnum23 + "." + mid6 + "." + tail26,
		"MM" + alnum23 + "." + mid6 + "." + tail27,
		"MN" + alnum23 + "." + mid6 + "." + tail27,
		"zzzM" + alnum24 + "N" + alnum23 + "." + mid6 + "." + tail30,
		"zzzM" + strings.Repeat("a", 10) + "N" + alnum23 + "." + mid6 + "." + tail30,
		"M" + alnum25 + "." + mid6 + "." + tail30 + " " + "N" + alnum23 + "." + mid6 + "." + tail27,
		"M" + alnum25 + "." + mid6 + "." + tail30 + "." + "N" + alnum23 + "." + mid6 + "." + tail27,
		"M" + alnum25 + "." + mid6 + ".abcdef." + tail30,
		"M" + alnum25 + "." + mid6 + "." + "M" + alnum24 + "." + mid6 + "." + tail30,
		"M" + alnum25 + "." + mid6 + "." + "M" + strings.Repeat("z", 27) + "." + mid6 + "." + tail30,
		"M" + alnum23 + ".123456." + tail27 + "!" + "N" + alnum23 + ".abcdef." + tail27,
		"M" + alnum23 + ".12345$." + tail27,
		"M" + alnum23 + "_." + mid6 + "." + tail27,
		"M" + alnum23 + ".." + mid6 + "." + tail27,
	}
	for _, tc := range cases {
		got := findDiscordTokenIndices(tc)
		want := discordRE.FindAllStringSubmatchIndex(tc, -1)
		if !reflect.DeepEqual(got, want) {
			t.Errorf("DISCORD_TOKEN on %q:\n got  %v\n want %v", tc, got, want)
		}
	}
}

func TestGenericSecretScannerMatchesPerlRE(t *testing.T) {
	genericRE := All()[patGenericSecret].RE
	val := "Q7v9" + "M2k4" + "L6n8"

	cases := []string{
		"",
		"key=" + val,
		"KEY: " + val,
		"secret=" + val,
		"SECRET = '" + val + "'",
		"client_secret=" + val,
		"client-secret=" + val,
		"clientsecret=" + val,
		"auth_token=" + val,
		"auth-token=" + val,
		"authtoken=" + val,
		"api_key=" + val,
		"api-key=" + val,
		"apikey=" + val,
		"access_key=" + val,
		"access-key=" + val,
		"accesskey=" + val,
		"password=" + val,
		"passwd=" + val,
		"pwd=" + val,
		// Unicode simple case folding in keywords and values
		"\u017Fecret=" + val,
		"client_\u017Fecret=" + val,
		"pa\u017F\u017Fword=" + val,
		"pa\u017F\u017Fwd=" + val,
		"api_\u212Aey=" + val,
		"acce\u017F\u017F_\u212Aey=" + val,
		"secret=\u017F\u212A123456",
		"secret=\u017F\u212A12345",
		"secret=1234567\u017F",
		"secret=123456\u212A",
		// Operator quoting and spacing edge cases
		"secret'  :  \"" + val + "\"",
		"secret  '  :  " + val,
		"secret'' : " + val,
		"secret==" + val,
		"secret = :" + val,
		"secret : =" + val,
		"secret=':" + val,
		"secret='   :" + val,
		"secret=\"a\":" + val,
		"secret=\"token\":" + val,
		"secret=\"password\":" + val,
		"secret=" + val + " token=" + val,
		"secret=\"" + val + "\"token=\"" + val + "\"",
		"password=" + val + "clientsecret=" + val,
		// Template alternatives & fallbacks
		"secret=${{a}}",
		"secret=${{a}}suffix123",
		"secret=${{a b}}",
		"secret=${{a b}}cdef",
		"secret=${{a}}}}",
		"secret=${{a}b}}",
		"secret=${{foo}bar12345",
		"secret=${{}}12345678",
		"secret=${{foo\n}}",
		"secret=${{a token=" + val + "}}",
		"secret=${{a :token=" + val,
		"secret={{a}}",
		"secret={{a}}suffix123",
		"secret={{a b}}",
		"secret={{a b}}cdef",
		"secret={{}}12345678",
		"secret={{foo\r}}",
		"secret={{foo}bar12345",
		// Invalid UTF-8 bytes around/inside templates and keywords
		"secret=${{\xff\xfe}}abc",
		"\xffsecret=" + val,
		"secret=\xff" + val,
		// Code expressions and environment accessors
		"token = canonical",
		"token = os.environ[\"HOME\"]",
		"token = System.getenv(\"HOME\")",
		"token = 'os.environ['",
	}
	for _, tc := range cases {
		got := findGenericSecretIndices(tc)
		want := genericRE.FindAllStringSubmatchIndex(tc, -1)
		if !reflect.DeepEqual(got, want) {
			t.Errorf("GENERIC_SECRET indices on %q:\n got  %v\n want %v", tc, got, want)
		}
	}
}

// TestGenericSecretTemplatesMatchPerlRE mixes template openers and closers, so
// one stop is shared by several openers, passed by others, and ended by a line
// break or a lone brace.
func TestGenericSecretTemplatesMatchPerlRE(t *testing.T) {
	genericRE := All()[patGenericSecret].RE
	rng := rand.New(rand.NewSource(3))
	parts := []string{"secret=", "token: ", "pwd='", "${{", "${{ ", "{{", "{{ ", "$", "}}", "}}", "}", "\r", "\n", " ", "a", "x.y", "12345678", "\u017F"}
	matched := 0
	for range 4000 {
		var b strings.Builder
		for range 3 + rng.Intn(20) {
			b.WriteString(parts[rng.Intn(len(parts))])
		}
		s := b.String()
		got, want := findGenericSecretIndices(s), genericRE.FindAllStringSubmatchIndex(s, -1)
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("GENERIC_SECRET on %q:\n got  %v\n want %v", s, got, want)
		}
		if len(want) > 1 {
			matched++
		}
	}
	if matched < 100 {
		t.Fatalf("only %d texts hold two matches; the inputs no longer test shared stops", matched)
	}
}

// fastest returns the time of one run of f, taken from the shortest of five
// batches, so one descheduled run does not decide a scaling check. A batch lasts
// at least 2ms because the Windows clock can stand still for half a millisecond.
func fastest(f func()) time.Duration {
	best := time.Duration(math.MaxInt64)
	for range 5 {
		for runs := 1; ; runs *= 2 {
			start := time.Now()
			for range runs {
				f()
			}
			if took := time.Since(start); took >= 2*time.Millisecond {
				best = min(best, took/time.Duration(runs))
				break
			}
		}
	}
	return best
}

// TestUnclosedTemplatesScanInLinearTime scans template openers that no brace
// closes. A scanner that reads to the end of the line from each opener takes
// about 256 times as long on 16 times the openers.
func TestUnclosedTemplatesScanInLinearTime(t *testing.T) {
	for _, opener := range []string{"secret=${{ ", "secret={{ "} {
		cost := func(n int) time.Duration {
			text := strings.Repeat(opener, n)
			return fastest(func() {
				if got := ScanAll(text); got != nil {
					t.Fatalf("ScanAll(%q...) = %d matches, want none", opener, len(got))
				}
			})
		}
		short, long := cost(1000), cost(16000)
		if long > 64*short {
			t.Errorf("%q: 1000 openers take %v and 16000 take %v", opener, short, long)
		}
	}
}

func TestScanAllMatchesUngatedReferenceAcrossAll33Patterns(t *testing.T) {
	// Assemble synthetic positives for all 33 patterns at run time so no raw
	// credential literal is checked into source.
	inputs := []string{
		"",
		"ordinary benign text with no secrets at all",
		"AKIA" + "0123456789ABCDEF",
		"AKIA" + "000000000EXAMPLE",
		"aws_secret_" + "access_key = " + strings.Repeat("Ab3+", 10),
		`"type": "service_` + `account"`,
		"AIza" + strings.Repeat("Ab3_d", 7),
		"azure_client_" + "secret=" + strings.Repeat("Ab3_d", 7),
		"ghp_" + strings.Repeat("Ab3d", 9),
		"gho_" + strings.Repeat("Ab3d", 9),
		"ghs_" + strings.Repeat("Ab3d", 9),
		"ghr_" + strings.Repeat("Ab3d", 9),
		"github_pat_" + strings.Repeat("Ab3_d", 16) + "XY",
		"-----BEGIN RSA " + "PRIVATE KEY-----",
		"-----BEGIN " + "PRIVATE KEY-----",
		"-----BEGIN PGP PRIVATE " + "KEY BLOCK-----",
		"password=" + "Q7v9" + "M2k4" + "L6n8",
		"postgres" + "://user:pass@db.example/prod",
		"mongodb+srv" + "://user:pass@cluster.example/db",
		"amqp" + "://guest:guest@broker.example/vhost",
		"https://example.com/path/not-a-db-connection-string",
		"Bea" + "rer " + strings.Repeat("a", 21) + "." + strings.Repeat("b", 21),
		"bea" + "rer " + strings.Repeat("a", 21) + "." + strings.Repeat("b", 21),
		"xox" + "b-" + "1234567890" + "-AbCdEfGhIj",
		"https://hooks.slack.com/services/" + "T12345678/B12345678/" + strings.Repeat("Ab3d", 6),
		"M" + strings.Repeat("a", 24) + ".Ab3_d-." + strings.Repeat("x", 28),
		"SK" + strings.Repeat("a1B2", 8),
		"SG." + strings.Repeat("a", 22) + "." + strings.Repeat("b", 43),
		"sk_live_" + strings.Repeat("Ab3d", 6),
		"rk_live_" + strings.Repeat("Ab3d", 6),
		"npm_" + strings.Repeat("Ab3d", 9),
		"eyJ" + strings.Repeat("a", 12) + ".eyJ" + strings.Repeat("b", 12) + "." + strings.Repeat("c", 12),
		"10.0.0.1:8080 172.16.0.1:443 192.168.1.1:22",
		"ASIA" + "ABCDEFGHJKLMNPQ2",
		"A3T1" + "ABCDEFGHJKLMNPQ2",
		"ABIA" + "ABCDEFGHJKLMNPQ2",
		"ACCA" + "ABCDEFGHJKLMNPQ2",
		"sk-" + "Ab3dEf5hIj7lMn9pQr2t" + "T3BlbkFJ" + "Uv4xYz6Bcd8Fgh2Jkl4N",
		"sk-ant-api03-" + strings.Repeat("Ab3_", 23) + "Z" + "AA",
		"sk-ant-admin01-" + strings.Repeat("Cd5-", 23) + "Y" + "AA",
		"glpat-" + "Ab3_defGh5-Jk7Lm9Nop",
		"glpat-" + "Ab3_defGh5-Jk7Lm9NopQr2StUv4.xy5z7ab3c",
		"ab3def5gh7jk9m.atlasv1." + strings.Repeat("Ab3_defGh5-Jk7Lm9NopQr2StUv4Xy6Z", 2),
		"AGE-SECRET-KEY-1" + strings.Repeat("QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L", 2)[:58],
	}
	// Also test one combined multi-secret document to verify pattern-major order.
	inputs = append(inputs, strings.Join(inputs, "\n"))

	for i, input := range inputs {
		got := ScanAll(input)
		want := referenceScanAll(input)
		if !sameMatches(got, want) {
			t.Errorf("case %d: ScanAll != reference:\n got  %v\n want %v", i, got, want)
		}
	}

	// Verify real large repository files match ungated reference identically.
	for _, rel := range []string{"../commandguard/commandguard.go", "../shellwords/testdata/flow.sh"} {
		data, err := os.ReadFile(rel)
		if err != nil {
			t.Fatalf("read %s: %v", rel, err)
		}
		text := string(data)
		got := ScanAll(text)
		want := referenceScanAll(text)
		if !sameMatches(got, want) {
			t.Errorf("%s: ScanAll != reference (got %d, want %d)", rel, len(got), len(want))
		}
	}
}

func TestScanAllDifferentialRandomized(t *testing.T) {
	rng := rand.New(rand.NewSource(42))
	tokens := []string{
		"secret", "SECRET", "\u017Fecret", "client_", "client-", "token", "auth_", "password", "passwd", "pwd",
		"api_key", "api-\u212Aey", "access_key", "key", ":", "=", " ", "\t", "\n", "'", `"`,
		"${{", "{{", "}}", "a", "12345678", "\u017F\u212A123456", "M", "N", ".", "abcdef",
		strings.Repeat("a", 24), strings.Repeat("z", 27), "AKIA", "ASIA", "A3T0", "SK", "SG.",
		"://", "postgres", "amqp", "http", "Bearer ", "xoxb-", "glpat-", ".eyJ", "10.", "172.", "192.168.",
		".atlasv1.", "sk_live_", "rk_live_", "npm_", "ghp_", "AIza", "azure", "\xff",
	}
	genericRE := All()[patGenericSecret].RE
	discordRE := All()[patDiscordToken].RE
	for iter := 0; iter < 500; iter++ {
		var b strings.Builder
		parts := 4 + rng.Intn(20)
		for range parts {
			b.WriteString(tokens[rng.Intn(len(tokens))])
		}
		s := b.String()
		if got, want := findGenericSecretIndices(s), genericRE.FindAllStringSubmatchIndex(s, -1); !reflect.DeepEqual(got, want) {
			t.Fatalf("iter %d GENERIC_SECRET mismatch on %q:\n got  %v\n want %v", iter, s, got, want)
		}
		if got, want := findDiscordTokenIndices(s), discordRE.FindAllStringSubmatchIndex(s, -1); !reflect.DeepEqual(got, want) {
			t.Fatalf("iter %d DISCORD_TOKEN mismatch on %q:\n got  %v\n want %v", iter, s, got, want)
		}
		if got, want := ScanAll(s), referenceScanAll(s); !sameMatches(got, want) {
			t.Fatalf("iter %d ScanAll mismatch on %q:\n got  %v\n want %v", iter, s, got, want)
		}
	}
}

func TestShannonEntropyAndPlaceholderEdgeCases(t *testing.T) {
	refEntropy := func(s string) float64 {
		if s == "" {
			return 0
		}
		counts := map[rune]int{}
		length := 0
		for _, r := range s {
			counts[r]++
			length++
		}
		e := 0.0
		for _, c := range counts {
			p := float64(c) / float64(length)
			e -= p * math.Log2(p)
		}
		return e
	}
	for _, s := range []string{"", "aaaa", "ABCDEFGH", "ABCDEFGHJ", "naïve café \u017F\u212A", "Ab3_defGh5-Jk7Lm9Nop"} {
		got, want := shannonEntropy(s), refEntropy(s)
		if math.Abs(got-want) > 1e-12 {
			t.Errorf("shannonEntropy(%q) = %v, want %v", s, got, want)
		}
	}
	for _, tc := range []struct {
		in   string
		want bool
	}{
		{"", false},
		{"   ", false},
		{"abc", false},
		{"todo", true},
		{"TODO", true},
		{"replace-me", true},
		{"REPLACE_ME", true},
		{"fa\u212Ae", true}, // strings.ToLower folds U+212A to 'k' -> "fake"
		{"$ENV_VAR", true},
		{"${ENV_VAR}", true},
		{"${user_config.api_key}", true},
		{"{{ .Values.x }}", true},
		{"${{ secrets.X }}", true},
		{"not_a_placeholder_value_1234", false},
	} {
		if got := IsPlaceholder(tc.in); got != tc.want {
			t.Errorf("IsPlaceholder(%q) = %v, want %v", tc.in, got, tc.want)
		}
	}
}
