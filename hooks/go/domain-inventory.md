# Hook decision domains

This is the compatibility baseline for the hook response path. It covers the neutral contract, hook registry, three
guards, detector input, mode resolution, grouped runner and four provider adapters. It stops at imported parsing,
settings and storage APIs. All paths in the inventory are relative to [internal](internal/).

## Outcome and fold snapshots

[Outcome](internal/contract/outcome.go) has five constructors. `Pass()` and `Continue()` expose `pass` and `continue`
with empty payloads. `Deny("D")`, `Context("C")` and `Error("E")` expose `deny`, `context` and `error` with the supplied
text, including empty text. Their shared `newOutcome` replaces each invalid UTF-8 byte with U+FFFD. `Kind()` remains the
public string view of the private `outcomeKind`. The constructors select nonzero constants. `Kind()` maps a missing or
unknown kind to the empty string. The zero value has empty kind and payload and fails `Valid()`. An unknown kind or a
payload on pass or continue also fails. There is no external outcome decoder. The runner checks `Valid()` before
rendering and substitutes an error when a handler returns an invalid outcome.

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
  highest rank wins. Both tables use `commandSeverity`. Zero and unknown levels retain the defensive rank 4, render as
  `invalid` and fail log validation. They cannot silently turn a blocking rule into advisory.
- Only `info` is advisory. Fixed blockers take precedence over governed blockers when choosing a denial. Warn mode and
  advisory-only results use context. A failed log append preserves a blocking denial and otherwise returns error. The
  diagnostic and [guard.log](../REFERENCE.md) spell the levels exactly as above. For a synthetic finding the JSON threat
  is `{"category":"destructive_file_ops","severity":"critical","match":"sample","suggestion":"stop"}`. The enclosing
  record keys in order are `timestamp`, `event` (`threats_detected`), `mode` (`block` or `warn`), `tool`,
  `threat_count`, `threats` and optional `scripts`. One LF terminates a record.
- [Credential classification](internal/secretsguard/paths.go) constructs 11 map entries, three suffix entries and six
  directory entries. A miss returns the zero value and false. Both `collect` and `collectShell` put `critical` before
  `high`, then sort by path. For example, `- z/.env (dotenv, critical)` precedes `- a/.netrc (netrc, high)`. Script
  origins replace the path with the redacted location. Both `readSeverity` levels block in block mode. The read domain
  excludes `medium`. Both collectors reject a matched zero or unknown level before sorting and report the error under
  the active mode.
- [Pattern.Severity](internal/secretpatterns/patterns.go) is the incoming detector label. The 23 `legacy` calls, one
  `goPattern`, one direct advisory row and eight [mustUpstream](internal/secretpatterns/upstream.go) calls produce 20
  critical, 10 high and three medium rows. `TestTableShape` checks the source vocabulary.
  [scanTexts](internal/secretsguard/secretsguard.go) uses `parsePatternSeverity` to convert that string to a
  `patternSeverity` before constructing a `writeHit`. Unknown or empty labels produce a blocking scan with a fixed
  diagnostic. Detector order and the independent advisory bit survive conversion. Synthetic value `ABCD12345678`
  displays as `ABCD********`. A medium advisory line reads `- INTERNAL_IP_PORT (medium, advisory) ABCD********` for that
  synthetic hit. A non-advisory medium can block. The secret guard reports messages and diagnostics and has no separate
  severity JSON log.

## Decision construction and validation

- [Fault plans](internal/checkrun/posture.go) use `faultKind` for the 19 outcome cells. Eight deny and eleven report
  errors. Other responses leave the kind unset. `TestPostureTableIsClosed` checks those combinations. Before formatting
  the message, `cell.outcome` selects `contract.Deny` or `contract.Error` as `build`. A zero or unknown kind returns
  `contract.Error("invalid fault response kind")` immediately, without formatting the payload. The grouped step fold
  ranks this error above context, pass and continue, and below deny.
- [Patch parsing](internal/provider/codex.go) constructs a `codexPatchOperation` for each add or update header.
  `collectPatchWrites` checks the operation and update body before emitting writes. Zero and unknown operations fail
  parsing. Codex and Copilot share the parser. Only writes or the malformed patch result reach the guards.
