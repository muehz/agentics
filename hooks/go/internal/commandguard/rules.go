package commandguard

import "github.com/muehz/agentics/hooks/go/internal/settings"

// ruleID names one rule inside the package. It is never rendered: the deny
// reason, the context message, and the log carry the category, severity,
// match, and suggestion, so renaming an id changes no output.
type ruleID string

// commandPolicy selects either fixed safety or one command setting. Zero
// is invalid so an omitted policy cannot silently become fixed safety.
type commandPolicy uint8

const (
	policyFixed commandPolicy = iota + 1
	policyDraftPRs
	policyBlockPackagePublish
	policyBlockReviewThreadChanges
	policyBlockSecurityAlertDismissal
	policyCommandReformulation
)

// setting reports the key and whether the choice is valid. A valid empty
// key identifies fixed safety and requires no settings read.
func (p commandPolicy) setting() (settings.Key, bool) {
	switch p {
	case policyFixed:
		return "", true
	case policyDraftPRs:
		return settings.DraftPRs, true
	case policyBlockPackagePublish:
		return settings.BlockPackagePublish, true
	case policyBlockReviewThreadChanges:
		return settings.BlockReviewThreadChanges, true
	case policyBlockSecurityAlertDismissal:
		return settings.BlockSecurityAlertDismissal, true
	case policyCommandReformulation:
		return settings.CommandReformulation, true
	default:
		return "", false
	}
}

// rule is the identity of one detection: what it reports and which setting,
// if any, may switch it off. A detection's suggestion and regex are
// presentation; the rule is what a setting governs and what a dedupe keys on.
type rule struct {
	id       ruleID
	category string
	severity commandSeverity
	policy   commandPolicy
}

