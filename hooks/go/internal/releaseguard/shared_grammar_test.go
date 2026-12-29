package releaseguard

import (
	"strings"
	"testing"

	"github.com/muehz/agentics/hooks/go/internal/shellwords"
)

// TestSharedGrammarEndToEndMessages verifies kubectl and helm exemptions,
// exact-case global option parsing, and missing-value rejections through run,
// asserting distinctive messages that separate pre-verb parse-limit denials
// from post-verb deploy denials.
func TestSharedGrammarEndToEndMessages(t *testing.T) {
	t.Run("pre-verb parse-limit denials", func(t *testing.T) {
		for _, tc := range []struct {
			command string
			want    string
		}{
			{
				command: `kubectl --CONTEXT prod apply --dry-run=client -f app.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --CONTEXT is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --dry-run=client apply -f app.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --dry-run=client is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --mystery apply --dry-run=client -f app.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --mystery is outside the frozen parser contract)`,
			},
			{
				command: `helm --BURST-LIMIT 50 upgrade --dry-run=client --hide-secret app ./chart`,
				want:    `release-guardian could not inspect a recognized execution path (helm option --BURST-LIMIT is outside the frozen parser contract)`,
			},
			{
				command: `helm --mystery upgrade --dry-run=client --hide-secret app ./chart`,
				want:    `release-guardian could not inspect a recognized execution path (helm option --mystery is outside the frozen parser contract)`,
			},
			// Wrong-case, non-global, unknown, and non-literal attached short options stay rejected before the verb.
			{
				command: `kubectl -Nprod apply --dry-run=client -f app.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option -Nprod is outside the frozen parser contract)`,
			},
			{
				command: `kubectl -fapp.yaml apply --dry-run=client`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option -fapp.yaml is outside the frozen parser contract)`,
			},
			{
				command: `kubectl -n$NS apply --dry-run=client -f app.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl non-literal option or operation)`,
			},
			{
				command: `kubectl -hfoo apply -f app.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option -hfoo is outside the frozen parser contract)`,
			},
			{
				command: `helm -Nprod upgrade app ./chart --dry-run=client --hide-secret`,
				want:    `release-guardian could not inspect a recognized execution path (helm option -Nprod is outside the frozen parser contract)`,
			},
			// Leading help probes with unknown flags, help conflicts, non-joined dry-run, or rejected help values stay denied.
			{
				command: `kubectl --help --unknown apply -f example.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --help apply --unknown -f example.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --help apply --help=false -f example.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --help=false apply -f example.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help=false is outside the frozen parser contract)`,
			},
			{
				command: `kubectl -h=false apply -f example.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option -h=false is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --help apply --dry-run -f example.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --help apply -f`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --help --unknown get secret/api -o yaml`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --help --unknown describe`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --help -f prod.yaml diff`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --help=false describe deployment api`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help=false is outside the frozen parser contract)`,
			},
			{
				command: `kubectl -h=false describe deployment api`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option -h=false is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --help set --unknown resources deployment/api`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --help rollout --unknown status deployment/api`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --help set $SUB deployment/api`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --help rollout $SUB deployment/api`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --help set env deployment/api --unknown`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --help rollout undo deployment/api --unknown`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `kubectl set --help env deployment/api --unknown`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `kubectl set --help env deployment/api --help=false`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `kubectl --help $VERB -f prod.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `helm --help --unknown list`,
				want:    `release-guardian could not inspect a recognized execution path (helm option --help is outside the frozen parser contract)`,
			},
			{
				command: `helm --help --unknown template app ./chart --values values.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (helm option --help is outside the frozen parser contract)`,
			},
			{
				command: `helm --help --values values.yaml template app ./chart`,
				want:    `release-guardian could not inspect a recognized execution path (helm option --help is outside the frozen parser contract)`,
			},
			{
				command: `helm --help=false template app ./chart --values values.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (helm option --help=false is outside the frozen parser contract)`,
			},
			{
				command: `helm -h=false template app ./chart --values values.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (helm option -h=false is outside the frozen parser contract)`,
			},
			{
				command: `helm --help $VERB app ./chart --values values.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (helm option --help is outside the frozen parser contract)`,
			},
			{
				command: `helm --namespace $NS --help template app ./chart --values values.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (helm --namespace is missing its literal value)`,
			},
			{
				command: `helm --help upgrade app ./chart --unknown`,
				want:    `release-guardian could not inspect a recognized execution path (helm option --help is outside the frozen parser contract)`,
			},
			{
				command: `helm --help upgrade app ./chart --help=false`,
				want:    `release-guardian could not inspect a recognized execution path (helm option --help is outside the frozen parser contract)`,
			},
			{
				command: `helm --help=false upgrade app ./chart --values example.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (helm option --help=false is outside the frozen parser contract)`,
			},
			{
				command: `helm -h=false upgrade app ./chart --values example.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (helm option -h=false is outside the frozen parser contract)`,
			},
			{
				command: `xargs kubectl --help apply -f example.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `xargs kubectl --help describe deployment api -l app=web`,
				want:    `release-guardian could not inspect a recognized execution path (kubectl option --help is outside the frozen parser contract)`,
			},
			{
				command: `xargs helm --help template app ./chart --values values.yaml`,
				want:    `release-guardian could not inspect a recognized execution path (helm option --help is outside the frozen parser contract)`,
			},
		} {
			t.Run(tc.command, func(t *testing.T) {
				kind, message := run(t, buildEvent(t, "Bash", map[string]any{"command": tc.command}))
				if kind != "deny" {
					t.Fatalf("kind = %q, want deny (%q)", kind, message)
				}
				if !strings.Contains(message, tc.want) {
					t.Fatalf("message = %q, want substring %q", message, tc.want)
				}
				if strings.Contains(message, "production-shaped deploy command") {
					t.Fatalf("message = %q, expected pre-verb parse-limit denial rather than deploy denial", message)
				}
			})
		}
	})

	t.Run("post-verb deploy denials", func(t *testing.T) {
		for _, tc := range []struct {
			command string
			want    string
		}{
			// kubectl apply preview, help, unknown-flag, and missing-value denials.
			{`kubectl apply --dry-run -f --help`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply --dry-run --help`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply --dry-run client -f app.yaml`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply --dry-run=CLIENT -f app.yaml`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply --dry-run=server -f app.yaml`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply --dry-run=none -f app.yaml`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply --dry-run=true -f app.yaml`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply --dry-run=false -f app.yaml`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply --dry-run=client --dry-run=server -f app.yaml`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply --dry-run=client --dry-run -f app.yaml`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply -f app.yaml --dry-run=client --cascade --dry-run=none`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply -f app.yaml --dry-run=client --cascade --dry-run`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply -f app.yaml --dry-run=client --cascade --help --help=false`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply -f app.yaml -- --dry-run=client`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply -dry-run -f app.yaml`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply --server-dry-run -f app.yaml`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply --client -f app.yaml`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply --mystery --dry-run=client -f app.yaml`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply --server-side --dry-run=client -f prod.yaml --help --help=false`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply $VAR --dry-run=client -f`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			// Non-exempt kubectl mutation verbs.
			{`kubectl create --dry-run=client -f app.yaml`, `kubectl create is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl delete --dry-run=client -f app.yaml`, `kubectl delete is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl patch deployment api -p '{}' --dry-run=client`, `kubectl patch is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl replace --dry-run=client -f app.yaml`, `kubectl replace is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl scale deployment api --replicas=3 --dry-run=client`, `kubectl scale is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl set image deployment/api api=img:v2 --dry-run=client`, `kubectl set image is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl set env deployment/api K=V --dry-run=client`, `kubectl set env is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl rollout restart deployment/api --dry-run=client`, `kubectl rollout restart is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl rollout undo deployment/api --dry-run=client`, `kubectl rollout undo is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl create deployment review-probe -r --help`, `kubectl create is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl create deployment review-probe -r--help`, `kubectl create is a production-shaped deploy command (kubernetes_deploy)`},
			// Attached short option negative boundaries: wrong case, boolean short with attached text, subcommand mismatch, and help/dry-run values inside attached shorts.
			{`kubectl apply -Fapp.yaml --dry-run=client`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply -Rdir --dry-run=client -f app.yaml`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl create -Rdir --help`, `kubectl create is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply -r3 --dry-run=client -f app.yaml`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply -f--dry-run=client`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply -f--help`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl apply -h=false --dry-run=client -f app.yaml`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			// Help-shaped option values before a subcommand must not trigger leading help exemptions.
			{`kubectl --context --help apply -f example.yaml`, `kubectl apply is a production-shaped deploy command (kubernetes_deploy)`},
			{`kubectl set --context --help env deployment/api --containers=app`, `kubectl set env is a production-shaped deploy command (kubernetes_deploy)`},
			{`helm --namespace --help upgrade app ./chart --values example.yaml`, `helm upgrade is a production-shaped deploy command (helm_deploy)`},
			// Post-verb helm preview, secret-hiding, help, unknown-flag, and missing-value denials.
			{`helm upgrade app ./chart --dry-run=CLIENT --hide-secret`, `helm upgrade is a production-shaped deploy command (helm_deploy)`},
			{`helm install app ./chart --dry-run=CLIENT --hide-secret`, `helm install is a production-shaped deploy command (helm_deploy)`},
			{`helm upgrade app ./chart --dry-run=client --hide-secret=invalid`, `helm upgrade is a production-shaped deploy command (helm_deploy)`},
			{`helm install app ./chart --dry-run=client --hide-secret=invalid`, `helm install is a production-shaped deploy command (helm_deploy)`},
			{`helm upgrade app ./chart --dry-run=client --hide-secret=false`, `helm upgrade is a production-shaped deploy command (helm_deploy)`},
			{`helm upgrade app ./chart --dry-run=client --no-hide-secret`, `helm upgrade is a production-shaped deploy command (helm_deploy)`},
			{`helm install app ./chart --dry-run client --hide-secret`, `helm install is a production-shaped deploy command (helm_deploy)`},
			{`helm upgrade app ./chart --dry-run --set --help`, `helm upgrade is a production-shaped deploy command (helm_deploy)`},
			{`helm upgrade app ./chart --dry-run --help`, `helm upgrade is a production-shaped deploy command (helm_deploy)`},
			{`helm upgrade --mystery --dry-run=client --hide-secret app ./chart`, `helm upgrade is a production-shaped deploy command (helm_deploy)`},
			{`helm upgrade app ./chart --dry-run=client --hide-secret --values`, `helm upgrade is a production-shaped deploy command (helm_deploy)`},
			{`helm upgrade app ./chart -Fvalues.yaml --dry-run=client --hide-secret`, `helm upgrade is a production-shaped deploy command (helm_deploy)`},
			{`helm upgrade -iextra app ./chart --dry-run=client --hide-secret`, `helm upgrade is a production-shaped deploy command (helm_deploy)`},
			{`helm upgrade app ./chart -f--dry-run=client --hide-secret`, `helm upgrade is a production-shaped deploy command (helm_deploy)`},
			{`helm rollback app 1 --dry-run=client --hide-secret`, `helm rollback is a production-shaped deploy command (helm_deploy)`},
			{`helm uninstall app --dry-run=client --hide-secret`, `helm uninstall is a production-shaped deploy command (helm_deploy)`},
		} {
			t.Run(tc.command, func(t *testing.T) {
				kind, message := run(t, buildEvent(t, "Bash", map[string]any{"command": tc.command}))
				if kind != "deny" {
					t.Fatalf("kind = %q, want deny (%q)", kind, message)
				}
				if !strings.Contains(message, tc.want) {
					t.Fatalf("message = %q, want substring %q", message, tc.want)
				}
				if strings.Contains(message, "could not inspect") {
					t.Fatalf("message = %q, expected post-verb deploy denial rather than parse-limit denial", message)
				}
			})
		}
	})

	t.Run("passing controls", func(t *testing.T) {
		for _, command := range []string{
			`kubectl -v 2 apply --dry-run=client -f app.yaml`,
			`kubectl apply --server-side -R --dry-run=client -f app.yaml`,
			`kubectl rollout undo deployment/api --to-revision=2 --help`,
			`kubectl set env deployment/api --containers=app --help`,
			`kubectl apply --dry-run=client --help`,
			`kubectl apply -f app.yaml --dry-run=client --cascade`,
			`kubectl apply -f app.yaml --dry-run=client --cascade=orphan`,
			`kubectl apply --cascade --help`,
			`kubectl delete --cascade --help`,
			`kubectl replace --cascade --help`,
			`kubectl apply --dry-run=client -f $VAR`,
			`kubectl apply -fapp.yaml --dry-run=client`,
			`kubectl -nprod apply -fapp.yaml --dry-run=client`,
			`kubectl -v2 apply -fapp.yaml -ojson --dry-run=client`,
			`kubectl -nprod get pods`,
			`kubectl apply -fapp.yaml --help`,
			`kubectl --help -nprod apply -fapp.yaml`,
			`kubectl --help get -oyaml secret/api`,
			`helm --burst-limit 50 upgrade --install --wait --atomic --dry-run=client --hide-secret app ./chart`,
			`helm upgrade app ./chart -fvalues.yaml --dry-run=client --hide-secret`,
			`helm -nprod upgrade app ./chart -fvalues.yaml --dry-run=client --hide-secret`,
			`helm install app ./chart -fvalues.yaml -lapp=web --dry-run=client --hide-secret`,
			`helm --help -nprod upgrade app ./chart -fvalues.yaml`,
			`helm upgrade app ./chart --dry-run=client --hide-secret=TRUE`,
			`helm install app ./chart --dry-run=client --hide-secret --skip-schema-validation`,
			`helm install app ./chart --dry-run=client --hide-secret --hide-notes`,
			`helm upgrade app ./chart --dry-run=client --hide-secret --hide-notes --skip-schema-validation`,
			// Leading standalone help flags before subcommands validate against the subcommand grammar.
			`kubectl --help`,
			`kubectl --help -- apply -f example.yaml`,
			`kubectl --help apply -f example.yaml`,
			`kubectl -h apply -f example.yaml`,
			`kubectl --help=true apply -f example.yaml`,
			`kubectl --help set env deployment/api --containers=app`,
			`kubectl set --help env deployment/api --containers=app`,
			`kubectl --help rollout undo deployment/api --to-revision=2`,
			`kubectl rollout --help undo deployment/api --to-revision=2`,
			`kubectl --help get secret/api -o yaml`,
			`kubectl --help config view --raw`,
			`kubectl config --help view --raw`,
			`kubectl --help config get-contexts --no-headers`,
			`kubectl --help describe deployment api -l app=web`,
			`kubectl --help -nprod describe deployment api -lapp=web`,
			`kubectl -h diff -f prod.yaml`,
			`kubectl --help rollout status deployment/api --timeout 30s`,
			`kubectl rollout --help status deployment/api --timeout 30s`,
			`kubectl --help set resources deployment/api --limits=cpu=200m`,
			`helm --help`,
			`helm --help upgrade app ./chart --values example.yaml`,
			`helm -h upgrade app ./chart --values example.yaml`,
			`helm --help install app ./chart --set foo=bar`,
			`helm --help template app ./chart --values values.yaml`,
			`helm -h template app ./chart -fvalues.yaml --show-only templates/deploy.yaml`,
			`helm --help=true status app -o json`,
			`helm --help list -A`,
			`helm -nprod --help lint ./chart -f values.yaml`,
		} {
			t.Run(command, func(t *testing.T) {
				kind, message := run(t, buildEvent(t, "Bash", map[string]any{"command": command}))
				if kind != "pass" || message != "" {
					t.Fatalf("got (%q, %q), want (\"pass\", \"\")", kind, message)
				}
			})
		}
	})
}

func BenchmarkMatchKubectlApplyDryRun(b *testing.B) {
	inv := shellwords.Parse(`kubectl --context prod -n web apply --server-side --wait -f app.yaml --dry-run=client`, shellwords.POSIX).Invocations[0]
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		_, matched, err := matchKubectl(inv)
		if matched || err != nil {
			b.Fatalf("matched=%v err=%v", matched, err)
		}
	}
}

func BenchmarkMatchHelmUpgradeDryRun(b *testing.B) {
	inv := shellwords.Parse(`helm --kube-context prod -n web upgrade app ./chart -f values.yaml --wait --dry-run=client --hide-secret=true`, shellwords.POSIX).Invocations[0]
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		_, matched, err := matchHelm(inv)
		if matched || err != nil {
			b.Fatalf("matched=%v err=%v", matched, err)
		}
	}
}
