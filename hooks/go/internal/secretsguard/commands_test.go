package secretsguard

import (
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/shellwords"
)

func TestSecretOutputOptionBoundariesThroughRun(t *testing.T) {
	for _, tc := range []struct {
		command, want, reason string
	}{
		{`helm install api chart --dry-run client`, "deny", "helm"},
		{`helm install api chart --dry-run server`, "deny", "helm"},
		{`helm install api chart --dry-run true`, "deny", "helm"},
		{`helm install api chart --dry-run false`, "deny", "helm"},
		{`helm install api chart --dry-run`, "deny", "helm"},
		{`helm install api chart --dry-run true --dry-run false`, "deny", "helm"},
		{`helm install api chart`, "pass", ""},
		{`helm install api chart --dry-run=false`, "pass", ""},
		{`helm install api chart --description --dry-run`, "pass", ""},
		{`helm install api chart --dry-run --wait`, "deny", "helm"},
		{`kubectl get secret api -o=json`, "deny", "kubectl"},
		{`kubectl get secret api -oyaml`, "deny", "kubectl"},
		{`kubectl get secret api -o ''`, "deny", "kubectl"},
		{`kubectl get secret api -o --watch`, "deny", "kubectl"},
		{`kubectl get secret api --output=`, "deny", "kubectl"},
		{`kubectl get secret api -o name -o yaml`, "deny", "kubectl"},
		{`kubectl get secret api -oname`, "pass", ""},
		{`kubectl get secret api -o=wide`, "pass", ""},
	} {
		t.Run(tc.command, func(t *testing.T) {
			payload := buildEvent(t, "Bash", map[string]any{
				"command": tc.command, "value": map[string]any{"command": tc.command},
			})
			kind, message := run(t, payload, nil)
			if kind != tc.want || (tc.reason != "" && !strings.Contains(message, tc.reason)) || (tc.want == "pass" && message != "") {
				t.Fatalf("outcome = %s %q, want %s with reason %q", kind, message, tc.want, tc.reason)
			}
		})
	}
}

// TestSecretsScanPosture pins what secrets-guardian does when the option scan
// cannot read a word: each kind of problem ends in a deny where the word may
// hide structured Secret output, and in a pass where the output is only a name.
func TestSecretsScanPosture(t *testing.T) {
	for _, tc := range []struct {
		command, want, reason string
	}{
		{`kubectl --unknown get secret x -o yaml`, "deny", "ambiguous option before its resource"},
		{`kubectl get --unknown x secret -o yaml`, "deny", "unknown resource or output mode"},
		{`kubectl get --unknown x pods -o name`, "pass", ""},
		{`kubectl get $RESOURCE -o yaml`, "deny", "unknown resource or output mode"},
		{`kubectl get secret x -o`, "deny", "uninspectable output mode"},
		{`helm install r c --dry-run`, "deny", "add --hide-secret=true"},
		{`helm install r c --dry-run --wait`, "deny", "add --hide-secret=true"},
	} {
		t.Run(tc.command, func(t *testing.T) {
			payload := buildEvent(t, "Bash", map[string]any{
				"command": tc.command, "value": map[string]any{"command": tc.command},
			})
			kind, message := run(t, payload, nil)
			if kind != tc.want || (tc.reason != "" && !strings.Contains(message, tc.reason)) || (tc.want == "pass" && message != "") {
				t.Fatalf("outcome = %s %q, want %s with reason %q", kind, message, tc.want, tc.reason)
			}
		})
	}
}

