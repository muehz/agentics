# Hook decision domains

This is the compatibility baseline for the hook response path. It covers the neutral contract, hook registry, three
guards, detector input, mode resolution, grouped runner and four provider adapters. It stops at imported parsing,
settings and storage APIs. All paths in the inventory are relative to [internal](internal/).

## Outcome and fold snapshots

[Outcome](internal/contract/outcome.go) has five constructors. `Pass()` and `Continue()` expose `pass` and `continue`
with empty payloads. `Deny("D")`, `Context("C")` and `Error("E")` expose `deny`, `context` and `error` with the supplied
text, including empty text. Their shared `newOutcome` replaces each invalid UTF-8 byte with U+FFFD. `Kind()` remains the
public string view. The zero value has empty kind and payload and fails `Valid()`. An unknown kind or a payload on pass
or continue also fails. There is no external outcome decoder. The runner checks `Valid()` before rendering and
substitutes an error when a handler returns an invalid outcome.

[Render](internal/provider/provider.go) receives the surface's pre-tool event, the indicated outcome and no captured
diagnostics below. Each cell gives exit / stdout / stderr. A dash means zero bytes. Every other stream ends in one LF.
The JSON documents below are compact and have the key order shown.

| Surface     | Pass or continue | Context C       | Deny D             | Error E       |
| ----------- | ---------------- | --------------- | ------------------ | ------------- |
| claude-code | 0 / – / –        | 0 / context / – | 2 / – / D          | 1 / – / E     |
| copilot     | 0 / – / –        | 0 / – / –       | 0 / permission / – | 0 / – / E     |
| codex       | 0 / `{}` / –     | 0 / context / – | 0 / wrapped / –    | 0 / `{}` / E  |
| antigravity | 0 / allow / –    | 0 / allow / –   | 0 / refusal / –    | 0 / allow / E |

| Document   | Bytes before LF                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------------------ |
| context    | `{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"C"}}`                                    |
| permission | `{"permissionDecision":"deny","permissionDecisionReason":"D"}`                                                     |
| wrapped    | `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"D"}}` |
| allow      | `{"decision":"allow"}`                                                                                             |
| refusal    | `{"decision":"deny","reason":"D"}`                                                                                 |

Only errors prefer captured stderr, stripping trailing LFs before adding one. An empty diagnostic and payload use the
adapter's fallback. Copilot spells the event `preToolUse`. A deny on a different event on Copilot, Codex or Antigravity
uses the fault shape with an invalid-outcome diagnostic. Claude's deny is event-independent.

[foldSteps and foldResults](internal/checkrun/fold.go) have different jobs. Step ranks are pass and continue 0, context
1, error 2, deny 3. Start with pass, replace only on a higher rank and join all nonempty payloads in step order with
`\n\n`. These fixtures use the grouped plan.

| Input                                              | Result                                                                                                 |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Continue alone, or no steps                        | `pass`, empty payload                                                                                  |
| Context C, error E, deny D                         | `deny`, `C\n\nE\n\nD`                                                                                  |
| Invalid step, or panic in step labelled test rules | `error`, respectively `rule set returned an invalid outcome` or `test rules panicked`                  |
| Guard check named check returns zero on Codex      | Wrapped deny with reason `[check] core produced an invalid neutral outcome\n\n[check] invalid outcome` |
| Guard error E named guard                          | Deny with `[guard] E\n\n[guard] check failed`. The diagnostic carries both labels as well.             |
| Non-guard error E named advice                     | Context with `[advice] check failed`. Stderr starts with `[advice] E\n\n[advice] check failed\n`.      |
| Context C named commands on Copilot                | Exit 0, empty stdout, stderr `[commands] C\n`                                                          |

A grouped deny or guard fault wins. Other messages become context, in selection order, including duplicates. Ordinary
grouped chatter is dropped. Error and fault diagnostics survive. A single check with invalid output uses the error shape
with `core produced an invalid neutral outcome`. The grouped malformed-input cell denies.

## Severity snapshots