// The parsed rules: detections an invocation-aware check reports.
var (
	ruleSettingsFileEdit      = rule{id: "settings-file-edit", category: settingsEditCategory, severity: severityCritical, policy: policyFixed}
	ruleGitHookFileEdit       = rule{id: "git-hook-file-edit", category: hookEditCategory, severity: severityHigh, policy: policyFixed}
	ruleUnclassifiedTaskInput = rule{id: "unclassified-task-input", category: unclassifiedTaskInputCategory, severity: severityHigh, policy: policyFixed}

	// ruleUninspectableInvocation is a command line the parser refused, so the
	// guard cannot read what it runs.
	ruleUninspectableInvocation = rule{id: "uninspectable-invocation", category: "command_parse_limit", severity: severityHigh, policy: policyFixed}

	ruleGitClean            = rule{id: "git-clean", category: "destructive_git_ops", severity: severityHigh, policy: policyFixed}
	ruleGitResetHard        = rule{id: "git-reset-hard", category: "destructive_git_ops", severity: severityHigh, policy: policyFixed}
	ruleConfirmedHookBypass = rule{id: "git-hook-bypass", category: "git_hook_bypass", severity: severityHigh, policy: policyFixed}

	// The four unknown hook effects: a Git invocation whose hook behaviour the
	// guard cannot settle, each named by what hides it.
	ruleUnknownHookPowerShellEnvironment = rule{id: "unknown-hook-effect-powershell-environment", category: "command_parse_limit", severity: severityHigh, policy: policyFixed}
	ruleUnknownHookAlternateConfig       = rule{id: "unknown-hook-effect-alternate-config", category: "command_parse_limit", severity: severityHigh, policy: policyFixed}
	ruleUnknownHookMutation              = rule{id: "unknown-hook-effect-mutation", category: "command_parse_limit", severity: severityHigh, policy: policyFixed}
	ruleUnknownHookEffect                = rule{id: "unknown-hook-effect", category: "command_parse_limit", severity: severityHigh, policy: policyFixed}

	ruleBroadRemoveItem    = rule{id: "broad-remove-item", category: "destructive_file_ops", severity: severityCritical, policy: policyFixed}
	ruleBroadRm            = rule{id: "broad-rm", category: "destructive_file_ops", severity: severityCritical, policy: policyFixed}
	ruleTargetedRmAdvice   = rule{id: "targeted-rm-advice", category: "command_reformulation", severity: severityInfo, policy: policyCommandReformulation}
	ruleBroadFindDelete    = rule{id: "broad-find-delete", category: "destructive_file_ops", severity: severityHigh, policy: policyFixed}
	ruleFindDeleteAdvice   = rule{id: "find-delete-advice", category: "command_reformulation", severity: severityInfo, policy: policyCommandReformulation}
	ruleWorldWritableChmod = rule{id: "world-writable-chmod", category: "permission_abuse", severity: severityHigh, policy: policyFixed}

	// ruleProtectedDeletion removes a .env file or a .git directory named by a
	// literal operand; ruleUninspectableDeletion is a deletion whose operands
	// or options the guard cannot read.
	ruleProtectedDeletion     = rule{id: "protected-deletion", category: "destructive_file_ops", severity: severityCritical, policy: policyFixed}
	ruleUninspectableDeletion = rule{id: "uninspectable-deletion", category: "command_parse_limit", severity: severityHigh, policy: policyFixed}

	ruleDownloadExecute    = rule{id: "download-execute", category: "network_exfiltration", severity: severityCritical, policy: policyFixed}
	rulePowerShellDownload = rule{id: "powershell-download", category: "network_exfiltration", severity: severityCritical, policy: policyFixed}
	ruleFileUpload         = rule{id: "file-upload", category: "network_exfiltration", severity: severityHigh, policy: policyFixed}

	ruleDestructiveSQL       = rule{id: "destructive-sql", category: "database_destruction", severity: severityCritical, policy: policyFixed}
	ruleScriptCallerArgument = rule{id: "script-caller-argument", category: "command_parse_limit", severity: severityHigh, policy: policyFixed}

	// The four gh verbs that publish a pull request. Each is one rule, which
	// both the regex reading and the parsed reading of the verb report.
	ruleGhPrCreate    = rule{id: "gh-pr-create", category: "unsafe_publication", severity: severityHigh, policy: policyDraftPRs}
	ruleGhPrReady     = rule{id: "gh-pr-ready", category: "unsafe_publication", severity: severityHigh, policy: policyDraftPRs}
	ruleGhStackSubmit = rule{id: "gh-stack-submit", category: "unsafe_publication", severity: severityHigh, policy: policyDraftPRs}
	ruleGhStackLink   = rule{id: "gh-stack-link", category: "unsafe_publication", severity: severityHigh, policy: policyDraftPRs}

	// Fixed safety for gh repository deletion: ungoverned, matching
	// ruleMCPDeleteRepository in category and severity.
	ruleGhRepoDelete = rule{id: "gh-repo-delete", category: "destructive_git_ops", severity: severityCritical, policy: policyFixed}

	ruleNpmPublish = rule{id: "npm-publish", category: "system_danger", severity: severityHigh, policy: policyBlockPackagePublish}

	// ruleNonLiteralNuGet is a NuGet operation the guard cannot name. It stays
	// ungoverned: switching package publication off must not also let an
	// unreadable invocation through.
	ruleNonLiteralNuGet = rule{id: "non-literal-nuget", category: "unsafe_publication", severity: severityHigh, policy: policyFixed}
	ruleNuGetPublish    = rule{id: "nuget-publish", category: "unsafe_publication", severity: severityHigh, policy: policyBlockPackagePublish}

	// The gated GitHub MCP tools, one rule per entry of mcpRules.
	ruleMCPCreatePullRequest     = rule{id: "mcp-create-pull-request", category: "unsafe_publication", severity: severityHigh, policy: policyDraftPRs}
	ruleMCPUpdatePullRequest     = rule{id: "mcp-update-pull-request", category: "unsafe_publication", severity: severityHigh, policy: policyDraftPRs}
	ruleMCPDraftState            = rule{id: "mcp-update-pull-request-draft-state", category: "unsafe_publication", severity: severityHigh, policy: policyDraftPRs}
	ruleMCPDeleteRepository      = rule{id: "mcp-delete-repository", category: "destructive_git_ops", severity: severityCritical, policy: policyFixed}
	ruleMCPResolveReviewThread   = rule{id: "mcp-resolve-review-thread", category: "unsafe_finding_disposal", severity: severityHigh, policy: policyBlockReviewThreadChanges}
	ruleMCPUnresolveReviewThread = rule{id: "mcp-unresolve-review-thread", category: "unsafe_finding_disposal", severity: severityHigh, policy: policyBlockReviewThreadChanges}
)

