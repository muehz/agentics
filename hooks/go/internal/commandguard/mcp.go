package commandguard

import (
	"github.com/muehz/agentics/hooks/go/internal/toolcall"
	"github.com/muehz/agentics/hooks/go/internal/toolname"
)

// ---------------------------------------------------------------------------
// Publication and destructive gates on GitHub MCP tools
// ---------------------------------------------------------------------------
//
// One policy, two transports. The CLI publication rules above and the rules
// here open the same pull request, so they carry the same category, the same
// severity and the same posture. Only the sentence naming the fix differs,
// because adding a command-line flag is not an action an MCP caller can take.
//
// The rules below read TYPED FIELDS off the decoded tool input, where the CLI
// rules read command text with regexes. That difference is forced, not a
// preference: an MCP call has no command line. `draft` is a JSON boolean, and
// no regex over the stringified payload can tell a `"draft":false` argument
// from the word draft inside a pull request body.
//
// Every rule keys on the tool name's last namespace component, because the
// namespace is the host's choice and differs between hosts; see package
// toolname for why that is a component comparison and not a suffix test.
//
// These rules also cannot be tripped by prose. They read the tool NAME field
// and one typed argument, never scanned text, so a document that names a
// gated tool — this file, or `hooks/REFERENCE.md` — passes.

const mcpDraftEnvelopeSuggestion = "Use a valid JSON object for the GitHub MCP tool arguments so the guard can inspect the draft field."

// recognizedGitHubMCPTools is the closed catalog of github/github-mcp-server
// v1.10.1 base tool names matching skills/gh/references/github-mcp-tools.md:
// all default, consolidated, granular feature-flagged (including
// resolve_review_thread and unresolve_review_thread), and the four remote-only
// tools. Recognized calls are isolated from shell, SQL, and threat-bank scans
// so structured arguments and natural-language prose never trip command rules;
// remote-only tools remain ungated by mcpRules.
var recognizedGitHubMCPTools = map[string]bool{
	"actions_get":                                 true,
	"actions_list":                                true,
	"actions_run_trigger":                         true,
	"add_comment_to_pending_review":               true,
	"add_issue_comment":                           true,
	"add_pull_request_review_comment":             true,
	"add_reply_to_pull_request_comment":           true,
	"assign_copilot_to_issue":                     true,
	"assign_copilot_to_issue_with_intent":         true,
	"create_branch":                               true,
	"create_gist":                                 true,
	"create_issue":                                true,
	"create_or_update_file":                       true,
	"create_pull_request":                         true,
	"create_pull_request_review":                  true,
	"create_pull_request_with_copilot":            true,
	"create_repository":                           true,
	"delete_file":                                 true,
	"delete_pending_pull_request_review":          true,
	"delete_repository":                           true,
	"discussion_comment_write":                    true,
	"dismiss_notification":                        true,
	"fork_repository":                             true,
	"get_code_quality_finding":                    true,
	"get_code_scanning_alert":                     true,
	"get_commit":                                  true,
	"get_copilot_space":                           true,
	"get_dependabot_alert":                        true,
	"get_discussion":                              true,
	"get_discussion_comments":                     true,
	"get_file_contents":                           true,
	"get_gist":                                    true,
	"get_global_security_advisory":                true,
	"get_job_logs":                                true,
	"get_label":                                   true,
	"get_latest_release":                          true,
	"get_me":                                      true,
	"get_notification_details":                    true,
	"get_release_by_tag":                          true,
	"get_repository_tree":                         true,
	"get_secret_scanning_alert":                   true,
	"get_tag":                                     true,
	"get_team_members":                            true,
	"get_teams":                                   true,
	"github_support_docs_search":                  true,
	"issue_read":                                  true,
	"issue_write":                                 true,
	"label_write":                                 true,
	"list_branches":                               true,
	"list_code_scanning_alerts":                   true,
	"list_commits":                                true,
	"list_copilot_spaces":                         true,
	"list_dependabot_alerts":                      true,
	"list_discussion_categories":                  true,
	"list_discussions":                            true,
	"list_gists":                                  true,
	"list_global_security_advisories":             true,
	"list_issue_fields":                           true,
	"list_issue_types":                            true,
	"list_issues":                                 true,
	"list_label":                                  true,
	"list_notifications":                          true,
	"list_org_repository_security_advisories":     true,
	"list_pull_requests":                          true,
	"list_releases":                               true,
	"list_repository_collaborators":               true,
	"list_repository_security_advisories":         true,
	"list_secret_scanning_alerts":                 true,
	"list_starred_repositories":                   true,
	"list_tags":                                   true,
	"manage_notification_subscription":            true,
	"manage_repository_notification_subscription": true,
	"mark_all_notifications_read":                 true,
	"merge_pull_request":                          true,
	"projects_get":                                true,
	"projects_list":                               true,
	"projects_write":                              true,
	"pull_request_read":                           true,
	"pull_request_review_write":                   true,
	"push_files":                                  true,
	"request_copilot_review":                      true,
	"request_pull_request_reviewers":              true,
	"resolve_review_thread":                       true,
	"search_code":                                 true,
	"search_commits":                              true,
	"search_issues":                               true,
	"search_orgs":                                 true,
	"search_pull_requests":                        true,
	"search_repositories":                         true,
	"search_users":                                true,
	"set_issue_fields":                            true,
	"star_repository":                             true,
	"sub_issue_write":                             true,
	"submit_pending_pull_request_review":          true,
	"unresolve_review_thread":                     true,
	"unstar_repository":                           true,
	"update_gist":                                 true,
	"update_issue_assignees":                      true,
	"update_issue_body":                           true,
	"update_issue_labels":                         true,
	"update_issue_milestone":                      true,
	"update_issue_state":                          true,
	"update_issue_title":                          true,
	"update_issue_type":                           true,
	"update_pull_request":                         true,
	"update_pull_request_body":                    true,
	"update_pull_request_branch":                  true,
	"update_pull_request_draft_state":             true,
	"update_pull_request_state":                   true,
	"update_pull_request_title":                   true,
}