- [Command rules](internal/commandguard/rules.go) construct 84 identities. The 46 positional rows in
  [buildThreatPatterns](internal/commandguard/patterns.go) repeat their rule's category and severity.
  `TestRuleTableIsClosed` checks that agreement, unique IDs, the category set and allowed settings. Bespoke and MCP
  gates pass the rule through `reportFunc` to [record](internal/commandguard/reporting.go).
  [severityRank](internal/commandguard/severity.go) gives `info` 0, `medium` 1, `high` 2 and `critical` 3. The first
  highest rank wins. An unknown string currently ranks 4 as a defensive fallback. Reject unknown or empty inputs at
  conversion during migration. Never silently turn one into advisory.
- Only `info` is advisory. Fixed blockers take precedence over governed blockers when choosing a denial. Warn mode and
  advisory-only results use context. A failed log append preserves a blocking denial and otherwise returns error. The
  diagnostic and [guard.log](../REFERENCE.md) spell the levels exactly as above. For a synthetic finding the JSON threat
  is `{"category":"destructive_file_ops","severity":"critical","match":"sample","suggestion":"stop"}`. The enclosing
  record keys in order are `timestamp`, `event` (`threats_detected`), `mode` (`block` or `warn`), `tool`,
  `threat_count`, `threats` and optional `scripts`. One LF terminates a record.
- [Credential classification](internal/secretsguard/paths.go) constructs 11 map entries, three suffix entries and six
  directory entries. A miss returns the zero value and false. Both `collect` and `collectShell` put `critical` before
  `high`, then sort by path. For example, `- z/.env (dotenv, critical)` precedes `- a/.netrc (netrc, high)`. Script
  origins replace the path with the redacted location. The two levels both block in block mode. Reject other read
  levels, including `medium`, at construction.
- [Pattern.Severity](internal/secretpatterns/patterns.go) is the incoming detector label. The 23 `legacy` calls, one
  `goPattern`, one direct advisory row and eight [mustUpstream](internal/secretpatterns/upstream.go) calls produce 20
  critical, 10 high and three medium rows. `TestTableShape` checks the source vocabulary.
  [scanTexts](internal/secretsguard/secretsguard.go) currently copies it to `writeHit` without runtime validation.
  Require checked conversion there, rejecting unknown and empty labels. Keep detector order and the independent advisory
  bit. Synthetic value `ABCD12345678` displays as `ABCD********`. A medium advisory line reads
  `- INTERNAL_IP_PORT (medium, advisory) ABCD********` for that synthetic hit. A non-advisory medium can block. The
  secret guard reports messages and diagnostics and has no separate severity JSON log.

## Other decisions and review findings

The following choices can currently express inconsistent states. They need review before the final audit. The source
rows below describe the current baseline and grant no exception for an unsafe conversion.

| Owner                                                                   | Construction and consequence                                                                                                                               | Validation and boundary                                                                                                                                                                      |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [checkrun.cell.kind](internal/checkrun/posture.go)                      | The two static plans set error or deny for responseOutcome. A foreign string silently takes the error branch in `cell.outcome`.                            | `TestPostureTableIsClosed` checks kind and response combinations. No runtime kind check protects that conversion. The fold rank map separately keys on public kind strings after validation. |
| [provider.codexPatchWriteState.kind](internal/provider/codex.go)        | `parsePatchWrites` creates add or update state for Codex and Copilot. A different string can miss update checks.                                           | Operation headers are parsed locally. The kind stays internal. Only the resulting writes or parse error reach the guards.                                                                    |
| [commandguard.rule.policy and governed](internal/commandguard/rules.go) | 24 rows pair a settings key with true. The others are fixed. Independent fields allow a populated policy to disagree with the switch.                      | Table closure tests check the pair. `record` consults settings only for governed rules. The key can reach a settings note.                                                                   |
| [secretsguard.mcpReadShape](internal/secretsguard/secretsguard.go)      | The filesystem read table pairs `path` with a single value and `paths` with multiple values. The two columns can disagree.                                 | `typedMCPReadPaths` checks the chosen external field and shape. A bad pair changes which requests are refused.                                                                               |
| [secretsguard search option kind](internal/secretsguard/search_args.go) | `searchLongOption` and `searchShortOption` return a byte. `consume` distinguishes pattern e, file f, filter p and other value v. Boolean b takes no value. | Zero loses the data exemption. Other bytes can be confused with option text. This discriminator stays local.                                                                                 |