// The bank rules: one per row of buildThreatPatterns, in row order.
var (
	ruleBankRmRfRoot       = rule{id: "bank-rm-rf-root", category: "destructive_file_ops", severity: severityCritical, policy: policyFixed}
	ruleBankRmRfHome       = rule{id: "bank-rm-rf-home", category: "destructive_file_ops", severity: severityCritical, policy: policyFixed}
	ruleBankRmRfCurrentDir = rule{id: "bank-rm-rf-current-dir", category: "destructive_file_ops", severity: severityCritical, policy: policyFixed}
	ruleBankRmRfParentDir  = rule{id: "bank-rm-rf-parent-dir", category: "destructive_file_ops", severity: severityCritical, policy: policyFixed}
	ruleBankEnvDeletion    = rule{id: "bank-env-deletion", category: "destructive_file_ops", severity: severityCritical, policy: policyFixed}
	ruleBankGitDirDeletion = rule{id: "bank-git-dir-deletion", category: "destructive_file_ops", severity: severityCritical, policy: policyFixed}

	ruleBankDropTable           = rule{id: "bank-drop-table", category: "database_destruction", severity: severityCritical, policy: policyFixed}
	ruleBankDropDatabase        = rule{id: "bank-drop-database", category: "database_destruction", severity: severityCritical, policy: policyFixed}
	ruleBankTruncateTable       = rule{id: "bank-truncate-table", category: "database_destruction", severity: severityCritical, policy: policyFixed}
	ruleBankUnboundedDeleteFrom = rule{id: "bank-unbounded-delete-from", category: "database_destruction", severity: severityHigh, policy: policyFixed}

	ruleBankChmod777          = rule{id: "bank-chmod-777", category: "permission_abuse", severity: severityHigh, policy: policyFixed}
	ruleBankRecursiveChmod777 = rule{id: "bank-recursive-chmod-777", category: "permission_abuse", severity: severityHigh, policy: policyFixed}

	ruleBankCurlPipeBash   = rule{id: "bank-curl-pipe-bash", category: "network_exfiltration", severity: severityCritical, policy: policyFixed}
	ruleBankWgetPipeShell  = rule{id: "bank-wget-pipe-shell", category: "network_exfiltration", severity: severityCritical, policy: policyFixed}
	ruleBankCurlDataUpload = rule{id: "bank-curl-data-upload", category: "network_exfiltration", severity: severityHigh, policy: policyFixed}

	ruleBankSudo       = rule{id: "bank-sudo", category: "system_danger", severity: severityHigh, policy: policyFixed}
	ruleBankNpmPublish = rule{id: "bank-npm-publish", category: "system_danger", severity: severityHigh, policy: policyBlockPackagePublish}

	ruleBankRdDriveRoot  = rule{id: "bank-rd-drive-root", category: "destructive_file_ops", severity: severityCritical, policy: policyFixed}
	ruleBankDelDriveRoot = rule{id: "bank-del-drive-root", category: "destructive_file_ops", severity: severityCritical, policy: policyFixed}
	ruleBankFormatVolume = rule{id: "bank-format-volume", category: "destructive_file_ops", severity: severityCritical, policy: policyFixed}
	ruleBankClearDisk    = rule{id: "bank-clear-disk", category: "destructive_file_ops", severity: severityCritical, policy: policyFixed}
	ruleBankFormatDrive  = rule{id: "bank-format-drive", category: "destructive_file_ops", severity: severityCritical, policy: policyFixed}

	ruleBankRegDeleteMachineKey        = rule{id: "bank-reg-delete-machine-key", category: "registry_destruction", severity: severityCritical, policy: policyFixed}
	ruleBankRemoveRegistryKey          = rule{id: "bank-remove-registry-key", category: "registry_destruction", severity: severityCritical, policy: policyFixed}
	ruleBankRemoveMachineRegistryValue = rule{id: "bank-remove-machine-registry-value", category: "registry_destruction", severity: severityCritical, policy: policyFixed}

	ruleBankServiceDelete = rule{id: "bank-service-delete", category: "service_disruption", severity: severityCritical, policy: policyFixed}

	ruleBankAddLocalAdministrator = rule{id: "bank-add-local-administrator", category: "permission_abuse", severity: severityCritical, policy: policyFixed}
	ruleBankAddUser               = rule{id: "bank-add-user", category: "permission_abuse", severity: severityHigh, policy: policyFixed}
	ruleBankDisableFirewall       = rule{id: "bank-disable-firewall", category: "permission_abuse", severity: severityHigh, policy: policyFixed}
	ruleBankSystemExecutionPolicy = rule{id: "bank-system-execution-policy", category: "permission_abuse", severity: severityHigh, policy: policyFixed}
	ruleBankFullControlGrant      = rule{id: "bank-full-control-grant", category: "permission_abuse", severity: severityHigh, policy: policyFixed}

	ruleBankInvokeExpressionDownload = rule{id: "bank-invoke-expression-download", category: "network_exfiltration", severity: severityCritical, policy: policyFixed}

	ruleBankBootConfiguration = rule{id: "bank-boot-configuration", category: "system_danger", severity: severityCritical, policy: policyFixed}
	ruleBankDisableComputer   = rule{id: "bank-disable-computer", category: "system_danger", severity: severityCritical, policy: policyFixed}
	ruleBankForceRestart      = rule{id: "bank-force-restart", category: "system_danger", severity: severityCritical, policy: policyFixed}
	ruleBankForceShutdown     = rule{id: "bank-force-shutdown", category: "system_danger", severity: severityCritical, policy: policyFixed}

	ruleBankResolveReviewThread  = rule{id: "bank-resolve-review-thread", category: "unsafe_finding_disposal", severity: severityHigh, policy: policyBlockReviewThreadChanges}
	ruleBankAlertDismissedState  = rule{id: "bank-alert-dismissed-state", category: "unsafe_finding_disposal", severity: severityHigh, policy: policyBlockSecurityAlertDismissal}
	ruleBankAlertDismissedReason = rule{id: "bank-alert-dismissed-reason", category: "unsafe_finding_disposal", severity: severityHigh, policy: policyBlockSecurityAlertDismissal}

	ruleBankFindExecGrep     = rule{id: "bank-find-exec-grep", category: "command_reformulation", severity: severityInfo, policy: policyCommandReformulation}
	ruleBankFindExecCat      = rule{id: "bank-find-exec-cat", category: "command_reformulation", severity: severityInfo, policy: policyCommandReformulation}
	ruleBankFindExecWc       = rule{id: "bank-find-exec-wc", category: "command_reformulation", severity: severityInfo, policy: policyCommandReformulation}
	ruleBankFindExecHead     = rule{id: "bank-find-exec-head", category: "command_reformulation", severity: severityInfo, policy: policyCommandReformulation}
	ruleBankFindExecSed      = rule{id: "bank-find-exec-sed", category: "command_reformulation", severity: severityInfo, policy: policyCommandReformulation}
	ruleBankFindDelete       = rule{id: "bank-find-delete", category: "command_reformulation", severity: severityInfo, policy: policyCommandReformulation}
	ruleBankRecursiveForceRm = rule{id: "bank-recursive-force-rm", category: "command_reformulation", severity: severityInfo, policy: policyCommandReformulation}
)

