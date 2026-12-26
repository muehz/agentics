package argv

import "strings"

// OptionArity resolves name under s's case rule and returns its declared Arity.
// It returns (0, false) when name does not match a row.
func (s Spec) OptionArity(name string) (Arity, bool) {
	option, _, ok := s.lookup(name)
	if !ok {
		return 0, false
	}
	return option.Arity, true
}

// Options returns a copy of s's declared option rows in declaration order.
func (s Spec) Options() []Option {
	if len(s.options) == 0 {
		return nil
	}
	out := make([]Option, len(s.options))
	for i, opt := range s.options {
		if len(opt.Spellings) > 0 {
			opt.Spellings = append([]string(nil), opt.Spellings...)
		} else {
			opt.Spellings = nil
		}
		out[i] = opt
	}
	return out
}

// MissingValue reports whether arg is a value-taking option whose value is
// missing. Unlike Scan.Problem, which records only the first unreadable word,
// MissingValue still reports a trailing value option when an earlier
// NotLiteral or UnknownOption already occupied Scan.Problem.
func (s Scan) MissingValue(arg Arg) bool {
	if arg.Role != RoleOption || arg.HasValue || arg.Joined {
		return false
	}
	arity, ok := s.spec.OptionArity(arg.Name)
	return ok && arity == ArityValue
}

func valueOptions(names ...string) []Option {
	rows := make([]Option, len(names))
	for i, name := range names {
		rows[i] = Option{Name: name, Arity: ArityValue}
	}
	return rows
}

func flagOptions(names ...string) []Option {
	rows := make([]Option, len(names))
	for i, name := range names {
		rows[i] = Option{Name: name, Arity: ArityFlag}
	}
	return rows
}

func combineOptions(groups ...[]Option) []Option {
	total := 0
	for _, group := range groups {
		total += len(group)
	}
	rows := make([]Option, 0, total)
	for _, group := range groups {
		rows = append(rows, group...)
	}
	return rows
}

// kubectlDryRunOption models --dry-run on kubectl mutation verbs with empty
// Spellings so a bare --dry-run never swallows a following flag (such as -f or
// --help). Because Spellings is empty, Scan.Flag("--dry-run", "") yields
// FlagUnknown for --dry-run=client; consumers that detect client dry-runs
// inspect arg.Joined && arg.Value.Literal && arg.Value.Text == "client" directly.
var kubectlDryRunOption = []Option{
	{Name: "--dry-run", Arity: ArityOptional},
}

// kubectlCascadeOption models --cascade on kubectl apply, delete, and replace
// with empty Spellings. Kubectl v1.32 sets spf13/pflag NoOptDefVal="background"
// on --cascade, so a bare --cascade uses its default without consuming a
// following flag (such as --dry-run=none or --help).
var kubectlCascadeOption = []Option{
	{Name: "--cascade", Arity: ArityOptional},
}

// kubectlGlobalRows holds kubectl v1.32 persistent global options, omitting
// --help and -h so unconsumed help flags arrive as RoleUnknown for guard help
// scanners while consumed values (such as -f --help or --raw --help) arrive as
// RoleValue. Retained compatibility flags:
//   - --kuberc: Kubernetes v1.33 alpha configuration file flag.
//   - -v: retained short verbosity alias alongside --v.
var kubectlGlobalRows = combineOptions(
	valueOptions(
		"--as",
		"--as-group",
		"--as-uid",
		"--as-user-extra",
		"--cache-dir",
		"--certificate-authority",
		"--client-certificate",
		"--client-key",
		"--cluster",
		"--context",
		"--kubeconfig",
		"--kuberc",
		"--namespace",
		"-n",
		"--password",
		"--profile",
		"--profile-output",
		"--proxy-url",
		"--request-timeout",
		"--server",
		"-s",
		"--tls-server-name",
		"--token",
		"--user",
		"--username",
		"--v",
		"-v",
	),
	flagOptions(
		"--disable-compression",
		"--insecure-skip-tls-verify",
		"--match-server-version",
		"--warnings-as-errors",
	),
)