func TestFrozenSecretPrintingContract(t *testing.T) {
	cases := []struct {
		command string
		deny    bool
	}{
		{"helm install api ./chart --dry-run=client", true},
		{"helm upgrade api ./chart --dry-run=client --hide-secret=false", true},
		{"helm upgrade api ./chart --dry-run=client --hide-secret=true", false},
		{"helm install api ./chart --dry-run=client --post-renderer-args --hide-secret", true},
		{"helm install api ./chart --dry-run=client --post-renderer-args --hide-secret=true", true},
		{"helm install api ./chart --dry-run=client --post-renderer-args=--hide-secret", true},
		{"helm upgrade api ./chart --dry-run=server --post-renderer-args --help", true},
		{"helm upgrade api ./chart --dry-run=client --hide-secret=false --post-renderer-args --help", true},
		{"aws secretsmanager get-secret-value --secret-id api --query SecretString", true},
		{"aws secretsmanager describe-secret --secret-id api", false},
		{"aws ssm get-parameter --name api --with-decryption", true},
		{"aws ssm get-parameters --cli-input-json=file://request.json", true},
		{"aws ssm get-parameter --name public", false},
		{"kubectl get secret/api -o yaml", true},
		{"kubectl get secrets --output=jsonpath={.items[*].data}", true},
		{"kubectl get secret/api -o name", false},
		{"kubectl get secrets", false},
		{"kubectl config view --raw", true},
		{"kubectl config view", false},
		{"terraform output database_password", true},
		{"terraform output -json", true},
		{"terraform output", false},
		{"terraform show -json plan.out", true},
		{"terraform state pull", true},
		{"terraform state list", false},
		{"tofu output token", true},
		{"kubectl get secret/api -o yaml --help", false},
		{"aws secretsmanager get-secret-value help", false},
		{"aws secretsmanager get-secret-value --secret-id help", true},
		{"aws ssm get-parameter --with-decryption --name help", true},
		{"kubectl --context --help get secret app -o yaml", true},
		{"helm --namespace --help upgrade api chart --dry-run=client", true},
		{"helm upgrade api chart --dry-run=client --content-cache --help", true},
		{"kubectl --context synthetic get secret app -o yaml --help", false},
		{"helm --namespace synthetic upgrade api chart --dry-run=client --help", false},
		{"terraform output -state --help database_password", true},
		{"tofu output -state --help token", true},
		{"terraform show -var-file --help -json plan.out", true},
		{"terraform output $OPT --help database_password", true},
		{"terraform output -json --help", false},
		{"terraform show -no-color --help -json", false},
		{"terraform output -state=api.tfstate --help", false},
		{"terraform state pull --help", false},
		{"kubectl get pods/example secrets/example -o yaml", true},
		{"kubectl get pods/a deploy/b secret/c -o json", true},
		{"kubectl get pods/a -o yaml secrets/b", true},
		{"kubectl get -o yaml pods/a -- secrets/b", true},
		{"kubectl get pods/a $OTHER -o yaml", true},
		{"kubectl get pods/a deploy/b -o yaml", false},
		{"kubectl get pods/a secrets/b -o name", false},
		{"kubectl get pods/a secrets/b", false},
		{"aws secretsmanager --region us-east-1 get-secret-value --secret-id example", true},
		{"aws secretsmanager --debug batch-get-secret-value --secret-id-list api", true},
		{"aws ssm --profile prod get-parameter --name api --with-decryption", true},
		{"aws ssm --region=us-east-1 get-parameters-by-path --path /app --with-decryption", true},
		{"aws ssm --region us-east-1 get-parameter --name public", false},
		{"aws secretsmanager --region us-east-1 describe-secret --secret-id api", false},
		{"aws --profile secretsmanager s3 ls", false},
		{"aws ssm get-parameter-history --name api --with-decryption", true},
		{"aws ssm --region us-east-1 get-parameter-history --name api --with-decryption", true},
		{"aws ssm get-parameter-history --name api", false},
		{"terraform output --json", true},
		{"terraform show --json plan.out", true},
		{"terraform output --json --help", false},
		{"terraform state pull --no-color --help", false},
		{"kubectl get pods/a --future -o yaml", false},
		{"kubectl get pods/a --future secrets/b -o yaml", true},
		{"kubectl get pods/a --$EXTRA -o yaml", true},
	}
	for _, test := range cases {
		t.Run(test.command, func(t *testing.T) {
			parsed := shellwords.Parse(test.command, shellwords.POSIX)
			if len(parsed.Invocations) != 1 {
				t.Fatalf("invocations = %d, want 1", len(parsed.Invocations))
			}
			_, denied := commandSecretReason(parsed.Invocations[0])
			if denied != test.deny {
				t.Fatalf("denied = %v, want %v", denied, test.deny)
			}
		})
	}
}

