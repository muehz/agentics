package argv

import (
	"strings"
	"testing"
)

func TestKubectlSpecMembershipAndConstruction(t *testing.T) {
	globalValues := []string{
		"--as", "--as-group", "--as-uid", "--as-user-extra",
		"--cache-dir", "--certificate-authority", "--client-certificate", "--client-key",
		"--cluster", "--context", "--kubeconfig", "--kuberc",
		"--namespace", "-n", "--password", "--profile", "--profile-output",
		"--proxy-url", "--request-timeout", "--server", "-s",
		"--tls-server-name", "--token", "--user", "--username", "--v", "-v",
	}
	globalFlags := []string{
		"--disable-compression", "--insecure-skip-tls-verify",
		"--match-server-version", "--warnings-as-errors",
	}

	globalSpec := KubectlGlobalSpec()
	assertExactSpecRows(t, "kubectl global", globalSpec, globalValues, nil, globalFlags)
	assertNoBaseTraits(t, "kubectl global", globalSpec, "--CONTEXT", "-nprod")

	subcommands := []struct {
		name      string
		values    []string
		optionals []string
		flags     []string
	}{
		{
			name: "apply",
			values: []string{
				"-f", "--filename", "-k", "--kustomize", "-o", "--output",
				"-l", "--selector", "--template", "--timeout", "--field-manager",
				"--subresource", "--validate", "--grace-period",
				"--prune-allowlist", "--prune-whitelist",
			},
			optionals: []string{"--dry-run", "--cascade"},
			flags: []string{
				"--all", "--allow-missing-template-keys", "--force", "--force-conflicts",
				"--openapi-patch", "--overwrite", "--prune", "--record",
				"-R", "--recursive", "--server-side", "--show-managed-fields", "--wait",
			},
		},
		{
			name: "create",
			values: []string{
				"-f", "--filename", "-k", "--kustomize", "-o", "--output",
				"-l", "--selector", "--template", "--timeout", "--field-manager",
				"--raw", "--validate", "-r", "--replicas", "--image", "--port",
				"--from", "--from-env-file", "--from-file", "--from-literal",
				"--type", "--cert", "--key",
				"--docker-email", "--docker-password", "--docker-server", "--docker-username",
			},
			optionals: []string{"--dry-run"},
			flags: []string{
				"--allow-missing-template-keys", "--append-hash", "--edit",
				"-R", "--recursive", "--save-config", "--show-managed-fields",
				"--windows-line-endings",
			},
		},
		{
			name: "delete",
			values: []string{
				"-f", "--filename", "-k", "--kustomize", "-o", "--output",
				"-l", "--selector", "--field-selector",
				"--grace-period", "--timeout", "--raw",
			},
			optionals: []string{"--dry-run", "--cascade"},
			flags: []string{
				"--all", "-A", "--all-namespaces", "--force", "--ignore-not-found",
				"-i", "--interactive", "--now", "-R", "--recursive", "--wait",
			},
		},
		{
			name: "patch",
			values: []string{
				"-p", "--patch", "--patch-file", "--type",
				"-f", "--filename", "-k", "--kustomize", "-o", "--output",
				"--template", "--field-manager", "--subresource",
			},
			optionals: []string{"--dry-run"},
			flags:     []string{"--allow-missing-template-keys", "--local", "--show-managed-fields"},
		},
		{
			name: "replace",
			values: []string{
				"-f", "--filename", "-k", "--kustomize", "-o", "--output",
				"--template", "--grace-period", "--timeout",
				"--field-manager", "--subresource", "--validate", "--raw",
			},
			optionals: []string{"--dry-run", "--cascade"},
			flags: []string{
				"--allow-missing-template-keys", "--force", "-R", "--recursive",
				"--save-config", "--show-managed-fields", "--wait",
			},
		},
		{
			name: "scale",
			values: []string{
				"--replicas", "--current-replicas", "--resource-version", "--timeout",
				"-f", "--filename", "-k", "--kustomize", "-l", "--selector",
				"-o", "--output", "--template",
			},
			optionals: []string{"--dry-run"},
			flags: []string{
				"--all", "--allow-missing-template-keys", "-R", "--recursive",
				"--record", "--show-managed-fields",
			},
		},
		{
			name: "set image",
			values: []string{
				"-f", "--filename", "-k", "--kustomize", "-l", "--selector",
				"-o", "--output", "--template", "--field-manager",
			},
			optionals: []string{"--dry-run"},
			flags: []string{
				"--all", "--allow-missing-template-keys", "--local", "--record",
				"-R", "--recursive", "--show-managed-fields",
			},
		},
		{
			name: "set env",
			values: []string{
				"-c", "--containers", "-e", "--env", "--from", "--keys", "--prefix",
				"-f", "--filename", "-k", "--kustomize", "-l", "--selector",
				"-o", "--output", "--template", "--field-manager",
			},
			optionals: []string{"--dry-run"},
			flags: []string{
				"--all", "--allow-missing-template-keys", "--list", "--local",
				"--overwrite", "-R", "--recursive", "--resolve", "--show-managed-fields",
			},
		},
		{
			name: "rollout restart",
			values: []string{
				"-f", "--filename", "-k", "--kustomize", "-l", "--selector",
				"-o", "--output", "--template", "--field-manager",
			},
			optionals: []string{"--dry-run"},
			flags:     []string{"--allow-missing-template-keys", "-R", "--recursive", "--show-managed-fields"},
		},
		{
			name: "rollout undo",
			values: []string{
				"--to-revision", "--revision",
				"-f", "--filename", "-k", "--kustomize", "-l", "--selector",
				"-o", "--output", "--template",
			},
			optionals: []string{"--dry-run"},
			flags:     []string{"--allow-missing-template-keys", "-R", "--recursive", "--show-managed-fields"},
		},
		{
			name: "get",
			values: []string{
				"--raw", "-o", "--output", "-l", "--selector", "-L", "--label-columns",
				"--field-selector", "--chunk-size", "-f", "--filename",
				"-k", "--kustomize", "--sort-by", "--subresource", "--template",
			},
			flags: []string{
				"-A", "--all-namespaces", "-R", "--recursive",
				"--show-labels", "--show-kind", "--show-managed-fields",
				"--no-headers", "-w", "--watch", "--watch-only",
				"--output-watch-events", "--ignore-not-found",
				"--allow-missing-template-keys", "--server-print",
			},
		},
		{
			name:   "config view",
			values: []string{"-o", "--output", "--template"},
			flags: []string{
				"--raw", "--minify", "--flatten", "--merge",
				"--allow-missing-template-keys", "--show-managed-fields",
			},
		},
	}

	for _, tc := range subcommands {
		t.Run(tc.name, func(t *testing.T) {
			spec, ok := KubectlSubcommandSpec(tc.name)
			if !ok {
				t.Fatalf("KubectlSubcommandSpec(%q) returned false", tc.name)
			}
			allValues := append(append([]string(nil), globalValues...), tc.values...)
			allFlags := append(append([]string(nil), globalFlags...), tc.flags...)
			assertExactSpecRows(t, "kubectl "+tc.name, spec, allValues, tc.optionals, allFlags)
			assertNoBaseTraits(t, "kubectl "+tc.name, spec, "--CONTEXT", "-nprod")

			upperSpec, upperOK := KubectlSubcommandSpec(strings.ToUpper(tc.name))
			if !upperOK {
				t.Fatalf("KubectlSubcommandSpec(%q) returned false", strings.ToUpper(tc.name))
			}
			if len(upperSpec.options) != len(spec.options) {
				t.Fatalf("normalized lookup row count = %d, want %d", len(upperSpec.options), len(spec.options))
			}
		})
	}

	applySpec, ok := KubectlSubcommandSpec("apply")
	if !ok {
		t.Fatal("KubectlSubcommandSpec(apply) returned false")
	}
	if _, hasFieldSelector := applySpec.OptionArity("--field-selector"); hasFieldSelector {
		t.Error("kubectl apply unexpectedly declares --field-selector")
	}

	t.Run("create With(FoldNames) panics on -r vs -R", func(t *testing.T) {
		createSpec, ok := KubectlSubcommandSpec("create")
		if !ok {
			t.Fatal("KubectlSubcommandSpec(create) returned false")
		}
		defer func() {
			if r := recover(); r == nil {
				t.Fatal("KubectlSubcommandSpec(create).With(FoldNames) did not panic")
			}
		}()
		_ = createSpec.With(FoldNames)
	})

	t.Run("unknown operations", func(t *testing.T) {
		for _, unknown := range []string{"", "exec", "set", "rollout", "config", "apply ", " get", "describe"} {
			if _, ok := KubectlSubcommandSpec(unknown); ok {
				t.Errorf("KubectlSubcommandSpec(%q) returned true, want false", unknown)
			}
		}
	})
}