- [Command rules](internal/commandguard/rules.go) select one `commandPolicy` per identity. Sixty are fixed. The other 24
  select one of five settings. Only a valid fixed choice resolves to an empty key.
  [recordRule](internal/commandguard/reporting.go) checks the selection before reading settings. An invalid or missing
  choice sets the report's `invalidPolicy` flag and produces a denial in block mode or an error in warn mode. A valid
  setting key may appear in the settings note.
- [Filesystem reads](internal/secretsguard/secretsguard.go) map three tools to `mcpSinglePath` and one to `mcpPathList`.
  The `mcpReadShape` determines both the external field and its cardinality. `typedMCPReadPaths` takes the first layer
  containing that field and requires a string for `path` or a nonempty string array for `paths`. A missing or malformed
  field or an unknown or zero shape produces a fixed denial.
- [Deployment matchers](internal/releaseguard/releaseguard.go), [Azure](internal/releaseguard/azure.go) and
  [orchestrators](internal/releaseguard/orchestrators.go) wrap the normalized verb in `deployOperation`. The name
  preserves the command spelling used in messages and audit records. `destructive` checks it against the two explicit
  sets below before policy filtering. Empty or unknown operations are inspection errors. A zero shape accompanies a
  failed match or error. The independent `droppable` predicate covers the entire command. Only a recognized workflow
  deployment sets it, and `settle` clears it for a later destructive or opaque invocation while retaining the first
  operation for reporting.
- [GitHub MCP rules](internal/commandguard/mcp.go) select one `mcpGate`. Three unconditional gates report immediately.
  Two require draft and one preserves draft, allowing an omitted flag on update. All three check argument layers before
  using `inspectDraft`. Invalid envelopes and unknown or zero gates report the fixed uninspectable rule. The gate stays
  internal and the selected rule supplies the reported severity.
- [Search options](internal/secretsguard/search_args.go) decode long names and short bytes to `searchOptionRole`.
  Boolean options consume no operand. Both decoders preserve the role through operand handling. `searchTakesValue`
  accepts only pattern, file, filter or other value roles. Unknown arity, including zero, discards pattern exemptions
  and retains recognized file reads. The `files` indices and each joined suffix's `knownFile` flag preserve file roles
  established before the first uncertain argument. A filter can precede a known file and stays private. An uncertain
  ripgrep configuration can affect the first option, so it clears both. These reporting fields grant no exemptions.
  Cancellation reports incomplete inspection. Roles have no wire representation.
- [Joined search paths](internal/secretsguard/search_args.go) keep the suffix as open text and select one
  `searchPathRole`. The option handler starts with `searchLiteralPath` and selects `searchFilePath` for `-f` and
  `--file`. Joined `rg --ignore-file` and `grep --exclude-from` stay literal on POSIX and select the file role on
  PowerShell. Other PowerShell filters select `searchFilterData`. The separate `rg --pre` producer always marks its
  joined executable as a file and grants no pattern exemption.
  [appendJoinedPaths](internal/secretsguard/secretsguard.go) flags file wildcards as unsupported and skips filter data
  only on PowerShell while pattern proof holds. Without proof it retains the suffix as a literal candidate. Zero,
  unknown and non-PowerShell data roles return an error. `shellInspection.Err` carries that failure to `Run`, which
  denies even in warn mode. Only the diagnostic reaches the provider. The role stays internal.
- [Write scans](internal/secretsguard/secretsguard.go) use `writeScanState` for direct and shell scans. Only a zero
  state with an empty message is a miss. Hits start advisory and any non-advisory hit makes the scan blocking. Both
  require a message. Advice produces context and a blocking scan follows the active mode. `writeScan.outcome` denies
  inconsistent or unknown states even in warn mode without echoing their payload.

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
- The command guard's heredoc cache stores the input pair, scan results and counts for one parse. `canStrip` records
  whether the scan proved complete boundaries. Its zero value leaves the input intact. No cache field reaches the wire.
