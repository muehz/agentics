package commandguard

import "github.com/muehz/agentics/hooks/go/internal/settings"

// ruleID names one rule inside the package. It is never rendered: the deny
// reason, the context message, and the log carry the category, severity,
// match, and suggestion, so renaming an id changes no output.
type ruleID string

// rule is the identity of one detection: what it reports and which setting,
// if any, may switch it off. A detection's suggestion and regex are
// presentation; the rule is what a setting governs and what a dedupe keys on.
//
// governed is true exactly when policy names a setting. A rule with no policy
// is fixed safety, and no setting can switch it off.
type rule struct {
	id       ruleID
	category string
	severity commandSeverity
	policy   settings.Key
	governed bool
}

// The parsed rules: detections an invocation-aware check reports.
var (
	ruleSettingsFileEdit      = rule{id: "settings-file-edit", category: settingsEditCategory, severity: severityCritical}
	ruleGitHookFileEdit       = rule{id: "git-hook-file-edit", category: hookEditCategory, severity: severityHigh}
	ruleUnclassifiedTaskInput = rule{id: "unclassified-task-input", category: unclassifiedTaskInputCategory, severity: severityHigh}

	// ruleUninspectableInvocation is a command line the parser refused, so the
	// guard cannot read what it runs.
	ruleUninspectableInvocation = rule{id: "uninspectable-invocation", category: "command_parse_limit", severity: severityHigh}

	ruleGitClean            = rule{id: "git-clean", category: "destructive_git_ops", severity: severityHigh}
	ruleGitResetHard        = rule{id: "git-reset-hard", category: "destructive_git_ops", severity: severityHigh}
	ruleConfirmedHookBypass = rule{id: "git-hook-bypass", category: "git_hook_bypass", severity: severityHigh}

	// The four unknown hook effects: a Git invocation whose hook behaviour the
	// guard cannot settle, each named by what hides it.
	ruleUnknownHookPowerShellEnvironment = rule{id: "unknown-hook-effect-powershell-environment", category: "command_parse_limit", severity: severityHigh}
	ruleUnknownHookAlternateConfig       = rule{id: "unknown-hook-effect-alternate-config", category: "command_parse_limit", severity: severityHigh}
	ruleUnknownHookMutation              = rule{id: "unknown-hook-effect-mutation", category: "command_parse_limit", severity: severityHigh}
	ruleUnknownHookEffect                = rule{id: "unknown-hook-effect", category: "command_parse_limit", severity: severityHigh}

	ruleBroadRemoveItem    = rule{id: "broad-remove-item", category: "destructive_file_ops", severity: severityCritical}
	ruleBroadRm            = rule{id: "broad-rm", category: "destructive_file_ops", severity: severityCritical}
	ruleTargetedRmAdvice   = rule{id: "targeted-rm-advice", category: "command_reformulation", severity: severityInfo, policy: settings.CommandReformulation, governed: true}
	ruleBroadFindDelete    = rule{id: "broad-find-delete", category: "destructive_file_ops", severity: severityHigh}
	ruleFindDeleteAdvice   = rule{id: "find-delete-advice", category: "command_reformulation", severity: severityInfo, policy: settings.CommandReformulation, governed: true}
	ruleWorldWritableChmod = rule{id: "world-writable-chmod", category: "permission_abuse", severity: severityHigh}

	// ruleProtectedDeletion removes a .env file or a .git directory named by a
	// literal operand; ruleUninspectableDeletion is a deletion whose operands
	// or options the guard cannot read.
	ruleProtectedDeletion     = rule{id: "protected-deletion", category: "destructive_file_ops", severity: severityCritical}
	ruleUninspectableDeletion = rule{id: "uninspectable-deletion", category: "command_parse_limit", severity: severityHigh}

	ruleDownloadExecute    = rule{id: "download-execute", category: "network_exfiltration", severity: severityCritical}
	rulePowerShellDownload = rule{id: "powershell-download", category: "network_exfiltration", severity: severityCritical}
	ruleFileUpload         = rule{id: "file-upload", category: "network_exfiltration", severity: severityHigh}

	ruleDestructiveSQL       = rule{id: "destructive-sql", category: "database_destruction", severity: severityCritical}
	ruleScriptCallerArgument = rule{id: "script-caller-argument", category: "command_parse_limit", severity: severityHigh}

	// The four gh verbs that publish a pull request. Each is one rule, which
	// both the regex reading and the parsed reading of the verb report.
	ruleGhPrCreate    = rule{id: "gh-pr-create", category: "unsafe_publication", severity: severityHigh, policy: settings.DraftPRs, governed: true}
	ruleGhPrReady     = rule{id: "gh-pr-ready", category: "unsafe_publication", severity: severityHigh, policy: settings.DraftPRs, governed: true}
	ruleGhStackSubmit = rule{id: "gh-stack-submit", category: "unsafe_publication", severity: severityHigh, policy: settings.DraftPRs, governed: true}
	ruleGhStackLink   = rule{id: "gh-stack-link", category: "unsafe_publication", severity: severityHigh, policy: settings.DraftPRs, governed: true}

	// Fixed safety for gh repository deletion: ungoverned, matching
	// ruleMCPDeleteRepository in category and severity.
	ruleGhRepoDelete = rule{id: "gh-repo-delete", category: "destructive_git_ops", severity: severityCritical}

	ruleNpmPublish = rule{id: "npm-publish", category: "system_danger", severity: severityHigh, policy: settings.BlockPackagePublish, governed: true}

	// ruleNonLiteralNuGet is a NuGet operation the guard cannot name. It stays
	// ungoverned: switching package publication off must not also let an
	// unreadable invocation through.
	ruleNonLiteralNuGet = rule{id: "non-literal-nuget", category: "unsafe_publication", severity: severityHigh}
	ruleNuGetPublish    = rule{id: "nuget-publish", category: "unsafe_publication", severity: severityHigh, policy: settings.BlockPackagePublish, governed: true}

	// The gated GitHub MCP tools, one rule per entry of mcpRules.
	ruleMCPCreatePullRequest     = rule{id: "mcp-create-pull-request", category: "unsafe_publication", severity: severityHigh, policy: settings.DraftPRs, governed: true}
	ruleMCPUpdatePullRequest     = rule{id: "mcp-update-pull-request", category: "unsafe_publication", severity: severityHigh, policy: settings.DraftPRs, governed: true}
	ruleMCPDraftState            = rule{id: "mcp-update-pull-request-draft-state", category: "unsafe_publication", severity: severityHigh, policy: settings.DraftPRs, governed: true}
	ruleMCPDeleteRepository      = rule{id: "mcp-delete-repository", category: "destructive_git_ops", severity: severityCritical}
	ruleMCPResolveReviewThread   = rule{id: "mcp-resolve-review-thread", category: "unsafe_finding_disposal", severity: severityHigh, policy: settings.BlockReviewThreadChanges, governed: true}
	ruleMCPUnresolveReviewThread = rule{id: "mcp-unresolve-review-thread", category: "unsafe_finding_disposal", severity: severityHigh, policy: settings.BlockReviewThreadChanges, governed: true}
)