func TestHelmSpecMembershipAndConstruction(t *testing.T) {
	globalValues := []string{
		"--burst-limit", "--content-cache", "--kube-apiserver", "--kube-as-group",
		"--kube-as-user", "--kube-ca-file", "--kube-context", "--kube-tls-server-name",
		"--kube-token", "--kubeconfig", "--namespace", "-n", "--qps",
		"--registry-config", "--repository-cache", "--repository-config",
	}
	globalFlags := []string{"--debug", "--kube-insecure-skip-tls-verify"}

	globalSpec := HelmGlobalSpec()
	assertExactSpecRows(t, "helm global", globalSpec, globalValues, nil, globalFlags)
	assertNoBaseTraits(t, "helm global", globalSpec, "--NAMESPACE", "-nprod")

	installValues := []string{
		"-f", "--values", "--set", "--set-file", "--set-json", "--set-literal", "--set-string",
		"-l", "--labels", "--repo", "--repository", "--version",
		"--post-renderer", "--post-renderer-args", "--timeout",
		"--username", "--password", "--ca-file", "--cert-file", "--key-file", "--keyring",
		"--description", "--name-template", "--output-dir", "-o", "--output", "--release-name",
	}
	upgradeValues := append(append([]string(nil), installValues...), "--history-max")

	subcommands := []struct {
		name      string
		values    []string
		optionals []string
		flags     []string
	}{
		{
			name:      "install",
			values:    installValues,
			optionals: []string{"--dry-run"},
			flags: []string{
				"--hide-secret", "--hide-notes", "--skip-schema-validation",
				"--wait", "--wait-for-jobs", "--atomic",
				"--create-namespace", "--force", "--skip-crds", "--no-hooks",
				"--disable-openapi-validation", "--dependency-update", "--devel", "--verify",
				"--insecure-skip-tls-verify", "--plain-http", "--pass-credentials",
				"--take-ownership", "--enable-dns", "--render-subchart-notes",
				"--replace", "-g", "--generate-name",
			},
		},
		{
			name:      "upgrade",
			values:    upgradeValues,
			optionals: []string{"--dry-run"},
			flags: []string{
				"--hide-secret", "--hide-notes", "--skip-schema-validation",
				"--wait", "--wait-for-jobs", "--atomic",
				"-i", "--install", "--create-namespace", "--force",
				"--cleanup-on-fail", "--reset-values", "--reuse-values",
				"--reset-then-reuse-values", "--skip-crds", "--no-hooks",
				"--disable-openapi-validation", "--dependency-update", "--devel", "--verify",
				"--insecure-skip-tls-verify", "--plain-http", "--pass-credentials",
				"--take-ownership", "--enable-dns", "--render-subchart-notes", "--recreate-pods",
			},
		},
		{
			name:      "rollback",
			values:    []string{"--history-max", "--timeout"},
			optionals: []string{"--dry-run"},
			flags: []string{
				"--cleanup-on-fail", "--force", "--no-hooks",
				"--recreate-pods", "--wait", "--wait-for-jobs",
			},
		},
		{
			name:      "uninstall",
			values:    []string{"--cascade", "--description", "--timeout"},
			optionals: []string{"--dry-run"},
			flags:     []string{"--ignore-not-found", "--keep-history", "--no-hooks", "--wait"},
		},
	}

	for _, tc := range subcommands {
		t.Run(tc.name, func(t *testing.T) {
			spec, ok := HelmSubcommandSpec(tc.name)
			if !ok {
				t.Fatalf("HelmSubcommandSpec(%q) returned false", tc.name)
			}
			allValues := append(append([]string(nil), globalValues...), tc.values...)
			allFlags := append(append([]string(nil), globalFlags...), tc.flags...)
			assertExactSpecRows(t, "helm "+tc.name, spec, allValues, tc.optionals, allFlags)
			assertNoBaseTraits(t, "helm "+tc.name, spec, "--NAMESPACE", "-nprod")

			upperSpec, upperOK := HelmSubcommandSpec(strings.ToUpper(tc.name))
			if !upperOK {
				t.Fatalf("HelmSubcommandSpec(%q) returned false", strings.ToUpper(tc.name))
			}
			if len(upperSpec.options) != len(spec.options) {
				t.Fatalf("normalized lookup row count = %d, want %d", len(upperSpec.options), len(spec.options))
			}
		})
	}

	t.Run("unknown verbs", func(t *testing.T) {
		for _, unknown := range []string{"", "template", "status", "list", "install ", " upgrade", "delete"} {
			if _, ok := HelmSubcommandSpec(unknown); ok {
				t.Errorf("HelmSubcommandSpec(%q) returned true, want false", unknown)
			}
		}
	})
}

func TestSecretsTraitsConstructWithoutCollision(t *testing.T) {
	specs := []struct {
		name string
		spec Spec
	}{
		{"kubectl global", KubectlGlobalSpec()},
		{"kubectl get", mustKubectlSpec(t, "get")},
		{"kubectl config view", mustKubectlSpec(t, "config view")},
		{"helm global", HelmGlobalSpec()},
		{"helm install", mustHelmSpec(t, "install")},
		{"helm upgrade", mustHelmSpec(t, "upgrade")},
		{"helm rollback", mustHelmSpec(t, "rollback")},
		{"helm uninstall", mustHelmSpec(t, "uninstall")},
	}

	for _, tc := range specs {
		t.Run(tc.name, func(t *testing.T) {
			folded := tc.spec.With(FoldNames, ReadNonLiteral, AttachedShort)
			if !folded.has(FoldNames) || !folded.has(ReadNonLiteral) || !folded.has(AttachedShort) {
				t.Fatalf("%s missing expected traits", tc.name)
			}
		})
	}
}

