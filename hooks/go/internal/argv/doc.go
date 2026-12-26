// Package argv holds the command grammar that sits below shellwords and is
// shared by the guards and the script proof. It imports nothing from this
// module, so any package can depend on it without a cycle, and it decides no
// guard posture: input a reader cannot interpret is reported as such, and each
// consumer keeps its own answer for it.
//
// # Consumer postures
//
// A reader that finds nothing in a line it could not read has not shown the
// line is harmless, so ReadGit and Scan report that case apart from "nothing
// found": ReadGit as GitUnread (the grammar cannot tell where the subcommand
// starts) or GitPrints (a global option makes git print and exit), and Scan as
// a non-nil Problem. Each consumer's answer for it is listed here, with the
// test that pins it where one exists.
//
// For GitUnread and GitPrints:
//
//   - command-guardian clean and reset: the rules do not run, because they
//     read only a line read to its verb, so such a line passes them.
//     TestGitUnreadablePosture pins it.
//   - command-guardian hook bypass: the -c and --config-env specs are still
//     read, through ConfigSpecs and its lenient walk, so a hooks-path override
//     before an unreadable verb or past an unknown option is still denied.
//     TestGitUnreadablePosture pins it.
//   - command-guardian gh blanking: the commit message is not blanked, so it
//     stays visible to the gh rules. A line read to its verb is blanked as
//     before.
//   - command-guardian redaction: the line is redacted whenever words follow
//     the point where the reading stopped, so a threat match in it is not
//     echoed.
//   - command-guardian commit heredoc and git grep data: not eligible, because
//     both need a line read to its verb.
//   - secrets-guardian git show: no object paths are named, so the line is not
//     read as a credential read. TestRunGitShowUnreadablePosture pins it.
//   - script proof operand rule: protected, so a non-literal operand of the
//     line must be proven. TestScriptOperandUnreadableGitPosture pins it.
//   - script proof predecessor writer: a writer when words are left over after
//     the walk stopped, since git may still run one of them as a writing
//     subcommand; with nothing left it runs no subcommand.
//
// For a Scan Problem:
//
//   - release-guardian: deny with the matcher's own message for the first
//     unreadable word, byte for byte. TestReleaseScanPosture pins it.
//   - secrets-guardian options: ambiguous. A word that may hide structured
//     Secret output ends in a deny, and a line whose output is only a name
//     passes. TestSecretsScanPosture pins it.
//   - command-guardian curl upload: the unreadable word is skipped and the scan
//     continues, so a later upload option still denies. TestCurlScanPosture
//     pins it.
//
// # Shared kubectl and helm grammars
//
// KubectlGlobalSpec, KubectlSubcommandSpec, HelmGlobalSpec, and
// HelmSubcommandSpec provide prebuilt, exact-case option grammars with no
// traits set, based on kubectl v1.32 and helm v3.17. Several compatibility
// flags outside strict baseline sets are retained across the tables: --kuberc
// (Kubernetes v1.33 alpha), -v (short verbosity alias), --prune-whitelist
// (deprecated apply alias), and --revision (rollout undo alias) on kubectl,
// along with --content-cache (Helm v4), --repository (legacy --repo alias),
// and --release-name (ArityValue) on helm.
//
// Neither --help nor -h appears as a row in any kubectl or helm spec. That
// omission ensures unconsumed help flags arrive as RoleUnknown so each guard's
// help scanner handles them explicitly, while help-shaped words taken by a
// preceding value option (such as --raw --help, -f --help, or -r --help)
// arrive as RoleValue.
//
// On both kubectl mutation subcommands and helm subcommands, --dry-run is
// ArityOptional with empty Spellings (matching spf13/pflag NoOptDefVal), so
// --dry-run accepts a value only in attached --dry-run=<mode> form and never
// consumes a space-separated word (such as false, client, -f, --set, or
// --help). Kubectl's --cascade on apply, delete, and replace uses the same
// ArityOptional empty-Spellings shape (matching kubectl v1.32's
// NoOptDefVal="background") so bare --cascade never swallows a following flag. Because Spellings is empty, Scan.Flag("--dry-run", "") yields
// FlagFalse only for attached --dry-run=false, FlagTrue for attached
// --dry-run=true or a trailing bare --dry-run, and FlagUnknown for attached
// --dry-run=client/server or a bare --dry-run followed by another word;
// callers that recognize explicit dry-run modes inspect arg.Joined and
// arg.Value directly.
//
// Consumer contract for the shared kubectl and helm grammars:
//
//   - release-guardian: scans exact-case with AttachedShort (no FoldNames;
//     kubectl create keeps -r as ArityValue and -R as ArityFlag), stops option
//     reading at --, and fails closed on safety exemptions whenever a scan
//     encounters RoleUnknown or a missing option value (checked via
//     Scan.MissingValue even when an earlier NotLiteral or UnknownOption
//     occupied Scan.Problem).
//   - secrets-guardian: applies FoldNames, ReadNonLiteral, and AttachedShort
//     to kubectl global, get, and config view specs and to helm global,
//     install, and upgrade specs; keeps conservative post-`--` scanning for
//     kubectl raw, get, and resource lookups (using Spec.OptionArity where
//     Scan.Problem is not retained across --); allows kubectl get calls to
//     pass when outputModeScan confirms the default redacted table, -o name,
//     or -o wide; fails closed on safety exemptions on RoleUnknown or a
//     missing option value; and relies on empty-Spellings helm --dry-run so
//     space-separated --dry-run false is not consumed as a flag value and
//     only attached --dry-run=false disables dry-run.
package argv