The [MCP gate table](internal/commandguard/mcp.go) also sets `checksDraft` and `denies` independently. Three rows
require a predicate and validated argument layers. Three unconditional gates omit both. A true flag with a nil predicate
can panic, and a false flag ignores a supplied predicate. The validated draft state stays internal and the chosen
command rule controls the reported severity.

Two further combinations need review.

- [Release matchers](internal/releaseguard/releaseguard.go), [Azure](internal/releaseguard/azure.go) and
  [orchestrators](internal/releaseguard/orchestrators.go) narrow the verb before building a positional `deployShape`.
  Its operation is interchangeable with the executable and category strings. `inspectDeployExecution` uses the
  lowercased operation to keep the gate for delete, destroy, uninstall and delete-stack. A different spelling can change
  whether a setting may disable the gate. `settle` clears `droppable` for a later destructive or opaque invocation. The
  audit preserves the first reported operation.
- [writeScan](internal/secretsguard/secretsguard.go) represents no match, advisory only or blocking. `scanTexts`
  currently constructs only those three states. Independent flags can express blocking without a finding, which the
  caller would ignore. The selected message reaches context or denial.

## Boundary exceptions

- [surface.ID](internal/surface/surface.go) has four exact spellings. `Parse`, adapter registration and `NewEvent`
  reject an unknown surface. The request, normalized view, registry and provider documents use strings because they
  carry CLI, lookup and host keys. [Selection](internal/hooks/events.go) checks the surface against the normalized
  event. `commands` is a group, and the three guardian hook names resolve through [Lookup](internal/hooks/registry.go).
  Grouped pre-tool accepts no flags. Single dispatch checks block mode. Exit codes 0, 1 and 2 are process output.
  Provider decisions and event names are output-only projections.
- [Fault and response](internal/checkrun/posture.go) are local integer types. The two tables cover 17 faults each.
  `noFault` means success, `faultCount` bounds the array and `responseUnset` fails the closure test. Notice strings
  carry diagnostic text, including joined faults. They have no fixed vocabulary.
- [Mode](internal/guardmode/guardmode.go) is typed. Only exact `true` skips, only `warn` downgrades and an unusable
  nonempty mode warns and blocks. Zero and corrupt modes block. Secret inspection cancellation can force block. Release
  has neither switch. Its deployment category, operation and executable describe the matched command. The
  [audit](internal/releaseguard/auditlog.go) emits `deploy_authorized` or `deploy_parse_limit_authorized` after record
  validation. The environment index names a configured rule.
- Command `ruleID` is an internal key checked for uniqueness. Command categories are a closed reporting set checked by
  the rule table. They do not determine rank. Secret categories select advice with a generic fallback. Detector names,
  tool names, path text, matches, remedies, warning and payload text are open labels or data. Command log category and
  severity strings preserve the JSON schema after the decision.
- Command dispatch flags, heredoc form, Git issue kind, npm option kind, SQL token kind and MCP draft state use separate
  local integer types. Their declarations below name the choices. The owning readers construct them and consume them
  locally. `inspectDraft` rejects conflicting or non-boolean inputs. [SQL dialect](internal/commandguard/sql.go) narrows
  a client name by switch. Unknown tries all dialects. Secret CLI flag and Kubernetes states separate absent, unknown
  and classified results. Placeholder policy distinguishes no exemption from a whole-value exemption. These
  discriminators have no wire field.
- Booleans record predicates, observations or orthogonal switches. For example, both true and false can have been seen
  while reading flags. Marker-only and advisory describe different detector properties. Imported dialect, refusal,
  reason and settings types keep their owners' contracts. Scanner row indices, byte tags and masks address prefilter
  tables and have no outcome representation. Pattern parity tests check those optimizations.

## Reading the inventory

Run `go test -C hooks/go -count=1 ./internal/contract` at the repository root. Review each new field or construction at
the reported file, line and column. Update this document with its owner, allowed choices, rejection and wire behavior.
Do not automatically regenerate the expected values.

The test parses production Go files including platform variants. It checks all struct fields, expanding grouped names in
declaration order. Each row lists a role, qualified type and fields. `data` covers open text, storage, dependencies and
containers whose members have their own rows. `flag` marks predicates. `typed` marks existing domain values, `wire`
marks external representations and `label` marks reporting or identity fields. `migrate` marks the three planned
conversions. `review` marks other combinations needing investigation.