func TestPrebuiltSpecsZeroAlloc(t *testing.T) {
	tests := []struct {
		name string
		fn   func()
	}{
		{"KubectlGlobalSpec", func() { _ = KubectlGlobalSpec() }},
		{"KubectlSubcommandSpec", func() { _, _ = KubectlSubcommandSpec("apply") }},
		{"HelmGlobalSpec", func() { _ = HelmGlobalSpec() }},
		{"HelmSubcommandSpec", func() { _, _ = HelmSubcommandSpec("upgrade") }},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			allocs := testing.AllocsPerRun(100, tc.fn)
			if allocs != 0 {
				t.Fatalf("%s allocated %.1f times per call, want 0", tc.name, allocs)
			}
		})
	}
}

func TestKubectlGlobalFlagsBeforeAndAfterSubcommands(t *testing.T) {
	t.Run("before subcommand", func(t *testing.T) {
		line := words(
			"--warnings-as-errors",
			"--as-uid", "uid-1",
			"--as-user-extra", "k=v",
			"--kuberc", "/tmp/kuberc",
			"--proxy-url", "https://proxy.example",
			"-v", "4",
			"apply",
			"-f", "deploy.yaml",
		)
		scan := KubectlGlobalSpec().Scan(line)
		cmd, problem := scan.Command()
		if problem != nil {
			t.Fatalf("Command() problem = %+v, want nil", problem)
		}
		if len(cmd) == 0 || cmd[0].Text != "apply" {
			t.Fatalf("Command() = %+v, want leading apply", cmd)
		}
		if got := scan.Flag("--warnings-as-errors", ""); got != FlagTrue {
			t.Errorf("Flag(--warnings-as-errors) = %v, want FlagTrue", got)
		}
		for name, wantVal := range map[string]string{
			"--as-uid":        "uid-1",
			"--as-user-extra": "k=v",
			"--kuberc":        "/tmp/kuberc",
			"--proxy-url":     "https://proxy.example",
			"-v":              "4",
		} {
			vals := scan.Values(name)
			if len(vals) != 1 || vals[0].Text != wantVal {
				t.Errorf("Values(%q) = %+v, want [%q]", name, vals, wantVal)
			}
		}
	})

	t.Run("after subcommand", func(t *testing.T) {
		for _, sub := range []string{"apply", "get", "config view", "create", "rollout restart"} {
			t.Run(sub, func(t *testing.T) {
				spec := mustKubectlSpec(t, sub)
				line := words(
					"--warnings-as-errors",
					"--as-uid", "uid-2",
					"--as-user-extra", "scope=read",
					"--kuberc", "/etc/kuberc",
					"--proxy-url", "http://127.0.0.1:8080",
					"-v", "6",
				)
				scan := spec.Scan(line)
				if scan.Problem != nil {
					t.Fatalf("Scan problem = %+v, want nil", scan.Problem)
				}
				if got := scan.Flag("--warnings-as-errors", ""); got != FlagTrue {
					t.Errorf("Flag(--warnings-as-errors) = %v, want FlagTrue", got)
				}
				if vals := scan.Values("--kuberc"); len(vals) != 1 || vals[0].Text != "/etc/kuberc" {
					t.Errorf("Values(--kuberc) = %+v, want [/etc/kuberc]", vals)
				}
				if vals := scan.Values("-v"); len(vals) != 1 || vals[0].Text != "6" {
					t.Errorf("Values(-v) = %+v, want [6]", vals)
				}
			})
		}
	})
	t.Run("helm global flags before and after subcommand", func(t *testing.T) {
		before := HelmGlobalSpec().Scan(words(
			"--debug",
			"--kube-insecure-skip-tls-verify",
			"--content-cache", "/tmp/helm-cache",
			"--kube-as-user", "deployer",
			"-n", "prod",
			"upgrade", "rel", "chart",
		))
		cmd, problem := before.Command()
		if problem != nil {
			t.Fatalf("Command() problem = %+v, want nil", problem)
		}
		if len(cmd) == 0 || cmd[0].Text != "upgrade" {
			t.Fatalf("Command() = %+v, want leading upgrade", cmd)
		}
		if got := before.Flag("--debug", ""); got != FlagTrue {
			t.Errorf("Flag(--debug) = %v, want FlagTrue", got)
		}
		if vals := before.Values("--content-cache"); len(vals) != 1 || vals[0].Text != "/tmp/helm-cache" {
			t.Errorf("Values(--content-cache) = %+v, want [/tmp/helm-cache]", vals)
		}

		after := mustHelmSpec(t, "upgrade").Scan(words(
			"rel", "chart",
			"--content-cache", "/tmp/helm-cache",
			"--repository", "https://charts.example",
			"--release-name", "rel",
			"--history-max", "5",
			"--hide-secret",
		))
		if after.Problem != nil {
			t.Fatalf("after Scan problem = %+v, want nil", after.Problem)
		}
		if got := after.Flag("--hide-secret", ""); got != FlagTrue {
			t.Errorf("Flag(--hide-secret) = %v, want FlagTrue", got)
		}
		if vals := after.Values("--release-name"); len(vals) != 1 || vals[0].Text != "rel" {
			t.Errorf("Values(--release-name) = %+v, want [rel]", vals)
		}
	})
}