// isRecognizedGitHubMCPTool reports whether base is in the closed
// github/github-mcp-server v1.10.1 catalog.
func isRecognizedGitHubMCPTool(base string) bool {
	return recognizedGitHubMCPTools[base]
}

// isRecognizedGitHubMCPCall reports whether toolName names a recognized GitHub
// MCP tool rather than a host shell or file-writing tool.
func isRecognizedGitHubMCPCall(toolName string) bool {
	return !toolname.IsShell(toolName) && !toolcall.IsFileWrite(toolName) && isRecognizedGitHubMCPTool(toolname.Base(toolName))
}

// mcpRule is one typed gate on one MCP tool.
type mcpRule struct {
	tool        string
	rule        rule
	suggestion  string
	checksDraft bool

	// denies reports whether a call with validated argument layers must be
	// gated. A nil func denies every call of the tool without requiring
	// ProofLayers.
	denies func(layers []map[string]any) bool
}

// mcpDraftState summarizes the draft key across every validated argument layer.
type mcpDraftState int

const (
	mcpDraftAbsent mcpDraftState = iota
	mcpDraftTrue
	mcpDraftRejected
)

// inspectDraft validates the draft key by key presence across both root and
// value layers. Across the four supported surfaces (Claude Code, Copilot CLI,
// Codex, and Antigravity), hosts either pass tool arguments verbatim at the
// root or wrap them in a value envelope while promoting selected keys. Every
// layer that carries draft must hold literal JSON boolean true; any false,
// non-boolean value (including null), or cross-layer disagreement rejects the
// call so a look-alike or conflicting value cannot vouch for a draft call.
func inspectDraft(layers []map[string]any) mcpDraftState {
	state := mcpDraftAbsent
	for _, layer := range layers {
		raw, present := layer["draft"]
		if !present {
			continue
		}
		val, isBool := raw.(bool)
		if !isBool || !val {
			return mcpDraftRejected
		}
		state = mcpDraftTrue
	}
	return state
}

// draftMustBeTrue denies unless draft is present as literal boolean true with
// no conflicting or non-boolean value across layers.
func draftMustBeTrue(layers []map[string]any) bool {
	return inspectDraft(layers) != mcpDraftTrue
}

// draftFlipsToReady denies whenever draft is present and is not cleanly
// boolean true across every layer.
//
// An ABSENT draft field is not a promotion on update_pull_request: that tool
// carries draft alongside title, body and state, and gating a call that never
// mentions draft would block an ordinary title edit. Tools where draft is the
// whole decision (create_pull_request, update_pull_request_draft_state) use
// draftMustBeTrue instead.
func draftFlipsToReady(layers []map[string]any) bool {
	return inspectDraft(layers) == mcpDraftRejected
}