// declaredRules is every rule the package can report, parsed and bank alike.
// TestRuleTableIsClosed requires each bank row's rule to be listed here.
var declaredRules = []rule{
	ruleSettingsFileEdit,
	ruleGitHookFileEdit,
	ruleUnclassifiedTaskInput,
	ruleUninspectableInvocation,
	ruleGitClean,
	ruleGitResetHard,
	ruleConfirmedHookBypass,
	ruleUnknownHookPowerShellEnvironment,
	ruleUnknownHookAlternateConfig,
	ruleUnknownHookMutation,
	ruleUnknownHookEffect,
	ruleBroadRemoveItem,
	ruleBroadRm,
	ruleTargetedRmAdvice,
	ruleBroadFindDelete,
	ruleFindDeleteAdvice,
	ruleWorldWritableChmod,
	ruleProtectedDeletion,
	ruleUninspectableDeletion,
	ruleDownloadExecute,
	rulePowerShellDownload,
	ruleFileUpload,
	ruleDestructiveSQL,
	ruleScriptCallerArgument,
	ruleGhPrCreate,
	ruleGhPrReady,
	ruleGhStackSubmit,
	ruleGhStackLink,
	ruleGhRepoDelete,
	ruleNpmPublish,
	ruleNonLiteralNuGet,
	ruleNuGetPublish,
	ruleMCPCreatePullRequest,
	ruleMCPUpdatePullRequest,
	ruleMCPDraftState,
	ruleMCPDeleteRepository,
	ruleMCPResolveReviewThread,
	ruleMCPUnresolveReviewThread,

	ruleBankRmRfRoot,
	ruleBankRmRfHome,
	ruleBankRmRfCurrentDir,
	ruleBankRmRfParentDir,
	ruleBankEnvDeletion,
	ruleBankGitDirDeletion,
	ruleBankDropTable,
	ruleBankDropDatabase,
	ruleBankTruncateTable,
	ruleBankUnboundedDeleteFrom,
	ruleBankChmod777,
	ruleBankRecursiveChmod777,
	ruleBankCurlPipeBash,
	ruleBankWgetPipeShell,
	ruleBankCurlDataUpload,
	ruleBankSudo,
	ruleBankNpmPublish,
	ruleBankRdDriveRoot,
	ruleBankDelDriveRoot,
	ruleBankFormatVolume,
	ruleBankClearDisk,
	ruleBankFormatDrive,
	ruleBankRegDeleteMachineKey,
	ruleBankRemoveRegistryKey,
	ruleBankRemoveMachineRegistryValue,
	ruleBankServiceDelete,
	ruleBankAddLocalAdministrator,
	ruleBankAddUser,
	ruleBankDisableFirewall,
	ruleBankSystemExecutionPolicy,
	ruleBankFullControlGrant,
	ruleBankInvokeExpressionDownload,
	ruleBankBootConfiguration,
	ruleBankDisableComputer,
	ruleBankForceRestart,
	ruleBankForceShutdown,
	ruleBankResolveReviewThread,
	ruleBankAlertDismissedState,
	ruleBankAlertDismissedReason,
	ruleBankFindExecGrep,
	ruleBankFindExecCat,
	ruleBankFindExecWc,
	ruleBankFindExecHead,
	ruleBankFindExecSed,
	ruleBankFindDelete,
	ruleBankRecursiveForceRm,
}