func TestKubectlRawArityGetVsConfigView(t *testing.T) {
	t.Run("get --raw consumes path as RoleValue", func(t *testing.T) {
		scan := mustKubectlSpec(t, "get").Scan(words("--raw", "/api/v1"))
		if scan.Problem != nil {
			t.Fatalf("Problem = %+v, want nil", scan.Problem)
		}
		if len(scan.Args) != 2 {
			t.Fatalf("len(Args) = %d, want 2", len(scan.Args))
		}
		if scan.Args[0].Role != RoleOption || scan.Args[0].Name != "--raw" || !scan.Args[0].HasValue {
			t.Fatalf("Args[0] = %+v, want --raw with value", scan.Args[0])
		}
		if scan.Args[1].Role != RoleValue || scan.Args[1].Name != "--raw" || scan.Args[1].Word.Text != "/api/v1" {
			t.Fatalf("Args[1] = %+v, want RoleValue /api/v1 owned by --raw", scan.Args[1])
		}
	})

	t.Run("get --raw --help consumes --help as RoleValue", func(t *testing.T) {
		scan := mustKubectlSpec(t, "get").Scan(words("--raw", "--help"))
		if scan.Problem != nil {
			t.Fatalf("Problem = %+v, want nil", scan.Problem)
		}
		if scan.Args[1].Role != RoleValue || scan.Args[1].Word.Text != "--help" {
			t.Fatalf("Args[1] = %+v, want RoleValue --help", scan.Args[1])
		}
	})

	t.Run("config view --raw --minify treats both as ArityFlag", func(t *testing.T) {
		scan := mustKubectlSpec(t, "config view").Scan(words("--raw", "--minify"))
		if scan.Problem != nil {
			t.Fatalf("Problem = %+v, want nil", scan.Problem)
		}
		if len(scan.Args) != 2 {
			t.Fatalf("len(Args) = %d, want 2", len(scan.Args))
		}
		if scan.Args[0].Role != RoleOption || scan.Args[0].Name != "--raw" || scan.Args[0].HasValue {
			t.Fatalf("Args[0] = %+v, want flag --raw without value", scan.Args[0])
		}
		if scan.Args[1].Role != RoleOption || scan.Args[1].Name != "--minify" || scan.Args[1].HasValue {
			t.Fatalf("Args[1] = %+v, want flag --minify without value", scan.Args[1])
		}
	})

	t.Run("config view --raw --help leaves --help as RoleUnknown", func(t *testing.T) {
		scan := mustKubectlSpec(t, "config view").Scan(words("--raw", "--help"))
		if scan.Problem == nil || scan.Problem.Kind != UnknownOption || scan.Problem.At != 1 {
			t.Fatalf("Problem = %+v, want UnknownOption at 1", scan.Problem)
		}
		if scan.Args[1].Role != RoleUnknown || scan.Args[1].Word.Text != "--help" {
			t.Fatalf("Args[1] = %+v, want RoleUnknown --help", scan.Args[1])
		}
	})
}

func TestKubectlCreateLowerRVsApplyUpperR(t *testing.T) {
	t.Run("create -r --help consumes --help as RoleValue", func(t *testing.T) {
		scan := mustKubectlSpec(t, "create").Scan(words("deployment", "web", "-r", "--help"))
		if scan.Problem != nil {
			t.Fatalf("Problem = %+v, want nil", scan.Problem)
		}
		if scan.Args[2].Role != RoleOption || scan.Args[2].Name != "-r" || !scan.Args[2].HasValue {
			t.Fatalf("Args[2] = %+v, want -r with value", scan.Args[2])
		}
		if scan.Args[3].Role != RoleValue || scan.Args[3].Name != "-r" || scan.Args[3].Word.Text != "--help" {
			t.Fatalf("Args[3] = %+v, want RoleValue --help owned by -r", scan.Args[3])
		}
	})

	t.Run("create -R --help keeps -R as ArityFlag and --help as RoleUnknown", func(t *testing.T) {
		scan := mustKubectlSpec(t, "create").Scan(words("-R", "--help"))
		if scan.Args[0].Role != RoleOption || scan.Args[0].Name != "-R" || scan.Args[0].HasValue {
			t.Fatalf("Args[0] = %+v, want ArityFlag -R", scan.Args[0])
		}
		if scan.Args[1].Role != RoleUnknown || scan.Args[1].Word.Text != "--help" {
			t.Fatalf("Args[1] = %+v, want RoleUnknown --help", scan.Args[1])
		}
	})

	t.Run("apply -R --dry-run=client -f dir/", func(t *testing.T) {
		scan := mustKubectlSpec(t, "apply").Scan(words("-R", "--dry-run=client", "-f", "dir/"))
		if scan.Problem != nil {
			t.Fatalf("Problem = %+v, want nil", scan.Problem)
		}
		if len(scan.Args) != 4 {
			t.Fatalf("len(Args) = %d, want 4", len(scan.Args))
		}
		if scan.Args[0].Role != RoleOption || scan.Args[0].Name != "-R" || scan.Args[0].HasValue {
			t.Fatalf("Args[0] = %+v, want ArityFlag -R", scan.Args[0])
		}
		dryRun := scan.Args[1]
		if dryRun.Role != RoleOption || dryRun.Name != "--dry-run" || !dryRun.Joined || !dryRun.Value.Literal || dryRun.Value.Text != "client" {
			t.Fatalf("Args[1] = %+v, want joined literal --dry-run=client", dryRun)
		}
		if scan.Args[2].Role != RoleOption || scan.Args[2].Name != "-f" || !scan.Args[2].HasValue {
			t.Fatalf("Args[2] = %+v, want -f with value", scan.Args[2])
		}
		if scan.Args[3].Role != RoleValue || scan.Args[3].Word.Text != "dir/" {
			t.Fatalf("Args[3] = %+v, want RoleValue dir/", scan.Args[3])
		}
	})
}