Site rows group syntax occurrences by file and field, constructor or constant. `*N` means N occurrences. An equals sign
records a simple source expression. The scanner follows aliases and named types across files to the declaring struct. It
resolves positional rows and carries element types through nested slices, arrays and maps, including elided pointer
elements and map keys. An unresolved local literal requires an explicit type or a scanner update. The scanner counts
matching selector writes conservatively, including diagnostic `fault` writes. Field counts for migrations allow a raw
value to become a typed expression. The inventory checks syntax and counts. Compilation fixtures, table checks and
runtime snapshots still need to establish type separation, valid combinations and ordering.

## Reviewed fields

```inventory
typed contract.EventParts Surface
data contract.EventParts SessionID TurnID Cwd Runtime ToolName ToolInput NULOnly
wire contract.NeutralEvent Surface
data contract.NeutralEvent SessionID TurnID Cwd Runtime Tool
data contract.NeutralRuntime PluginRoot DataRoot VaultOverride LogRoot
data contract.NeutralTool Name InputRaw decoded decodeErr hasDecoded
data contract.Event present value readErr
data contract.inputScanState hasNUL invalidKeyUTF8 decodeErr estSize
data contract.jsonParser data pos useNumber
migrate contract.Outcome kind
data contract.Outcome payload

data hookspec.Request Context Event Diag Scripts Settings Shared
wire hookspec.Request Provider Hook
data hooks.Step Label
wire hooks.Step Hook
wire hooks.EventCheck Name Guard
data hooks.EventCheck Steps

data checkrun.Stages Lookup Dispatch Normalize Render
data checkrun.eventInput event
typed checkrun.eventInput fault
data checkrun.checkResult check diagnostic fault cleanupPending
typed checkrun.checkResult outcome
data checkrun.boundStep label handler
data checkrun.runnable handler steps
data checkrun.recovered value stack
data checkrun.lazyDiag buf
typed checkrun.cell response
review checkrun.cell kind
data checkrun.cell message fault
flag checkrun.cell formatted showsValue keepChatter guardDenies
data checkrun.plan name cells inputBudget checkBudget grace label join chatterOnValid
data checkrun.posture legacy event checkBudgets

wire provider.antigravityDecision Decision
data provider.antigravityDecision Reason
data provider.claudeContextDocument HookSpecificOutput
wire provider.claudeHookOutput HookEventName
data provider.claudeHookOutput AdditionalContext
review provider.codexPatchWriteState kind
data provider.codexPatchWriteState path added
flag provider.codexPatchWriteState hasHunk hasBody currentHunkHasBody moved
data provider.codexHookSpecificDocument HookSpecificOutput
wire provider.codexContextBody HookEventName
data provider.codexContextBody AdditionalContext
wire provider.codexDenyBody HookEventName PermissionDecision
data provider.codexDenyBody PermissionDecisionReason
wire provider.copilotPermissionDecision PermissionDecision
data provider.copilotPermissionDecision PermissionDecisionReason
wire provider.Rendered Exit
data provider.Rendered Stdout Stderr
data provider.adapter traits normalize render
wire provider.traits name errorExit
data provider.traits label emptyBody failedMessage
flag provider.traits groupedContextOnStderr
data provider.stringSlots buf n

data guardmode.Control Guard SkipVar ModeVar
flag guardmode.Resolution Skipped
typed guardmode.Resolution Mode
data guardmode.Resolution Warning
data commandguard.normalizedFields toolName inputJSON command scanInput logRoot cwd input call
flag commandguard.normalizedFields commandPresent unclassifiedTaskInput
flag commandguard.scanSource promotedCommand
data commandguard.scanSource text command lines
typed commandguard.commitHeredocKey form
data commandguard.commitHeredocKey delim stripTabs
data commandguard.ghVerb pre extract
data commandguard.ghScanner toolName src prepared lines hasGH segments
flag commandguard.booleanFlagState trueSeen falseSeen invalidSeen
data commandguard.ghParsedSubcommand command args globalHelp globalNonLiteral unreadable ok
data commandguard.invMeta exe edit gitSlot
typed commandguard.invMeta flags
data commandguard.runCache invocations metaBuf meta gitReads unionFlags hasOutRedir hasGitEnv
data commandguard.lazyGitPager call loaded value
data commandguard.deleteVerbScan next seen
typed commandguard.gitHookIssue kind
data commandguard.gitHookIssue match rule
data commandguard.mcpRule tool suggestion
typed commandguard.mcpRule rule
review commandguard.mcpRule checksDraft denies
data commandguard.npmCommand subcommand found help dryRun
label commandguard.threatPattern category
migrate commandguard.threatPattern severity
data commandguard.threatPattern re suggestion trimNames gates rule
flag commandguard.threatPattern fallbackOnly superseded
data commandguard.readings texts scriptTexts scanBody redactor gh dataProven invocations
typed commandguard.readings dialect
data commandguard.threat rule match suggestion
typed commandguard.threatReport mode
data commandguard.threatReport diag warning fields redactor redactorReady parsed scanBody scripts
data commandguard.threatReport threats blocking fixedBlocking blockingKeys adviceKeys source resolved
wire commandguard.guardLogRecord Event Mode
data commandguard.guardLogRecord Timestamp Tool ThreatCount Threats Scripts
data commandguard.guardLogScript Path SHA256 Bytes
label commandguard.guardLogThreat Category Severity
data commandguard.guardLogThreat Match Suggestion
label commandguard.rule id category
migrate commandguard.rule severity
typed commandguard.rule policy
review commandguard.rule governed
data commandguard.dataGrammar spec valueNames
data commandguard.ghDataGrammar grammar presence prose
data commandguard.fileEdit alternate targets sources destination
flag commandguard.fileEdit dynamicDir unknown preview recursive force literalPath
data commandguard.sqlToken text depth
typed commandguard.sqlToken kind
data commandguard.sqlCandidate text
typed commandguard.sqlCandidate dialect

data secretsguard.globBudget directories entries matches
data secretsguard.shellGlobContext cwd globReason conditionalCwd groupUnknown cdpath uncertainty
label secretsguard.finding category
migrate secretsguard.finding severity
data secretsguard.finding path origin
label secretsguard.credential category
migrate secretsguard.credential severity
data secretsguard.explicitSuffixes suffix credential
data secretsguard.dirSegments segment credential
data secretsguard.searchArguments patterns joinedPaths
typed secretsguard.searchArguments reason
data secretsguard.searchPath text file data
data secretsguard.writeText path text old
data secretsguard.writeHit name redacted path
migrate secretsguard.writeHit severity
typed secretsguard.writeHit advisory
data secretsguard.writeScan message
review secretsguard.writeScan found blocking
review secretsguard.mcpReadShape field multiple
data secretsguard.shellPath Text Pattern ExpandPattern Cwd GitObject GlobReason Origin
typed secretsguard.shellPath Dialect
data secretsguard.shellInspection Invocations Paths Overrides Scripts Calls
typed secretsguard.shellInspection Reason
data secretsguard.readUncertainty call envLoaded overrides searchLoaded searchConfig cdpathLoaded cdpath globLoaded globOptions
wire secretpatterns.Pattern Severity
typed secretpatterns.Pattern Placeholder Advisory MarkerOnly
data secretpatterns.Pattern Name Source RE SecretGroup Keywords Entropy Allowlist UpstreamID UpstreamCommit
data secretpatterns.Match Pattern Full Secret
data secretpatterns.upstreamRow id source secretGroup entropy keywords allowlist
data secretpatterns.templateBody stop

wire releaseguard.deployRecord Event
data releaseguard.deployRecord Timestamp Tool Executable Operation Category EnvironmentRule Reason Record
data releaseguard.deployShape category executable
review releaseguard.deployShape operation
data releaseguard.inspection shape err rule origin
typed releaseguard.inspection refusal
flag releaseguard.inspection match uninspectable
review releaseguard.inspection droppable
data releaseguard.commandSpecs exact nonLiteral
```