// The bank rules: one per row of buildThreatPatterns, in row order.
var (
	ruleBankRmRfRoot       = rule{id: "bank-rm-rf-root", category: "destructive_file_ops", severity: severityCritical}
	ruleBankRmRfHome       = rule{id: "bank-rm-rf-home", category: "destructive_file_ops", severity: severityCritical}
	ruleBankRmRfCurrentDir = rule{id: "bank-rm-rf-current-dir", category: "destructive_file_ops", severity: severityCritical}
	ruleBankRmRfParentDir  = rule{id: "bank-rm-rf-parent-dir", category: "destructive_file_ops", severity: severityCritical}
	ruleBankEnvDeletion    = rule{id: "bank-env-deletion", category: "destructive_file_ops", severity: severityCritical}
	ruleBankGitDirDeletion = rule{id: "bank-git-dir-deletion", category: "destructive_file_ops", severity: severityCritical}

	ruleBankDropTable           = rule{id: "bank-drop-table", category: "database_destruction", severity: severityCritical}
	ruleBankDropDatabase        = rule{id: "bank-drop-database", category: "database_destruction", severity: severityCritical}
	ruleBankTruncateTable       = rule{id: "bank-truncate-table", category: "database_destruction", severity: severityCritical}
	ruleBankUnboundedDeleteFrom = rule{id: "bank-unbounded-delete-from", category: "database_destruction", severity: severityHigh}

	ruleBankChmod777          = rule{id: "bank-chmod-777", category: "permission_abuse", severity: severityHigh}
	ruleBankRecursiveChmod777 = rule{id: "bank-recursive-chmod-777", category: "permission_abuse", severity: severityHigh}

	ruleBankCurlPipeBash   = rule{id: "bank-curl-pipe-bash", category: "network_exfiltration", severity: severityCritical}
	ruleBankWgetPipeShell  = rule{id: "bank-wget-pipe-shell", category: "network_exfiltration", severity: severityCritical}
	ruleBankCurlDataUpload = rule{id: "bank-curl-data-upload", category: "network_exfiltration", severity: severityHigh}

	ruleBankSudo       = rule{id: "bank-sudo", category: "system_danger", severity: severityHigh}
	ruleBankNpmPublish = rule{id: "bank-npm-publish", category: "system_danger", severity: severityHigh, policy: settings.BlockPackagePublish, governed: true}

	ruleBankRdDriveRoot  = rule{id: "bank-rd-drive-root", category: "destructive_file_ops", severity: severityCritical}
	ruleBankDelDriveRoot = rule{id: "bank-del-drive-root", category: "destructive_file_ops", severity: severityCritical}
	ruleBankFormatVolume = rule{id: "bank-format-volume", category: "destructive_file_ops", severity: severityCritical}
	ruleBankClearDisk    = rule{id: "bank-clear-disk", category: "destructive_file_ops", severity: severityCritical}
	ruleBankFormatDrive  = rule{id: "bank-format-drive", category: "destructive_file_ops", severity: severityCritical}

	ruleBankRegDeleteMachineKey        = rule{id: "bank-reg-delete-machine-key", category: "registry_destruction", severity: severityCritical}
	ruleBankRemoveRegistryKey          = rule{id: "bank-remove-registry-key", category: "registry_destruction", severity: severityCritical}
	ruleBankRemoveMachineRegistryValue = rule{id: "bank-remove-machine-registry-value", category: "registry_destruction", severity: severityCritical}

	ruleBankServiceDelete = rule{id: "bank-service-delete", category: "service_disruption", severity: severityCritical}

	ruleBankAddLocalAdministrator = rule{id: "bank-add-local-administrator", category: "permission_abuse", severity: severityCritical}
	ruleBankAddUser               = rule{id: "bank-add-user", category: "permission_abuse", severity: severityHigh}
	ruleBankDisableFirewall       = rule{id: "bank-disable-firewall", category: "permission_abuse", severity: severityHigh}
	ruleBankSystemExecutionPolicy = rule{id: "bank-system-execution-policy", category: "permission_abuse", severity: severityHigh}
	ruleBankFullControlGrant      = rule{id: "bank-full-control-grant", category: "permission_abuse", severity: severityHigh}

	ruleBankInvokeExpressionDownload = rule{id: "bank-invoke-expression-download", category: "network_exfiltration", severity: severityCritical}

	ruleBankBootConfiguration = rule{id: "bank-boot-configuration", category: "system_danger", severity: severityCritical}
	ruleBankDisableComputer   = rule{id: "bank-disable-computer", category: "system_danger", severity: severityCritical}
	ruleBankForceRestart      = rule{id: "bank-force-restart", category: "system_danger", severity: severityCritical}
	ruleBankForceShutdown     = rule{id: "bank-force-shutdown", category: "system_danger", severity: severityCritical}

	ruleBankResolveReviewThread  = rule{id: "bank-resolve-review-thread", category: "unsafe_finding_disposal", severity: severityHigh, policy: settings.BlockReviewThreadChanges, governed: true}
	ruleBankAlertDismissedState  = rule{id: "bank-alert-dismissed-state", category: "unsafe_finding_disposal", severity: severityHigh, policy: settings.BlockSecurityAlertDismissal, governed: true}
	ruleBankAlertDismissedReason = rule{id: "bank-alert-dismissed-reason", category: "unsafe_finding_disposal", severity: severityHigh, policy: settings.BlockSecurityAlertDismissal, governed: true}

	ruleBankFindExecGrep     = rule{id: "bank-find-exec-grep", category: "command_reformulation", severity: severityInfo, policy: settings.CommandReformulation, governed: true}
	ruleBankFindExecCat      = rule{id: "bank-find-exec-cat", category: "command_reformulation", severity: severityInfo, policy: settings.CommandReformulation, governed: true}
	ruleBankFindExecWc       = rule{id: "bank-find-exec-wc", category: "command_reformulation", severity: severityInfo, policy: settings.CommandReformulation, governed: true}
	ruleBankFindExecHead     = rule{id: "bank-find-exec-head", category: "command_reformulation", severity: severityInfo, policy: settings.CommandReformulation, governed: true}
	ruleBankFindExecSed      = rule{id: "bank-find-exec-sed", category: "command_reformulation", severity: severityInfo, policy: settings.CommandReformulation, governed: true}
	ruleBankFindDelete       = rule{id: "bank-find-delete", category: "command_reformulation", severity: severityInfo, policy: settings.CommandReformulation, governed: true}
	ruleBankRecursiveForceRm = rule{id: "bank-recursive-force-rm", category: "command_reformulation", severity: severityInfo, policy: settings.CommandReformulation, governed: true}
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