func TestDryRunKubectlAndHelm(t *testing.T) {
	t.Run("kubectl bare --dry-run never swallows -f", func(t *testing.T) {
		scan := mustKubectlSpec(t, "apply").Scan(words("--dry-run", "-f", "--help"))
		if scan.Problem != nil {
			t.Fatalf("Problem = %+v, want nil", scan.Problem)
		}
		if scan.Args[0].Role != RoleOption || scan.Args[0].Name != "--dry-run" || scan.Args[0].HasValue {
			t.Fatalf("Args[0] = %+v, want bare --dry-run", scan.Args[0])
		}
		if scan.Args[1].Role != RoleOption || scan.Args[1].Name != "-f" || !scan.Args[1].HasValue {
			t.Fatalf("Args[1] = %+v, want -f consuming --help", scan.Args[1])
		}
		if scan.Args[2].Role != RoleValue || scan.Args[2].Name != "-f" || scan.Args[2].Word.Text != "--help" {
			t.Fatalf("Args[2] = %+v, want RoleValue --help owned by -f", scan.Args[2])
		}
	})

	t.Run("kubectl Scan.Flag on --dry-run=client yields FlagUnknown across all mutation verbs", func(t *testing.T) {
		mutationVerbs := []string{
			"apply", "create", "delete", "patch", "replace",
			"scale", "set image", "set env", "rollout restart", "rollout undo",
		}
		for _, verb := range mutationVerbs {
			t.Run(verb, func(t *testing.T) {
				spec := mustKubectlSpec(t, verb)
				scan := spec.Scan(words("--dry-run=client", "-f", "deploy.yaml"))
				if scan.Problem != nil {
					t.Fatalf("Problem = %+v, want nil", scan.Problem)
				}
				if got := scan.Flag("--dry-run", ""); got != FlagUnknown {
					t.Fatalf("Flag(--dry-run) = %v, want FlagUnknown", got)
				}
				arg := scan.Args[0]
				if !arg.Joined || !arg.Value.Literal || arg.Value.Text != "client" {
					t.Fatalf("Args[0] = %+v, want joined literal client", arg)
				}
				bare := spec.Scan(words("--dry-run", "client"))
				if bare.Args[0].HasValue {
					t.Fatalf("bare --dry-run unexpectedly consumed next word: %+v", bare.Args[0])
				}
			})
		}
	})

	t.Run("helm bare --dry-run never swallows --set --help", func(t *testing.T) {
		scan := mustHelmSpec(t, "install").Scan(words("rel", "chart", "--dry-run", "--set", "--help"))
		if scan.Problem != nil {
			t.Fatalf("Problem = %+v, want nil", scan.Problem)
		}
		if scan.Args[2].Role != RoleOption || scan.Args[2].Name != "--dry-run" || scan.Args[2].HasValue || scan.Args[2].ValueAt != -1 {
			t.Fatalf("Args[2] = %+v, want bare --dry-run", scan.Args[2])
		}
		if scan.Args[3].Role != RoleOption || scan.Args[3].Name != "--set" || !scan.Args[3].HasValue {
			t.Fatalf("Args[3] = %+v, want --set consuming --help", scan.Args[3])
		}
		if scan.Args[4].Role != RoleValue || scan.Args[4].Name != "--set" || scan.Args[4].Word.Text != "--help" {
			t.Fatalf("Args[4] = %+v, want RoleValue --help owned by --set", scan.Args[4])
		}
	})

	helmSpaceSeparatedCases := []struct {
		name     string
		verb     string
		words    []string
		dryAt    int
		nextRole Role
		nextText string
	}{
		{
			name:     "space-separated false is not consumed",
			verb:     "install",
			words:    []string{"rel", "chart", "--dry-run", "false"},
			dryAt:    2,
			nextRole: RoleOperand,
			nextText: "false",
		},
		{
			name:     "space-separated client is not consumed",
			verb:     "upgrade",
			words:    []string{"rel", "chart", "--dry-run", "client"},
			dryAt:    2,
			nextRole: RoleOperand,
			nextText: "client",
		},
		{
			name:     "space-separated server is not consumed",
			verb:     "rollback",
			words:    []string{"rel", "1", "--dry-run", "server"},
			dryAt:    2,
			nextRole: RoleOperand,
			nextText: "server",
		},
		{
			name:     "space-separated true is not consumed",
			verb:     "uninstall",
			words:    []string{"rel", "--dry-run", "true"},
			dryAt:    1,
			nextRole: RoleOperand,
			nextText: "true",
		},
		{
			name:     "space-separated yes is not consumed",
			verb:     "install",
			words:    []string{"rel", "chart", "--dry-run", "yes"},
			dryAt:    2,
			nextRole: RoleOperand,
			nextText: "yes",
		},
		{
			name:     "space-separated --set is not consumed",
			verb:     "install",
			words:    []string{"--dry-run", "--set", "--help"},
			dryAt:    0,
			nextRole: RoleOption,
			nextText: "--set",
		},
		{
			name:     "space-separated --help is not consumed",
			verb:     "install",
			words:    []string{"--dry-run", "--help"},
			dryAt:    0,
			nextRole: RoleUnknown,
			nextText: "--help",
		},
		{
			name:     "space-separated --wait is not consumed",
			verb:     "upgrade",
			words:    []string{"--dry-run", "--wait"},
			dryAt:    0,
			nextRole: RoleOption,
			nextText: "--wait",
		},
	}

	for _, tc := range helmSpaceSeparatedCases {
		t.Run("helm "+tc.name, func(t *testing.T) {
			scan := mustHelmSpec(t, tc.verb).Scan(words(tc.words...))
			if got := scan.Flag("--dry-run", ""); got != FlagUnknown {
				t.Fatalf("Flag(--dry-run) = %v, want FlagUnknown", got)
			}
			dryRun := scan.Args[tc.dryAt]
			if dryRun.Role != RoleOption || dryRun.Name != "--dry-run" || dryRun.HasValue || dryRun.ValueAt != -1 {
				t.Fatalf("Args[%d] = %+v, want unconsumed --dry-run", tc.dryAt, dryRun)
			}
			next := scan.Args[tc.dryAt+1]
			if next.Role != tc.nextRole || next.Word.Text != tc.nextText {
				t.Fatalf("Args[%d] = %+v, want role %v with text %q (must not be RoleValue)", tc.dryAt+1, next, tc.nextRole, tc.nextText)
			}
		})
	}

	helmAttachedAndBareCases := []struct {
		name     string
		verb     string
		spec     Spec
		words    []string
		wantFlag FlagState
		wantVal  string
		joined   bool
	}{
		{
			name:     "attached --dry-run=false returns FlagFalse",
			verb:     "install",
			spec:     mustHelmSpec(t, "install"),
			words:    []string{"rel", "chart", "--dry-run=false"},
			wantFlag: FlagFalse,
			wantVal:  "false",
			joined:   true,
		},
		{
			name:     "attached --dry-run=false before --wait returns FlagFalse",
			verb:     "upgrade",
			spec:     mustHelmSpec(t, "upgrade"),
			words:    []string{"rel", "chart", "--dry-run=false", "--wait"},
			wantFlag: FlagFalse,
			wantVal:  "false",
			joined:   true,
		},
		{
			name:     "folded attached --DRY-RUN=FALSE returns FlagFalse",
			verb:     "install",
			spec:     mustHelmSpec(t, "install").With(FoldNames, ReadNonLiteral, AttachedShort),
			words:    []string{"rel", "chart", "--DRY-RUN=FALSE"},
			wantFlag: FlagFalse,
			wantVal:  "FALSE",
			joined:   true,
		},
		{
			name:     "attached --dry-run=true returns FlagTrue",
			verb:     "uninstall",
			spec:     mustHelmSpec(t, "uninstall"),
			words:    []string{"rel", "--dry-run=true"},
			wantFlag: FlagTrue,
			wantVal:  "true",
			joined:   true,
		},
		{
			name:     "attached --dry-run=client returns FlagUnknown with joined value",
			verb:     "upgrade",
			spec:     mustHelmSpec(t, "upgrade"),
			words:    []string{"rel", "chart", "--dry-run=client"},
			wantFlag: FlagUnknown,
			wantVal:  "client",
			joined:   true,
		},
		{
			name:     "attached --dry-run=server returns FlagUnknown with joined value",
			verb:     "rollback",
			spec:     mustHelmSpec(t, "rollback"),
			words:    []string{"rel", "1", "--dry-run=server"},
			wantFlag: FlagUnknown,
			wantVal:  "server",
			joined:   true,
		},
		{
			name:     "bare --dry-run at end yields FlagTrue",
			verb:     "install",
			spec:     mustHelmSpec(t, "install"),
			words:    []string{"rel", "chart", "--dry-run"},
			wantFlag: FlagTrue,
		},
	}

	for _, tc := range helmAttachedAndBareCases {
		t.Run("helm "+tc.name, func(t *testing.T) {
			scan := tc.spec.Scan(words(tc.words...))
			if scan.Problem != nil {
				t.Fatalf("Problem = %+v, want nil", scan.Problem)
			}
			if got := scan.Flag("--dry-run", ""); got != tc.wantFlag {
				t.Fatalf("Flag(--dry-run) = %v, want %v", got, tc.wantFlag)
			}
			var dryRun Arg
			for _, arg := range scan.Args {
				if arg.Role == RoleOption && arg.Name == "--dry-run" {
					dryRun = arg
					break
				}
			}
			if dryRun.Joined != tc.joined || dryRun.Value.Text != tc.wantVal {
				t.Fatalf("dryRun = %+v, want joined=%v value=%q", dryRun, tc.joined, tc.wantVal)
			}
		})
	}

	t.Run("helm folded space-separated --DRY-RUN FALSE yields FlagUnknown and leaves FALSE as operand", func(t *testing.T) {
		spec := mustHelmSpec(t, "install").With(FoldNames, ReadNonLiteral, AttachedShort)
		scan := spec.Scan(words("rel", "chart", "--DRY-RUN", "FALSE"))
		if got := scan.Flag("--dry-run", ""); got != FlagUnknown {
			t.Fatalf("Flag(--dry-run) = %v, want FlagUnknown", got)
		}
		if scan.Args[2].HasValue || scan.Args[3].Role != RoleOperand || scan.Args[3].Word.Text != "FALSE" {
			t.Fatalf("Args = %+v, want unconsumed --DRY-RUN and RoleOperand FALSE", scan.Args)
		}
	})
}