- The secrets guard's `shellInspection.possibleSearchText` records candidate indices for reporting. A known read that
  produces the same finding takes precedence. These indices affect only the message and stay off the wire. The
  [glob resolver](internal/secretsguard/globs.go) uses `globDiagnostic` for fixed messages about the working directory,
  inspection limits and unsupported patterns. Other errors get a generic remedy to avoid exposing filesystem paths.
  Unresolved patterns still deny in both modes. Only the message reaches the provider.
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
marks external representations and `label` marks reporting or identity fields. The gate rejects unresolved `review` and
`migrate` rows. It checks the required fields and their distinct types independently of these classifications. It also
checks the read table and search function boundaries where no struct field carries the choice. For each search option
decoder, it follows typed assignments and call arguments to verify that the result reaches `searchTakesValue` as
`searchOptionRole`. A conversion to a raw byte breaks that path even if the caller converts it back.

Site rows group syntax occurrences by file and field, constructor or constant. `*N` means N occurrences. An equals sign
records a simple source expression. The `ref.` prefix marks an outcome constructor used as a function value. Direct
calls have no prefix. The scanner follows aliases and named types across files to the declaring struct. It resolves
positional rows and carries element types through nested slices, arrays and maps, including elided pointer elements and
map keys. An unresolved local literal requires an explicit type or a scanner update. The scanner counts matching
selector writes conservatively, including diagnostic `fault` and `Err` writes. For joined paths, `searchPathRole=`
records the selections assigned to a typed local separately from the two `searchPath.role` initializers. A `.zero` site
is an empty literal of a decision owner. `<omitted>` records an implicit zero in a keyed row, including the 15 cells
without an outcome. The gate requires zero unclassified fields and construction sites. Compilation fixtures, table
checks and runtime snapshots establish type separation, valid combinations and ordering.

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
typed contract.Outcome kind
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
typed checkrun.cell kind
data checkrun.cell message fault
flag checkrun.cell formatted showsValue keepChatter guardDenies
data checkrun.plan name cells inputBudget checkBudget grace label join chatterOnValid
data checkrun.posture legacy event checkBudgets