func buildKubectlSpec(groups ...[]Option) Spec {
	all := make([][]Option, 0, len(groups)+1)
	all = append(all, kubectlGlobalRows)
	all = append(all, groups...)
	return NewSpec(combineOptions(all...)...)
}

// Prebuilt exact-case kubectl v1.32 specs avoid per-lookup allocations on guard
// hot paths. Base specs carry no traits; callers add traits via Spec.With.
var (
	kubectlGlobalSpec = NewSpec(kubectlGlobalRows...)

	kubectlSubcommandSpecs = map[string]Spec{
		// apply omits --field-selector for strict kubectl v1.32 apply parity and
		// retains --prune-whitelist as a deprecated v1.32 alias of --prune-allowlist.
		"apply": buildKubectlSpec(
			valueOptions(
				"-f", "--filename",
				"-k", "--kustomize",
				"-o", "--output",
				"-l", "--selector",
				"--template",
				"--timeout",
				"--field-manager",
				"--subresource",
				"--validate",
				"--grace-period",
				"--prune-allowlist",
				"--prune-whitelist",
			),
			kubectlDryRunOption,
			kubectlCascadeOption,
			flagOptions(
				"--all",
				"--allow-missing-template-keys",
				"--force",
				"--force-conflicts",
				"--openapi-patch",
				"--overwrite",
				"--prune",
				"--record",
				"-R", "--recursive",
				"--server-side",
				"--show-managed-fields",
				"--wait",
			),
		),

		// create is the union of kubectl create and its sub-subcommands
		// (deployment, job, configmap, secret generic/tls/docker-registry).
		// It retains --raw, --validate, and -r/--replicas; because -r is
		// ArityValue and -R is ArityFlag, adding FoldNames panics.
		"create": buildKubectlSpec(
			valueOptions(
				"-f", "--filename",
				"-k", "--kustomize",
				"-o", "--output",
				"-l", "--selector",
				"--template",
				"--timeout",
				"--field-manager",
				"--raw",
				"--validate",
				"-r", "--replicas",
				"--image",
				"--port",
				"--from",
				"--from-env-file",
				"--from-file",
				"--from-literal",
				"--type",
				"--cert",
				"--key",
				"--docker-email",
				"--docker-password",
				"--docker-server",
				"--docker-username",
			),
			kubectlDryRunOption,
			flagOptions(
				"--allow-missing-template-keys",
				"--append-hash",
				"--edit",
				"-R", "--recursive",
				"--save-config",
				"--show-managed-fields",
				"--windows-line-endings",
			),
		),

		"delete": buildKubectlSpec(
			valueOptions(
				"-f", "--filename",
				"-k", "--kustomize",
				"-o", "--output",
				"-l", "--selector",
				"--field-selector",
				"--grace-period",
				"--timeout",
				"--raw",
			),
			kubectlDryRunOption,
			kubectlCascadeOption,
			flagOptions(
				"--all",
				"-A", "--all-namespaces",
				"--force",
				"--ignore-not-found",
				"-i", "--interactive",
				"--now",
				"-R", "--recursive",
				"--wait",
			),
		),

		"patch": buildKubectlSpec(
			valueOptions(
				"-p", "--patch",
				"--patch-file",
				"--type",
				"-f", "--filename",
				"-k", "--kustomize",
				"-o", "--output",
				"--template",
				"--field-manager",
				"--subresource",
			),
			kubectlDryRunOption,
			flagOptions(
				"--allow-missing-template-keys",
				"--local",
				"--show-managed-fields",
			),
		),

		"replace": buildKubectlSpec(
			valueOptions(
				"-f", "--filename",
				"-k", "--kustomize",
				"-o", "--output",
				"--template",
				"--grace-period",
				"--timeout",
				"--field-manager",
				"--subresource",
				"--validate",
				"--raw",
			),
			kubectlDryRunOption,
			kubectlCascadeOption,
			flagOptions(
				"--allow-missing-template-keys",
				"--force",
				"-R", "--recursive",
				"--save-config",
				"--show-managed-fields",
				"--wait",
			),
		),

		"scale": buildKubectlSpec(
			valueOptions(
				"--replicas",
				"--current-replicas",
				"--resource-version",
				"--timeout",
				"-f", "--filename",
				"-k", "--kustomize",
				"-l", "--selector",
				"-o", "--output",
				"--template",
			),
			kubectlDryRunOption,
			flagOptions(
				"--all",
				"--allow-missing-template-keys",
				"-R", "--recursive",
				"--record",
				"--show-managed-fields",
			),
		),

		"set image": buildKubectlSpec(
			valueOptions(
				"-f", "--filename",
				"-k", "--kustomize",
				"-l", "--selector",
				"-o", "--output",
				"--template",
				"--field-manager",
			),
			kubectlDryRunOption,
			flagOptions(
				"--all",
				"--allow-missing-template-keys",
				"--local",
				"--record",
				"-R", "--recursive",
				"--show-managed-fields",
			),
		),

		"set env": buildKubectlSpec(
			valueOptions(
				"-c", "--containers",
				"-e", "--env",
				"--from",
				"--keys",
				"--prefix",
				"-f", "--filename",
				"-k", "--kustomize",
				"-l", "--selector",
				"-o", "--output",
				"--template",
				"--field-manager",
			),
			kubectlDryRunOption,
			flagOptions(
				"--all",
				"--allow-missing-template-keys",
				"--list",
				"--local",
				"--overwrite",
				"-R", "--recursive",
				"--resolve",
				"--show-managed-fields",
			),
		),

		"rollout restart": buildKubectlSpec(
			valueOptions(
				"-f", "--filename",
				"-k", "--kustomize",
				"-l", "--selector",
				"-o", "--output",
				"--template",
				"--field-manager",
			),
			kubectlDryRunOption,
			flagOptions(
				"--allow-missing-template-keys",
				"-R", "--recursive",
				"--show-managed-fields",
			),
		),

		// rollout undo retains --revision alongside --to-revision for
		// compatibility with legacy revision flag usage.
		"rollout undo": buildKubectlSpec(
			valueOptions(
				"--to-revision",
				"--revision",
				"-f", "--filename",
				"-k", "--kustomize",
				"-l", "--selector",
				"-o", "--output",
				"--template",
			),
			kubectlDryRunOption,
			flagOptions(
				"--allow-missing-template-keys",
				"-R", "--recursive",
				"--show-managed-fields",
			),
		),

		"get": buildKubectlSpec(
			valueOptions(
				"--raw",
				"-o", "--output",
				"-l", "--selector",
				"-L", "--label-columns",
				"--field-selector",
				"--chunk-size",
				"-f", "--filename",
				"-k", "--kustomize",
				"--sort-by",
				"--subresource",
				"--template",
			),
			flagOptions(
				"-A", "--all-namespaces",
				"-R", "--recursive",
				"--show-labels",
				"--show-kind",
				"--show-managed-fields",
				"--no-headers",
				"-w", "--watch",
				"--watch-only",
				"--output-watch-events",
				"--ignore-not-found",
				"--allow-missing-template-keys",
				"--server-print",
			),
		),

		// config view models --raw as ArityFlag (unlike get/create/delete/replace,
		// where --raw takes an API path as ArityValue).
		"config view": buildKubectlSpec(
			valueOptions(
				"-o", "--output",
				"--template",
			),
			flagOptions(
				"--raw",
				"--minify",
				"--flatten",
				"--merge",
				"--allow-missing-template-keys",
				"--show-managed-fields",
			),
		),
	}
)

// KubectlGlobalSpec returns the exact-case kubectl v1.32 persistent global
// grammar with no traits set. Callers add traits via Spec.With.
func KubectlGlobalSpec() Spec {
	return kubectlGlobalSpec
}

// KubectlSubcommandSpec returns the exact-case kubectl v1.32 grammar composed
// of all persistent global rows plus the subcommand's rows, with no traits set.
// operation is normalized with strings.ToLower. It returns (Spec{}, false) for
// unsupported operations.
func KubectlSubcommandSpec(operation string) (Spec, bool) {
	spec, ok := kubectlSubcommandSpecs[strings.ToLower(operation)]
	return spec, ok
}