func TestDynamicCommandOutputControlsRemainConservative(t *testing.T) {
	cases := []struct {
		command string
		deny    bool
	}{
		{"kubectl get secret api --output=$FORMAT", true},
		{"kubectl config view --raw=$RAW", true},
		{"aws ssm get-parameter --name api --with-decryption=$DECRYPT", true},
		{"helm upgrade api chart --dry-run=$MODE", true},
		{"terraform output $NAME", true},
		{"terraform output -json=$MODE", true},
		{"terraform output -raw=$MODE", true},
		{"terraform show -json=$MODE", true},
		{"kubectl get $RESOURCE -o name", false},
		{"kubectl get secret $RESOURCE -o name", false},
		{"kubectl get pods secret -o yaml", false},
		{"kubectl get configmap namedsecret -o yaml", false},
		{"kubectl get sec${RESOURCE_PART}ret -o yaml", true},
		{"kubectl get --namespace app pods -o yaml", false},
		{"kubectl get --context synthetic secret app -o yaml", true},
		{"kubectl get --kubeconfig synthetic secrets -o json", true},
		{"kubectl get --as synthetic secret/app --output=go-template={{.data}}", true},
		{"kubectl get --context=synthetic secret app -o yaml", true},
		{"kubectl get --mystery synthetic secret -o yaml", true},
		{"kubectl --mystery get secret app -o yaml", true},
		{"kubectl get --mystery synthetic pods -o name", false},
		{"kubectl --context get get secret app -o yaml", true},
		{"kubectl --context=get get secret app -o yaml", true},
		{"kubectl --context get get pods -o yaml", false},
		{"kubectl get secrets.v1 -o yaml", true},
		{"kubectl get secret.v1/default-token -o json", true},
		{"kubectl get secrets.v1.core/default-token -o go-template={{.data}}", true},
		{"kubectl get configmaps.v1 -o yaml", false},
		{"kubectl get configmap.v1/namedsecret -o json", false},
		{"kubectl get --raw /api/v1/namespaces/default/secrets/default-token", true},
		{"kubectl get --raw=/api/v1/namespaces/default/secrets", true},
		{"kubectl get --raw /version", false},
		{"kubectl get --raw /api/v1", false},
		{"kubectl get --raw /apis/apps/v1", false},
		{"kubectl get --raw /version --raw /api/v1/namespaces/default/secrets/default-token", true},
		{"kubectl get --raw /version --raw=$ENDPOINT", true},
		{"kubectl get --raw /version --raw /api/v1", false},
	}
	for _, tc := range cases {
		t.Run(tc.command, func(t *testing.T) {
			parsed := shellwords.Parse(tc.command, shellwords.POSIX)
			if len(parsed.Invocations) != 1 {
				t.Fatalf("invocations = %d, want 1", len(parsed.Invocations))
			}
			_, denied := commandSecretReason(parsed.Invocations[0])
			if denied != tc.deny {
				t.Fatalf("denied = %v, want %v", denied, tc.deny)
			}
		})
	}
}

func TestIncompleteHelpDoesNotSuppressCommandGuard(t *testing.T) {
	parsed := shellwords.Parse("xargs -- kubectl get secret --help", shellwords.POSIX)
	if len(parsed.Invocations) != 1 {
		t.Fatalf("invocations = %d, want 1", len(parsed.Invocations))
	}
	if parsed.Invocations[0].Complete {
		t.Fatal("xargs invocation unexpectedly complete")
	}
	if reason, denied := commandSecretReason(parsed.Invocations[0]); !denied || strings.Contains(reason, "malformed") {
		t.Fatalf("reason=%q denied=%v, want actionable incomplete-command denial", reason, denied)
	}
}