func TestAttachedShortValues(t *testing.T) {
	kubectlGet := mustKubectlSpec(t, "get").With(FoldNames, ReadNonLiteral, AttachedShort)
	helmInstall := mustHelmSpec(t, "install").With(FoldNames, ReadNonLiteral, AttachedShort)

	tests := []struct {
		name      string
		spec      Spec
		word      string
		wantName  string
		wantValue string
	}{
		{"kubectl -oyaml", kubectlGet, "-oyaml", "-o", "yaml"},
		{"kubectl -nprod", kubectlGet, "-nprod", "-n", "prod"},
		{"kubectl -v4", kubectlGet, "-v4", "-v", "4"},
		{"kubectl -LNAME:.metadata.name", kubectlGet, "-LNAME:.metadata.name", "-L", "NAME:.metadata.name"},
		{"helm -nprod", helmInstall, "-nprod", "-n", "prod"},
		{"helm -fvalues.yaml", helmInstall, "-fvalues.yaml", "-f", "values.yaml"},
		{"helm -ojson", helmInstall, "-ojson", "-o", "json"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			scan := tc.spec.Scan(words(tc.word))
			if scan.Problem != nil {
				t.Fatalf("Problem = %+v, want nil", scan.Problem)
			}
			if len(scan.Args) != 1 {
				t.Fatalf("len(Args) = %d, want 1", len(scan.Args))
			}
			arg := scan.Args[0]
			if arg.Role != RoleOption || arg.Name != tc.wantName || !arg.HasValue || !arg.Joined || arg.Value.Text != tc.wantValue {
				t.Fatalf("Args[0] = %+v, want RoleOption %q joined value %q", arg, tc.wantName, tc.wantValue)
			}
		})
	}

	t.Run("flag letter never attaches value under AttachedShort", func(t *testing.T) {
		scan := kubectlGet.Scan(words("-Rdir"))
		if scan.Problem == nil || scan.Problem.Kind != UnknownOption {
			t.Fatalf("Problem = %+v, want UnknownOption", scan.Problem)
		}
		if scan.Args[0].Role != RoleUnknown {
			t.Fatalf("Args[0] = %+v, want RoleUnknown", scan.Args[0])
		}
	})
}