## Construction sites

```inventory
site checkrun/checkrun.go hooks.EventCheck.Name=hook hookspec.Request.Hook=hook hookspec.Request.Provider=name*2
site checkrun/fold.go contract.Context*2 contract.Deny*2 contract.Error contract.Pass*2
site checkrun/fold.go checkrun.stepSeverity.contract.KindPass=0 checkrun.stepSeverity.contract.KindContinue=0 checkrun.stepSeverity.contract.KindContext=1
site checkrun/fold.go checkrun.stepSeverity.contract.KindError=2 checkrun.stepSeverity.contract.KindDeny=3
site checkrun/input.go checkrun.eventInput.fault=faultInputPanic checkrun.eventInput.fault=noFault
site checkrun/input.go assign.fault*3
site checkrun/invoke.go assign.outcome*4 checkrun.checkResult.outcome*3
site checkrun/invoke.go assign.Hook assign.fault*4
site checkrun/posture.go checkrun.cell.kind=contract.KindDeny*8 checkrun.cell.kind=contract.KindError*11
site checkrun/posture.go checkrun.cell.response=responseAbsent*9 checkrun.cell.response=responseOutcome*19
site checkrun/posture.go checkrun.cell.response=responseOwn*3 checkrun.cell.response=responseRejection*2
site checkrun/posture.go checkrun.cell.response=responseUnanswered contract.Deny contract.Error
site checkrun/posture.go fault.faultDispatchRejected fault.faultUnreadableInput fault.faultMalformedPayload
site checkrun/posture.go fault.faultInputDeadline fault.faultInputPanic fault.faultInvalidEvent fault.faultSelection
site checkrun/posture.go fault.faultPipelinePanic fault.faultLookupMiss fault.faultHandlerPanic
site checkrun/posture.go fault.faultInvalidOutcome fault.faultGuardError fault.faultCheckDeadline
site checkrun/posture.go fault.faultCleanupUnacknowledged fault.faultWorkerPanic fault.faultStepPanic
site checkrun/posture.go fault.faultStepInvalid fault.faultCount fault.noFault
site checkrun/posture.go response.responseUnset response.responseAbsent response.responseOutcome
site checkrun/posture.go response.responseOwn response.responseRejection response.responseUnanswered
site commandguard/commandguard.go commandguard.commitHeredocKey.form=form*4 contract.Deny*2 contract.Pass*7
site commandguard/commandguard.go commitHeredocForm.commitFromStdin commitHeredocForm.commitFromSubstitution
site commandguard/dispatch.go commandguard.invMeta.flags=flags
site commandguard/dispatch.go exeFlags.exeGit exeFlags.exeDestructive exeFlags.exeProtectedDel exeFlags.exeSettingsWrite
site commandguard/dispatch.go exeFlags.exeHookEdit exeFlags.exePublication exeFlags.exeSQL exeFlags.exeDownloadProducer
site commandguard/dispatch.go exeFlags.exeCurl exeFlags.exePSDownload exeFlags.exeEnvExport
site commandguard/hookbypass.go commandguard.gitHookIssue.kind=confirmedGitHookBypass
site commandguard/hookbypass.go commandguard.gitHookIssue.kind=unknownGitHookEffect*4
site commandguard/hookbypass.go gitHookIssueKind.noGitHookIssue gitHookIssueKind.confirmedGitHookBypass
site commandguard/hookbypass.go gitHookIssueKind.unknownGitHookEffect
site commandguard/mcp.go mcpDraftState.mcpDraftAbsent mcpDraftState.mcpDraftTrue mcpDraftState.mcpDraftRejected
site commandguard/mcp.go commandguard.mcpRule.rule=ruleMCPCreatePullRequest commandguard.mcpRule.rule=ruleMCPUpdatePullRequest
site commandguard/mcp.go commandguard.mcpRule.rule=ruleMCPDraftState commandguard.mcpRule.rule=ruleMCPDeleteRepository
site commandguard/mcp.go commandguard.mcpRule.rule=ruleMCPResolveReviewThread
site commandguard/mcp.go commandguard.mcpRule.rule=ruleMCPUnresolveReviewThread
site commandguard/mcp.go commandguard.mcpRule.checksDraft=true*3 commandguard.mcpRule.denies=draftMustBeTrue*2
site commandguard/mcp.go commandguard.mcpRule.denies=draftFlipsToReady
site commandguard/npm.go npmOptionKind.npmOptionUnknown npmOptionKind.npmOptionBoolean npmOptionKind.npmOptionValue
site commandguard/npm.go assign.found
site commandguard/patterns.go commandguard.threatPattern.category*46 commandguard.threatPattern.severity*46
site commandguard/readings.go commandguard.readings.dialect=dialect
site commandguard/reporting.go commandguard.guardLogRecord.Event="threats_detected"
site commandguard/reporting.go assign.blocking
site commandguard/reporting.go commandguard.guardLogRecord.Mode=mode commandguard.guardLogThreat.Category
site commandguard/reporting.go commandguard.guardLogThreat.Severity commandguard.threatReport.mode=mode*2
site commandguard/reporting.go contract.Context contract.Deny*2 contract.Error contract.Pass
site commandguard/rules.go commandguard.rule.category*84 commandguard.rule.governed=true*24 commandguard.rule.id*84
site commandguard/rules.go commandguard.rule.policy=settings.BlockPackagePublish*3
site commandguard/rules.go commandguard.rule.policy=settings.BlockReviewThreadChanges*3
site commandguard/rules.go commandguard.rule.policy=settings.BlockSecurityAlertDismissal*2
site commandguard/rules.go commandguard.rule.policy=settings.CommandReformulation*9
site commandguard/rules.go commandguard.rule.policy=settings.DraftPRs*7 commandguard.rule.severity*84
site commandguard/severity.go severityRank*2
site commandguard/sql.go commandguard.sqlCandidate.dialect=dialect commandguard.sqlToken.kind=sqlIdentifier*2
site commandguard/sql.go commandguard.sqlToken.kind=sqlPunctuation*4 commandguard.sqlToken.kind=sqlWord
site commandguard/sql.go sqlTokenKind.sqlWord sqlTokenKind.sqlIdentifier sqlTokenKind.sqlPunctuation
site commandguard/sql.go sqlDialect sqlDialect.sqlUnknown sqlDialect.sqlPostgres sqlDialect.sqlMySQL
site commandguard/sql.go sqlDialect.sqlMariaDB sqlDialect.sqlServer sqlDialect.sqlSQLite
site contract/event.go contract.NeutralEvent.Surface=surfaceName
site contract/outcome.go contract.Outcome.kind*3 newOutcome*3
site contract/outcome.go KindPass="pass" KindContinue="continue" KindDeny="deny" KindContext="context" KindError="error"
site guardmode/guardmode.go guardmode.Resolution.Mode=Block*3 guardmode.Resolution.Mode=Warn
site guardmode/guardmode.go Mode.Block Mode.Warn
site hooks/events.go hooks.EventCheck.Guard=true*2 hooks.EventCheck.Name="commands"
site hooks/events.go hooks.EventCheck.Name="secrets-guardian" hooks.Step.Hook="command-guardian"
site hooks/events.go hooks.Step.Hook="release-guardian"
site hookspec/hookspec.go ExitOK=0 ExitUsage=1 ExitDeny=2
site provider/antigravity.go contract.EventParts.Surface=surface.Antigravity provider.Rendered.Exit=hookspec.ExitOK
site provider/antigravity.go provider.antigravityDecision.Decision="deny" provider.traits.errorExit=hookspec.ExitOK
site provider/antigravity.go provider.traits.name
site provider/argv.go provider.Rendered.Exit=t.errorExit
site provider/claude_code.go contract.EventParts.Surface=surface.ClaudeCode provider.Rendered.Exit=hookspec.ExitDeny
site provider/claude_code.go provider.Rendered.Exit=hookspec.ExitOK
site provider/claude_code.go provider.claudeHookOutput.HookEventName=providerEvent
site provider/claude_code.go provider.traits.errorExit=hookspec.ExitUsage provider.traits.name
site provider/codex.go contract.EventParts.Surface=surface.Codex provider.Rendered.Exit=hookspec.ExitOK*2
site provider/codex.go provider.codexContextBody.HookEventName=providerEvent
site provider/codex.go provider.codexDenyBody.HookEventName=providerEvent
site provider/codex.go provider.codexDenyBody.PermissionDecision="deny" provider.codexPatchWriteState.kind="add"
site provider/codex.go provider.codexPatchWriteState.kind="update" provider.traits.errorExit=hookspec.ExitOK
site provider/codex.go provider.traits.name
site provider/copilot.go contract.EventParts.Surface=surface.Copilot provider.Rendered.Exit=hookspec.ExitOK
site provider/copilot.go provider.copilotPermissionDecision.PermissionDecision="deny"
site provider/copilot.go provider.traits.errorExit=hookspec.ExitOK provider.traits.name
site provider/provider.go provider.Rendered.Exit=hookspec.ExitOK provider.Rendered.Exit=hookspec.ExitUsage
site provider/provider.go provider.Rendered.Exit=t.errorExit*3
site releaseguard/azure.go releaseguard.deployShape.operation="create" releaseguard.deployShape.operation="deploy"
site releaseguard/orchestrators.go releaseguard.deployShape.operation=verb
site releaseguard/releaseguard.go releaseguard.deployShape.operation=verb*4 releaseguard.deployShape.operation=operation
site releaseguard/releaseguard.go releaseguard.deployShape.operation="deploy"
site releaseguard/releaseguard.go releaseguard.deployShape.operation="deploy\x20production" assign.droppable*2
site releaseguard/releaseguard.go releaseguard.destructiveOperations."delete"=true
site releaseguard/releaseguard.go releaseguard.destructiveOperations."uninstall"=true
site releaseguard/releaseguard.go releaseguard.destructiveOperations."destroy"=true
site releaseguard/releaseguard.go releaseguard.destructiveOperations."delete-stack"=true
site releaseguard/releaseguard.go contract.Deny*9 contract.Pass*6 releaseguard.deployRecord.Event="deploy_authorized"
site releaseguard/releaseguard.go releaseguard.deployRecord.Event="deploy_parse_limit_authorized"
site releaseguard/releaseguard.go releaseguard.inspection.refusal=refusal assign.rule
site secretpatterns/patterns.go secretpatterns.Pattern.Advisory=true secretpatterns.Pattern.Placeholder=placeholder
site secretpatterns/patterns.go secretpatterns.Pattern.Severity="medium" secretpatterns.Pattern.Severity=severity*2
site secretpatterns/patterns.go PlaceholderPolicy.PlaceholderNone PlaceholderPolicy.PlaceholderWholeValue
site secretpatterns/patterns.go assign.MarkerOnly goPattern="high" mustUpstream="critical"*8
site secretpatterns/patterns.go legacy="critical"*12 legacy="high"*9 legacy="medium"*2
site secretpatterns/upstream.go secretpatterns.Pattern.Severity=severity
site secretsguard/commands.go flagState.flagAbsent flagState.flagTrue flagState.flagFalse flagState.flagUnknown
site secretsguard/commands.go flagState.flagConflict
site secretsguard/commands.go kubernetesRawKind.kubernetesRawAbsent kubernetesRawKind.kubernetesRawMetadata
site secretsguard/commands.go kubernetesRawKind.kubernetesRawSecret kubernetesRawKind.kubernetesRawUnknown
site secretsguard/commands.go kubernetesResourceKind.kubernetesResourceUnknown
site secretsguard/commands.go kubernetesResourceKind.kubernetesResourceNonSecret
site secretsguard/commands.go kubernetesResourceKind.kubernetesResourceSecret
site secretsguard/paths.go secretsguard.credential.category*20 secretsguard.credential.severity*20
site secretsguard/paths.go secretsguard.finding.category*12 secretsguard.finding.severity*12
site secretsguard/search_args.go assign.reason*3 searchLongOption searchShortOption
site secretsguard/secretsguard.go secretsguard.writeScan.found=true secretsguard.writeScan.blocking=blocking
site secretsguard/secretsguard.go contract.Context*3 contract.Deny*7 contract.Error contract.Pass*6
site secretsguard/secretsguard.go secretsguard.mcpReadShape.field="path"*3 secretsguard.mcpReadShape.field="paths"
site secretsguard/secretsguard.go secretsguard.mcpReadShape.multiple=true
site secretsguard/secretsguard.go secretsguard.shellPath.Dialect=candidateDialect*4
site secretsguard/secretsguard.go secretsguard.writeHit.advisory=pattern.Advisory secretsguard.writeHit.severity
site secretsguard/secretsguard.go assign.Reason*6 assign.reason
site surface/surface.go Antigravity="antigravity" ClaudeCode="claude-code" Codex="codex" Copilot="copilot"
```
