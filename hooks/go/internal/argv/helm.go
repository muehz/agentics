package argv

import "strings"

// helmDryRunOption models --dry-run on helm subcommands with empty Spellings.
// Helm v3.17 uses spf13/pflag with NoOptDefVal, so --dry-run accepts values
// only in attached --dry-run=<mode> form and never consumes a space-separated
// word (such as false, client, --set, --wait, or --help).
var helmDryRunOption = []Option{
	{Name: "--dry-run", Arity: ArityOptional},
}

// helmGlobalRows holds helm v3.17 persistent global options, omitting --help
// and -h so unconsumed help flags arrive as RoleUnknown for guard help
// scanners while consumed option values arrive as RoleValue. Retained
// compatibility flags:
//   - --content-cache: Helm v4 content cache directory flag.
var helmGlobalRows = combineOptions(
	valueOptions(
		"--burst-limit",
		"--content-cache",
		"--kube-apiserver",
		"--kube-as-group",
		"--kube-as-user",
		"--kube-ca-file",
		"--kube-context",
		"--kube-tls-server-name",
		"--kube-token",
		"--kubeconfig",
		"--namespace",
		"-n",
		"--qps",
		"--registry-config",
		"--repository-cache",
		"--repository-config",
	),
	flagOptions(
		"--debug",
		"--kube-insecure-skip-tls-verify",
	),
)

// helmInstallValueRows holds the value-taking options shared by helm install
// and helm upgrade. Retained compatibility flags:
//   - --repository: legacy alias for --repo.
//   - --release-name: retained as ArityValue for compatibility with release
//     command scanning.
var helmInstallValueRows = valueOptions(
	"-f", "--values",
	"--set",
	"--set-file",
	"--set-json",
	"--set-literal",
	"--set-string",
	"-l", "--labels",
	"--repo",
	"--repository",
	"--version",
	"--post-renderer",
	"--post-renderer-args",
	"--timeout",
	"--username",
	"--password",
	"--ca-file",
	"--cert-file",
	"--key-file",
	"--keyring",
	"--description",
	"--name-template",
	"--output-dir",
	"-o", "--output",
	"--release-name",
)

func buildHelmSpec(groups ...[]Option) Spec {
	all := make([][]Option, 0, len(groups)+1)
	all = append(all, helmGlobalRows)
	all = append(all, groups...)
	return NewSpec(combineOptions(all...)...)
}

// Prebuilt exact-case helm v3.17 specs avoid per-lookup allocations on guard
// hot paths. Base specs carry no traits; callers add traits via Spec.With.
var (
	helmGlobalSpec = NewSpec(helmGlobalRows...)

	helmSubcommandSpecs = map[string]Spec{
		"install": buildHelmSpec(
			helmInstallValueRows,
			helmDryRunOption,
			flagOptions(
				"--hide-secret",
				"--hide-notes",
				"--skip-schema-validation",
				"--wait",
				"--wait-for-jobs",
				"--atomic",
				"--create-namespace",
				"--force",
				"--skip-crds",
				"--no-hooks",
				"--disable-openapi-validation",
				"--dependency-update",
				"--devel",
				"--verify",
				"--insecure-skip-tls-verify",
				"--plain-http",
				"--pass-credentials",
				"--take-ownership",
				"--enable-dns",
				"--render-subchart-notes",
				"--replace",
				"-g", "--generate-name",
			),
		),

		"upgrade": buildHelmSpec(
			helmInstallValueRows,
			valueOptions("--history-max"),
			helmDryRunOption,
			flagOptions(
				"--hide-secret",
				"--hide-notes",
				"--skip-schema-validation",
				"--wait",
				"--wait-for-jobs",
				"--atomic",
				"-i", "--install",
				"--create-namespace",
				"--force",
				"--cleanup-on-fail",
				"--reset-values",
				"--reuse-values",
				"--reset-then-reuse-values",
				"--skip-crds",
				"--no-hooks",
				"--disable-openapi-validation",
				"--dependency-update",
				"--devel",
				"--verify",
				"--insecure-skip-tls-verify",
				"--plain-http",
				"--pass-credentials",
				"--take-ownership",
				"--enable-dns",
				"--render-subchart-notes",
				"--recreate-pods",
			),
		),

		"rollback": buildHelmSpec(
			valueOptions(
				"--history-max",
				"--timeout",
			),
			helmDryRunOption,
			flagOptions(
				"--cleanup-on-fail",
				"--force",
				"--no-hooks",
				"--recreate-pods",
				"--wait",
				"--wait-for-jobs",
			),
		),

		"uninstall": buildHelmSpec(
			valueOptions(
				"--cascade",
				"--description",
				"--timeout",
			),
			helmDryRunOption,
			flagOptions(
				"--ignore-not-found",
				"--keep-history",
				"--no-hooks",
				"--wait",
			),
		),
	}
)

// HelmGlobalSpec returns the exact-case helm v3.17 persistent global grammar
// with no traits set. Callers add traits via Spec.With.
func HelmGlobalSpec() Spec {
	return helmGlobalSpec
}

// HelmSubcommandSpec returns the exact-case helm v3.17 grammar composed of all
// persistent global rows plus the verb's rows, with no traits set. verb is
// normalized with strings.ToLower. It returns (Spec{}, false) for unsupported
// verbs.
func HelmSubcommandSpec(verb string) (Spec, bool) {
	spec, ok := helmSubcommandSpecs[strings.ToLower(verb)]
	return spec, ok
}