func TestOptionArityAndMissingValue(t *testing.T) {
	t.Run("OptionArity", func(t *testing.T) {
		createSpec := mustKubectlSpec(t, "create")
		foldedGet := mustKubectlSpec(t, "get").With(FoldNames)
		helmInstall := mustHelmSpec(t, "install")

		tests := []struct {
			name      string
			spec      Spec
			opt       string
			wantArity Arity
			wantOK    bool
		}{
			{"kubectl value", createSpec, "--context", ArityValue, true},
			{"kubectl create -r value", createSpec, "-r", ArityValue, true},
			{"kubectl create -R flag", createSpec, "-R", ArityFlag, true},
			{"kubectl optional", createSpec, "--dry-run", ArityOptional, true},
			{"kubectl exact case misses uppercase", createSpec, "--CONTEXT", 0, false},
			{"kubectl help omitted", createSpec, "--help", 0, false},
			{"kubectl short help omitted", createSpec, "-h", 0, false},
			{"folded matches uppercase", foldedGet, "--OUTPUT", ArityValue, true},
			{"folded matches -L", foldedGet, "-L", ArityValue, true},
			{"helm optional", helmInstall, "--dry-run", ArityOptional, true},
			{"helm flag", helmInstall, "--hide-secret", ArityFlag, true},
			{"helm value", helmInstall, "--release-name", ArityValue, true},
			{"empty name", createSpec, "", 0, false},
			{"single dash", createSpec, "-", 0, false},
			{"double dash", createSpec, "--", 0, false},
			{"zero spec", Spec{}, "--context", 0, false},
		}

		for _, tc := range tests {
			t.Run(tc.name, func(t *testing.T) {
				gotArity, gotOK := tc.spec.OptionArity(tc.opt)
				if gotOK != tc.wantOK || gotArity != tc.wantArity {
					t.Fatalf("OptionArity(%q) = (%v, %v), want (%v, %v)", tc.opt, gotArity, gotOK, tc.wantArity, tc.wantOK)
				}
			})
		}
	})

	t.Run("MissingValue unmasked by earlier Problem", func(t *testing.T) {
		applySpec := mustKubectlSpec(t, "apply")
		foldedGet := mustKubectlSpec(t, "get").With(FoldNames, ReadNonLiteral, AttachedShort)
		helmUpgrade := mustHelmSpec(t, "upgrade")

		tests := []struct {
			name        string
			spec        Spec
			words       []Word
			wantProblem ProblemKind
			hasProblem  bool
			checkIndex  int
			wantMissing bool
		}{
			{
				name:        "trailing ArityValue alone",
				spec:        applySpec,
				words:       words("--context"),
				wantProblem: MissingValue,
				hasProblem:  true,
				checkIndex:  0,
				wantMissing: true,
			},
			{
				name:        "earlier NotLiteral masks Scan.Problem but MissingValue still reports true",
				spec:        applySpec,
				words:       []Word{expanded("$TARGET"), lit("--context")},
				wantProblem: NotLiteral,
				hasProblem:  true,
				checkIndex:  1,
				wantMissing: true,
			},
			{
				name:        "earlier UnknownOption masks Scan.Problem but MissingValue still reports true",
				spec:        applySpec,
				words:       words("--bogus", "--kubeconfig"),
				wantProblem: UnknownOption,
				hasProblem:  true,
				checkIndex:  1,
				wantMissing: true,
			},
			{
				name:        "folded spec with earlier NotLiteral and trailing uppercase value option",
				spec:        foldedGet,
				words:       []Word{expanded("$RES"), lit("--NAMESPACE")},
				wantProblem: NotLiteral,
				hasProblem:  true,
				checkIndex:  1,
				wantMissing: true,
			},
			{
				name:        "helm earlier UnknownOption and trailing --values",
				spec:        helmUpgrade,
				words:       words("--bogus", "--values"),
				wantProblem: UnknownOption,
				hasProblem:  true,
				checkIndex:  1,
				wantMissing: true,
			},
			{
				name:        "trailing ArityFlag after NotLiteral is not missing",
				spec:        applySpec,
				words:       []Word{expanded("$TARGET"), lit("--force")},
				wantProblem: NotLiteral,
				hasProblem:  true,
				checkIndex:  1,
				wantMissing: false,
			},
			{
				name:        "trailing ArityOptional after UnknownOption is not missing",
				spec:        applySpec,
				words:       words("--bogus", "--dry-run"),
				wantProblem: UnknownOption,
				hasProblem:  true,
				checkIndex:  1,
				wantMissing: false,
			},
			{
				name:        "helm trailing ArityOptional after UnknownOption is not missing",
				spec:        helmUpgrade,
				words:       words("--bogus", "--dry-run"),
				wantProblem: UnknownOption,
				hasProblem:  true,
				checkIndex:  1,
				wantMissing: false,
			},
			{
				name:        "joined empty value is not missing",
				spec:        applySpec,
				words:       words("--context="),
				hasProblem:  false,
				checkIndex:  0,
				wantMissing: false,
			},
			{
				name:        "separate value is not missing",
				spec:        applySpec,
				words:       words("--context", "prod"),
				hasProblem:  false,
				checkIndex:  0,
				wantMissing: false,
			},
			{
				name:        "RoleValue itself is not missing",
				spec:        applySpec,
				words:       words("--context", "prod"),
				hasProblem:  false,
				checkIndex:  1,
				wantMissing: false,
			},
			{
				name:        "RoleUnknown is not missing",
				spec:        applySpec,
				words:       words("--bogus"),
				wantProblem: UnknownOption,
				hasProblem:  true,
				checkIndex:  0,
				wantMissing: false,
			},
			{
				name:        "create trailing -r is missing",
				spec:        mustKubectlSpec(t, "create"),
				words:       words("--bogus", "-r"),
				wantProblem: UnknownOption,
				hasProblem:  true,
				checkIndex:  1,
				wantMissing: true,
			},
			{
				name:        "create trailing -R is not missing",
				spec:        mustKubectlSpec(t, "create"),
				words:       words("--bogus", "-R"),
				wantProblem: UnknownOption,
				hasProblem:  true,
				checkIndex:  1,
				wantMissing: false,
			},
			{
				name:        "RoleEnd is not missing",
				spec:        applySpec,
				words:       words("--"),
				hasProblem:  false,
				checkIndex:  0,
				wantMissing: false,
			},
		}

		for _, tc := range tests {
			t.Run(tc.name, func(t *testing.T) {
				scan := tc.spec.Scan(tc.words)
				if tc.hasProblem {
					if scan.Problem == nil || scan.Problem.Kind != tc.wantProblem {
						t.Fatalf("Scan.Problem = %+v, want kind %v", scan.Problem, tc.wantProblem)
					}
				} else if scan.Problem != nil {
					t.Fatalf("Scan.Problem = %+v, want nil", scan.Problem)
				}
				if got := scan.MissingValue(scan.Args[tc.checkIndex]); got != tc.wantMissing {
					t.Fatalf("MissingValue(Args[%d] %+v) = %v, want %v", tc.checkIndex, scan.Args[tc.checkIndex], got, tc.wantMissing)
				}
			})
		}

		applyScan := applySpec.Scan(words("--context", "prod"))
		if applyScan.MissingValue(Arg{Role: RoleOption, Name: "--context", Joined: true}) {
			t.Error("MissingValue returned true for Joined arg, want false")
		}

		var zeroScan Scan
		if zeroScan.MissingValue(Arg{Role: RoleOption, Name: "--context"}) {
			t.Error("zero Scan.MissingValue returned true, want false")
		}
	})
}

func TestSpecOptionsCopyAndEmptySpellings(t *testing.T) {
	t.Run("zero spec returns nil", func(t *testing.T) {
		var zero Spec
		if got := zero.Options(); got != nil {
			t.Fatalf("Spec{}.Options() = %+v, want nil", got)
		}
	})

	t.Run("returns declaration order and deep-copies Spellings", func(t *testing.T) {
		emptyWithCap := make([]string, 0, 2)
		spec := NewSpec(
			Option{Name: "--mode", Arity: ArityOptional, Spellings: []string{"fast", "slow"}},
			Option{Name: "--dry-run", Arity: ArityOptional, Spellings: emptyWithCap},
			Option{Name: "--verbose", Arity: ArityFlag},
		)

		opts := spec.Options()
		if len(opts) != 3 {
			t.Fatalf("len(Options()) = %d, want 3", len(opts))
		}
		if opts[0].Name != "--mode" || opts[1].Name != "--dry-run" || opts[2].Name != "--verbose" {
			t.Fatalf("declaration order = %+v", opts)
		}
		if opts[1].Spellings != nil {
			t.Fatalf("empty Spellings = %#v, want nil", opts[1].Spellings)
		}

		// Mutate returned slice and deep-copied Spellings; spec must remain unchanged.
		opts[0].Name = "--mutated"
		opts[0].Arity = ArityJoined
		opts[0].Spellings[0] = "tampered"

		fresh := spec.Options()
		if fresh[0].Name != "--mode" || fresh[0].Arity != ArityOptional {
			t.Fatalf("spec row was mutated: %+v", fresh[0])
		}
		if len(fresh[0].Spellings) != 2 || fresh[0].Spellings[0] != "fast" || fresh[0].Spellings[1] != "slow" {
			t.Fatalf("spec Spellings were mutated: %#v", fresh[0].Spellings)
		}
		if scan := spec.Scan(words("--mode", "fast")); !scan.Args[0].HasValue || scan.Args[0].Value.Text != "fast" {
			t.Fatalf("spec no longer consumes fast after caller mutated Options(): %+v", scan.Args)
		}
		if scan := spec.Scan(words("--mode", "tampered")); scan.Args[0].HasValue {
			t.Fatalf("spec unexpectedly consumed tampered spelling: %+v", scan.Args)
		}
	})

	t.Run("all kubectl and helm specs have empty Spellings and pin optional rows", func(t *testing.T) {
		type specEntry struct {
			name            string
			spec            Spec
			expectDryRun    bool
			expectCascadeOp bool
		}
		entries := []specEntry{
			{name: "kubectl global", spec: KubectlGlobalSpec(), expectDryRun: false},
			{name: "helm global", spec: HelmGlobalSpec(), expectDryRun: false},
		}
		for _, op := range []string{
			"apply", "create", "delete", "patch", "replace",
			"scale", "set image", "set env", "rollout restart", "rollout undo",
		} {
			entries = append(entries, specEntry{
				name:            "kubectl " + op,
				spec:            mustKubectlSpec(t, op),
				expectDryRun:    true,
				expectCascadeOp: op == "apply" || op == "delete" || op == "replace",
			})
		}
		for _, op := range []string{"get", "config view"} {
			entries = append(entries, specEntry{
				name:         "kubectl " + op,
				spec:         mustKubectlSpec(t, op),
				expectDryRun: false,
			})
		}
		for _, verb := range []string{"install", "upgrade", "rollback", "uninstall"} {
			entries = append(entries, specEntry{
				name:         "helm " + verb,
				spec:         mustHelmSpec(t, verb),
				expectDryRun: true,
			})
		}

		for _, entry := range entries {
			t.Run(entry.name, func(t *testing.T) {
				opts := entry.spec.Options()
				if len(opts) == 0 {
					t.Fatalf("%s returned no options", entry.name)
				}
				foundDryRun := false
				foundCascadeOptional := false
				for _, opt := range opts {
					if len(opt.Spellings) != 0 || opt.Spellings != nil {
						t.Errorf("%s option %q has non-empty Spellings %#v, want nil", entry.name, opt.Name, opt.Spellings)
					}
					if opt.Name == "--dry-run" {
						foundDryRun = true
						if opt.Arity != ArityOptional || opt.Spellings != nil {
							t.Errorf("%s --dry-run = %+v, want {Name:--dry-run Arity:ArityOptional Spellings:nil}", entry.name, opt)
						}
					}
					if opt.Name == "--cascade" && opt.Arity == ArityOptional {
						foundCascadeOptional = true
						if opt.Spellings != nil {
							t.Errorf("%s --cascade = %+v, want Spellings:nil", entry.name, opt)
						}
					}
				}
				if foundDryRun != entry.expectDryRun {
					t.Errorf("%s foundDryRun = %v, want %v", entry.name, foundDryRun, entry.expectDryRun)
				}
				if foundCascadeOptional != entry.expectCascadeOp {
					t.Errorf("%s foundCascadeOptional = %v, want %v", entry.name, foundCascadeOptional, entry.expectCascadeOp)
				}
			})
		}
	})
}