wire provider.antigravityDecision Decision
data provider.antigravityDecision Reason
data provider.claudeContextDocument HookSpecificOutput
wire provider.claudeHookOutput HookEventName
data provider.claudeHookOutput AdditionalContext
typed provider.codexPatchWriteState kind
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
data commandguard.runCache invocations metaBuf meta gitReads unionFlags hasOutRedir hasGitEnv heredoc
data commandguard.heredocStripCache text command segments scan extentsByLine intros eligible
flag commandguard.heredocStripCache canStrip
data commandguard.lazyGitPager call loaded value
data commandguard.deleteVerbScan next seen
typed commandguard.gitHookIssue kind
data commandguard.gitHookIssue match rule
data commandguard.mcpRule tool suggestion
typed commandguard.mcpRule rule
typed commandguard.mcpRule gate
data commandguard.npmCommand subcommand found help dryRun
label commandguard.threatPattern category
typed commandguard.threatPattern severity
data commandguard.threatPattern re suggestion trimNames gates rule
flag commandguard.threatPattern fallbackOnly superseded
data commandguard.readings texts scriptTexts scanBody redactor gh dataProven invocations
typed commandguard.readings dialect
data commandguard.threat rule match suggestion
typed commandguard.threatReport mode
flag commandguard.threatReport invalidPolicy
data commandguard.threatReport diag warning fields redactor redactorReady parsed scanBody scripts
data commandguard.threatReport threats blocking fixedBlocking blockingKeys adviceKeys source resolved
wire commandguard.guardLogRecord Event Mode
data commandguard.guardLogRecord Timestamp Tool ThreatCount Threats Scripts
data commandguard.guardLogScript Path SHA256 Bytes
label commandguard.guardLogThreat Category Severity
data commandguard.guardLogThreat Match Suggestion
label commandguard.rule id category
typed commandguard.rule severity policy
data commandguard.dataGrammar spec valueNames
data commandguard.readerGrammar dataGrammar attachable attachedOnly
flag commandguard.readerGrammar counts digits
data commandguard.protectedPart searchData
flag commandguard.protectedPart understood search
data commandguard.hereBody lineStart lineEnd start end
flag commandguard.hereBody terminated read refused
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
typed secretsguard.finding severity
data secretsguard.finding path origin
label secretsguard.credential category
typed secretsguard.credential severity
data secretsguard.explicitSuffixes suffix credential
data secretsguard.dirSegments segment credential
data secretsguard.searchArguments patterns joinedPaths files
typed secretsguard.searchArguments reason
data secretsguard.searchPath text
typed secretsguard.searchPath role
flag secretsguard.searchPath knownFile
data secretsguard.writeText path text old
data secretsguard.writeHit name redacted path
typed secretsguard.writeHit severity
typed secretsguard.writeHit advisory
data secretsguard.writeScan message
typed secretsguard.writeScan state
data secretsguard.shellPath Text Pattern ExpandPattern Cwd GitObject GlobReason Origin
typed secretsguard.shellPath Dialect
data secretsguard.shellInspection Invocations Paths Overrides Scripts Calls Err possibleSearchText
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
typed releaseguard.deployShape operation
wire releaseguard.deployOperation name
data releaseguard.inspection shape err rule origin
typed releaseguard.inspection refusal
flag releaseguard.inspection match uninspectable
flag releaseguard.inspection droppable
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
site checkrun/posture.go checkrun.cell.kind=faultDeny*8 checkrun.cell.kind=faultError*11 checkrun.cell.kind=<omitted>*15
site checkrun/posture.go faultKind.faultDeny faultKind.faultError ref.contract.Deny ref.contract.Error contract.Error
site checkrun/posture.go checkrun.cell.response=responseAbsent*9 checkrun.cell.response=responseOutcome*19
site checkrun/posture.go checkrun.cell.response=responseOwn*3 checkrun.cell.response=responseRejection*2
site checkrun/posture.go checkrun.cell.response=responseUnanswered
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
site commandguard/mcp.go mcpGate.mcpUnconditional mcpGate.mcpRequireDraft mcpGate.mcpPreserveDraft
site commandguard/mcp.go commandguard.mcpRule.gate=mcpUnconditional*3 commandguard.mcpRule.gate=mcpRequireDraft*2
site commandguard/mcp.go commandguard.mcpRule.gate=mcpPreserveDraft
site commandguard/npm.go npmOptionKind.npmOptionUnknown npmOptionKind.npmOptionBoolean npmOptionKind.npmOptionValue
site commandguard/patterns.go commandguard.threatPattern.category*46
site commandguard/patterns.go commandguard.threatPattern.severity=severityCritical*26
site commandguard/patterns.go commandguard.threatPattern.severity=severityHigh*13 commandguard.threatPattern.severity=severityInfo*7
site commandguard/readings.go commandguard.readings.dialect=dialect
site commandguard/reporting.go commandguard.guardLogRecord.Event="threats_detected"
site commandguard/reporting.go rl.policy.setting
site commandguard/reporting.go commandguard.guardLogRecord.Mode=mode commandguard.guardLogThreat.Category
site commandguard/reporting.go commandguard.guardLogThreat.Severity commandguard.threatReport.mode=mode*2
site commandguard/reporting.go contract.Context contract.Deny*3 contract.Error*2 contract.Pass
site commandguard/rules.go commandguard.rule.category*84 commandguard.rule.id*84
site commandguard/rules.go commandguard.rule.severity=severityCritical*35 commandguard.rule.severity=severityHigh*40 commandguard.rule.severity=severityInfo*9
site commandguard/rules.go commandPolicy.policyFixed commandPolicy.policyDraftPRs commandPolicy.policyBlockPackagePublish
site commandguard/rules.go commandPolicy.policyBlockReviewThreadChanges commandPolicy.policyBlockSecurityAlertDismissal commandPolicy.policyCommandReformulation
site commandguard/rules.go commandguard.rule.policy=policyFixed*60 commandguard.rule.policy=policyDraftPRs*7
site commandguard/rules.go commandguard.rule.policy=policyBlockPackagePublish*3
site commandguard/rules.go commandguard.rule.policy=policyBlockReviewThreadChanges*3
site commandguard/rules.go commandguard.rule.policy=policyBlockSecurityAlertDismissal*2
site commandguard/rules.go commandguard.rule.policy=policyCommandReformulation*9
site commandguard/severity.go commandSeverity.severityInfo commandSeverity.severityMedium commandSeverity.severityHigh commandSeverity.severityCritical
site commandguard/severity.go severityRank*2
site commandguard/sql.go commandguard.sqlCandidate.dialect=dialect commandguard.sqlToken.kind=sqlIdentifier*2
site commandguard/sql.go commandguard.sqlToken.kind=sqlPunctuation*4 commandguard.sqlToken.kind=sqlWord
site commandguard/sql.go sqlTokenKind.sqlWord sqlTokenKind.sqlIdentifier sqlTokenKind.sqlPunctuation
site commandguard/sql.go sqlDialect sqlDialect.sqlUnknown sqlDialect.sqlPostgres sqlDialect.sqlMySQL
site commandguard/sql.go sqlDialect.sqlMariaDB sqlDialect.sqlServer sqlDialect.sqlSQLite
site contract/event.go contract.NeutralEvent.Surface=surfaceName
site contract/outcome.go contract.Outcome.kind=passKind contract.Outcome.kind=continueKind contract.Outcome.kind=kind
site contract/outcome.go newOutcome=denyKind newOutcome=contextKind newOutcome=errorKind
site contract/outcome.go outcomeKind.passKind outcomeKind.continueKind outcomeKind.denyKind outcomeKind.contextKind outcomeKind.errorKind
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
site provider/codex.go provider.codexDenyBody.PermissionDecision="deny" provider.traits.errorExit=hookspec.ExitOK
site provider/codex.go codexPatchOperation.codexPatchAdd codexPatchOperation.codexPatchUpdate
site provider/codex.go provider.codexPatchWriteState.kind=codexPatchAdd provider.codexPatchWriteState.kind=codexPatchUpdate
site provider/codex.go provider.traits.name
site provider/copilot.go contract.EventParts.Surface=surface.Copilot provider.Rendered.Exit=hookspec.ExitOK
site provider/copilot.go provider.copilotPermissionDecision.PermissionDecision="deny"
site provider/copilot.go provider.traits.errorExit=hookspec.ExitOK provider.traits.name
site provider/provider.go provider.Rendered.Exit=hookspec.ExitOK provider.Rendered.Exit=hookspec.ExitUsage
site provider/provider.go provider.Rendered.Exit=t.errorExit*3
site releaseguard/azure.go releaseguard.deployShape.operation*2 releaseguard.deployShape.zero*10
site releaseguard/azure.go releaseguard.deployOperation.name="create" releaseguard.deployOperation.name="deploy"
site releaseguard/orchestrators.go releaseguard.deployShape.operation releaseguard.deployShape.zero*7 releaseguard.deployOperation.name=verb
site releaseguard/releaseguard.go releaseguard.deployShape.operation*7 releaseguard.deployShape.zero*47
site releaseguard/releaseguard.go releaseguard.deployOperation.name=verb*4 releaseguard.deployOperation.name=operation
site releaseguard/releaseguard.go releaseguard.deployOperation.name="deploy" releaseguard.deployOperation.name="deploy\x20production"
site releaseguard/releaseguard.go shape.operation.destructive assign.droppable*2
site releaseguard/releaseguard.go destructive."delete"=true destructive."uninstall"=true destructive."destroy"=true destructive."delete-stack"=true
site releaseguard/releaseguard.go destructive."apply"=false destructive."create"=false destructive."patch"=false destructive."replace"=false
site releaseguard/releaseguard.go destructive."scale"=false destructive."set\x20image"=false destructive."set\x20env"=false
site releaseguard/releaseguard.go destructive."rollout\x20restart"=false destructive."rollout\x20undo"=false
site releaseguard/releaseguard.go destructive."install"=false destructive."upgrade"=false destructive."rollback"=false
site releaseguard/releaseguard.go destructive."sync"=false destructive."up"=false destructive."deploy"=false
site releaseguard/releaseguard.go destructive."create-stack"=false destructive."update-stack"=false
site releaseguard/releaseguard.go destructive."execute-change-set"=false destructive."deploy\x20production"=false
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
site secretsguard/globs.go globDiagnostic.errGlobCwd globDiagnostic.errGlobComponents globDiagnostic.errGlobMatches
site secretsguard/globs.go globDiagnostic.errGlobOpens globDiagnostic.errGlobEntries
site secretsguard/paths.go readSeverity.sevCritical readSeverity.sevHigh
site secretsguard/paths.go secretsguard.credential.category*20 secretsguard.credential.zero secretsguard.finding.zero*4
site secretsguard/paths.go secretsguard.credential.severity=sevCritical*14 secretsguard.credential.severity=sevHigh*6
site secretsguard/paths.go secretsguard.finding.category*12 secretsguard.finding.severity=sevCritical*8 secretsguard.finding.severity=sevHigh
site secretsguard/paths.go secretsguard.finding.severity=hit.severity secretsguard.finding.severity=explicit.severity secretsguard.finding.severity=store.severity
site secretsguard/search_args.go assign.reason*3 searchLongOption searchShortOption searchTakesValue
site secretsguard/search_args.go searchPathRole.searchLiteralPath searchPathRole.searchFilePath searchPathRole.searchFilterData
site secretsguard/search_args.go searchPathRole=searchLiteralPath searchPathRole=searchFilePath searchPathRole=searchFilterData
site secretsguard/search_args.go secretsguard.searchPath.role=pathRole secretsguard.searchPath.role=searchFilePath
site secretsguard/search_args.go searchOptionRole.searchUnknown searchOptionRole.searchBoolean searchOptionRole.searchPattern
site secretsguard/search_args.go searchOptionRole.searchFile searchOptionRole.searchFilter searchOptionRole.searchValue
site secretsguard/search_args.go searchShortOption=searchUnknown searchShortOption=searchBoolean*2 searchShortOption=searchPattern
site secretsguard/search_args.go searchShortOption=searchFile searchShortOption=searchFilter searchShortOption=searchValue*3
site secretsguard/search_args.go searchLongOption=searchUnknown searchLongOption=searchBoolean*3 searchLongOption=searchPattern
site secretsguard/search_args.go searchLongOption=searchFile searchLongOption=searchFilter*2 searchLongOption=searchValue*3
site secretsguard/secretsguard.go secretsguard.finding.zero*3 parsePatternSeverity
site secretsguard/secretsguard.go patternSeverity.patternCritical patternSeverity.patternHigh patternSeverity.patternMedium
site secretsguard/secretsguard.go writeScanState.writeMiss writeScanState.writeAdvisory writeScanState.writeBlocking
site secretsguard/secretsguard.go secretsguard.writeScan.zero*2 secretsguard.writeScan.state=state secretsguard.writeScan.state=writeBlocking
site secretsguard/secretsguard.go state=writeAdvisory state=writeBlocking
site secretsguard/secretsguard.go contract.Context*2 contract.Deny*9 contract.Error contract.Pass*5
site secretsguard/secretsguard.go mcpReadShape.mcpSinglePath mcpReadShape.mcpPathList typedMCPReadPaths
site secretsguard/secretsguard.go secretsguard.filesystemMCPReads."read_file"=mcpSinglePath
site secretsguard/secretsguard.go secretsguard.filesystemMCPReads."read_text_file"=mcpSinglePath
site secretsguard/secretsguard.go secretsguard.filesystemMCPReads."read_media_file"=mcpSinglePath
site secretsguard/secretsguard.go secretsguard.filesystemMCPReads."read_multiple_files"=mcpPathList
site secretsguard/secretsguard.go secretsguard.shellPath.Dialect=candidateDialect*3 secretsguard.shellPath.Dialect=dialect
site secretsguard/secretsguard.go secretsguard.writeHit.advisory=pattern.Advisory secretsguard.writeHit.severity=severity
site secretsguard/secretsguard.go assign.Reason*6 assign.reason assign.Err
site surface/surface.go Antigravity="antigravity" ClaudeCode="claude-code" Codex="codex" Copilot="copilot"
```