// mcpRules are the gated GitHub MCP tools, verified against
// github/github-mcp-server v1.10.1.
//
// Deliberately NOT gated, so the reason survives the next reader:
//
//   - The file-deletion tool removes a file by committing the removal to a
//     branch. The commit is in the history and `git revert` undoes it, which
//     makes it ordinary work rather than a human-only action. Gating it would
//     block routine refactors done over MCP, and a guard that blocks ordinary
//     work gets switched off.
//   - The four remote-only tools (including the Copilot pull request tool)
//     are recognized so they skip shell and SQL scans, but stay ungated here:
//     the Copilot pull request tool exists only on the remote server and hands
//     the task to the Copilot coding agent rather than opening a pull request
//     from the session's own changes.
//   - The merge tool: control of merging is left to the repository's own
//     branch protection and review rules, which this hook does not replace.
//     Where a repository has no such rules, or they exempt the caller (an
//     org admin, for example), this hook does not gate the merge.
//   - The state tools close and reopen rather than publish. Closing is
//     reversible, and unsafe_publication is about what cannot be taken back.
var mcpRules = []mcpRule{
	{
		tool:        "create_pull_request",
		rule:        ruleMCPCreatePullRequest,
		suggestion:  mcpCreatePullRequestSuggestion,
		checksDraft: true,
		denies:      draftMustBeTrue,
	},
	{
		tool:        "update_pull_request",
		rule:        ruleMCPUpdatePullRequest,
		suggestion:  mcpUpdatePullRequestSuggestion,
		checksDraft: true,
		denies:      draftFlipsToReady,
	},
	// The granular tool that does nothing but set the draft flag. Unlike
	// update_pull_request it carries no other edit fields, so an absent draft
	// leaves the requested state unknown and denies just like false or a
	// non-boolean value.
	{
		tool:        "update_pull_request_draft_state",
		rule:        ruleMCPDraftState,
		suggestion:  mcpDraftStateSuggestion,
		checksDraft: true,
		denies:      draftMustBeTrue,
	},
	{
		tool: "delete_repository",
		rule: ruleMCPDeleteRepository,
		suggestion: "Do not delete the repository; deletion destroys its issues, pull requests, and history. " +
			"Tell the user that agents cannot delete repositories and ask them to use the repository settings UI if they still want to delete it.",
	},
	// The MCP-native route to the disposal the generic bank gates on the
	// GraphQL mutation name. That row cannot reach these: the tool names are
	// snake_case and share no substring with the camelCase mutation, so
	// without these rows the gate holds on `gh api` and GraphQL passthrough
	// and opens on a direct tool call. Both directions gate, because
	// resolution state is developer-owned either way.
	{
		tool:       "resolve_review_thread",
		rule:       ruleMCPResolveReviewThread,
		suggestion: reviewThreadSuggestion,
	},
	{
		tool:       "unresolve_review_thread",
		rule:       ruleMCPUnresolveReviewThread,
		suggestion: reviewThreadSuggestion,
	},
}

// checkMCP appends at most one threat for a gated MCP tool call.
//
// Draft-checked tools require strict ProofLayers and a non-nil root map so an
// unreadable or nested envelope fails closed as fixed-safety
// command_parse_limit instead of falling through to a governed rule or pass.
// Unconditional gates report their own rule regardless of envelope shape, and
// write_parse_error is ignored because MCP rules never inspect file writes.
//
// The match column carries the tool name AS RECEIVED, namespace included, so
// the diagnostic table and the audit log name the tool the host actually
// offered rather than the bare name the rule matched.
func checkMCP(call toolcall.Call, report reportFunc) {
	toolName := call.Name()
	base := toolname.Base(toolName)
	if base == "" {
		return
	}
	for _, gate := range mcpRules {
		if gate.tool != base {
			continue
		}
		if gate.checksDraft {
			layers, ok := call.ProofLayers()
			if !ok || len(layers) == 0 || layers[0] == nil {
				report(ruleUninspectableInvocation, toolName, mcpDraftEnvelopeSuggestion)
				return
			}
			if !gate.denies(layers) {
				return
			}
		}
		report(gate.rule, toolName, gate.suggestion)
		return
	}
}