// TestSharedGrammarSecretControls verifies secrets-guardian's kubectl and helm
// rules against the shared argv grammars, including ArityFlag vs ArityValue
// handling, pre- and post-`--` --raw scanning, strict --help and --hide-secret
// exemptions, and leading-command helm dispatch.
func TestSharedGrammarSecretControls(t *testing.T) {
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
		{`kubectl get -oyaml secret/api`, "deny", ""},
		{`kubectl get -o=json pods`, "pass", ""},
		{`kubectl get -A secret/api -o yaml`, "deny", "structured Secret output"},
		{`kubectl config view --minify --flatten`, "pass", ""},
		{`kubectl config view --minify --raw`, "deny", ""},
		{`kubectl config view --help --raw`, "pass", ""},
		{`kubectl get --raw --help`, "deny", ""},
		{`kubectl config view -- --raw /api/v1/secrets`, "deny", ""},
		{`kubectl get -- --raw /api/v1/secrets`, "deny", ""},
		{`kubectl get --unknown x pods -o name`, "pass", ""},
		{`kubectl get --mystery synthetic pods -o name`, "pass", ""},

		// Strict standalone --help probe checks.
		{`kubectl get --unknown-flag secret/api -o yaml --help`, "deny", ""},
		{`kubectl get --help --unknown-flag secret/api -o yaml`, "deny", ""},
		{`kubectl get secret/api -o yaml --help --context`, "deny", ""},

		// helm leading-command dispatch and --hide-secret exemptions.
		{`helm upgrade app ./chart --unknown-flag --dry-run=client --hide-secret`, "deny", ""},
		{`helm install api chart --dry-run=client --hide-secret --install`, "deny", ""},
		{`helm template install ./chart --dry-run`, "pass", ""},
		{`helm --namespace upgrade list --dry-run`, "pass", ""},
		{`helm --namespace install list --dry-run`, "pass", ""},
		{`helm --mystery install app ./chart --dry-run=client --hide-secret`, "deny", ""},
		{`helm --mystery install app ./chart --description --dry-run`, "deny", ""},
		{`helm upgrade app ./chart --dry-run=client --hide-secret --content-cache`, "deny", ""},
		{`helm upgrade --dry-run=client --hide-secret $REL ./chart --content-cache`, "deny", ""},
		{`helm upgrade --install --wait --atomic --dry-run=client --hide-secret app ./chart`, "pass", ""},
		{`helm upgrade app ./chart --dry-run=client --hide-secret --wait`, "pass", ""},
		{`helm --mystery list --dry-run`, "pass", ""},
		{`helm --mystery install app ./chart`, "pass", ""},
		{`helm --mystery install app ./chart --dry-run`, "deny", ""},
		{`helm --mystery install app ./chart --dry-run false`, "deny", "helm install dry-run can print Kubernetes Secret data; add --hide-secret=true"},
		{`helm install api chart --dry-run false`, "deny", "helm install dry-run can print Kubernetes Secret data; add --hide-secret=true"},

		// Non-migrated command family control.
		{`aws ssm get-parameter --name /app/key`, "pass", ""},

		// AWS Secrets Manager & SSM flag polarity, conflict/unknown preservation, and exact end-of-args sequences.
		{`aws secretsmanager get-secret-value`, "deny", "AWS Secrets Manager"},
		{`aws secretsmanager batch-get-secret-value`, "deny", "AWS Secrets Manager"},
		{`aws secretsmanager batch-get-secret-value --secret-id-list api`, "deny", "AWS Secrets Manager"},
		{`aws ssm get-parameters --names /app/key --with-decryption`, "deny", "AWS SSM"},
		{`aws ssm get-parameters-by-path --path /app --with-decryption`, "deny", "AWS SSM"},
		{`aws ssm get-parameters-by-path --path /app --no-with-decryption`, "pass", ""},
		{`aws ssm get-parameter --name /app/key --no-with-decryption`, "pass", ""},
		{`aws ssm get-parameter --name /app/key --with-decryption --no-with-decryption`, "deny", "AWS SSM"},
		{`aws ssm get-parameter --name /app/key --no-with-decryption --with-decryption`, "deny", "AWS SSM"},
		{`aws ssm get-parameter --name /app/key --with-decryption=$DECRYPT --no-with-decryption`, "deny", "AWS SSM"},
		{`aws ssm get-parameter --name /app/key --with-decryption=true --with-decryption=false --no-with-decryption`, "deny", "AWS SSM"},
		{`aws ssm get-parameter --name /app/key --with-decryption --no-with-decryption=false`, "deny", "AWS SSM"},
		{`aws ssm get-parameter --name /app/key --no-with-decryption=false`, "pass", ""},
		{`aws ssm get-parameter --name /app/key -- --with-decryption`, "pass", ""},

		// kubectl output mode boundaries, non-get verbs, and pre/post `--` --raw boundaries.
		{`kubectl get secret api -A -o name`, "pass", ""},
		{`kubectl get secret api '' -o name`, "pass", ""},
		{`kubectl get secret api -o name -o name`, "pass", ""},
		{`kubectl describe secret/api -o yaml`, "pass", ""},
		{`kubectl --raw /api/v1/secrets`, "deny", "kubectl raw Secret"},
		{`kubectl --raw`, "deny", "kubectl raw output has an unknown endpoint"},
		{`kubectl --raw $ENDPOINT`, "deny", "kubectl raw output has an unknown endpoint"},
		{`kubectl --raw /version`, "pass", ""},
		{`kubectl --raw /api/v1/unknown --raw /version`, "deny", "kubectl raw output has an unknown endpoint"},
		{`kubectl -- --raw /version`, "pass", ""},
		{`kubectl -- --raw /api/v1/secrets`, "deny", "kubectl raw Secret"},
		{`kubectl get -- --raw`, "deny", "kubectl raw output has an unknown endpoint"},
		{`kubectl get -- --raw $ENDPOINT`, "deny", "kubectl raw output has an unknown endpoint"},
		{`kubectl get -- --raw /version`, "pass", ""},
		{`kubectl get -- --raw /version --raw /api/v1/secrets`, "deny", "kubectl raw Secret"},
		{`kubectl get -- --raw /api/v1/unknown --raw /version`, "deny", "kubectl raw output has an unknown endpoint"},
		{`kubectl get -- --raw=/api/v1/secrets`, "deny", "kubectl raw Secret"},
		{`kubectl get -- --raw=$ENDPOINT`, "deny", "kubectl raw output has an unknown endpoint"},
		{`kubectl config --help`, "pass", ""},
		{`kubectl config --namespace synthetic view --raw --help`, "pass", ""},
		{`kubectl get -o yaml -- --namespace synthetic secret/api`, "deny", "structured Secret output"},

		// --raw is classified by the request path, not by its encoded spelling.
		{`kubectl get --raw /api/v1%2Fsecrets`, "deny", "kubectl raw Secret"},
		{`kubectl get --raw=/api/v1/%73ecrets`, "deny", "kubectl raw Secret"},
		{`kubectl get -- --raw /api%2Fv1%2Fsecrets`, "deny", "kubectl raw Secret"},
		{`kubectl get --raw /api/v1/namespaces/a%2Fpods`, "deny", "kubectl raw output has an unknown endpoint"},
		{`kubectl get --raw /api/v1%zz`, "deny", "kubectl raw output has an unknown endpoint"},
		{`kubectl get --raw /api%2Fv1`, "pass", ""},
		{`kubectl get --raw /api/v1#x`, "pass", ""},

		// An expansion beside --hide-secret can turn it off again.
		{`helm install api chart --dry-run=client --hide-secret=true $EXTRA`, "deny", "add --hide-secret=true"},
		{`helm upgrade api chart --dry-run=client --hide-secret -n $NS`, "deny", "add --hide-secret=true"},
		{`helm install api chart --dry-run=client --hide-secret --set=a=$B`, "deny", "add --hide-secret=true"},
		{`helm install api chart --dry-run=client --hide-secret -- $EXTRA`, "pass", ""},

		// Global options between config and view keep the config view grammar.
		{`kubectl config --namespace synthetic view --raw=false`, "pass", ""},
		{`kubectl config --namespace synthetic view --raw`, "deny", "kubectl config view --raw"},
		{`kubectl -n a config --kubeconfig b view --raw=false`, "pass", ""},

		// helm leading `--` boundaries.
		{`helm -- install api ./chart --dry-run`, "pass", ""},
		{`helm --namespace synthetic -- install api ./chart --dry-run`, "pass", ""},
		{`helm -- --help`, "pass", ""},
		{`helm --help -- extra`, "pass", ""},

		// terraform / tofu non-matching operation and truncated `state` boundaries.
		{`terraform`, "pass", ""},
		{`terraform plan`, "pass", ""},
		{`terraform state`, "pass", ""},
		{`tofu validate`, "pass", ""},
	} {
		t.Run(tc.command, func(t *testing.T) {
			parsed := shellwords.Parse(tc.command, shellwords.POSIX)
			if len(parsed.Invocations) != 1 {
				t.Fatalf("invocations = %d, want 1", len(parsed.Invocations))
			}
			reason, denied := commandSecretReason(parsed.Invocations[0])
			got := "pass"
			if denied {
				got = "deny"
			}
			if got != tc.want || (tc.reason != "" && !strings.Contains(reason, tc.reason)) || (tc.want == "pass" && reason != "") {
				t.Fatalf("outcome = %s %q, want %s with reason %q", got, reason, tc.want, tc.reason)
			}
		})
	}
}
