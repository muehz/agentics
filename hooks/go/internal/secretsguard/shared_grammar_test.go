package secretsguard

import (
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/shellwords"
)

// TestSharedGrammarSecretControlsThroughRun exercises the migrated kubectl and
// helm rules end to end through run, pinning distinctive denial messages for
// every negative case, attached-only helm --dry-run=false semantics, negative
// help-probe forms, and the helm --mystery upgrade fallback branch.
func TestSharedGrammarSecretControlsThroughRun(t *testing.T) {
	const (
		kubectlStructured = "structured Secret output"
		kubectlUnknownRes = "kubectl secret read has an unknown resource or output mode"
		kubectlConfigRaw  = "kubectl config view --raw prints credential material"
		kubectlRawSecret  = "kubectl raw Secret API reads print credential material"
		kubectlRawUnknown = "kubectl raw output has an unknown endpoint"
		helmInstallDeny   = "helm install dry-run can print Kubernetes Secret data; add --hide-secret=true"
		helmUpgradeDeny   = "helm upgrade dry-run can print Kubernetes Secret data; add --hide-secret=true"
	)
	for _, tc := range []struct {
		command string
		want    string
		reason  string
	}{
		// kubectl ArityFlag, AttachedShort, and config view vs get --raw handling.
		{`kubectl get -oyaml pods`, "pass", ""},
		{`kubectl get -A pods -o yaml`, "pass", ""},
		{`kubectl --insecure-skip-tls-verify get pods -o yaml`, "pass", ""},
		{`kubectl config view --context --raw`, "pass", ""},
		{`kubectl config view --raw --help`, "pass", ""},
		{`kubectl get -oyaml secret/api`, "deny", kubectlStructured},
		{`kubectl get -o=json pods`, "pass", ""},
		{`kubectl get -A secret/api -o yaml`, "deny", kubectlStructured},
		{`kubectl config view --minify --flatten`, "pass", ""},
		{`kubectl config view --minify --raw`, "deny", kubectlConfigRaw},
		{`kubectl config view --help --raw`, "pass", ""},
		{`kubectl get --raw --help`, "deny", kubectlRawUnknown},
		{`kubectl config view -- --raw /api/v1/secrets`, "deny", kubectlRawSecret},
		{`kubectl get -- --raw /api/v1/secrets`, "deny", kubectlRawSecret},
		{`kubectl get --unknown x pods -o name`, "pass", ""},
		{`kubectl get --mystery synthetic pods -o name`, "pass", ""},

		// Strict standalone --help probe checks and rejected help spellings.
		{`kubectl get --unknown-flag secret/api -o yaml --help`, "deny", kubectlUnknownRes},
		{`kubectl get --help --unknown-flag secret/api -o yaml`, "deny", kubectlUnknownRes},
		{`kubectl get secret/api -o yaml --help --context`, "deny", kubectlStructured},
		{`kubectl get secret/api -o yaml --help=false`, "deny", kubectlStructured},
		{`kubectl get secret/api -o yaml -h=1`, "deny", kubectlStructured},
		{`kubectl --help`, "pass", ""},
		{`kubectl --help -- get secret/api -o yaml`, "pass", ""},
		{`kubectl --help get secret/api -o yaml`, "pass", ""},
		{`kubectl -h get secret/api -o yaml`, "pass", ""},
		{`kubectl --help config view --raw`, "pass", ""},
		{`kubectl config --help view --raw`, "pass", ""},
		{`helm --help`, "pass", ""},
		{`helm --help upgrade app ./chart --dry-run`, "pass", ""},
		{`helm --help install app ./chart --dry-run`, "pass", ""},
		{`helm -h upgrade app ./chart --dry-run`, "pass", ""},
		{`helm --help template install ./chart --values values.yaml --dry-run`, "pass", ""},
		{`helm -h template install ./chart -fvalues.yaml --dry-run`, "pass", ""},
		{`helm -n prod --help status upgrade --dry-run`, "pass", ""},
		{`kubectl --context --help get secret/api -o yaml`, "deny", kubectlStructured},
		{`kubectl --context --help config view --raw`, "deny", kubectlConfigRaw},
		{`kubectl --help get --unknown secret/api -o yaml`, "deny", "ambiguous option before its resource"},
		{`kubectl --help --unknown get secret/api -o yaml`, "deny", "ambiguous option before its resource"},
		{`kubectl --help get secret/api -o yaml --help=false`, "deny", "ambiguous option before its resource"},
		{`kubectl --help=false get secret/api -o yaml`, "deny", "ambiguous option before its resource"},
		{`kubectl -h=false get secret/api -o yaml`, "deny", "ambiguous option before its resource"},
		{`kubectl --help config view --raw --unknown`, "deny", kubectlConfigRaw},
		{`kubectl --help config view --raw --help=false`, "deny", kubectlConfigRaw},
		{`helm --namespace --help upgrade app ./chart --dry-run`, "deny", helmUpgradeDeny},
		{`helm --help upgrade app ./chart --dry-run --unknown`, "deny", helmUpgradeDeny},
		{`helm --help upgrade app ./chart --dry-run --help=false`, "deny", helmUpgradeDeny},
		{`helm --help=false upgrade app ./chart --dry-run`, "deny", helmUpgradeDeny},
		{`helm -h=false upgrade app ./chart --dry-run`, "deny", helmUpgradeDeny},
		{`helm --help --unknown template install ./chart --dry-run`, "deny", helmInstallDeny},
		{`helm --help=false template install ./chart --dry-run`, "deny", helmInstallDeny},
		{`helm -h=false template install ./chart --dry-run`, "deny", helmInstallDeny},
		{`helm --namespace=$NS --help template install ./chart --dry-run`, "deny", helmInstallDeny},
		{`helm --namespace $NS --help template install ./chart --dry-run`, "deny", helmInstallDeny},
		{`helm --help $VERB install ./chart --dry-run`, "deny", helmInstallDeny},
		{`xargs helm --help template install ./chart --dry-run`, "deny", helmInstallDeny},
		{`kubectl --help create --raw /api/v1/secrets --help=false`, "deny", kubectlRawSecret},
		{`kubectl --help describe --raw /api/v1/secrets --help=false`, "deny", kubectlRawSecret},

		// helm leading-command dispatch and --hide-secret exemptions.
		{`helm upgrade app ./chart --unknown-flag --dry-run=client --hide-secret`, "deny", helmUpgradeDeny},
		{`helm install api chart --dry-run=client --hide-secret --install`, "deny", helmInstallDeny},
		{`helm template install ./chart --dry-run`, "pass", ""},
		{`helm --namespace upgrade list --dry-run`, "pass", ""},
		{`helm --namespace install list --dry-run`, "pass", ""},
		{`helm --mystery install app ./chart --dry-run=client --hide-secret`, "deny", helmInstallDeny},
		{`helm --mystery install app ./chart --description --dry-run`, "deny", helmInstallDeny},
		{`helm upgrade app ./chart --dry-run=client --hide-secret --content-cache`, "deny", helmUpgradeDeny},
		{`helm upgrade --dry-run=client --hide-secret $REL ./chart --content-cache`, "deny", helmUpgradeDeny},
		{`helm upgrade --install --wait --atomic --dry-run=client --hide-secret app ./chart`, "pass", ""},
		{`helm upgrade app ./chart --dry-run=client --hide-secret --wait`, "pass", ""},
		{`helm install app ./chart --dry-run=client --hide-secret --skip-schema-validation`, "pass", ""},
		{`helm install app ./chart --dry-run=client --hide-secret --hide-notes`, "pass", ""},
		{`helm upgrade app ./chart --dry-run=client --hide-secret --hide-notes --skip-schema-validation`, "pass", ""},
		{`helm install app ./chart --dry-run=client --skip-schema-validation`, "deny", helmInstallDeny},
		{`helm upgrade app ./chart --dry-run=client --hide-notes`, "deny", helmUpgradeDeny},
		{`helm --mystery list --dry-run`, "pass", ""},
		{`helm --mystery install app ./chart`, "pass", ""},
		{`helm --mystery install app ./chart --dry-run`, "deny", helmInstallDeny},

		// Attached-only --dry-run=false vs space-separated --dry-run false.
		{`helm install --dry-run false ./chart`, "deny", helmInstallDeny},
		{`helm upgrade --dry-run false ./chart`, "deny", helmUpgradeDeny},
		{`helm install api chart --dry-run false`, "deny", helmInstallDeny},
		{`helm upgrade app ./chart --dry-run false`, "deny", helmUpgradeDeny},
		{`helm install api chart --dry-run=client --dry-run=false`, "deny", helmInstallDeny},
		{`helm install api chart --dry-run=false`, "pass", ""},
		{`helm upgrade app ./chart --dry-run=false`, "pass", ""},
		{`helm --mystery install app ./chart --dry-run=false`, "pass", ""},
		{`helm --mystery install app ./chart --dry-run false`, "deny", helmInstallDeny},

		// helm --mystery upgrade fallback coverage.
		{`helm --mystery upgrade app ./chart`, "pass", ""},
		{`helm --mystery upgrade app ./chart --dry-run=false`, "pass", ""},
		{`helm --mystery upgrade app ./chart --dry-run`, "deny", helmUpgradeDeny},
		{`helm --mystery upgrade app ./chart --dry-run false`, "deny", helmUpgradeDeny},
		{`helm --mystery upgrade app ./chart --dry-run=client --hide-secret`, "deny", helmUpgradeDeny},
		{`helm --mystery upgrade app ./chart --description --dry-run`, "deny", helmUpgradeDeny},

		// Non-literal leading operand before helm subcommands falls back conservatively.
		{`helm $VAR install app ./chart --dry-run`, "deny", helmInstallDeny},
		{`helm $VAR upgrade app ./chart --dry-run`, "deny", helmUpgradeDeny},
		{`helm $VAR install app ./chart --dry-run=client --hide-secret`, "deny", helmInstallDeny},
		{`helm $VAR upgrade app ./chart --dry-run=client --hide-secret`, "deny", helmUpgradeDeny},
		{`helm --debug $VAR install app ./chart --dry-run`, "deny", helmInstallDeny},
		{`helm -n prod $VAR upgrade app ./chart --dry-run`, "deny", helmUpgradeDeny},
		{`helm $VAR list --dry-run`, "pass", ""},
		{`helm $VAR install app ./chart --dry-run=false`, "pass", ""},
		{`helm $VAR upgrade app ./chart`, "pass", ""},
		{`kubectl get $RESOURCE -o yaml --help`, "pass", ""},

		// Non-migrated command family control.
		{`aws ssm get-parameter --name /app/key`, "pass", ""},
	} {
		t.Run(tc.command, func(t *testing.T) {
			payload := buildEvent(t, "Bash", map[string]any{
				"command": tc.command, "value": map[string]any{"command": tc.command},
			})
			kind, message := run(t, payload, nil)
			if kind != tc.want || (tc.reason != "" && !strings.Contains(message, tc.reason)) || (tc.want == "pass" && message != "") {
				t.Fatalf("outcome = %s %q, want %s with reason %q", kind, message, tc.want, tc.reason)
			}
			if tc.want == "deny" && tc.reason == "" {
				t.Fatal("negative test case must specify a distinctive denial reason")
			}
		})
	}
}

func BenchmarkSecretsKubectlGet(b *testing.B) {
	inv := shellwords.Parse(`kubectl --context prod -n web get pods -l app=api -o name`, shellwords.POSIX).Invocations[0]
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		if reason, denied := commandSecretReason(inv); denied {
			b.Fatalf("unexpected deny: %q", reason)
		}
	}
}

func BenchmarkSecretsHelmUpgrade(b *testing.B) {
	inv := shellwords.Parse(`helm --kube-context prod -n web upgrade app ./chart -f values.yaml --wait --dry-run=client --hide-secret=true`, shellwords.POSIX).Invocations[0]
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		if reason, denied := commandSecretReason(inv); denied {
			b.Fatalf("unexpected deny: %q", reason)
		}
	}
}