func TestKubectlCascadeOptionalArity(t *testing.T) {
	for _, op := range []string{"apply", "delete", "replace"} {
		t.Run("kubectl "+op+" bare --cascade never swallows following flag", func(t *testing.T) {
			spec := mustKubectlSpec(t, op)
			scan := spec.Scan(words("--cascade", "--dry-run=none"))
			if scan.Problem != nil {
				t.Fatalf("Problem = %+v, want nil", scan.Problem)
			}
			if scan.Args[0].Role != RoleOption || scan.Args[0].Name != "--cascade" || scan.Args[0].HasValue {
				t.Fatalf("Args[0] = %+v, want bare --cascade", scan.Args[0])
			}
			if scan.Args[1].Role != RoleOption || scan.Args[1].Name != "--dry-run" || !scan.Args[1].Joined || scan.Args[1].Value.Text != "none" {
				t.Fatalf("Args[1] = %+v, want joined --dry-run=none", scan.Args[1])
			}

			helpScan := spec.Scan(words("--cascade", "--help"))
			if helpScan.Args[0].HasValue {
				t.Fatalf("bare --cascade consumed --help: %+v", helpScan.Args[0])
			}
			if helpScan.Args[1].Role != RoleUnknown || helpScan.Args[1].Word.Text != "--help" {
				t.Fatalf("Args[1] = %+v, want RoleUnknown --help", helpScan.Args[1])
			}

			joined := spec.Scan(words("--cascade=orphan"))
			if joined.Problem != nil || !joined.Args[0].Joined || !joined.Args[0].HasValue || joined.Args[0].Value.Text != "orphan" {
				t.Fatalf("joined --cascade=orphan = %+v (problem=%+v)", joined.Args[0], joined.Problem)
			}
		})
	}

	t.Run("helm uninstall --cascade still consumes separate value", func(t *testing.T) {
		scan := mustHelmSpec(t, "uninstall").Scan(words("rel", "--cascade", "orphan"))
		if scan.Problem != nil {
			t.Fatalf("Problem = %+v, want nil", scan.Problem)
		}
		if scan.Args[1].Role != RoleOption || scan.Args[1].Name != "--cascade" || !scan.Args[1].HasValue || scan.Args[2].Role != RoleValue {
			t.Fatalf("Args = %+v, want --cascade consuming orphan as RoleValue", scan.Args)
		}
	})
}

func mustKubectlSpec(t *testing.T, operation string) Spec {
	t.Helper()
	spec, ok := KubectlSubcommandSpec(operation)
	if !ok {
		t.Fatalf("KubectlSubcommandSpec(%q) returned false", operation)
	}
	return spec
}

func mustHelmSpec(t *testing.T, verb string) Spec {
	t.Helper()
	spec, ok := HelmSubcommandSpec(verb)
	if !ok {
		t.Fatalf("HelmSubcommandSpec(%q) returned false", verb)
	}
	return spec
}

func assertExactSpecRows(t *testing.T, label string, spec Spec, wantValues, wantOptionals, wantFlags []string) {
	t.Helper()

	wantTotal := len(wantValues) + len(wantOptionals) + len(wantFlags)
	if len(spec.options) != wantTotal {
		t.Errorf("%s: got %d option rows, want %d", label, len(spec.options), wantTotal)
	}

	check := func(names []string, want Arity) {
		for _, name := range names {
			got, ok := spec.OptionArity(name)
			if !ok {
				t.Errorf("%s: missing option %q", label, name)
				continue
			}
			if got != want {
				t.Errorf("%s: OptionArity(%q) = %v, want %v", label, name, got, want)
			}
		}
	}

	check(wantValues, ArityValue)
	check(wantOptionals, ArityOptional)
	check(wantFlags, ArityFlag)

	for _, helpFlag := range []string{"--help", "-h"} {
		if _, ok := spec.OptionArity(helpFlag); ok {
			t.Errorf("%s: %q must not be a row in the shared grammar", label, helpFlag)
		}
		scan := spec.Scan(words(helpFlag))
		if len(scan.Args) != 1 || scan.Args[0].Role != RoleUnknown {
			t.Errorf("%s: scanning %q gave %+v, want single RoleUnknown", label, helpFlag, scan.Args)
		}
	}
}

func assertNoBaseTraits(t *testing.T, label string, spec Spec, upperFlag, attachedShort string) {
	t.Helper()
	if spec.traits != 0 {
		t.Errorf("%s: base spec has traits bitmask %b, want 0", label, spec.traits)
	}
	for _, sample := range []string{upperFlag, attachedShort} {
		scan := spec.Scan(words(sample))
		if len(scan.Args) != 1 || scan.Args[0].Role != RoleUnknown {
			t.Errorf("%s: base spec read %q as %+v, want RoleUnknown", label, sample, scan.Args)
		}
	}
	nonLit := spec.Scan([]Word{expanded("--namespace"), lit("prod")})
	if nonLit.Problem == nil || nonLit.Problem.Kind != NotLiteral || nonLit.Args[0].Role != RoleUnknown {
		t.Errorf("%s: base spec did not reject non-literal option as RoleUnknown: problem=%+v args=%+v", label, nonLit.Problem, nonLit.Args)
	}
}
