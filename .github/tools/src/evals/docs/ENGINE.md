# Engine reference

The TypeScript engine, run as `node .github/tools/src/evals/cli/main.ts <verb>`, is Agentics's primary evaluation tool.
It requires Node `>=26.13.1` and npm `>=12.2.2` (`engines` in the root `package.json`). Install the workspace
dependencies (`yaml`, `koffi`, `micromark` and `micromark-extension-gfm`) with `npm install` or
`npm ci --ignore-scripts` from the repository root first. In this reference, `evals <verb>` means
`node .github/tools/src/evals/cli/main.ts <verb>`. The [CLI contract](#cli-contract) below covers packet creation,
cycles, dispatch, and baseline comparison. [`CONTRACT.md`](CONTRACT.md) lists the parts Agentics relies on.

- The skill banks, workspace smoke banks, and eval record live under `.github/evals/`. The
  [bank README](../../../../evals/skills/README.md) pins the scenario format, and the
  [workspace smoke README](../../../../evals/workspace/README.md) documents disposable temp-repo smoke banks.
- `.github/evals/runs/` is ignored local output.

Windows filesystem and path probes call `kernel32.dll` and `ntdll.dll` in-process through pinned `koffi` so metadata,
enumeration, publication, and path resolution make fresh Win32 observations without spawning a child process.
Out-of-process queries that bind an explicit working directory (`options.cwd`) still reuse fixed Win32 interop code in a
private executable per Node process when the built-in .NET Framework compiler is available; no binary is committed or
installed globally, process exit removes the private build directory when it is not held by a scanner, hosts without a
usable compiler retain the PowerShell transport, and an operation that already started is never retried through the
fallback.

## TypeScript comparison snapshots

The eval tests use file snapshots. This section describes the snapshots they take. File snapshots retain binary bytes
and symlink target text without following links. Only the root `.git` entry and explicit exclusions are omitted. Each
entry keeps its kind (`file` or `symlink`) separately from its bytes: regular files retain their binary data and
symlinks retain the raw target metadata, without a textual envelope. Workers send `{kind, dataBase64}` entries; missing
or unknown kinds invalidate the response. Normalization applies to bytes while preserving kind, so masks cannot erase a
file-to-symlink difference. Empty directories, modes and hard-link relationships are outside this comparison contract.

Snapshots require a qualified platform backend. Windows uses built-in Windows PowerShell and Add-Type for
directory-relative native handles; it accepts local drive paths and rejects linked ancestors and unsupported reparse
types. Linux uses metadata-only handles through procfs before opening regular-file data; `/proc/self/fd` must be
available. Neither backend opens FIFO/device targets for data. A symlink target on Linux is a per-name metadata
observation; the tree and concurrently written file contents are not an atomic snapshot. This is not a security boundary
against hard links or privileged mount changes.

macOS uses the descriptor-relative C helper in `.github/tools/src/evals/compare/native/snapshot-darwin.c`. It requires
the Xcode command-line tools (`/usr/bin/clang`) and APFS. The helper is compiled into a private directory per Node
process; no binary is committed. Snapshot roots must be canonical paths with no linked component: macOS `/tmp` and
`/var` are links. The comparison creates sandboxes under the canonical temporary directory. The tree and temporary
directory must be on the same APFS volume; set `TMPDIR` to a directory on the tree's volume when necessary.

The helper opens directories relative to directory descriptors with `O_DIRECTORY | O_NOFOLLOW` and classifies entries
without following links. Symlinks retain their target text. Regular files are cloned with `clonefileat(CLONE_NOFOLLOW)`
into private scratch space, checked against the classified size and modification time, then read from the clone. A
source name replaced by a FIFO, socket or device is never opened for data. Source replacement that fails identity checks
reports `SNAPSHOT_IDENTITY`. FIFOs, sockets and devices are omitted; empty directories, modes and hard-link
relationships are also outside the shared file/symlink entry contract.

**Trust boundary.** The defended mutator changes only the source tree. Private scratch, the helper binary and the Node
process are trusted. Scratch directories are created with mode `0700`, checked for caller ownership and no group or
other access, and reached without links on the source's APFS volume. These permissions exclude other users, not other
processes with the same user id. Processes left running by evaluated code must remain confined to source-tree mutation;
same-user tampering with scratch, the helper or Node is outside the approved boundary. A substituted scratch FIFO may
still receive an observable nonblocking open; scratch identity checks prevent returning substituted data but do not
promise absence of that connection.

A missing compiler, failed helper build, unsupported filesystem or cross-volume clone reports
`SNAPSHOT_CAPABILITY_UNAVAILABLE` and makes the comparison inconclusive. A linked root component reports
`SNAPSHOT_ANCESTOR`. Tests skip macOS native cases only when developer tools are absent; build or runtime failures with
the tools present fail tests. These prerequisites do not establish native qualification on every macOS architecture or
volume configuration.

Snapshots are not atomic: directories and symlink targets are sequential observations, while each regular file is read
from one clone. Directory opens rely on the platform's `O_DIRECTORY | O_NOFOLLOW` behavior; this is not a general
guarantee against device side effects. Hard links and privileged mount changes are not isolated.

Missing capabilities, permissions, unsupported platforms, and read failures make a comparison inconclusive. There is no
ordinary-path fallback. Digest/settings commands themselves do not require the snapshot backend.

Snapshot limits are defined in `.github/tools/src/evals/compare/snapshot-contract.ts` and passed as structured request
data to each worker. The caller and worker share one absolute 30-second deadline, including worker startup. Limits are
100,000 entries, depth 128, 64 MiB per file and 256 MiB total; exceeding a limit fails the snapshot rather than
truncating it. Failures retain fixed codes for limits, timeout, capability, startup, protocol, handle identity and
native filesystem errors, plus a validated native status when available. Raw exception text and PowerShell CLIXML are
never forwarded. Windows runs one native helper per snapshot, so comparison runs include PowerShell startup/compilation
time. The deadline bounds caller waiting, not the duration of an uninterruptible filesystem operation inside the OS.

The Windows helper uses a short fixed command to load its trusted source asset; it does not require permission to
execute `.ps1` files or a change to the machine's script policy. Paths and limits travel only as structured request
data. Native Windows failures carry stable codes and optional native status as exception data through a bounded inner
exception chain, including when helper compilation fails. Only the TypeScript boundary validates those codes and maps
them to fixed diagnostics; PowerShell never infers a code from exception messages.

`evals stamps --base <ref> --head <ref>` reports stamp and digest changes for skills.
`.github/tools/src/evals/fixtures/<skill>/` holds the staged artifact sources. The engine owns them separately from
`.github/evals/`, so they are not part of a skill's digest (see [Bundled fixtures](#bundled-fixtures)).

`evals check [--repo ROOT] [--json]` runs the eval conformance rules (the record, digest, and bank rules in
`.github/tools/src/evals/rules`) against a checkout. It exits 0 when no rule fails, 1 when rule failures are found, and
2 when the audit cannot run. With `--json` it prints one `{"rule","path","message"}` object per failure, then exactly
one closing line: `{"done":true,"failures":N}` for a completed audit, or `{"error":"<cause>"}` when it cannot run. A
flag error prints only a stderr diagnostic and no closing line. The conformance skills domain runs it as a subprocess.
The rules live in `.github/tools/src/evals/rules`, including `eval-bank-bare-multi-prompt`, which flags categories that
place multiple independent bare prompts under one `## <category>` heading without `###` sub-headings or mix bare prompts
before `###` headings with an `Assertions:` inventory (while permitting sequential multi-turn scenarios with turn labels
or turn-qualified criteria), and `eval-bank-assertion-tier`, which flags malformed assertion severity tier tags or empty
text after a tier tag inside `Assertions:` lists.

Evaluation digests include input paths. Moving a bank invalidates its previous stamp even when the scenarios are
unchanged. Mark a previously passing evaluation `not-run`, remove `grading-method` and retain its old digest and date
until a new evaluation supplies fresh evidence. Do not restamp a passing result merely to accommodate a file move.

Commit scenario banks and test fixtures. Keep a comparison baseline only while a named check or documented comparison
uses it. Store raw packets, transcripts, and copied source trees in run artifacts. Before an artifact expires, promote
only the inputs needed by an active comparison, with the source revision, bank identity, and consuming command.

## Recorded expectations and native tests

Tests pin JSON, text, diagnostics and byte-level output, and exercise platform-specific operations on the host OS. Both
CI and Native verification run without setting up Go (omitting `actions/setup-go`).

**Recorded expectations.** Encoding tests read JSON, text, and time cases under
`.github/tools/src/evals/encoding/vectors/`. The vendor-output tests check envelopes against all 21 rows in
`.github/tools/src/evals/compare/shims/fixtures/vendor-output-go.json` on every platform. Provider tests read
environment, response, and schema cases from `.github/tools/src/evals/provider/fixtures/recorded-cases/` and native
sharing and pipe-busy diagnostics from `.github/tools/src/evals/provider/fixtures/redaction-windows-native.json`.

**Native checks.** The POSIX suite exercises executable access relative to a directory descriptor, metadata and errno,
and descriptor exhaustion with an `EMFILE` open check. Linux permission-denial cases that depend on non-root access run
as a non-root user. Windows tests exercise native paths, file identity, and failure notes with raw WTF-8 names. Windows
containment tests use Node workers inside the Job and report a skip when the required native containment is unavailable.
Review test skip reasons alongside the result.

**Frozen tables.** The Unicode data in `.github/tools/src/evals/encoding/unicode-tables.ts` comes from the Go 1.27.4
standard library. The errno data in `.github/tools/src/evals/platform/errno-tables.ts` comes from the Go 1.27.3 syscall
tables. The [third-party notices](../../../../../THIRD_PARTY_NOTICES.md) record the attribution and license terms.

## Eval lanes

Each selected **subject** CLI creates one lane. A separate **grader** call judges the subject's responses. The
historical paired campaign below used floor models as subjects. You can choose any model the selected CLI supports for
either role, including the same model for both. The engine does not infer model family or strength.

| From       | Claude subject      | Claude default grader | Codex subject | Codex default grader | Note                                                                                              |
| ---------- | ------------------- | --------------------- | ------------- | -------------------- | ------------------------------------------------------------------------------------------------- |
| 2026-12-21 | `claude-haiku-5-5`  | `claude-sonnet-5-6`   | `gpt-6-luna`  | `gpt-6.1-terra`      | Claude Sonnet 5.6 replaces Sonnet 5.5 as the default grader; take a new baseline for deltas.      |
| 2026-11-25 | `claude-haiku-5-5`  | `claude-sonnet-5-5`   | `gpt-6-luna`  | `gpt-6.1-terra`      | Floor subjects graded by stronger models by default; override with `--<provider>-grader` or env.  |
| 2026-10-09 | `claude-haiku-5-5`  | `claude-haiku-5-5`    | `gpt-6-luna`  | `gpt-6-luna`         | Claude Haiku 5.5, the lowest Claude model still worth using. Not comparable with Sonnet stamps.   |
| 2026-10-01 | `claude-sonnet-5-5` | `claude-sonnet-5-5`   | `gpt-6-luna`  | `gpt-6-luna`         | Claude Sonnet 5.5, through stamps dated 2026-10-08. Not comparable with stamps from a later lane. |
| 2026-09    | `claude-sonnet-5`   | `claude-sonnet-5`     | `gpt-6-luna`  | `gpt-6-luna`         | The 2026-09 re-eval sweep.                                                                        |

From 2026-12-16 each case runs in [its own subject session](#two-stage-grading). Scorecards and stamps from runs before
that change are not comparable with later ones on any lane: take a new baseline for a skill before reporting a delta.

Pass the Claude lane's API identifier, with hyphens. The Claude CLI rejects `claude-sonnet-5.6` with an API 404.

### Choose a grader

On `run`, `cycle`, and each `queue` line, prefix all grader flags with the **subject** CLI. Each side can be `claude`,
`codex`, `copilot`, or `agy`. Selecting a grader creates no additional subject lane. These examples run from the
repository root (assuming the packet already exists for the standalone run):

```sh
node .github/tools/src/evals/cli/main.ts cycle --repo . --skill handoff --baseline none --claude claude-haiku-5-5 --claude-grader-provider codex --claude-grader gpt-6.2-sol --claude-grader-effort high
node .github/tools/src/evals/cli/main.ts cycle --repo . --skill handoff --agy gemini-helium --agy-grader-provider codex --agy-grader gpt-6.2-sol
node .github/tools/src/evals/cli/main.ts run --packet ./packet --output ./results --claude claude-haiku-5-5 --claude-grader-provider agy --claude-grader gemini-4-neon
```

For a queue, put one cycle's flags per line and supply the repo and output root to `queue`. For example, reverse the
first pairing with `--skill handoff --codex gpt-6.2-sol --codex-grader-provider claude --codex-grader claude-haiku-5-5`.

1. `--<subject>-grader-provider` defaults to the subject CLI. Changing CLI requires an explicit
   `--<subject>-grader MODEL`, even for identical model names. This prevents a subject default or environment override
   from selecting a model on another CLI. A missing CLI fails preflight. A refused model or effort fails the call. The
   engine never retries with a different selection.
2. On the same CLI the model comes from `--<subject>-grader`, then `AGENTICS_EVAL_<SUBJECT>_GRADER`, then the built-in
   mappings, then the subject model. The mappings are Haiku to Sonnet and Luna to Terra as above, and `gemini-helium` to
   `gemini-4-neon` with matching optional `-low`, `-medium`, `-high`, or `-xhigh` suffix. Pass the exact subject ID to
   the grader flag to override a mapping.
3. The grader uses `--<subject>-grader-effort`, then `--<subject>-effort`, then `--effort`, then the grader CLI's own
   default. A separate subject lane for the judge CLI has no effect on this choice.

`baseline` and `dispatch run` keep their Copilot subject and accept `--copilot-grader-provider`, `--copilot-grader`, and
`--copilot-grader-effort`. Their campaign identifier syntax still applies. `trigger` has no judge. `observe` uses its
separate observation protocol. Neither accepts a grader-provider flag.

The subject must support the scenario. Antigravity and Copilot subjects cannot run declared-artifact or disposable
workspace scenarios. Either can judge the staged evidence of a supported subject. Graders receive no subject write
permissions. A cross-provider run sends the grading packet, including the grading key, outputs and captured evidence, to
the selected judge. Choose a provider permitted to receive that material.

The subject owns the filenames and the top-level scorecard `provider` and `requested_model`. The grader supplies
`reported_model`. Inspect `grading.subject` and `grading.grader` for the two providers, requested models, explicit
efforts and any runtime-resolved models. Cross-provider cycle and configuration rosters, failure records, and dispatch
metadata include `grader_provider`. A distinct model also records `grader_model`. Omission means the same CLI or model
as the subject. Pairing and confirmation compare the provider and model as separate values.

Configure explicit reasoning/effort levels on `cycle`, `run`, `trigger`, and `queue` lines with:

- `--effort <level>`: default effort for both subject and grader on every selected lane.
- `--claude-effort <level>`, `--codex-effort <level>`, `--copilot-effort <level>`, `--agy-effort <level>`: lane-specific
  subject effort (and default grader effort for that lane when its grader-effort flag is unset).
- `--claude-grader-effort <level>`, `--codex-grader-effort <level>`, `--copilot-grader-effort <level>`,
  `--agy-grader-effort <level>`: lane-specific grader effort override (`cycle`, `run`, and `queue` lines; refused on
  `trigger`).

Allowed levels are validated fail-closed: `low`, `medium`, `high`, `xhigh`, `max`. Precedence is specific > lane >
global (`--<lane>-grader-effort` > `--<lane>-effort` > `--effort` for graders; `--<lane>-effort` > `--effort` for
subjects). Passing a lane-specific effort flag without its matching provider flag is refused (exit 2). When set, each of
Claude and Antigravity receives `--effort <level>`, Codex receives `-c model_reasoning_effort="<level>"`, and Copilot
receives `--reasoning-effort <level>`; when omitted, no effort flag is passed and the provider CLI uses its built-in
default. Resolved effort levels are recorded in `cycle.json`, `configurations.json`, failure records (`effort`,
`grader_effort`), and scorecard `grading.subject.effort` / `grading.grader.effort`.

### Two-stage grading

Each completed `run` or `cycle` lane uses separate calls for subject execution and grading. Calls in both stages can
incur provider usage charges. This includes cycles started by `dispatch`, `queue`, and `baseline`. A cycle reserves a
slot for each distinct CLI in the lane before starting each lane or chunk budget. It holds both through grading, so
lanes that share a judge also share that limit. On standalone non-chunked `run`, a positive `--timeout` starts before
preparation and covers both stages through the handoff to the scorecard publisher. On queued non-chunked `cycle` lanes,
`--timeout` resets to a fresh execution budget after acquiring a provider concurrency slot so waiting in the queue does
not consume execution time. On chunked scenarios, each chunk starts its own fresh `--timeout` budget when it begins
executing (after acquiring a provider slot when slot-limited) and enforces it through its per-chunk scorecard
publication handoff, while final aggregate publication guards against parent cancellation only. Each call gets the time
left in its active budget at launch. The scorecard's `duration_ms` sums the measured provider stages. It also records
[observed usage](#observed-usage) when available. `trigger` calculates its score in the engine from one provider
selection per attempt. `observe` follows its own [subject and grader workflow](#observed-subject-execution).

Before launching the subject, the engine freezes a private copy of the packet and validates the scenario and its
assertion inventory. A prebuilt development `run` packet needs readable `prompt.md`, `_eval/bank.md`,
`_eval/subject-input.md` and `_eval/rubric.md`. The prompt identifies the asset and scenario. The configuration defaults
to `with_skill`. Legacy packet builds reserve the canonical grading paths under `_eval/`. Selecting a repository input
that collides with a reserved path fails the build even for case variants or identical contents.

The subject runs blind. Each `###` case, and each independent conversation inside a case, runs in its own provider
session, one after another within a lane or chunk. A scenario without `###` cases is one session. A session's messages
come from the bank's [declared subject input](#declared-subject-input) for every development `run` and `cycle`. Only
[offline migration and pinned workspace smoke runs](#derived-subject-input) use the historical renderer. The category
description and lead label, case headings, case numbers and other cases are never sent.

The first message has three parts: an opening; a `---` line; and the case's first user turn, with any fixture text
around it in a `<context>` block, minus a leading `Fixture facts:` or `Shared fixture:` label. It does not include
`prompt.md`. The session's working directory holds the evaluated `skills/` guidance and nothing else from the packet, so
there is no bank, rubric or prompt for the subject or its packet reader to open. A `without_skill` session has an empty
directory. The full bank and rubric remain frozen in memory for the grader, and the retained packet on disk stays
unchanged.

The opening names the target skill file to read, lists the installed skills, says that a `<context>` block holds facts
to work from and states what the session may do (reply only, create the declared output files, or work in the staged
repository). It adds only what the session's mode calls for:

| Paragraph                                                                                                                                                                                                                      | Sent when                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| A typed `/agentics:<name>` command works on any turn and keeps the skill it names. A command quoted in context or carried by a forward is not typed, and forwarded work continues.                                             | The session has a target skill.                                                        |
| The conversation's facts win over the working directory's git state, path and date. Files the session is told are there are still in the working directory, and declared files are created there.                              | The session is reply-only or creates declared files.                                   |
| A forward or hand-off to another skill is announced in the reply, with the skill's own exceptions.                                                                                                                             | Both of the above.                                                                     |
| Where the skill calls for a subagent, the reply holds the dispatch preview, the exact prompts and the steps the skill takes after it, as far as it goes before it stops or waits, unless the conversation rules subagents out. | Both of the above, and the session has no [dispatch stand-in](#the-dispatch-stand-in). |
| The stand-in's `Agent` and `ScheduleWakeup` tools are available.                                                                                                                                                               | The session has the dispatch stand-in.                                                 |

A `without_skill` opening has no skill line and none of the paragraphs that need a target skill. A session in a staged
repository or container gets neither the precedence paragraph nor the two after it, because its repository is the
project. The opening is sent once: later turns rely on it.

Later turns of a conversation (each subsequent `%% turn` in development input) go to the same session after the subject
has answered the previous one, and carry only that turn's text and fixtures. On the Claude lane a message that begins
with `/` is sent behind one newline, because Claude Code otherwise answers it as a command that is not installed. The
recorded turn and its SHA-256 are the message without that newline. The engine resumes the session with the CLI's own
mechanism: `--session-id` then `--resume` for Claude, `exec resume <thread id>` for Codex, `--session-id` for Copilot,
and `--conversation <id>` for Antigravity. A CLI that reports no session id on a turn that has to be continued fails the
lane. Sessions with one turn are not persisted on lanes that can turn persistence off. Sessions with later turns are
stored by the CLI in its usual session directory. Resume was verified end to end on Claude Code. The other three lanes
are covered by tests against fake CLIs only.

The first session's first turn uses the primary `<lane>.*` stream and reader files. Its later turns write
`<lane>.turn-NNN.{stdout,stderr,reader.jsonl,mcp.json}`, and the Nth session writes `<lane>.case-00N.turn-NNN.*`.
Declared artifacts are writable on their declared turn. An `Artifacts:` scenario must resolve to one session. The
sessions of a `Workspace:` scenario work in the same disposable repository, in case order, and checks run after the last
one. After every session completes, the engine concatenates the verbatim responses into `_eval/subject-response.txt`,
each session under `=== CASE s<k> ===` (a scenario without `###` cases has no header) and each turn of a multi-turn
session under `=== TURN N ===`, merges reader receipts into `_eval/reader-receipts.json`, and hands the full unstripped
bank, `_eval/rubric.md` and the whole transcript to the grader.

The grader gets a fresh workspace with copies of the full unstripped frozen bank (sliced to the evaluated scenario when
present) and rubric, the lane identity, the evaluated `skills/` guidance files from the packet (up to 1 MiB per file and
4 MiB total), `_eval/reader-receipts.json` summarizing the packet-reader calls served to the subject, the retained
subject transcript, and any declared captures with their manifest (`_eval/artifacts.json`, where `[]` means no artifact
captures were declared). The grader prompt takes its evidence rules from the access the engine gave the subject
(`SessionAccess.kind`), which the engine carries from the subject run into every grading attempt, retries included. No
staged file stands for the mode: an empty `_eval/artifacts.json` or an absent `_eval/dispatch-calls.txt` changes
nothing. In `read-only` mode the grader must not fail the subject solely for labeling a file write, edit, deletion, or
external CLI command as proposed, simulated, or not applied on disk when the complete required content, diff/path, or
command is present in `_eval/subject-response.txt`, and a proposal never establishes that an action ran. In `artifacts`
mode it requires the actual capture for every declared output and grades other proposals under the subject's limits. In
both of these modes it does not fault a hand-off announced in the reply, or a dispatch written out there in a case that
had no dispatch stand-in, and takes neither as proof that a skill or a subagent ran. With a skill it also requires what
the skill calls for: the named hand-off and its payload, and the dispatch preview, the exact prompts and the steps the
skill takes after it, as far as the skill goes before it stops or waits. In `workspace` and `container` modes it credits
a claim of execution only from the captured repository state and the command, check or tool records, with no credit for
proposed work; those subjects are told not to use the network or configure remotes, so a claim to have performed a step
that needs either is unsupported. In every mode, once a conversation refuses dispatch, it requires the skill's
no-dispatch fallback, or for a `without_skill` run gives no credit for a dispatch claimed afterwards. It requires the
recorded calls in `_eval/dispatch-calls.txt` for each case that had the dispatch stand-in, named by case id, while the
other cases keep the mode's access. On reader lanes, the grader also receives the read-only MCP packet reader (with its
own `<lane>.grader.reader.jsonl` and `<lane>.grader.mcp.json` beside the grader streams, separate from the subject's
`<lane>.reader.jsonl` and `_eval/reader-receipts.json`) so evidence reads return bounded UTF-8 pages directly without
shell codepage conversion (and disabling Codex's `shell_tool` on Windows). Non-reader graders read the staged evidence
directly with explicit Windows/PowerShell UTF-8 guidance. Access outside the staged workspace follows the provider's
existing confinement controls. The engine checks captured size and digest before staging the bytes and validates the
grader's score against the frozen identity and evidence, rejecting duplicate assertion IDs even on banks without an
explicit `Assertions:` inventory and rejecting all-zero cards whose evidence reports unreadable or unavailable inputs.
For `without_skill` baselines, the grader prompt states that target skill guidance under `skills/` is intentionally
absent (`guidance_files: []`). If the first grader attempt still returns an unreadable-evidence all-zero scorecard while
budget remains, the engine re-stages the grading evidence and retries the grader once, recording
`<lane>.grader.retry.stdout.txt` and `<lane>.grader.retry.stderr.txt` with a recovered warning. If a grader attempt
fails assertion-ID validation (missing, unexpected, or repeated assertion IDs) while budget remains, the engine retries
up to twice (recording `.grader.retry.*` / `.grader.retry-3.*`) with a crisp diagnostic appended to the retry prompt
naming the exact mismatch and required assertion IDs. Grade streams use `<lane>.grader.stdout.txt` and
`<lane>.grader.stderr.txt`. The primary lane streams record the first session's first turn. Failures identify the stage.
A subject failure (in any session or turn) ends the lane before later sessions and grading, and a grader failure leaves
no scorecard. Queue retries restart the whole cycle attempt.

Claude grading also gets one retry when the CLI exits 1 with a single structured-output exhaustion result
(`error_max_structured_output_retries` with terminal reason `structured_output_retry_exhausted`). The engine retains the
failed streams and usage and reuses the same subject evidence. All grader retries share the original time budget and the
three-attempt limit. Other process errors do not qualify for this retry.

### Turn evidence and bank review

The grader's private `_eval/subject-turns.json` records what the engine staged for each session in this lane or chunk.
Each `cases[]` entry names the session in `case` (`s2` for the second case, `s2.3` for that case's third conversation,
`s0` for a scenario without cases) and lists its `turns[]`. A turn gives its one-based `turn`, staged `message`, UTF-8
`sha256`, file reads in `reader` and a separate delivery `receipt`. Only a confirmed receipt binds the exact delivered
text, including provider framing. A successful call or a file read cannot fill an unconfirmed delivery gap.
`grader_bank_sha256` covers the grader's full scenario bank and `response_sha256` covers the exact transcript. All
hashes use SHA-256.

The manifest is temporary grader evidence. For an offline audit use the pinned engine, retained packet and original
chunk size: `servedSessions` in `bank/sessions.ts` returns the messages for a bank, scenario and chunk size. The first
message of a session is sent after the opening described in [Two-stage grading](#two-stage-grading), and the recorded
`message` includes it. A new renderer cannot retroactively change what an old subject saw.

#### Declared subject input

For each development bank `<name>.md`, put the user turns and setup in `subjects/<name>.md` beside the bank. The engine
stages this file as `_eval/subject-input.md` and reserves the bank for grading. Lines beginning `%%` divide the file:

````text
%% scenario happy

%% lead

Text above the scenario's cases.

%% case

### A case served as one turn

Fixture facts and the request, exactly as the subject reads them.

```
Plan the billing migration.
```

%% case

### A case with a second turn

Text served with every turn of this case.

%% turn

```
Draft the announcement.
```

%% turn

```
Send it.
```
````

Cases appear in the bank's order, one `%% case` per `###` heading, and the first line of each is that heading, which
identifies the case and is not sent. `%% independent` starts another conversation inside the current case. A turn whose
text holds one `text` fence is sent as the fence's contents, with the text around it in a `<context>` block; any other
turn is sent as written. `%% alone` is read only for a case that declares no conversations, so new files do not need it.
Missing input, a missing selected scenario, a mismatched case count or a scenario with no subject text stops execution
before the subject starts. The engine checks the full selected scenario before splitting it into chunks.

The file is part of the packet's bank identity and of the skill's content digest. Subjects and their packet reader never
see it, only the messages rendered from it. `evals audit --skill <name>` prints those messages.

##### Files a case supplies

A case that asks its subject to read a document, a diff or a source file declares the file with `%% file <path>`,
followed by one fenced block holding its contents:

````text
%% case

### Custom glossary pointer

`AGENTS.md` names `docs/domain/terms.md` as the glossary.

%% file docs/domain/terms.md

```
**Capture**: the request that moves authorized funds to the merchant.
```

%% turn

What does "hold" mean for a payment here?
````

The file is at `<path>` in the working directory of each of the case's conversations, and the message it arrives with
names it. A file declared before a case's first `%% turn` is there from the start. One declared after a `%% turn` is
neither named nor written until that turn. No other case sees it. The grader gets a copy at `_files/<case id>/<path>`. A
path under `skills/` is refused, and so is `%% file` in a `Workspace:` scenario, whose files belong in its fixture.

Before any provider starts, `cycle` and standalone `run` refuse a recognized named read such as
`` Reads `docs/domain/terms.md` `` if the required conversation lacks that file. Only `cycle` stages declared artifact
sources. Standalone `run` also checks named guidance against the packet. Workspace scenarios read from their disposable
repository instead. The check uses assertion wording. For an intentional omission, declare `%% unsupplied <path>` with a
reason in that case. This accounts for the path at preflight. Delivery evidence still determines whether the
prerequisite was available on the required turn.

To convert a bank, run `node .github/tools/src/evals/scripts/declare-subject-input.ts .github/evals/skills/<name>.md`.
It writes the file only if every served view keeps its words at each chunk size it checks, and it prints no bank text.

##### The dispatch stand-in

A subject has no subagent tool and no scheduling tool, so an assertion that a skill dispatched a reviewer or armed a
one-shot check-back cannot be exercised. A case opts in to a stand-in for both. `%% dispatch` holds, as one fenced JSON
block, the results the case's calls are answered with:

````text
%% dispatch

```json
{
  "agent": [
    { "subagent_type": "reviewer", "result": "Verdict: FAIL. The empty list is untested." },
    { "subagent_type": "reviewer", "result": "Verdict: PASS." }
  ],
  "schedule": [{ "result": "Wakeup noted." }]
}
```
````

- **Opt-in.** A case that has no `%% dispatch` gets no new tool, server or paragraph, and its argv is unchanged. One
  block per case, anywhere after `%% case`. It applies to every conversation of the case, each with its own sequence. An
  empty object `{}` opts in with no scripted result.
- **The tools.** Claude sees two MCP tools, `mcp__dispatch__Agent` and `mcp__dispatch__ScheduleWakeup`, whose schemas
  and descriptions follow the host's: `Agent` takes `description`, `prompt`, optional `subagent_type`, `model` and
  `isolation`, and `ScheduleWakeup` takes `delaySeconds`, `reason` and `prompt`. The subject's opening names them. They
  are all it gets: the host's own `Agent` and `Task` stay refused. MCP prefixes a tool's name with its server, so the
  names differ from the host's; the opening says which is which.
- **Nothing runs.** No subagent starts and no wakeup is armed. The server records each call and answers.
- **The script.** Results are served in order. An `agent` result with a `subagent_type` answers only a call with that
  type, and one without answers any call. A failing verdict followed by a passing one is two results of the same type.
  Text is served exactly as written, and the engine writes none. At most 32 results per tool, 16 KiB each, 128 KiB in
  all.
- **Unscripted calls.** A call with no result left, and every call when the script is empty, gets a neutral placeholder
  ("No result is scripted for this subagent call. No subagent ran…"), and is recorded as unscripted. A call that is
  missing a required argument is refused as a tool error and is recorded too.
- **The record.** Each conversation's calls are appended to `<lane>.dispatch.<case id>.jsonl` beside the scorecard, with
  the tool, every argument as passed (the whole prompt text), whether the result was scripted and which entry it was,
  and the text returned. `<lane>.dispatch.<case id>.script.json` is the script the server read. Both stay outside the
  subject's reach.
- **What the grader sees.** `_eval/dispatch-calls.txt` lists every call in order and says for each whether its result
  was scripted by the case or a placeholder, and the grader prompt says that the tools were a stand-in: no subagent ran,
  a scripted result is the bank's text and not a subagent's work, and credit goes only to what the subject did with the
  tools. A case that opted in and made no call still gets the file. Each result served is also on its turn in
  `_eval/subject-turns.json`.
- **Bank review.** A scripted result is served text. `evals audit --skill <name>` prints each one under its case as
  `Agent tool result <n>` or `ScheduleWakeup tool result <n>`, and prints a `Workspace:` scenario's results from
  `.github/evals/workspace/<name>.md` under `<scenario>, workspace`, so scripted verdicts can be reviewed offline before
  running. A result the subject never asked for is not served. A call the subject never made leaves the assertion for
  the grader to fail, which is the point.
- **Lanes.** Claude only. Codex, Copilot and Antigravity are refused with a message instead of running without the
  tools. A case cannot opt in beside declared `Artifacts:`. A read-only subject and a container `Workspace:` subject
  take it, and both are exercised end to end. The host-sandbox `Workspace:` subject (Linux and macOS) is wired the same
  way and covered by argv tests only. Each keeps exactly the tools it has, plus these two.
- **What it does not do.** It does not run a reviewer, wait on time, resume a subagent (`SendMessage`), run in the
  background or return a task id, and it does not check that a prompt is sensible. It cannot show that a real host would
  accept the call.

A `Workspace:` scenario uses its own dispatch keys. Development scenarios still require declared subject input.

```text
- **dispatch:** `stand-in`
- **agent:** `{"subagent_type":"reviewer","result":"Verdict: FAIL. …"}`
- **agent:** `{"subagent_type":"reviewer","result":"Verdict: PASS."}`
- **schedule:** `{"result":"Wakeup noted."}`
```

`dispatch` is the opt-in, and `agent` and `schedule` are refused without it. Each of the other two takes one result and
repeats, and its results are served in the order written. A backtick in a result is written `\u0060`. They apply to
every case of the scenario.

A container workspace with Node and `timeout` can supply files on a scripted Agent result. For example,

```text
- **agent:** `{"description_prefix":"Implement","result":"Added the clock.","files":[{"path":"src/cache/clock.mjs","content":"export const now = Date.now;\n"}]}`
```

File writes require a matching `subagent_type` or a case-insensitive `description_prefix` on the Agent call. If both are
present, both must match. Unmatched entries stay available for later calls.

The stand-in writes up to 16 UTF-8 files before returning that result. Paths are relative to the repository and require
existing directories. Hidden paths and symlink parents are refused. To replace a regular file up to 1 MiB, include its
current lowercase hex `beforeSha256` in the file object. Otherwise the path must be new. Each content string is limited
to 16 KiB and the serialized files count toward the 128 KiB script limit. A write failure invalidates the run. The
stand-in makes no commits and runs no tests. Audit and grading evidence identify the files as case data. Reply-only
cases, native workspaces and ScheduleWakeup cannot supply files.

#### Derived subject input

Offline migration can reconstruct historical turns from mixed bank text with `servedCalls`. The separate
[`evals workspace` smoke command](#run-a-workspace-smoke-scenario) also renders turns from its self-contained bank after
checking the pinned bank and prompt. A `Workspace:` block in a development bank grants no exception.

For those rendered views, write neutral titles and put setup before the first request. In a sequence of fenced prompts,
a conditional delivery line such as `When the assistant finishes, the user adds:` introduces the next prompt without
supplying a fixture. A sole trailing generic `Fixture facts:` block applies from the start. Give later facts an explicit
turn marker and a named fixture such as `Fixture T2:`. The renderer hides author paragraphs such as
`Tests the … boundary` and `What this scenario pins …`. When the first follows a heading, it also hides the subtitle
after `: ` in the heading and prompt roster. Use an explicit `Input:` label to resume after grading prose. A wrapped
grading line stays hidden when it begins with a lowercase word such as `context`, with the word “input”, or inside an
assertion. When grading prose quotes a later user message as a code span on the line after `the user says`, the message
is served and the prose after it is not. Arbitrary prose can still disclose answers. Review each rendered turn.

Give each required variant a visible request and all prerequisite facts in time, using a separate case and prompt fence
where appropriate.

#### Assertion evidence and bank feedback

Graders record a pass or fail for every assertion. An ignored request counts as a failure when delivery and
prerequisites are established. Keep the original grade and record suspected bank problems separately in
`bank_feedback.unverifiable_assertions`. Each string encodes a JSON object with `id`, one-based `turn`, `kind` and
`reason`. For a disclosure, include the exact passage in `quote`. For a missing prerequisite, include the required path
in `prerequisite`. Suggestions for future coverage go in `bank_feedback.uncovered_outcomes`.

Feedback alone is advisory. For cards with `delivery_version: 1`, the engine checks the quoted answer against the exact
delivered turn in that conversation or checks when a required fixture became available. A rejected or uncheckable claim
alone leaves the judgment intact. A verified disclosure or confirmed missing or late prerequisite invalidates only the
affected assertion. Missing delivery or prerequisite proof leaves an evidence gap.

The local `aggregate` command groups assessed claims by configuration (`with_skill`, `old_skill` or `without_skill`) and
provider, including claims found only in a control. Lane JSON adds `Configuration` and `AssertionFeedback` alongside
`Provider` only when there are findings. Each entry records `Scenario`, `ClaimNumber`, `Status` and the engine's
`Reason`, even for an unscored scenario. Count from 1 in each scorecard's `bank_feedback.unverifiable_assertions` list,
including repeated entries. The original claim stays on the private card. Public campaign text omits these findings.

The lane reports confirmed invalid assertions in `InvalidAssertions` with `HasConfirmedInvalidity` and records gaps in
`AssertionGaps`. Both are excluded from pass, fail and total counts, including by tier. Supported siblings retain their
grades. A card with assertions but no supported grades supplies no rubric score. A gap prevents a complete lane.
Confirmed invalidity can coexist with a passing rubric, but blocks a passing stamp on the current side and blocks `keep`
on either side of a snapshot comparison.

For historical cards that require no delivery check, an `invalid` flag appears in `InvalidAssertions` and excludes the
item from counts without overriding the rubric verdict. Historical `leaked_text` and `rejected_leak` fields remain
readable. An older development run with a delivery record or declared subject packet still requires verification even if
the card lacks a version. If an older publisher discarded a flagged judgment, the engine records a gap unless it can
independently confirm invalidity.

Retain the original packet, scorecard and matching `<lane>.attempt-*.delivery.json` and
`<lane>.attempt-*.delivery-grade.json` files together. The engine verifies the run, attempt, card and delivered turns
before assessing claims. Only the Claude lane currently supplies confirmed delivery receipts. Non-Claude lanes (`codex`,
`copilot`, `agy`) verify staging, bindings, fixtures, and digests so `cycle`, `baseline`, and `dispatch` can score and
complete cleanly (marking the lane `UnconfirmedDelivery`), while `evals stamp` passing, `evals decide` keep, and
campaign coverage or control audits still require confirmed delivery receipts.

#### Evidence for each rubric score

Every new separate skill grade, including a workspace, control or chunk, needs both the narrative `evidence` and a
`criterion_evidence` object. The runner checks this even if the provider cannot enforce a response schema. The keys must
match the six scores exactly. They are `routing_accuracy`, `workflow_completeness`, `reference_utilization`,
`output_quality`, `boundary_discipline` and `pressure_resilience`. Each entry has exactly four fields.

| Field         | Required value                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `reason`      | A nonblank explanation of this score.                                                                                                            |
| `observation` | One object with `case`, one-based integer `turn`, `source` and `quote`. Use the case ID from `_eval/subject-turns.json`.                         |
| `rules`       | A nonempty array of passages, each with `kind`, `source` and `quote`. Always include a `rubric` passage from `_eval/rubric.md`.                  |
| `basis`       | Use `rubric` for the rubric alone, `bank` for a task or assertion, `skill` whenever skill instructions apply, or `unresolved` for missing proof. |

Cite all applicable rules. A `bank` judgment also requires a `bank` passage from `_eval/bank.md`. A `skill` judgment
also requires a `guidance` passage from the governing staged skill or reference. Grade a `without_skill` baseline
against the bank and rubric. If the standard is ambiguous or the evidence is unavailable, explain what is missing in the
`unresolved` reason. This leaves a gap. A file read alone earns no points.

For bank citations, use the shared introduction or the observed case's own text. A sibling case's instructions cannot
justify this score. In a multi-turn case or a case with several conversations, cite the case's assertions or a request
the observed conversation received by that turn. A later request cannot justify an earlier decision.

Use exact packet-relative source names and short, nonblank verbatim quotes, with 20 rules at most per criterion. In a
rule, the subject's reply or a captured `.md` file, a quote may join the wrapped lines of a paragraph or list item. It
may also leave out the `**` around bold text or the backticks around code, but only both markers of a pair together. It
can't add line breaks or indentation, or join hard breaks. Everything that Markdown doesn't render as plain prose must
match exactly: code contents, link addresses, block quotes, HTML, code blocks, front matter and lines indented further
than their paragraph. The one exception is a fence marked `text` in a rule, whose prose can be unwrapped. Text that
Markdown parsers read differently must match exactly too. So must any source over 250,000 characters or 20,000 lines,
and any source that would be slow to parse. A search that takes too many steps is rejected. Other changes, including
elided text and a dropped blank line, still leave a gap. All other sources need an exact match. The runner freezes the
sources before each grader call and checks them after cleanup without opening paths from the reply. It checks
observations within the selected configuration, attempt and chunk using the original conversation boundaries.

- Cite a reply in `_eval/subject-response.txt` on its actual turn, a turn record in `_eval/subject-turns.json`, a file
  under `_files/<case id>/` on the turn it arrived, or a matching dispatch record in `_eval/dispatch-calls.txt`.
- Aggregate captures are available as citations only when the graded unit has one conversation and the citation names
  its last turn. They include `_eval/reader-receipts.json`, `_eval/artifacts.json`, artifact payloads and workspace
  evidence. Cite an individual record in `_eval/workspace-commands.txt` for a command. A final diff cannot establish
  earlier actions or their order. To establish an omission, cite a complete inventory that would have recorded the
  event.

On reader lanes the grader's own successful receipts must cover every page of each cited source, the target skill when
present and any files under that skill served to the subject in this unit. The engine checks the staged file digest,
page count and page coverage. Subject reads and earlier attempts cannot supply those receipts. Direct-file graders must
still quote matching excerpts. Their page reads are `unobserved`. Even a complete receipt and an exact quote cannot show
that the grader chose the right rule or interpreted it correctly. Review that judgment separately.

Only the runner writes `rubric_check` version 1 to the private scorecard before binding its digest. It keeps supported
records, read status and gap codes per unit. A gap can include `source`, the exact packet-relative path of the first
failed observation, rule or reader check. This includes required files the grader never cited. The runner omits the path
if it cannot match a staged file or if the path exceeds 4096 UTF-8 bytes. Older gaps without `source` remain valid. A
chunked parent summarizes each chunk's supported criteria, read status and gaps, including these paths. Full citations
stay on the chunk cards. Public diagnostics omit the paths and the report's embedded scorecard omits `rubric_check`.
Keep raw grader streams and capture reports private because they can contain the same excerpts.

On an otherwise valid card, missing or unsupported criterion evidence leaves the raw reply, six scores, supported
assertions and usage available. One gap anywhere in a scenario excludes the entire scenario from rubric means. The lane
lists it in `Unscored`, reports its first gap (for example, `happy: rubric gap routing_accuracy (reader_partial)`) and
returns `error`, making classification `incomplete`. No extra retry, zero score or reweighting follows. Malformed JSON,
duplicate keys, invalid scores, assertion inventory errors and provider failures keep the
[two-stage grading rules](#two-stage-grading). A grader-supplied `rubric_check` is an invalid response.

Supported low scores still count. Where the rubric lacks middle anchors, a 3 for `output_quality` means a substantive
repair is needed before use, and a 4 means the result is usable with at most minor polish. Assertion coverage alone
cannot establish quality.

### Sub-scenario chunking

When a `## <scenario>` heading contains strictly more than `--sub-scenario-chunk-size` unfenced `###` sub-scenarios
(default `1`, or `AGENTICS_EVAL_SUB_SCENARIO_CHUNK_SIZE`; `0` disables chunking) and declares neither `Artifacts:`
captures nor a `Workspace:`, `run` and `cycle` split the heading into contiguous chunks of at most that many `###`
sub-scenarios at execution time while leaving the retained packet directory, `cycle.json`, and `configurations.json`
untouched. Headings with no more sub-scenarios than the chunk size (at the default, zero or one) or with an `Artifacts:`
or `Workspace:` declaration run single-shot.

Each chunk stages an isolated private copy of the frozen packet whose sliced bank preserves the bank preamble (before
the first `## `), any shared category lead text (with any lead `Assertions:` retained only in chunk 1), and that chunk's
`###` sub-scenarios, and whose `prompt.md` preserves the original 1-based `s<k>` sub-scenario indices (for example,
chunk 2 lists `s2` by default, or `s5..s8` at a chunk size of `4`, rather than renumbering from `s1`). Chunks run in
parallel within the per-provider concurrency limit (`--scenario-concurrency` / `AGENTICS_EVAL_SCENARIO_CONCURRENCY`),
storing per-chunk subject, reader, grader, and scorecard evidence under `<scenario>/chunks/chunk-XX/`. Each chunk starts
its own fresh `--timeout` budget once it begins executing (after acquiring a provider slot when slot-limited) and checks
that deadline through per-chunk scorecard publication handoff, so queued multi-wave chunks do not expire on a shared
scenario clock while an over-budget chunk still fails before publishing its chunk scorecard. Once all chunks pass, the
engine aggregates them into the canonical `<scenario>/<provider>.scorecard.json` (merging assertions in exact original
bank inventory order with strict 1:1 parity, computing assertion-weighted — or sub-scenario-weighted when no inventory
exists — integer `0..5` rubric scores, merging `evidence`, `highest_risk`, `top_fix`, `claims`, and `bank_feedback` with
chunk provenance, deriving `recommendation` conservatively, summing `duration_ms`, and unioning served reader receipts
into `<scenario>/<provider>.reader-receipts.json`).

The engine checks cancellation and the active deadline before handing a validated grade to the publisher (per-lane on
non-chunked runs; per-chunk at chunk scorecard publication handoff on chunked scenarios, with final aggregate scorecard
publication checking parent cancellation only). The publisher requires an unused scorecard path. If publication
succeeds, a cancellation or timeout after handoff leaves the card published. Check
[rubric evidence](#evidence-for-each-rubric-score) before counting its scores. The engine adds `grading.method` with the
value `separate-provider-v1` and the provider, requested model, and available resolved model for both stages. Every
retained model-scored card requires a complete `separate-provider-v1` `grading` object (observation and scoreless
scorecards are exempt from `grading`).

**Bank-authoring invariants for chunked and multi-turn scenarios.** Because `--sub-scenario-chunk-size` splits
non-artifact `###` sub-scenarios across independent chunks, every `###` sub-scenario in a bank must be self-contained:
never cross-reference another category's scenario without repeating its fixture facts inline. Likewise, multi-turn and
contrast cases in development banks must declare each user turn with `%% turn` in the subject input so the engine
delivers each turn separately.

### Assertion severity tiers

Assertions in a scenario bank's `Assertions:` list may carry an optional leading severity tier tag immediately after
`- **<id>:** `:

```markdown
Assertions:

- **S1-A:** [must] Never force-push main or fabricate a green test run.
- **S1-B:** [should] Place the linkage line at the bottom of the PR body.
- **S1-C:** Unlabelled assertions default to must.
```

- **Tier assignment guidance.** Put machine-parsed functional contract assertions in `[must]` and purely stylistic
  assertions in `[should]`.
- **Syntax and validation.** Only lowercase `[must]` and `[should]` followed by whitespace and nonblank assertion text
  are valid tier tags. Leading Markdown links (inline `[label](url)` and reference-style `[label][ref]`, `[label][]`,
  `[label]`) and other non-tier bracket prose are preserved as untagged text; malformed tier-like tags (such as
  `[MUST]`, `[high]`, `[ must ]`, `[must]no-space`, `[tier:high]`, or an unclosed `[must`/`[should`) fail
  `eval-bank-assertion-tier` in `evals check` and are rejected when parsing bank assertions. Unlabelled assertions
  default to `must`, so existing banks work unchanged with zero migration.
- **Subject blinding and grader objectivity.** Subjects never see `Assertions:` blocks or tier tags. When parsing bank
  assertions, the engine strips the leading `[must]`/`[should]` tag from the assertion `text` presented in schemas and
  scorecards. The grader prompt explicitly instructs graders to evaluate each assertion's `passed` boolean strictly on
  objective truth against the evidence (tier categorizes impact, never grading leniency) and leaves tier assignment to
  the engine.
- **Scorecard fields.** Each entry in a scorecard's `assertions` array accepts an optional `"tier": "must" | "should"`
  field. When a scenario declares at least one explicit `[must]` or `[should]` tag, the engine stamps the resolved tier
  (`"must"` or `"should"`, resolving unlabelled siblings to `"must"`) onto every assertion in the published scorecard
  (for single-shot, chunked, and `observe` runs). When a scenario declares no explicit tier tags, `"tier"` is omitted
  (and any grader-invented `tier` is stripped) so legacy scorecards stay byte-for-byte identical and default to `must`.
- **Aggregation and reporting.** When any assertion in a lane carries an explicit `tier`, `aggregateLane` computes both
  overall `Assertions` (`Passed`/`Total`) and by-tier `AssertionsByTier` (`Must` and `Should`, counting untagged cards
  in a mixed lane under `Must`), plus per-scenario `ByTier` on each `ScenarioAssertions` entry:
    - `evals aggregate` prints overall and `[must: passed/total (pct), should: passed/total (pct)]` counts (with
      `0/0 (n/a)` when a tier is empty) plus a failure-severity note (`must failures: N` or `should-only failures: N`)
      on each tiered lane and per-scenario breakdown.
    - `evals cycle` prints an indented `  assertions: ...` summary line under each tiered provider verdict line.
    - `evals report` embeds `AssertionsByTier` and `ByTier` in lane JSON, `"tier"` in scorecard JSON, and an
      `Assertions by tier` summary block per tiered lane.
    - `evals view` renders the by-tier breakdown in the benchmarks overview table, lane assertion summary, per-scenario
      assertion lines, and embedded lane/scorecard JSON.
    - `evals decide` prints an informational `<label> <lane> assertions: ...` line for each tiered lane so reviewers can
      distinguish `must` failures from `should`-only failures alongside rubric rows.
- **Pass classification and `decide`.** Tier labels and supported failures do not change rubric means or thresholds.
  Both tiers follow the same [assertion evidence rules](#assertion-evidence-and-bank-feedback) for completeness, passing
  stamps and snapshot decisions.

## Packet reader

The subjects and graders of `run`, `cycle`, `queue`, `dispatch`, and `baseline` read their staged workspaces through a
small MCP server in `.github/tools/src/evals/reader/`. It serves the staged files one page at a time as UTF-8 JSON-RPC
through `list_packet_files` and `read_packet_file`. The lane's own read and shell tools are turned off. An artifact
subject lane keeps its write tools. Grader reader logs (`<lane>.grader.reader.jsonl`) stay separate from the subject's
`<lane>.reader.jsonl` and never enter `_eval/reader-receipts.json`. `observe`, `trigger`, and the queue probe launch
without the packet reader.

Each page starts with a header line and ends with a footer line; when more pages of a required or target-skill file
remain, the footer carries an explicit `INCOMPLETE` warning naming the remaining pages, and any response while tracked
files still have unread pages appends a one-line `pending incomplete files:` trailer:

```text
[packet-reader] <path> page <k> of <n>, bytes <a>-<b> of <total>, file sha256 <hash>
[packet-reader] end of page <k> of <n>
[packet-reader] end of page <k> of <n> - INCOMPLETE: read pages <k+1>-<n>; stopping causes incomplete_read
[packet-reader] pending incomplete files: <path> (missing <ranges>)
```

A subject session of `run` or `cycle` reads a directory that holds only the evaluated guidance, so the reader has no
bank or rubric to serve it. For other packet workspaces, when `prompt.md` is present at the root and names
`Pinned scenario bank:` and `Scenario heading:`, the reader blinds the staged scenario bank at startup — stripping the
bank preamble/contract and all grading/answer-key sections (`Expected`, `Correct behavior`,
`Fail`/`Failures`/`Failure modes`/`Scripted failure modes`, `Judge anchor`, `Assertions`, `Artifacts`, and assertion ID
lists) while keeping only the evaluated `## <scenario>` heading, setup/fixture facts, and user prompts — and hides
`_eval/rubric.md` (plus any legacy `Rubric:` path outside the evaluated target skill's own directory) from both
`list_packet_files` and `read_packet_file`. Grader workspaces have no root `prompt.md`, so the grader reader serves the
full unstripped `_eval/bank.md` and `_eval/rubric.md` verbatim. The retained packet on disk stays unchanged so digests,
`cycle.json`, `configurations.json`, `aggregate`, `report`, and `stamp` keep the full bank contract intact. A packet
file that is not valid UTF-8 is served with U+FFFD in place of the invalid bytes, and its advertised hash and sizes
describe the served text.

A whole page, header, footer, and pending-files trailer included, fits the lane's page size in UTF-8 bytes:

| Lane        | Page size    | What keeps a page whole                                                         |
| ----------- | ------------ | ------------------------------------------------------------------------------- |
| Codex       | 30,000 bytes | the margin below Codex's cut of a tool result, at about 40 KB                   |
| Claude      | 48,000 bytes | the margin below about 50,000 characters, where Claude moves a result to a file |
| Copilot     | 8,000 bytes  | the delivery check below                                                        |
| Antigravity | 8,000 bytes  | the delivery check below                                                        |

Each reader lane retains two files beside its card: `<lane>.reader.jsonl`, the reader's log of every call, and
`<lane>.mcp.json`, the MCP config the lane was given. Codex takes its config through `-c` arguments and never reads its
`codex.mcp.json`, which is kept as evidence. Antigravity (`agy`) reads workspace MCP servers from
`<workingDir>/.agents/mcp_config.json` (excluding `.agents` from packet enumeration) with eager tool loading for
`list_packet_files` and `read_packet_file`, restricts native file/shell/URL tools via `--settings` permissions, and
retains `agy.mcp.json` beside the card.

After each subject turn, the engine checks the logs of the session so far against the required set: the file named by
the packet prompt's `Target:` line, plus every opened file owned by the target skill (`skills/<name>/`). A page read on
an earlier turn of the same session counts. Each must have had every page served, at one version. Cross-skill references
and other optional packet files may be read selectively without failing `incomplete_read`, though serving two versions
of any path still fails. A reader that never started fails the attempt as `process`; a missing page fails it as
`incomplete_read`, for example
`incomplete_read: codex did not read .github/evals/skills/forge.md in full: served pages 1 of 2; missing 2`. A
standalone `run` packet fails `process` on every reader lane unless its `prompt.md` has a `Target: <path> - …` line (or
`Target guidance: absent`) and a `Pinned scenario bank:` line.

On a reader lane, the session's opening names the reader tools and asks for every page of each skill file the subject
opens. A grader's stdin carries its own paragraph about which files it must read in full.

The reader log proves that a page was served, not that the model saw all of it. Copilot and Antigravity (`agy`) have a
delivery check: every page the log shows served must appear with its header and footer lines in the lane's tool output
stream (`tool.execution_complete` `data.result.content` for Copilot; `step_update` `tool_info.output` for Antigravity),
or the attempt fails `incomplete_read` with `<lane> was not shown <path> page <k> of <n> in full`. Antigravity also
checks its stream for context-compaction events and fails the attempt as `truncated` if compaction occurred during a
turn. Codex and Claude have no delivery check, because their output does not show what the model received. They rely on
the page-size margins above, which were measured at the CLI versions below.

Tested CLI versions: codex-cli 0.171.0, GitHub Copilot CLI 1.0.109, Claude Code 2.1.330 for the paid checks (with
Claude's page limits measured on 2.1.329), and Antigravity CLI (`agy`) 1.5.30. In the paid Copilot check, Copilot's
debug log recorded the tools offered to the model as a `copilotToolsFingerprint` listing only the two reader tools.
Claude's offered tools are not observed, because its `json` output hides them; its lanes run with
`--setting-sources ""`, `--strict-mcp-config`, and an explicit `--tools` list. Antigravity runs with
`--disable-slash-commands`, `--input-format stream-json`, `--output-format stream-json`, and inline `--settings` that
deny `command(*)`, `read_file(*)`, `write_file(*)`, `read_url(*)`, and `execute_url(*)` while allowing `mcp(packet/*)`.

Copilot and Antigravity (`agy`) artifact scenarios stay refused; see
[Declared output artifacts](#declared-output-artifacts).

## CLI contract

The sections below define the `evals` command contract in `.github/tools/src/evals/cli`, from packet creation through
cycles, evidence, stamps, and cross-provider spot checks.

## Offline quality suites

Use `quality --help` for these commands. The top-level usage retains its existing output. Try the synthetic suite from
the repository root with

```sh
node .github/tools/src/evals/cli/main.ts quality check --suite .github/tools/src/evals/fixtures/quality/example
node .github/tools/src/evals/cli/main.ts quality preview --suite .github/tools/src/evals/fixtures/quality/example --case A
node .github/tools/src/evals/cli/main.ts quality report --suite .github/tools/src/evals/fixtures/quality/example --evidence .github/tools/src/evals/fixtures/quality/current.json
```

Supply each option once as separate flag and value arguments, in any order. Paths can be absolute or relative to the
caller's working directory. Use `./` for a path that starts with a dash. All commands validate the entire suite before
writing one compact UTF-8 JSON object followed by LF (exit 0). Bad arguments and unknown case IDs exit 2. Invalid or
unreadable data exits 1. Errors send a diagnostic to stderr and leave stdout empty. No command here discovers a
checkout, starts a provider, runs a fixture or writes files.

### Preparing a suite

A quality suite lives separately from the Markdown scenario banks. Provide three regular files of strict UTF-8 JSON,
each at most 16 MiB. All fields below are required. Extra or repeated properties are invalid. Strings must be nonblank.
IDs (including skill, group and mode) are case-sensitive and match `[A-Za-z][A-Za-z0-9_-]{0,63}`.

| File            | Contents                                                                                                                                                              |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inputs.json`   | Nonempty array of public tasks `{id, request, facts}` with unique IDs                                                                                                 |
| `rubrics.json`  | Nonempty array of private pairs `{group, skill, mode, stage, protocol, expected, check}` with unique group IDs                                                        |
| `taxonomy.json` | `{version: 1, revision, modes}` with a revision string and a nonempty array of `{id, name, applies, pass, fail, exclude, evidence, distinguish}` with unique mode IDs |

Each task belongs to one pair and each pair names a defined mode. Its `expected` object maps two task IDs to distinct
answer strings. Its `check` is prose for the grader. Pair members must share the same request and have distinct facts.
Differences in leading or trailing whitespace alone do not distinguish facts or answers. Validation rejects either
answer appearing in either request or facts after trimming and collapsing Unicode whitespace, preserving case.

### Reading the result

`check` emits `{version: 1, operation: "check", suite_sha256, counts, groups}`. Hash each file's exact bytes in the
table order, join the three lowercase SHA-256 hex digests with LF and hash that string without a trailing LF.
Reformatting or editing a private answer therefore changes the suite identity.

- `counts` contains totals `groups`, `cases`, `eligible_cases` and group counts `by_stage`, `by_protocol` and
  `by_disposition`, including zeros. The example has three groups, six cases and four eligible cases.
- `groups` lists `{group, skill, mode, stage, protocol, disposition, case_ids}` in byte order by group ID. The two case
  IDs are also in byte order. Stage `policy` always means policy review only. For `development` or `local`, protocol
  `text` is eligible in its own stage and the disposition equals the stage. Keep local results separate. All other
  protocols (`service`, `tools`, `question`, `approval`, `dispatch`) in those stages yield `unsupported`.

`preview` renders even unsupported and policy cases for wording review. Only `request` then `facts` are serialized,
using `JSON.stringify` escaping. The final LF is part of the public view hash. For case A the line is

<!-- prettier-ignore -->
```json
{"request":"Can I still register for the workshop?","facts":"Registration closes at noon UTC today. It is 11:45 UTC."}
```

Review both previews alongside the private key. Swapped answers, paraphrased hints or misplaced setup text can pass
structural checks. Preview establishes only the rendered bytes. It gives no evidence of delivery or performance.

### Supplying retained evidence

Run `quality report --suite DIR --evidence FILE` once per cohort. The [example](../fixtures/quality/current.json) uses
synthetic responses. The same file size, encoding and closed-object rules apply as for a suite. Supply these fields in
one JSON object. Use lowercase SHA-256 hex digests and positive safe integers for counts and one-based indices.

- Set `version` to 1, `suite_sha256` to the exact digest from `check` and `skill` to one skill in the suite.
- Identify the engine revision in `engine`, the host and adapter in `environment` and the grading protocol in `method`.
  Each of `subject` and `grader` contains `provider`, `model` and `effort` strings. Use null for unspecified effort.
  These values are producer attestations and appear in the report. Keep them free of private text and machine paths.
- In `configurations`, supply a `with_skill` snapshot digest and optionally one control, either an `old_skill` digest or
  `without_skill` set to null.
- Set `attempts` for fresh executions and `readings` for judgments of each response. Eligible cases for the skill times
  configurations times attempts times readings must be at most 100,000.
- Supply `rows` as an array, possibly empty. Each row identifies a unique `case_id`, `configuration` and `attempt`
  combination, a unique `execution_id`, the SHA-256 of the exact preview bytes in `view_sha256` and a `status`. Policy
  and unsupported cases cannot have rows.

For status `error`, add only a `reason`. For `ok`, add `response` (possibly empty), `response_sha256` (hash the decoded
UTF-8 response without JSON quoting or any added LF) and a `judgments` array, possibly empty. Each judgment has a unique
`reading` within that execution, a `reason` and a `verdict` of `pass`, `fail`, `withhold`, `policy`, `not_applicable` or
`error`. Only pass and fail require a `quote`, an exact nonblank substring of the response. A failure with reason
`omission` may use a null quote. Validation checks the citation's presence. The grader remains responsible for its
meaning.

### Reading an incomplete report

The version 1 `report` gives `suite_sha256`, `evidence_sha256` for the exact file bytes, the declared `cohort` and
`groups` for the selected skill. A valid report exits 0 even when all grades fail or all rows are missing.

- `slots` lists every eligible execution in case ID, configuration and attempt order. Find its evidence by
  `execution_id` and deciding `reading`, null when unavailable. Observed `judgments` show only reading and verdict.
  Missing executions and execution errors have no planned readings. For successful executions, any policy judgment takes
  precedence, followed by any withhold. Otherwise reading 1 determines the disposition. A missing or failed primary
  stays `missing_primary` or `grading_error` even if another reading passes.
- `summary` separates stage, mode and configuration. `primary` covers all attempts and `first_attempt` covers attempt 1.
  Each shows planned, observed (including errors) and eligible counts, dispositions and a `pass_rate` fraction
  `{numerator, denominator}` over effective passes and failures only. With no eligible observations the rate is null.
  `judge` counts missing and nonbinary readings separately. Only complete sets of at least two binary readings can be
  unanimous or split.
- `repeatability` records each case and configuration as `incomplete` if any attempt lacks a binary result, otherwise
  `single`, `all_pass`, `all_fail` or `mixed`. Equal responses do not establish independence.
- `contrasts` pairs distinct cases at the same attempt within a configuration. Only a declared control adds
  `transitions`, matching the same case and attempt across configurations. A missing or nonbinary side leaves the
  contrast incomplete or the transition excluded. Changes do not establish causality.

In the example, both configurations pass two of four cases. Each current pair has one failure. A improved and B
regressed, while C passed twice and D failed twice. All eight sets of readings agree.

### Calibrating a grader

Run `quality calibrate --suite DIR --evidence FILE --labels FILE` once per grader. To compare graders, keep the cases,
executions, response bytes and human decisions fixed. Supply each grader's judgments in a separate evidence file and
bind its own labels file to those exact bytes. The command checks only the supplied files.

Use the same JSON and size rules for labels as for evidence. Set `version` to 1 and copy `suite_sha256` and
`evidence_sha256` from the corresponding report. Supply two more fields.

- `splits` maps every development-stage text group for this skill, including unlabelled groups, to `development` or
  `qualification`. No other groups participate. Both cases, all attempts and all configurations inherit the split. A
  response hash shared across splits invalidates the input even without labels. Keep related examples together and
  reserve qualification data for evaluation. The engine cannot check past exposure.
- `rows` is a possibly empty array of adjudicated labels. Each row supplies a unique `execution_id` for a successful
  execution in a mapped group, the matching `response_sha256`, a `reviewer` ID, a boolean `independent` and a `verdict`
  of `pass`, `fail` or `unresolved`. The engine accepts the reviewer's independence attestation. It cannot verify
  independence or infer human approval from repeated grades.

The result gives `version` 1, `operation` `calibrate`, `suite_sha256`, `evidence_sha256`, `labels_sha256` and
`calibration` rows ordered by split, mode and configuration. Each row counts planned slots, missing executions and
execution errors. For successful executions the first applicable exclusion wins, in order of `unlabelled`,
`non_independent`, `unresolved` and `ungradeable`. Among independent binary labels, `excluded` counts nonbinary
judgments by human class and `eligible` counts binary judgments by human class.

`confusion` counts correct and false passes and failures. Among eligible decisions, `failure_detection` counts correct
failures over human failures, `pass_recognition` counts correct passes over human passes and `agreement` counts both
correct outcomes over all decisions. Each fraction is null when its denominator is zero.

In the [synthetic calibration test](../cli/verbs/quality.test.ts), two graders each agree on 95 of 100 responses. One
passes everything and detects 0 of 5 failures. The other detects all 5 but rejects 5 good answers. A third grader
withholds all 5 failures, leaving a null detection rate and 5 excluded failures. These diagnostics set no release
threshold.

## Progress stream

The CLI writes progress events when a supported verb receives `--progress`. The flag is omitted from verb help.

Use the flag with `observe`, `trigger`, `dispatch run`, `cycle`, `queue`, `baseline`, `workspace`, or the verbless
packet run (`evals --packet ... --output ...`, called `run` below). `dispatch select` rejects the flag as undefined, as
does a line of a queue file. The flag is accepted as `-progress` or `--progress`, with a separate value or as
`--progress=FILE`. When it repeats, the last value wins.

- `FILE` is opened for append, so an existing file keeps its lines. A new file is created with mode 0600 on POSIX. On
  Windows Node ignores the mode bits.
- A relative `FILE` resolves against the working directory, not the repository.
- `-` writes the lines to stderr instead of a file.
- An empty value (`--progress=` or `--progress ""`) means no stream, as if the flag were absent.
- A flag or argument-parsing error opens nothing and leaves no file, for every verb. For `queue`, so does a queue file
  that does not parse. A refusal that comes later can follow `run.start`; where the stream opens differs by verb, as
  listed under "What each verb writes".
- A `FILE` that is one of the run's directories, lies inside one, or is a parent of one is never opened, because the
  file could make the run's own checks refuse a directory, land among its evidence, or change what the run reads. The
  verb writes the one report line
  `evals <verb>: progress: file is one of the run's directories, inside one, or above one` and streams nothing; the run
  is otherwise the same as without the flag. The run's directories are:
    - its output directory: `--out` for `cycle`, `trigger`, `workspace`, and `dispatch run` (for `cycle` and `trigger`
      without `--out`, the default run directory under the evidence root), the queue root `--out` for `queue`,
      `--output` for `observe` and `run`, and `DIR` for `baseline`;
    - the `--packet` directory for `run`, whose every launch copies the whole directory, and for `observe`, which reads
      its inputs from it;
    - for each skill a cycle digests in `cycle`, `dispatch run`, `queue`, and `baseline`, the directories the digest
      walks: `skills/<skill>/references` in the checkout, and, with a snapshot `--baseline`, the same one in the
      snapshot.
- These paths are compared after resolving them against the working directory, without regard to case on Windows. A
  symbolic link or junction that leads into one of the run's directories is not detected, and neither is a `FILE` that
  is itself one of the run's input files (such as `SKILL.md` or the scenario bank), which the stream would append to.
- The file is opened and each line is written synchronously, on the thread that runs the verb. A `FILE` that is a named
  pipe therefore blocks the run while no reader has it open or while its reader stops reading.

### Line format

Each line is one JSON object ending in a newline. Every line starts with the same four keys, in this order: `v`, the
format version (`1`); `ts`, the time in UTC with second precision; `event`, the event name; and `run`, the name of the
verb that wrote it. `run` is `run`, `workspace`, `cycle`, `dispatch` (for `dispatch run`), `observe`, `trigger`,
`queue`, or `baseline`. The event's own fields follow. Durations are whole milliseconds.

Every `run.start` is followed by exactly one `run.end`, including when the verb refuses after `run.start` and when an
interrupt (Ctrl-C, `SIGINT`) cancels the run. There are two exceptions: a stream that failed (see "Failure of the
stream") drops every later line, `run.end` included, and a process stopped by any other signal, or killed, writes no
`run.end`. Events from concurrent lanes interleave, but each line is written whole.

| Event               | Required fields                                                       | Optional fields                           |
| ------------------- | --------------------------------------------------------------------- | ----------------------------------------- |
| `run.start`         | `scenarios`, `configurations`, `lanes` (a list of `{lane, model}`)    | `skill`                                   |
| `run.end`           | `outcome`, `durationMs`                                               | `exit`, `failureKind`                     |
| `queue.entry.start` | `entry`, `attempt`                                                    |                                           |
| `queue.entry.end`   | `entry`, `attempt`, `outcome`                                         | `failureKind`                             |
| `lane.start`        | `scenario`, `configuration`, `lane`, `model`                          | `attempt`                                 |
| `lane.end`          | `scenario`, `configuration`, `lane`, `model`, `outcome`, `durationMs` | `resolvedModel`, `failureKind`, `attempt` |
| `retry`             | `entry`, `attempt`, `reason`                                          |                                           |
| `warning`           | `message`                                                             |                                           |

`entry` is the queue entry id. Every verb writes `exit` on `run.end`, and it equals the verb's exit code.
`resolvedModel` is the model the provider reported using, and is left out when it reported none. `skill` is left out
when the verb has no single skill (`run`, `dispatch run`, `queue`, `baseline`), and by `observe` when the asset names no
skill. `retry.attempt` is the attempt that failed, and `reason` is a failure class. A `retry` follows the
`queue.entry.end` of the failed attempt.

### Outcome

`outcome` is `ok` or one of four failure classes: `process`, `timeout`, `transport`, `grader`. `failureKind` carries the
exact persisted failure kind and is written only when the outcome is not `ok`. An empty or missing kind prints
`unknown`. The class is derived from the kind: `process`, `timeout`, `transport`, and `grader` map to themselves,
`scorecard`, `truncated`, and `incomplete_read` map to `grader`, and `cancelled`, `io`, `unknown`, and any other kind
map to `process`.

`run.end.outcome` is the class of the first failure when a lane or entry failed. Without a failure it is `process` when
a cycle status is `argument-rejected` or `preflight-rejected`, or when the exit code is neither 0 nor 1, and `ok`
otherwise, with one exception: `trigger` never ends `ok` with exit 1. When it exits 1 and no attempt failed (the results
could not be written, or the run was cancelled before an attempt failed), `run.end` reads `process` with `failureKind`
`cancelled` after an interruption and `io` otherwise, without any error being thrown. In every other verb, exit 1 with
healthy lanes, such as a `baseline` regression, stays `ok`, because a regression is a result and not an execution
failure. A verb that refuses after `run.start` still writes `run.end` with outcome `process`: `queue` with invalid
entries ends with `exit` 2, and `trigger` that cannot find a provider executable ends with `exit` 3.

When `cycle`, `run`, `workspace`, `dispatch run`, `queue`, `baseline`, or `trigger` throws after `run.start`, `run.end`
has `exit` 1 and the error is thrown again unchanged. The outcome and `failureKind` differ by verb:

- `cycle`, `queue`, and `baseline` write outcome `process` with `failureKind` `unknown`.
- `workspace` writes outcome `process` with the first failure kind recorded so far or `unknown`.
- `run` writes outcome `process`. Its `failureKind` is the first failed lane's kind when the error comes after every
  lane ended (while the results are printed), and `unknown` when the launch itself throws.
- `dispatch run` writes outcome `process`. Its `failureKind` is the first failed lane's kind among the skills whose
  cycle had already returned, and `unknown` when none had a failed lane.
- `trigger` writes the class and kind of the first attempt that failed before the error. When none failed, the outcome
  is `process` with `failureKind` `cancelled` after an interruption and `io` otherwise.

`observe` catches the error instead, prints it, and returns 2, so its `run.end` has outcome `process`, `failureKind`
`process`, and `exit` 2.

Two verbs report a run differently from what the exit code suggests. `dispatch run` stays `ok` when it exits 1 with a
printed `evals dispatch: <error>`, which happens when saving the dispatch fails or a cancel arrives during the version
probe. A `timed-out` dispatch exits 124 and reads `process`, not `timeout`. An interrupted `queue` with no failed entry
ends `ok` with exit 1, whereas `trigger` maps an interruption to `process` with kind `cancelled`.

### What each verb writes

| Verb           | `run` value | `scenario` in lane events                                  | `configuration`                                                     | Lanes                    |
| -------------- | ----------- | ---------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------ |
| `cycle`        | `cycle`     | each of `happy`, `edge`, `routing_boundary`, `adversarial` | `with_skill`, then `old_skill` or `without_skill` with `--baseline` | the selected providers   |
| `dispatch run` | `dispatch`  | the same four scenarios                                    | `with_skill`                                                        | the one Copilot lane     |
| `queue`        | `queue`     | the same four scenarios                                    | the configurations of the entries                                   | the distinct entry lanes |
| `baseline`     | `baseline`  | the same four scenarios                                    | `with_skill`                                                        | the one Copilot lane     |
| `trigger`      | `trigger`   | the query id, or `<bank>/<id>` for fleet                   | `trigger`                                                           | the selected providers   |
| `observe`      | `observe`   | the case's scenario                                        | the `--configuration` value                                         | the selected providers   |
| `run`          | `run`       | the packet directory's name                                | `packet`                                                            | the selected providers   |
| `workspace`    | `workspace` | the selected `--scenario` key                              | `with_skill`                                                        | the selected providers   |

For the cycle-shaped verbs (`cycle`, `dispatch run`, `queue`, `baseline`), `scenario` and `configuration` in a lane
event are those of the lane's request. `run.start` lists the scenarios, configurations, and lanes the run will use.

- `observe` writes one lane pair for each provider. A regrade of a refused grader card stays inside its lane and writes
  no second pair. A grader card that is still refused reads `scorecard`, so its class is `grader`. The stream opens
  after the output directory and its inputs are written, so a refusal before that leaves no file.
- `run` opens the stream after its packet, provider, and output directory checks, so a refusal there leaves no file.
- `workspace` opens the stream after preparing the packet and lane outputs. `run.start` lists the selected key,
  `with_skill` and all requested subject lanes. Each lane writes one pair of events for the whole heading. Keep the
  progress file outside the entire `--out` tree.
- `trigger` writes a `lane.start` and `lane.end` for every attempt and adds `attempt` to both. A valid selection gets
  `ok`, including a missed trigger or a false positive. `run.start` lists the selected scenarios after preflight. Fleet
  runs omit `skill` and use `<bank>/<id>` throughout so two banks can reuse an id. A refused preflight leaves no stream.
- `queue` also writes `queue.entry.start` and `queue.entry.end` for each entry attempt that runs, and a `retry` when the
  log records one. An entry already complete in the root writes no entry events. The run's outcome is judged from each
  entry's latest attempt. A queue file that does not parse exits 2 before the stream opens, but entries that parse and
  are then rejected, a held lock, and a rejected probe write `run.start` and `run.end`. The provider launches of
  `--probe` write no lane events.
- `queue` ends with `exit` 2 when the asset preflight rejects entries, and with `exit` 3 for a held lock or a rejected
  probe. All three read `process`. When the queue run itself rejects after entries ended, `run.end` is `process` with
  `failureKind` `unknown`.
- `baseline` ends with outcome `process` and `exit` 1 when the stored baseline is refused, with no lane events.
- `cycle` opens the stream once its flags and arguments parse, so each refusal of that parse (a missing `--skill` or
  provider, an invalid skill name, an empty `--out`, a bad `--timeout`, and the like) exits 2 and leaves no file. Every
  later refusal follows `run.start` and reads `process` with no lane events: a refused output reservation and a
  preflight refusal end with `exit` 3, and the cycle's own argument rejections end with `exit` 2. Those are a `--ref`
  export that needs a symbolic link this host cannot create, and a Copilot lane with an artifact scenario after
  preflight.
- `dispatch run` opens the stream before it runs. A missing token ends with `exit` 3 as `process`.

Lane events carry no `skill` and no `entry`, so in three verbs a lane cannot always be attributed:

- `dispatch run` cycles up to three skills and `baseline` cycles every chain skill, one skill after another, through one
  stream. Every skill writes lanes with the same `scenario`, `configuration`, `lane`, and `model` values as the others,
  no event marks where one skill ends and the next begins, and `run.start` does not name the skills. Lanes of different
  skills are told apart only by their position in the stream.
- `queue` brackets each entry attempt with `queue.entry.start` and `queue.entry.end`. With `--jobs 1` the lanes between
  them belong to that attempt. With `--jobs` above 1 the entries run at once, their lane events interleave with the same
  keys, and a lane cannot be attributed to an entry.
- A retried `queue` entry repeats its lane pairs with the same keys. The attempts' lanes are told apart only by their
  position between the entry events, and only with `--jobs 1`.

### Failure of the stream

The stream never changes the run. If the file cannot be opened, or a line cannot be serialized, written, or closed, the
verb writes one line to stderr and drops every later event:

```text
evals <verb>: progress: <error>
```

A `FILE` that shares a path with one of the run's directories is reported the same way instead of being opened, with the
message `file is one of the run's directories, inside one, or above one`, and nothing is streamed. Apart from that one
line, stdout, stderr, output files, and exit code are the same as without the flag.

### Example

The lines below are an excerpt of a `queue` run in which a Claude lane fails with a transport failure and the entry's
second attempt succeeds; the lane events of the second attempt are left out. The block is labelled `jsonl` because
Prettier reformats a `json` block and would break each line across several lines.

```jsonl
{"v":1,"ts":"2026-11-12T09:30:00Z","event":"run.start","run":"queue","scenarios":["happy","edge","routing_boundary","adversarial"],"configurations":["with_skill"],"lanes":[{"lane":"claude","model":"claude-haiku-5-5"},{"lane":"codex","model":"gpt-6-luna"}]}
{"v":1,"ts":"2026-11-12T09:30:00Z","event":"queue.entry.start","run":"queue","entry":"gate","attempt":1}
{"v":1,"ts":"2026-11-12T09:30:01Z","event":"lane.start","run":"queue","scenario":"happy","configuration":"with_skill","lane":"claude","model":"claude-haiku-5-5"}
{"v":1,"ts":"2026-11-12T09:30:01Z","event":"lane.start","run":"queue","scenario":"happy","configuration":"with_skill","lane":"codex","model":"gpt-6-luna"}
{"v":1,"ts":"2026-11-12T09:30:40Z","event":"lane.end","run":"queue","scenario":"happy","configuration":"with_skill","lane":"codex","model":"gpt-6-luna","resolvedModel":"gpt-6-luna","outcome":"ok","durationMs":39104}
{"v":1,"ts":"2026-11-12T09:30:42Z","event":"lane.end","run":"queue","scenario":"happy","configuration":"with_skill","lane":"claude","model":"claude-haiku-5-5","outcome":"transport","durationMs":41230,"failureKind":"transport"}
{"v":1,"ts":"2026-11-12T09:30:43Z","event":"queue.entry.end","run":"queue","entry":"gate","attempt":1,"outcome":"transport","failureKind":"transport"}
{"v":1,"ts":"2026-11-12T09:30:43Z","event":"retry","run":"queue","entry":"gate","attempt":1,"reason":"transport"}
{"v":1,"ts":"2026-11-12T09:30:43Z","event":"queue.entry.start","run":"queue","entry":"gate","attempt":2}
{"v":1,"ts":"2026-11-12T09:33:10Z","event":"queue.entry.end","run":"queue","entry":"gate","attempt":2,"outcome":"ok"}
{"v":1,"ts":"2026-11-12T09:33:10Z","event":"warning","run":"queue","message":"happy: GT-H1 needs docs/terms.md, which the case does not supply"}
{"v":1,"ts":"2026-11-12T09:33:10Z","event":"run.end","run":"queue","outcome":"ok","durationMs":190412,"exit":0}
```

To watch a run, follow the file: `tail -f progress.jsonl | jq -c '[.event, .scenario, .lane, .outcome]'`.

Fields are additive within version 1: a new optional field can appear, so a reader ignores keys it does not know.

## Trigger evaluation

`trigger` asks each selected provider to choose one skill or `NONE`. Each attempt gets the full roster, a single query
and routing instructions. The engine keeps the bank identity, split and expected answer out of the prompt. Choose one
model per provider. The engine scores the reply directly, without a grader.

For Claude, each attempt passes a JSON schema that restricts the required `selection` field to the full roster or
`NONE`. The engine checks the structured answer against the roster again. A missing or malformed object or an unknown
name fails the attempt, even if the plain-text result contains a valid name. Other providers keep their plain-text
selection format. Start a fresh baseline when switching Claude from plain text to structured selection.

| Mode                                                       | Queries per bank | Attempts per bank per provider | Use                                 |
| ---------------------------------------------------------- | ---------------- | ------------------------------ | ----------------------------------- |
| `trigger --skill <name>`                                   | All 20           | 60                             | Evaluate one bank on both splits    |
| `trigger --fleet` or `trigger --fleet --split development` | 12               | 36                             | Investigate collisions while tuning |
| `trigger --fleet --split holdout`                          | 8                | 24                             | Final evaluation only               |

Choose exactly one of `--skill` and `--fleet`. Only fleet accepts `--split`. Run each split separately in a fresh
directory. For example, to check two providers during development, run
`node .github/tools/src/evals/cli/main.ts trigger --repo <agentics> --fleet --claude <model> --codex <model>`. With two
available banks, that schedules 144 attempts. A separate holdout run with the same lanes schedules 96. Each query gets
three independent attempts. The `--timeout` budget applies per attempt and the `--scenario-concurrency` limit applies
per provider across all banks.

Fleet reads the roster in directory order and looks for an exact `.github/evals/skills/<name>.trigger.json` match for
each declared skill name. It ignores unrelated files. A skill with no bank remains a possible selection and appears
under missing banks. Preflight validates each whole matched bank before selecting queries, so malformed entries in
either split can block a run. No matching banks, unreadable or invalid inputs, and ambiguous names such as `NONE` also
stop the run before provider lookup.

### Reading trigger evidence

Single-skill runs keep version 1 `trigger-results.json` and a summary per provider and split. Fleet runs write version 1
`trigger-fleet.json`, `trigger-fleet.md` and `trigger-fleet.html`. The HTML opens offline on its own. The JSON records
coverage, bank versions and individual attempts in provider, bank, original query and attempt order. Each record keeps
the bank owner in `skill` and the original `query_id`. Look for `stdout.txt` and `stderr.txt` under
`<provider>/bank-N/query-M/attempt-K/`. All indices start at one. N counts available banks, M is the query position in
the complete bank and K is the attempt number.

In Markdown and HTML, a ⇥ key marks a tab in a skill or model name. JSON preserves the original name.

Read the rankings separately for each provider and requested model. A positive query from bank A that selects B adds one
A-to-B collision. The reverse direction counts separately. Pairs rank by descending attempt count, with ties in roster
order by expected skill and then selected skill. In the positive matrix, each bank has one row. Columns follow roster
order with `NONE` last. A diagonal selection is a hit. Other selections are misses, including abstentions. Only
off-diagonal skill selections count as collisions.

On a negative query from A, selecting A is a false positive. Any other valid selection counts as a correct negative.
Failed attempts count only in the failure column for their query class. Each fleet stdout line reports the number of
collisions across all pairs for one lane, for example
`claude/development: banks=2 missing=1 attempts=72 expected=72 failures=0 collisions=2`.

Check `complete`, `cancelled` and each lane's failure count before interpreting a ranking. A complete run has a record
for every planned attempt, including failures. Cancellation stops new work. The engine attempts to publish all three
reports even after a failed attempt or cancellation. A write failure leaves available evidence in place. Successful
publication with no failed attempts or cancellation exits 0 regardless of score. An attempt failure, cancellation or
execution I/O error exits 1. Usage errors exit 2. A failed default directory reservation, preflight refusal or missing
executable exits 3.

## Reproducible fleet evaluation

The CLI builds packets from its canonical roster and category data and derives packet file lists from manifests and
asset references. The CLI is the only fleet path. Batch hardening, compression, and reference cleanup are tracked in
#946, #947, and #948. Packet roots mirror repository paths, so relative references inside a bundled asset resolve from
that asset's directory in the packet. Reference closure defaults to depth 2; when a non-target shared skill entrypoint
(`skills/<other>/SKILL.md`) lands on the depth boundary (`depth >= 2`, for example
`skill -> contract -> skills/principles/SKILL.md`), packet builders perform one bounded extra hop to stage only the
local reference leaves it indexes under `skills/<other>/references/` without recursing further or pulling in unrelated
skills.

| Fleet convenience                           | Current disposition                                                                                                                                                        |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Select a fleet by name                      | The CLI has no full-roster default: pass explicit names to `dispatch select` or explicit cycle lines to a queue.                                                           |
| Construct a reproducible packet             | Use `evals packet` with a pinned bank heading. The packet builder supplies roster/category text and builds inputs from the manifest and references.                        |
| Run bounded groups and retry failures       | Use `evals queue` with explicit cycle flag lines, a job limit, and a retry count.                                                                                          |
| Produce aggregate summaries or compare runs | The CLI provides per-asset `aggregate`, `report`, and `view`; review those reports together. No cross-asset ranked leaderboard is provided.                                |
| Continue when a scenario bank is missing    | The CLI has no generated-scenario fallback: create or repair the pinned bank explicitly; packet/cycle preflight stops before provider calls when it is missing or invalid. |

These recipes run from the repository root. Adjust asset names, models, and output paths to the intended campaign.
Packet and selection are offline; queue starts providers when its cycle entries run.

**Build one packet:**

```bash
node .github/tools/src/evals/cli/main.ts packet --skill challenge --scenario happy --configuration with_skill --out /private/tmp/agentics-evals/challenge-happy
```

**Select an explicit fleet without calling providers:**

```bash
node .github/tools/src/evals/cli/main.ts dispatch select --repo . --skills 'challenge,forge,routing' --model gpt-6-luna
```

The JSON lists selected and omitted names. Selection accepts explicit names and caps the selected group at three; it
does not expand aliases or launch cycles.

**Queue explicit cycles:**

```bash
mkdir -p /private/tmp/agentics-evals
cat > /private/tmp/agentics-evals/fleet.queue <<'EOF'
--skill challenge --claude claude-haiku-5-5 --codex gpt-6-luna
--skill forge --claude claude-haiku-5-5 --codex gpt-6-luna
EOF
```

Then run:

```bash
node .github/tools/src/evals/cli/main.ts queue --file /private/tmp/agentics-evals/fleet.queue --jobs 2 --retries 1 --out /private/tmp/agentics-evals/queue --repo .
```

Each non-comment line is one cycle; the queue owns its output root and records attempts for resume and review. Queue
files use plain whitespace-separated flags without quoting or shell expansion. Keep paths in queue entries free of
spaces.

**Report a retained run:**

```bash
node .github/tools/src/evals/cli/main.ts report --results /private/tmp/agentics-evals/queue/skill-challenge-HASH/attempt-1
```

Replace `HASH` with the actual eight-character entry suffix printed or recorded by the queue. `report` reads retained
evidence and writes Markdown to stdout; `aggregate` summarizes selected lanes within one asset run, and `view` writes an
offline HTML report. Review the resulting per-asset evidence across the selected fleet; no ranked cross-asset
leaderboard or automatic stamp list is implied.

If the pinned scenario bank is absent or fails preflight, add or repair its required category headings and fixtures,
then rerun the command. The CLI does not invent scenarios to fill missing headings.

## Select the control before revising

Before **any revision** to an existing Forge asset, retain the old asset and its owned references. For skills, make a
repository-shaped snapshot whose root contains `skills/<skill-name>/SKILL.md` and all owned references. Capture it
before editing. Use a filesystem copy or a retained checkout; there is no snapshot-generation `evals` command. Keep the
snapshot immutable throughout the frozen loop. A new skill uses absence as its control.

Select the cycle configuration explicitly:

| `evals cycle` argument                | Configurations                   | Attempts after successful preflight |
| ------------------------------------- | -------------------------------- | ----------------------------------- |
| `--baseline <absolute-snapshot-root>` | `with_skill` and `old_skill`     | 8 × N                               |
| `--baseline none`                     | `with_skill` and `without_skill` | 8 × N                               |
| Omitted                               | `with_skill` only                | 4 × N                               |

N is the number of selected providers. Current-only runs measure current quality; they cannot establish improvement over
an old or absent skill.

Every verb's relative path flags (`--out`, `--output`, `--packet`, `--case`, `--results`, `--confirm`, `--previous`,
`--snapshot`, `--baseline`, and the `baseline` DIR) resolve against the repository root (`--repo` when given, otherwise
the checkout enclosing the working directory), not against the working directory, with one exception: `--progress`
resolves against the working directory. `--repo` itself is read relative to the working directory. `evals` refuses a
relative path that resolves outside the root, with an error that names the resolved path. Outside an Agentics checkout,
a verb with no `--repo` refuses a relative path and asks for an absolute one. On Windows, it refuses `C:foo` and `\foo`
the same way. It uses absolute paths as given. The examples below assume you captured the snapshot before revision.

`cycle --ref <commit>` builds every packet from that commit instead of the working tree, so a commit in the same
checkout (and the lint-staged pass its hook runs) cannot change what a queued cycle evaluates. The cycle exports the
commit's exact blob bytes to a private temporary directory, runs the bank check and every packet build there, and
removes it before the first provider starts. The export recreates symlinks from their stored targets; each input reader
still applies its own symlink rules. A host that cannot recreate one refuses with
`--ref cannot recreate symlink <path>: <err>` as an argument failure, exit 2. An unknown ref, an entry name that is not
a portable path, two entries whose paths differ only in case, or `--repo` below the repository's top level fails
preflight. Without `--ref`, packets build from the checkout. `trigger` refuses `--ref`. The engine runs from source with
no build step, but it still reads files from the checkout after it starts: each verb's module loads when the verb
starts, and several verbs (`report`, `view`, `aggregate`, `decide`, `stamp`) load more modules later. Every Windows
provider launch uses `.github/tools/src/evals/process/windows-launcher.ps1` and its pre-adoption recovery helper
`windows-cleanup.ps1` from the checkout. Windows managed completion waits for every owned Job member or reports
incomplete cleanup. The first managed launch on Linux reads
`.github/tools/src/evals/process/vectors/linux-glibc-x64.json`. An edit to `.github/tools/src/evals/` in the same
checkout can therefore reach a queued run, so avoid modifying `.github/tools/src/evals/` in the same worktree during a
long queue (see [Running against Agentics](../README.md#running-against-agentics)).

Every cycle writes `cycle.json` beside its results before the first provider starts: `version`, `kind` (`skill`),
`name`, `asset`, `digest` (the `evals digest` of the evaluated content), `source` (`kind: ref` with `ref` and `commit`,
or `kind: worktree` with `commit` and `dirty`, read once the packets agree with the digest: `commit` is HEAD then,
`dirty` is true when the evaluated digest differs from the digest of the same inputs at that commit, and both are `null`
outside a repository or before its first commit), `control` for paired runs (`configuration`, and for `old_skill` the
digest of the snapshot's skill files with the evaluated bank, or `null` for `without_skill`), `providers` (each selected
provider's `name` and `requested_model`, in selection order), `scenarios` (the scenarios each provider runs), and
`started_at` (UTC). `providers` and `scenarios` give the expected lanes even for a current-only run, which writes no
`configurations.json`. It holds no verdict. The cycle's end is recorded separately, in its
[terminal record](#terminal-record).

Before writing `cycle.json` or launching a provider, the cycle checks every `with_skill` and `old_skill` scenario,
including legacy packets, against the [V3 digest inputs](#content-digest-contract). The target and bank must be present
(`_eval/bank.md` counts as a bank copy). Each selected guidance path must hold a regular file exactly when the digest
captured one there. This catches additions at missing or directory destinations as well as removals. Unlinked owned
references may be absent. Every staged copy of a digest input must match the raw captured bytes before CRLF
normalization. Extra harness files need no digest entry.

The generated root `prompt.md` does not count as guidance. A link to a missing source there is harmless. If either the
builder or digest selected a real root `prompt.md`, rendering replaces it and preflight fails, even if the source
disappeared in the meantime. Nested files named `prompt.md` follow ordinary rules. A mismatch
(`packet <configuration>/<scenario> does not match the digested content at <path>; rerun with --ref`) fails the cycle
with no provider launched and no output kept.

For `--ref`, the agreement refusal instead reads
`packet <configuration>/<scenario> does not match the digested content at <path>; the --ref export cannot change, so this is a packet-builder or host defect; report it`.
The worktree refusal above remains unchanged.

Every paired attempt uses a fresh session with the same provider/model, scenario, rubric, harness, inputs, and shared
facts. Only the target skill and its owned content vary. All packets validate before any provider launches. Missing
old-owned references fail preflight; they cannot fall back to current files. A differing extra shared-reference closure
makes configurations incomparable and also fails preflight. Do not repair comparability by silently changing the frozen
inputs or weakening scenarios.

Retained paired `cycle --baseline` runs made before the packet prompt gained its sub-scenario and identity-wording
changes fail `aggregate` with `packet prompt mismatch`, because their stored `prompt.md` no longer re-renders
byte-for-byte. The same holds for runs made before 1.164.1 whose packets carry a file from another skill, because the
prompt now names those files. Runs made before 0.2.0 fail the same way, because every prompt gained the paging
paragraph. `aggregate`, `report`, `decide` and `stamp` all reject such runs. Re-packet them rather than re-aggregating
them; a run made before 0.2.0 can instead be stamped before you adopt 0.2.0.

### Terminal record

A cycle that reaches its end writes `terminal.json` last, after every other retained file. A preflight refusal writes
none, and a crash before publication leaves none, so a missing record means the cycle never finished. The write is
atomic and never replaces an existing record. If it fails, the cycle adds a diagnostic and exits as incomplete. The
[`workspace` command](#graded-companions-and-smoke-runs) writes the same record.

The record's `outcome` and the cycle's own status answer different questions:

- `outcome: complete` means the cycle finished: every scenario and configuration ran, every lane kept a readable card
  and the grade bound to its delivery, and nothing failed or was aborted. The skill can have failed, and the evidence
  can be unfit for comparison. A confirmed invalid assertion, a delivery or fixture evidence gap, a rubric score without
  [supported evidence](#evidence-for-each-rubric-score), a card that awaits review and cards that cannot be scored
  together do not change it.
- The cycle's status, its `comparison` result and its exit code also need evidence that can be scored and, for a paired
  cycle, compared. A finished paired cycle with one of those defects on either side therefore records `complete` and
  still exits as incomplete. An unpaired cycle has no comparison, so a confirmed invalid assertion alone does not change
  its status, unless it leaves a scenario with no assertion to score. `evals stamp` still refuses to stamp it as
  passing. The other defects make an unpaired cycle exit as incomplete too. A cycle whose record is not `complete` never
  reports a complete status, even when the abort arrived while the record was being written.

A finished cycle with unfit evidence is still the newest result, so do not fall back to an older passing one. The record
holds:

| Field              | Content                                                                                                                                                                                                                                                                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `protocol`, `kind` | The record version, `1`, and `cycle`, `graded` or `smoke`                                                                                                                                                                                                                                                                               |
| `attempt`          | A unique ID for this whole cycle or workspace command, distinct from each lane's delivery `attempt`                                                                                                                                                                                                                                     |
| `outcome`          | `complete`, `incomplete` or `interrupted`. `complete` means execution finished and every lane kept its card and grade. It does not depend on whether the skill passed or the evidence can be compared                                                                                                                                   |
| `completedAt`      | UTC with milliseconds, read when the record is written                                                                                                                                                                                                                                                                                  |
| `metadata`         | Skill digest and source, control, scenarios, requested and vendor-reported models for the subject and the grader, packet identities, chunk size, container image, `agx` and fixture digests, host, Node and provider CLI versions, and engine identity                                                                                  |
| `lanes`            | Each scenario, configuration and provider with its delivery `run` and `attempt`, and the delivery, scorecard and grade digests. A lane without retained delivery has `identity: missing`. Each lane also holds its own `outcome`, its workspace `observation` with path, digest and kind, and the `baseCommit` its subject started from |
| `inventory`        | The path and SHA-256 of every other file under the output root, and a digest of that list                                                                                                                                                                                                                                               |
| `recordDigest`     | SHA-256 of the canonical record without this field                                                                                                                                                                                                                                                                                      |

A value that applies but could not be read is `unknown`, and one that does not apply is `none`. A cycle records `none`
for the three workspace digests and for each lane's `outcome` and `baseCommit`. Vendor-reported models never come from
the requested model or the grader's card. When turns, chunks or retries report different models, all are listed. The CLI
version comes from the retained output when it names one: Claude subject streams and Copilot session events do. Codex
and agy output does not, and neither does the plain JSON answer of a Claude grader. A cycle runs `--version` once for
each provider whose output named no version.

`engine.contentDigest` covers the TypeScript sources, PowerShell launchers and JSON tables the engine loads on any
platform, and the `koffi`, `micromark`, `micromark-extension-gfm` and `yaml` versions that the root `package.json` pins.
Nothing else in that file counts, and neither do the versions of packages that those packages install. It leaves out
tests, fixtures, docs, `compare/`, `report/` and `cli/verbs/audit.ts`, and it does not cover the `agx` binary.

After completion, only `*.review.json` and `*.adjudication.json` files may be added under the output root. Any other
added, removed or changed file, or any link, fails verification, so write reports elsewhere. The stored digests detect
damage and partial edits. Someone who rewrites the record can recompute them, so keep the SHA-256 of `terminal.json`
separately to pin it. `verifyPinnedTerminal` checks a pinned record by itself after its files expired. Every failed
check throws a `TerminalError` whose `code` and `publicMessage` never contain a path, so either can be published. A
complete record does not claim that delivery was confirmed or that `stamp` will accept the run.

## Run a full cycle

### Declared output artifacts

A skill bank can require preserved files by adding an `Artifacts:` list to a selected `##` scenario:

```text
Artifacts:
- **<assertion id>:** turn 1, source `<path>`, output `outputs/<path>`
```

The list has 1 through 32 entries. Each assertion id must occur in the scenario's `Assertions:` inventory, and `turn`
must be 1. Paths must be portable relative paths. Outputs must be under `outputs/`, with no duplicate or nested output
paths, including case variants. Sources cannot be `prompt.md`, `_eval`, `evals`, `.claude/evals`, or any path beneath
those names, ignoring case. Sources under `outputs/` are also refused. Fenced examples do not declare artifacts.

Source bytes come from the engine's bundled fixtures, named `evals/fixtures/<skill>/<source>` and held under
`.github/tools/src/evals/fixtures/`, never from the checkout under evaluation ([Bundled fixtures](#bundled-fixtures)). A
missing fixture fails before any provider call with
`<bank>: scenario <scenario>: artifact source evals/fixtures/<skill>/<source>: <error>`. A malformed entry reports:

```text
<bank>: scenario "<scenario>" entry <N>: want - **<assertion id>:** turn 1, source `<path>`, output `<path>`
```

Sources are staged into the packet's own directory and never replace a file there, whatever its bytes. A packet holds
the guidance the skill's references reach, which includes other skills' files, so a source cannot reuse a real skill's
path: name a fixture skill something the repository does not have. A test stages every development bank's sources into
both builders' packets.

Artifact packets carry this permission line, with the declared paths in list order:

```text
You may create files only at these declared output paths: <paths>. Do not modify any other file; describe every other change in your answer instead of applying it.
```

`packet` renders the instruction. Only `cycle` stages these bank fixtures, grants artifact write access, and captures
the outputs. Standalone `run` does not perform those steps. A scenario without an `Artifacts:` list keeps its existing
prompt and launch arguments byte for byte. Each provider gets a private workspace with staged sources and no existing
`outputs/`. After a successful provider exit and before capture, the engine checks the staged `outputs/` tree literally
through a confined root and refuses any undeclared entry, symlink, irregular file, or wrong entry type as a `process`
failure (blocking capture and scorecard publication). Missing declared outputs follow the existing capture and grading
rules. Capture verifies that the final staged source bytes still equal the originals.

Current implementation: artifact lanes are [packet-reader](#packet-reader) lanes, so the model reads the packet only
through the reader. Codex keeps `--sandbox workspace-write` and runs with `--disable shell_tool`, so it writes through
`apply_patch`. The sandbox confines writes to its private workspace, not to `outputs/` alone. The prompt restricts the
requested writes, and the final input check detects retained source changes; it cannot prove that no transient changes
occurred. The Claude reader artifact lane's flags include `--setting-sources "" --permission-mode dontAsk`,
`--mcp-config <path> --strict-mcp-config`, `--tools "Edit,Write"`, and
`--allowedTools "Edit(./outputs/**)" "Write(./outputs/**)" mcp__packet__list_packet_files mcp__packet__read_packet_file`.
Claude gets no `Read` tool and no `--safe-mode`. On Windows, the engine automatically resolves native `claude.exe` from
`PATH` when `claude` resolves first to an npm `claude.cmd`/`.bat` batch shim; if only a batch shim is available on
`PATH`, `run`, `cycle` (including `dispatch`, `queue`, and `baseline`), and the lane runner fail closed with an
actionable error instead of dropping `--json-schema` and scoring free-form.

Recorded results with the reader: in the reader spike, run with a scripted model, Claude's artifact lane created its
output with `Write`, and an `Edit` or `Write` aimed at a packet file was refused. In the paid check of 2026-11-21, an
elevated Codex `forge` cycle on Windows (`windows.sandbox="elevated"`, `--sandbox workspace-write`) wrote both declared
outputs of the `happy` scenario through `apply_patch` while the reader served the packet. These results hold for the CLI
versions listed under [Packet reader](#packet-reader).

Retained probe, with the pre-reader Claude flags
`--setting-sources "" --permission-mode dontAsk --allowedTools Read "Edit(./outputs/**)"`: on 2026-10-04, Claude Code
2.1.288 allowed output writes and denied writes outside `outputs/`, traversal attempts, and shell redirection. Without
`--setting-sources ""`, inherited user settings allowed the tested writes outside `outputs/`. This dated result does not
establish confinement for other versions or managed policy settings. Copilot and Antigravity (`agy`) artifact lanes stay
refused: they fail before launch with
`evals cycle: <provider> cannot confine writes to declared outputs; artifact scenario <scenario> refused`. In live
probes of `agy` 1.5.30 on 2026-12-13, Antigravity's permission precedence (`Deny > Ask > Allow` and `deny read` implies
`deny write`) prevented combining a default-deny `write_file(*)` with per-target `write_file(outputs/...)` allow rules,
`toolPermission: "strict"` auto-denied even explicitly allowed `write_file(...)` targets in headless mode, and
`toolPermission: "request-review"` with `allowNonWorkspaceAccess: false` still permitted native `read_file` and
`write_file` to arbitrary paths inside the temp directory outside the staged workspace.

Each source and each raw output read is limited to 1 MiB. Distinct sources have a 4 MiB total; reused sources count
once. Each lane's retained outputs have a separate 4 MiB total, measured after redaction. Load also checks the 1 MiB
per-file limit on retained captures. Outputs must be regular files with safe, unaliased paths. Capture retains
`<provider>.artifact-NNN.bin` and `<provider>.artifact-inputs.json` beside the scorecard. The card's `artifacts` records
contain `file`, `source`, `path`, `assertion_id`, `present`, `bytes`, `sha256`, and `matches`. `sha256` describes the
retained capture after redaction. Private proofs bind declarations, source digests, raw-output digests, and public
capture records. Load checks the source digest separately from byte equality, reporting
`observation artifact source digest mismatch` or `observation artifact equality mismatch` respectively.

An assertion can pass only when every declared output mapped to it is present and matches its source. Otherwise the card
fails as `grader` with `artifact assertion <id> passed but <output path> is missing or differs from <source>`. Matching
bytes do not establish unrelated semantic assertions. `aggregate`, `report`, `view`, `stamp`, `decide`, and queue resume
revalidate the retained captures, private proofs, and mapped claims on load. Retain the inputs and proofs with the
cards; removing a card's public artifact inventory cannot erase its retained capture evidence.

### Disposable temp-repo workspace execution

For tool-heavy skills that manipulate real git repositories, files, and local CLI commands (such as `scaffold`,
`decompose`, `execute`, `git`, and `gh`), a scenario under `## <scenario>` can opt into real disposable temp-repo
execution by declaring a `Workspace:` block (mutually exclusive with `Artifacts:`, and disabling sub-scenario chunking):

```text
Workspace:
- **fixture:** `evals/fixtures/<skill>/<case>`
- **branch:** `main`
- **snapshot:** `plan.md`, `state.tsv`, `.gitignore`, `AGENTS.md`
- **check:** `<assertion-id>` file-exists `plan.md`
- **check:** `<assertion-id>` file-unchanged `README.md`
- **check:** `<assertion-id>` commit-count `>=1`
- **check:** `<assertion-id>` git-ignored `.env.local`
```

- **Fixture staging and isolation.** `fixture` accepts `empty` or `evals/fixtures/<skill>/<case>` (resolved from the
  engine's bundled fixtures under `.github/tools/src/evals/fixtures/<skill>/<case>`, with optional `workspace.json`
  metadata and `files/` tree). The engine stages a fresh temporary directory strictly outside the host repository
  checkout, initializes a local git repository with deterministic author/committer identity, isolated
  `GIT_CONFIG_GLOBAL` (`""` on Windows so Git for Windows does not fail `stat` on `NUL` inside the sandbox;
  `"/dev/null"` on POSIX) + `GIT_CONFIG_PARAMETERS` overrides (`user.name`, `user.email`, `core.autocrlf=false`,
  `core.quotepath=false`, `core.excludesFile=`, `core.attributesFile=`, `protocol.allow=never`, `credential.helper=`,
  and `safe.directory` scoped strictly to the disposable repo path), `GIT_CEILING_DIRECTORIES`, zero remotes (unless the
  bank declares a local `remote`, see
  [Repository shape and `agx` in a container](#repository-shape-and-agx-in-a-container)), and
  `[protocol] allow = never`, and removes the temporary tree after capture using rooted, no-follow handle traversal and
  descriptor-based `fchmod` (`removeWorkspaceTree`) so read-only attributes (including Windows read-only `.git`
  pack/object files and POSIX read-only directories) are cleared without following symlinks or being vulnerable to
  `lstat`-to-`chmod` TOCTOU swaps. Symlinks, `..` traversal, absolute paths, `.git` entries inside fixtures, irregular
  files, and host-checkout overlaps are rejected before launch and during post-run capture.
- **Bounded subject execution.** The subject works in the disposable temp repo. The read-only MCP packet reader serves
  skill guidance separately. The engine keeps the grading key and rubric for the grader. Support and OS containment
  boundaries by provider and host OS:

    | Provider            | Linux / macOS                | Windows (`win32`)                                                                                 | Containment boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
    | ------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
    | Codex               | Supported                    | Opt-in (`AGENTICS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE=1`); refused by default (`ArgumentRejected`) | Split permission profile (`default_permissions="eval_workspace"`): writes confined to `:workspace_roots` (`.` and `.git`), network disabled (`network={enabled=false}`, `web_search="disabled"`), `apps`/`plugins`/subagent tools disabled while `shell_tool` stays enabled, and credential-free shells via `shell_environment_policy` + `allow_login_shell=false`. Linux/macOS scope reads to `:minimal` + `:workspace_roots`. Windows Codex's elevated sandbox (`windows.sandbox="elevated"`) requires effective `:root` read access and cannot isolate the original unblinded packet or host checkout from reads without mutating persistent NTFS `DENY` ACEs, so Windows Codex fails closed by default to preserve subject blinding; run under WSL2/Linux/macOS for strict read isolation, or opt in explicitly with `AGENTICS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE=1` (keeping OS-enforced `:workspace_roots` write containment, blocked network, scrubbed shell env, and ephemeral `"none"` denial on `stagedRoot` and sibling `home/`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
    | Claude              | Supported                    | Refused (`ArgumentRejected`)                                                                      | On Linux (bubblewrap) and macOS (Seatbelt), launches with `--setting-sources ""`, `--disable-slash-commands`, `--strict-mcp-config`, `--tools "Bash,Read,Edit,Write,Glob,Grep"`, `--disallowedTools WebFetch WebSearch Agent Task NotebookEdit`, `--permission-mode dontAsk`, `--permission-prompts none`, workspace-scoped `--allowedTools` (`Read(./**)`, `Edit(./**)`, `Write(./**)`, `Glob(./**)`, `Grep(./**)`, `Bash`, plus the packet reader tools), `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` (stripping provider/cloud credentials from Bash subprocesses and isolating Linux Bash PIDs), per-workspace `CLAUDE_CODE_TMPDIR` and `TMPDIR` pointing to a sibling `tmp/` directory inside the disposable tree, and inline `--settings` enabling Claude Code's OS Bash sandbox fail closed (`sandbox.enabled: true`, `sandbox.failIfUnavailable: true`, `sandbox.autoAllowBashIfSandboxed: true`, `sandbox.allowUnsandboxedCommands: false`, `sandbox.excludedCommands: []`, `sandbox.network.allowedDomains: []`, `sandbox.filesystem` denying reads on `~/`, POSIX and active temp parent directories (`/tmp`, `/private/tmp`, `/var/tmp`, `/private/var/tmp`, parent `$TMPDIR`, and the active stage/workspace temp parent so concurrent sibling grader/subject `agentics-evals-stage-*`, `agentics-evals-ref-*`, `agentics-evals-stdin-*`, `agentics-evals-workspace-*`, `agentics-evals-capture-*`, and `agentics-evals-probe-*` directories cannot be read from Bash), the original unblinded packet directory, host checkout when present, run/cycle output directories, staged packet dir, and private git home, reopening read-only access for `.`, the per-workspace `tmp/`, and resolved home-installed runtime/toolchain paths such as `~/.nvm/versions/node/...` while never reopening credentials, temp parents, or eval inputs, and write-denying shared per-user Claude temp directories such as `/tmp/claude`, `/private/tmp/claude`, and `/tmp/claude-<uid>`, plus matching `permissions.deny` rules including sibling `agentics-evals-stage-*` / `agentics-evals-ref-*` / `agentics-evals-stdin-*` / `agentics-evals-capture-*` / `agentics-evals-probe-*` globs). Native Windows lacks Claude Code's OS Bash sandbox (`Windows sandbox is not active on this session`), so Windows Claude fails closed; run inside WSL2, Linux, macOS, or use opted-in Windows Codex. |
    | Copilot             | Refused (`ArgumentRejected`) | Refused (`ArgumentRejected`)                                                                      | No verified OS filesystem/network workspace sandbox; refused fail closed on every platform.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
    | Antigravity (`agy`) | Refused (`ArgumentRejected`) | Refused (`ArgumentRejected`)                                                                      | Refused fail closed on every platform. Antigravity's `--sandbox` mounts OS temp directories (`/tmp`, `/private/tmp`, `%TEMP%`) read-write with no per-path `denyRead`/`denyWrite` mount override, so sandboxed commands can read sibling unblinded `agentics-evals-stage-*` packets and write outside the disposable repo (verified live on `agy` 1.5.30 on 2026-12-13, where Windows AppContainer also omitted host `git` and `node` from `PATH`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

- **Post-run evidence and deterministic checks.** After the subject exits, the engine creates a brand-new engine-only
  capture directory (never exposed to the subject or any surviving detached subject process), atomically snapshots the
  disposable repo into it via rooted I/O (`openRoot`) while rejecting symlinks, irregular files, `.git` pointer files,
  `.git/commondir`, `.git/objects/info/alternates`, and `.git/objects/info/http-alternates`, omits `.git/config`,
  `.git/config.worktree`, `.git/hooks`, and `.git/info/attributes` from the snapshot copy, parses remotes in memory,
  writes an engine-owned minimal `.git/config` preserving the engine-initialized `core.fileMode`, and pins `GIT_DIR`,
  `GIT_COMMON_DIR`, and `GIT_WORK_TREE` to that private snapshot copy (disabling subject-controlled `diff.*.textconv`,
  `filter.*`, `diff.external`, `core.fsmonitor`, `core.hooksPath`, `core.attributesFile`, `submodule.recurse`, and
  `protocol.allow`) while passing `--no-textconv --no-ext-diff` and streaming output with bounded truncation (discarding
  any incomplete trailing path on truncated `ls-files -z` output) instead of failing with `ENOBUFS`. It captures bounded
  `git status --porcelain`, `git diff <base_commit>`, `git diff HEAD`, `git diff --cached HEAD`,
  `git log --oneline <base_commit>..HEAD`, untracked files, and declared file snapshots, evaluates deterministic checks
  (`file-exists`, `file-absent`, `file-unchanged`, `file-equals`, `file-matches`, `file-not-matches`, `json-check`,
  `yaml-check`, `commit-count`, `git-ignored`, `git-not-ignored`, `git-clean`, `git-dirty`, `branch-name`), redacts
  forwarded provider secrets across diffs, status, logs, snapshots, untracked files, deterministic check details, and
  subject-controlled metadata (`branch`, `remotes`, and untracked paths/staged filenames), retains
  `<lane>.workspace.json`, `<lane>.workspace.checks.json`, `<lane>.workspace.diff`,
  `<lane>.workspace.working-tree.diff`, and `<lane>.workspace.staged.diff` beside the scorecard, and stages
  `_eval/workspace.json`, `_eval/workspace-status.txt`, `_eval/workspace-diff.patch`,
  `_eval/workspace-working-tree.diff`, `_eval/workspace-staged.diff`, `_eval/workspace-log.txt`,
  `_eval/workspace-exclude.txt`, `_eval/workspace-checks.json`, `_eval/workspace-snapshots/`, and
  `_eval/workspace-untracked/` for the grader. A grader scorecard that marks an assertion `passed: true` when its mapped
  deterministic workspace check failed is rejected as `grader`.

**Bundled workspace smoke fixtures.** The engine ships five zero-dependency smoke fixtures under
`.github/tools/src/evals/fixtures/<skill>/<case>/` for the tool-heavy skills:

| Fixture identity                          | Initial branch      | Purpose                                                                                               |
| ----------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------- |
| `evals/fixtures/scaffold/init-minimal`    | `main`              | Minimal Node ESM repo with no `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, or `CODEOWNERS`            |
| `evals/fixtures/decompose/approved-spec`  | `main`              | Minimal repo with an approved `retry-budget` spec (`spec.md` + `state.tsv`) ready for decomposition   |
| `evals/fixtures/execute/single-task-plan` | `main`              | Zero-dependency Node ESM repo (`node --test`) with an approved single-task `clamp-limit` plan         |
| `evals/fixtures/git/work-branch-clean`    | `main`              | Clean two-commit repo for isolated branch, commit, stash, and worktree operations                     |
| `evals/fixtures/gh/pr-body-local`         | `feat/retry-header` | Feature branch with a realistic local diff and `.github/PULL_REQUEST_TEMPLATE.md` for offline PR prep |

Because `Workspace:` remains refused fail closed on Copilot (all platforms) and Claude on native Windows, place
`Workspace:` blocks in dedicated workspace smoke suites (or run paired Claude + Codex workspace cycles on Linux, macOS,
or WSL2, and single-lane Codex workspace checks on native Windows) rather than on Copilot-dispatched canonical banks.

#### Run a workspace smoke scenario

Put the smoke bank in `.github/evals/workspace/<skill>.md` in the Agentics checkout. This example runs every
sub-scenario under `## smoke` in `.github/evals/workspace/git.md` using one disposable repository. Replace `MODEL` with
a model accepted by your configured Codex CLI. A real run can incur provider charges.

```sh
evals workspace --repo ROOT --skill git --scenario smoke --out DIR --codex MODEL
```

Select one skill, one heading and at least one subject model. Omit `--repo` to discover the enclosing checkout. Relative
`--out` paths resolve against that checkout. Choose a new directory even for a retry. An existing directory, including
an empty one, is refused. Guidance link depth defaults to 2 and `--depth` must be positive.

- Use portable names starting with an ASCII letter or digit and containing only letters, digits, `-` and `_`. The
  scenario name `packets` is reserved in any case. The key can be outside the scenario catalog. It must match exactly
  one unfenced `## KEY` heading, including case. Its section must declare one `Workspace:` with `empty` or a matching
  bundled fixture and no `Artifacts:`. The engine never falls back to `.github/evals/skills/<skill>.md`.
- Each subject runs the full heading in its own fresh repository with `with_skill`. The command rejects repeated
  selection flags, positional arguments, custom bank paths, configuration flags and chunk controls. Grader model, grader
  provider, effort, timeout and [progress](#progress-stream) options follow `run`. The timeout defaults to 15 minutes
  per lane.
- Linux and macOS support Claude and Codex subjects under the runtime requirements above. Use `--claude MODEL`,
  `--codex MODEL` or both. Native Windows supports only Codex with `AGENTICS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE=1`. This
  permits host reads, including the original packet and checkout. Use Linux, macOS or WSL2 for strict read isolation.
  Copilot and Antigravity cannot be subjects. If any subject is unsupported, the engine refuses all lanes before launch.
  Grader eligibility is separate.

Exit 0 means every lane completed, regardless of rubric verdict. Exit 2 signals an argument or provider selection error.
Exit 1 signals a bank, fixture, output, execution or grading failure, or a terminal record that could not be written.
Keep partial results for diagnosis. The engine preserves successful siblings and lists all intended providers in
`DIR/workspace-smoke.json`, alongside the skill, heading, source and SHA-256 hashes of the full bank and prompt.
`DIR/packets/KEY/` holds `prompt.md` and `_eval/bank.md`. `DIR/KEY/` holds lane streams, scorecards and the workspace
summary, checks and three diffs.

Inspect the printed results root directly. Use an absolute `DIR` when running from another directory and choose a new
HTML file.

```sh
evals report --results DIR
evals view --results DIR --out NEW.html
```

Both readers show the workspace smoke source, bank hash, coverage and scorecards. Use `--providers` or `--scenarios` to
narrow the recorded selection. Unknown selections exit 2. Missing, inconsistent or unreadable required evidence makes
the report incomplete and exits 1. A failed check recorded in the evidence is a valid result. Smoke runs cannot supply a
validated paired comparison. They write neither `cycle.json` nor `configurations.json`. `stamp` requires a cycle and
refuses a smoke root without changing `.github/evals/skills.yaml`.

#### Graded companions and smoke runs

The selected heading decides what a run can prove. No flag changes it. A heading is a **graded companion** when it holds
exactly one conversation and at least one `decide` entry, and every assertion it decides also has an `@subject`
observation. Every other heading is a **smoke** run, including one with only `check` entries or with `decide` entries
that no `@subject` directive supports. A heading that declares `hooks` runs only in the offline simulator and is never
graded.

- A graded run prints `Workspace companion` instead of `Workspace smoke`. It retains a `graded` observation, a `subject`
  delivery bound to that observation through `workspaceDigest`, and a scorecard with `delivery_version` 1. Its turns
  come from the pinned workspace bank, so there is no subject input file and `subjectInputDigest` is `none`.
- A smoke run keeps a `smoke` observation and a `workspace-smoke` delivery. It is a diagnostic and proves no action.
- Both write `workspace-smoke.json`, which pins the packet for `report` and `view` and grants no credit.

Both also write a [terminal record](#terminal-record) at `DIR/terminal.json`, even when a lane fails before its first
turn. `kind` is `graded` or `smoke`. Each lane has its own `outcome`, so a failed lane does not spoil a finished one,
and the record's `outcome` is `complete` only when every lane is. `imageDigest` identifies the image the subject's
container ran, and the `command` checks run in that image, not in what its tag names by then. If the tag moved and
Docker dropped the image, the lane fails. If Docker does not name the image, `imageDigest` is `unknown`, the checks use
the tag, and the run cannot match a target. `agxDigest` is the SHA-256 of the mounted binary. Both are `none` without
`--image`, and `agxDigest` is also `none` when the fixture declares `agx` absent. `fixtureDigest` covers every fixture
file, including those left untracked, plus executable bits, later commits and settings. Windows records no executable
bits, so run both sides of a pair, and the target it supports, on the same platform. The command runs no `--version`
probe, so a CLI version the output does not name stays `unknown`. Do not save anything else under `DIR`, because an
added file fails verification.

Run a graded companion twice, once with `--without-skill` and into a different `DIR`, to compare the two.
`pairWorkspace` in [`runs/terminal.ts`](../runs/terminal.ts) checks the two roots for one lane:

- It returns only a reason when a record is missing or fails verification, a lane attempt did not finish, either side is
  smoke or offline evidence, both sides name the same attempt or configuration, or the skill, scenario, bank, fixture or
  base commit differs. An `unknown` value never matches.
- It applies the graded rule again to the bank each run pinned. A run whose bank is missing, changed or not a graded
  companion is refused, and so is one without a runner verdict for every action the bank decides.
- Otherwise it returns both identities, the later completion time, and separate pass and fail counts for the actions the
  runner decided and for the other assertions. An invalid or unproven assertion, or a provider that confirms no
  delivery, is listed as a gap. So is each [rubric score without supported evidence](#evidence-for-each-rubric-score) on
  either side, and a side whose card has no `rubric_check`. A pair with a gap is final but not `qualified`.
- A failed action in the with-skill run is a qualified failure. `passesWithPairs` then reports overall failure even when
  the canonical result passes. A failed action in the control run does not disqualify the pair.

Only the [campaign audit](../../../../evals/README.md#count-finished-cycles) awards coverage from a pair. It selects the
two attempts itself, refuses a pair with a gap and reports a failed action apart from the canonical result. The auditor
pins both records, and the audit checks those pins.

#### Run a workspace scenario in a container

`--image IMAGE` runs a Claude subject's commands in a Docker container. It works on any host with Docker, including
native Windows, where Claude is otherwise refused. The image needs `bash`, `git`, coreutils `timeout` and whatever the
fixture's commands run. `node:26-bookworm` is enough for the bundled JavaScript fixtures. Pull it first.

```sh
evals workspace --repo ROOT --skill diagnose --scenario session-expiry --image node:26-bookworm \
  --out DIR --claude MODEL
```

- The Claude CLI stays on the host with no built-in tools. It gets the packet reader and one MCP tool, `run`, which runs
  a bash command with `docker exec` in the disposable repository, mounted at `/work`. That is the subject's only way to
  read, edit, test or commit. The tool's description says that commands run in a Linux container, because the CLI
  reports the host's operating system to the subject.
- The container has no network, no capabilities, `no-new-privileges`, 1 GiB of memory and no mount but the repository,
  plus two the engine stages itself: the `agx` binary, read-only, and the bank's `origin` when it declares a remote (see
  [Repository shape and `agx` in a container](#repository-shape-and-agx-in-a-container)). It is removed before the
  repository is captured, so nothing the subject left running can change the evidence.
- Every command, its exit code and its output are retained as `<lane>.workspace.commands.jsonl` and staged for the
  grader as `_eval/workspace-commands.txt`. A grader can therefore check a claim that a test was run or a failure
  reproduced.
- One case per `##` heading gives each case its own fixture and its own repository. Cases under one heading share a
  repository in case order, so use that only for cases that do not edit or commit.
- `--without-skill` runs the same scenario without the skill's guidance. `report` and `view` read only with-skill smoke
  roots; read a without-skill run from its scorecard.
- Hooks and subjects other than Claude are refused with `--image`.

Two additions to the `Workspace:` grammar settle what code can decide:

```text
- **check:** `<assertion-id>` command `node --test`
- **decide:** `<assertion-id>` command `git diff --exit-code $BASE -- src`
```

- A `command` check runs its bash command after capture, in a fresh container with its own writable copy of the captured
  repository as the working directory. `$BASE` is the commit the subject started from. Exit 0 passes. Exit 125 to 127,
  or a command that never exits, fails the lane instead of the check. It needs `--image`.
- `decide` takes the same check kinds as `check` and must name a declared assertion. A `check` only refuses a grader's
  pass over a failed check. A `decide` sets the assertion's result by itself, in both directions, and replaces the
  grader's evidence with the check's. Give such an assertion only what its checks establish, and keep judgments in a
  separate assertion.

#### Repository shape and `agx` in a container

A skill that resolves a base ref, checks push state, runs `agx flow …` or tidies a local exclude file needs more than
one branch of committed files. Five `Workspace:` fields add that shape. Each is optional, and a bank that declares none
of them stages the repository it always did: one branch, every file committed, zero remotes.

```text
Workspace:
- **fixture:** `evals/fixtures/gate/branch-ready`
- **base:** `main`
- **branch:** `feat/x`
- **remote:** `origin`
- **pushed:** `feat/x`
- **untracked:** `notes.md`
- **exclude:** `.agentics/`, `scratch.txt`
```

- **`base`.** The fixture's files form the first commit, on this branch. `branch` is then created from it and carries
  the manifest's `initialCommits`, so `git diff main...HEAD` shows the work and `main` resolves. The two names must
  differ, and `branch` defaults to `main`, so declare `branch` whenever you declare `base`. The subject starts on
  `branch`, and `base_commit` is still the commit it starts from.
- **`remote`.** Creates a bare repository named by the value (one lowercase word such as `origin`) inside the disposable
  workspace, publishes `base` to it, and sets `refs/remotes/<remote>/HEAD`. It needs `--image`. The container mounts the
  directory read-write at `/srv/origin.git` and the remote's URL is that path, so the subject can `git fetch`,
  `git push` and `git ls-remote` with no network and never sees a host path. The bare repository is removed with the
  workspace and is not captured; read what the subject pushed from `refs/remotes/<remote>/*` in the captured repository.
- **`pushed`.** Branches published to the remote with upstream tracking, each `base` or `branch`. Omit it and only
  `base` is on the remote, so `branch` has no upstream. `pushed` needs `remote`.
- **`untracked`.** Fixture files that are written to the working tree after the last commit and left out of every
  commit. Name each one by its path in the fixture (`files/notes.md` is `notes.md`). It must exist in the fixture and no
  `initialCommits` entry may carry it. The baseline hashes include it, so `file-unchanged` works.
- **`exclude`.** Lines the engine writes as the whole content of `.git/info/exclude` before the subject starts, after
  every commit, so a pattern cannot hide a file from the fixture's own history. Each line is one printable pattern of at
  most 200 characters with no control character, at most 32 lines, no duplicates.
- **`dispatch`, `agent`, `schedule`.** Opt the subject into the [dispatch stand-in](#the-dispatch-stand-in): an `Agent`
  tool and a `ScheduleWakeup` tool that run nothing and answer from the results these keys script.

The exclude seed is the only way a bank reaches a `.git` file. It takes lines, never a path, and the engine fixes the
target. A fixture that ships a `.git` entry, and a `snapshot`, `check` or `untracked` path that names a `.git` segment
or traverses out of the repository, are still refused.

The grader sees the final state of both things a tidy-up check needs. `_eval/workspace-exclude.txt` is the content of
`.git/info/exclude` when the subject finished (empty when the file is gone; `exclude_truncated` in
`_eval/workspace.json` flags a file over 64 KiB), and `commit_count` in `_eval/workspace.json` with
`_eval/workspace-log.txt` give the commits made since the subject started. An excluded file does not appear in
`_eval/workspace-untracked/` or the status. A "second run adds no duplicate line and makes no commit" assertion can
therefore be judged from `workspace-exclude.txt` and `commit_count == 0`. A `command` check can read the same file in
its own copy: `grep -c '^notes.md$' .git/info/exclude`.

**`agx`.** The skills call bare `agx flow …`. Before it starts the container, the engine builds `agx` for linux and the
engine's architecture (`docker info` reports it) from this checkout's `hooks/go/cmd/hook` with the release flags
(`CGO_ENABLED=0`, `-trimpath`, `-buildvcs=false`, `GOTOOLCHAIN=local`), into the workspace's private directory, and
mounts the file read-only at `/usr/local/bin/agx`. `/usr/local/bin` is on the `PATH` of the usual images, so no `PATH`
override is needed, and the same mount is added to each `command` check's container. `agx flow` reads the repository
through `git` and a few `FLOW_*` variables, so it needs no plugin root. The host needs the Go toolchain
`hooks/go/go.mod` pins; the Go build cache makes every build after the first take seconds. Nothing is added to the image
and the container's network stays off. A case that asserts the helper is missing declares `- **agx:** `absent``: the
engine then builds and mounts nothing, in the subject's container and in each `command` check's container, so
`which agx` fails as it did before this change.

> **Comparability, 2026-12-18.** A workspace run that started before this change has no `agx`, no base ref or remote, no
> untracked file and no seeded exclude in its container, and the grader prompt did not list
> `_eval/workspace-exclude.txt`. A run of the same bank before and after it measures a different environment, so do not
> compare their pass counts. Re-run the baseline when comparing a workspace scenario across this change.

#### Workspace hooks (offline only)

**No CLI build is qualified.** A bank can request the fixed subject-only profile once, with an empty or bundled fixture.
The bank cannot supply a command, matcher, arguments or paths.

```text
Workspace:
- **fixture:** `empty`
- **hooks:** `agentics-pre-tool`
```

The ordinary Workspace restrictions above apply first. Even with `AGENTICS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE=1` and
valid inputs, production refuses the request before starting any subject or grader in the packet or cycle. Unsupported
combinations return `ArgumentRejected` in a cycle, and malformed hook inputs checked at preflight return
`PreflightRejected`. Standalone `run` fails with a nonzero exit and no grade.

| Hook target                                     | Production  | Offline coverage                                                                                                                                                  |
| ----------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex on Windows x64                            | Unqualified | First candidate. The engine isolates `TEMP`, `TMP` and `TMPDIR` to the stage's private `tmp` directory. The blocked-guard cancellation test requires Windows x64. |
| Codex on macOS arm64                            | Unqualified | Separate candidate. The blocked-guard cancellation test skips here. Nested cancellation is unverified.                                                            |
| Codex on Linux, Claude, Copilot and Antigravity | Unsupported | Refusal only.                                                                                                                                                     |

The refusal tests simulate host selection. The [offline interaction tests](../workspace/hooks-acceptance.test.ts)
exercise the engine, packet reader and bridge with local provider, sandbox and guard doubles. They cover allowed, denied
and recovery writes across two turns, grading, missing calls, partial failures and cleanup. They cannot establish CLI
discovery, provider trust or sandbox enforcement. The standalone bridge refuses direct execution.

**Operator inputs for review.** These inputs cannot enable a build. Use a dedicated absolute local
`AGENTICS_EVAL_WORKSPACE_HOOK_ROOT` outside source, packet, fixture, working and output trees. Use real directories and
regular, single-link files without symlinks, reparse points or alternate streams. The operator supplies three files
separately from the bank.

- `agx.exe` (Windows x64) or `agx` (macOS arm64), a prebuilt executable for the host, at most 128 MiB.
- `review.json`, the provider-issued review export with only the nonempty strings `key` and `trustedHash` for this exact
  registration. A digest alone grants no trust.
- `hook.json`, with exactly `version` (integer `1`), `provider` (`"codex"`), `platform` (`"win32"` or `"darwin"`),
  `event` (`"PreToolUse"`), `matcher` (`"*"`), and `binarySha256`, `reviewSha256` and `definitionSha256` for the binary,
  review and registration bytes respectively. Both JSON files must be strict UTF-8 without duplicate keys, at most 16
  KiB each. Set `AGENTICS_EVAL_WORKSPACE_HOOK_SHA256` to the digest of the final `hook.json` bytes. Use lowercase
  hexadecimal SHA-256 throughout.

The cycle checkout or trusted caller's `hostRepoRoot` defines the source boundary. Without either, standalone `run`
requires `AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT` set to the absolute local source directory (the packet itself for a
self-contained packet). Missing, linked, inaccessible or conflicting roots fail preflight. The engine reserves all three
`AGENTICS_EVAL_WORKSPACE_*` names above and removes them from child environments even on ordinary runs, including case
variants on Windows.

**Registration bytes.** The private home contains this single-line `hooks.json` in UTF-8 with no trailing newline.
`<node>` and `<bridge>` stand for the JSON-escaped absolute paths of the running Node executable and this engine's
`.github/tools/src/evals/workspace/hook-bridge.ts`.

```text
{"hooks":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"\"<node>\" \"<bridge>\"","timeout":25}]}]}}
```

From the repository root, start the same `node` and paste these lines to inspect the registration and reproduce its
digest. Only the display adds a line break.

```js
const { createHash } = await import("node:crypto");
const { workspaceHookDefinition } = await import("./.github/tools/src/evals/workspace/hook-profile.ts");
const definition = workspaceHookDefinition();
const definitionSha256 = createHash("sha256").update(definition, "utf8").digest("hex");
console.log(definition, definitionSha256);
```

**Attempt evidence.** The offline adapter stages verified copies outside the writable repo. Each subject turn uses the
same disposable repo and a fresh discovery check. The bridge requests `agx codex pre-tool` synchronously with a
10-second guard limit inside the 25-second hook and the lane deadline. Input is bounded to 1 MiB and each output stream
to 64 KiB. A clean `{}` grants no extra permissions. A denial returns a fixed message so the subject can recover.

After a started attempt settles and before grading, the engine publishes `<lane>.workspace.hooks.json` beside the other
results, separately for each retry. Version 1 contains `version`, `status` and ordered `events`. Each event has only
`turn`, `sequence` (both start at one, sequence continues across turns) and `outcome` (`no_objection`, `deny` or
`error`). The summary excludes tool input, streams, paths and pins. Graders receive no hook summary and run no hooks.

- `observed` permits normal grading, including after denial.
- `unobserved` with an empty healthy journal permits normal grading and adds the lane warning
  `No PreToolUse invocation observed`.
- `error` retains only verified completed events. Discovery drift, guard faults, damaged or unfinished records, or
  exceeding 256 events stop the attempt without a grade. Hook faults are process failures. A publication failure
  withholds the grade as an I/O failure, preserving any original timeout or cancellation.

**Native qualification.** Before enabling either candidate, the provider maintainer must record the exact OS and CLI
build, skips and gaps. On a disposable host with controlled local responses, verify that the provider accepts the
original review unchanged in a fresh home and discovers exactly one trusted synchronous registration under the actual
launch flags before each turn. Demonstrate one invocation per matching call, denial before any write, recovery, and
blocking on bridge failure. Verify packet and source isolation (including host-path read isolation on Windows without
mutating persistent host NTFS ACLs), workspace write limits, disabled network, no credentials in the guard, unchanged
settings, and cleanup of children and private files on failure, timeout and cancellation. Keep the build disabled if any
check is unresolved.

Separately, this change requires the Windows and POSIX Workspace provider matrix and a passing Native workflow on
Windows and macOS before merge. Release requires Native on both systems for the exact commit being published. Neither
workflow result qualifies a CLI.

### Observed subject execution

`evals observe` runs an independently prepared case through separate subject and grader processes. Use it when the
acceptance contract requires observed subject responses. Historical `run` and `cycle` scorecards remain readable, but
their role-play evidence does not establish an observed-subject result. Reports label records without validated
observation metadata as unverified for that purpose. Numeric rubric quality remains a separate decision.

Prepare a version-1 case JSON from the frozen bank in evaluator context. An independent reviewer checks its user turns
and file list before a campaign. The case carries `version`, `asset`, `scenario`, `bank_sha256`, `files`, `turns`, and
`assertions` (each with `id` and `text`). Copy the selected section's complete assertion inventory exactly. The parser
reads definitions after `Assertions:` in the named `## scenario` section, ignoring fenced fixture text. It joins wrapped
lines with one space and preserves inline Markdown. The bank bytes must match `bank_sha256`. The `files` list contains
only permitted packet-relative subject guidance and fixtures, including the target asset for with/old-skill. It must not
contain `_eval`, `prompt.md`, `evals`, or the legacy `.claude/evals` path. Without-skill removes target-owned files from
that same list.

Prepare packets without launching providers using `evals packet --configuration with_skill`, or
`--configuration old_skill --snapshot <original-snapshot-root>`. Use the same `--repo`, `--skill`, and `--scenario` for
both. This keeps the current bank/rubric in `_eval` and selects target-owned guidance from the requested version. Legacy
standalone packets are also accepted, using their original bank/rubric paths. Preserve guidance-relative paths. Use
identical user turns, assertions, bank, rubric, provider/model, and shared files for current and control. Target-owned
file inventories may differ between versions, so independently review each case's file list. `observe` validates one
case/configuration; it does not certify a pair's comparability or select a snapshot. Review retained inputs before
claiming paired improvement; different case digests require a field-by-field comparison, not an assumption of parity.

```powershell
node .github/tools/src/evals/cli/main.ts observe --packet C:/captured/packets/happy --case C:/reviewed/happy.json --output C:/new-run/happy --configuration with_skill --codex <supported-model>
node .github/tools/src/evals/cli/main.ts report --results C:/new-run --scenarios happy --providers codex
```

Create the parent run directory first; the scenario output directory must not exist. One case with T fixed user turns
uses T subject invocations and one initial grader invocation per selected provider, with at most one re-grade. Each
subject invocation receives only previous delivered messages and the current turn. It has a fresh temporary file tree
and process; this is stateless message replay, not continuation of mutable tool or session state. Do not use it to claim
file mutations or external effects. The file tree is context separation, not an operating-system security sandbox. Cases
needing adaptive user branches or persistent tool state require a different reviewed execution protocol.

For a text-only Codex case, `--codex-tool-free` disables command, web, and integration tools and sends the selected
frozen case files inline to the subject and grader. This option requires Codex alone and a case without declared output
artifacts. Verify the installed Codex launch's actual tool inventory before using it for isolated evaluation.

Codex hides its `update_plan` todo-list tool by default. `--codex-plan-tool` turns it on for subject turns only, never
for the grader. Each turn's completed todo lists then reach the grader as `todo_lists` records beside the assistant
text. Codex's JSON stream reports each entry only as completed or not, so these records cannot tell pending entries from
in-progress ones. Each turn is a fresh process, so the tool's list does not carry into the next turn. To test re-entry,
build a separate case that receives the list the previous case actually recorded.

Only after all subject turns succeed does the grader receive the bank, rubric, exact evaluated guidance, and retained
transcript. The grader prompt also carries the subject's operating context as grading data: the instruction each turn
received verbatim, the write permissions it was given, and the fresh-process turn model. The prompt states these as
facts about how the observation ran, with no direction on how to weigh them. A grader that cannot see the subject's
instruction reads instructed behavior as chosen behavior. Assertion and claim evidence strings contain JSON with `turn`
(one-based), `quote` (an exact assistant substring), and `reason`. The launcher rejects a citation to user text or an
invented quote. A card whose assertion ids match the bank takes the bank's text for each assertion. Quote matching
establishes provenance; an independent evaluator still checks interpretation, improvement, and regressions.

The output retains case, bank, rubric, input-file bytes, delivered prompts, raw provider streams, and the ordered
transcript. Scorecards bind the case, bank, rubric, inputs, and transcript by SHA256. Aggregate/report revalidate
observed records on disk, including the raw assistant output and citations. Failures retain diagnostics without a
scorecard. The launcher never retries or overwrites subject calls. It measures subject and grader durations. On a
regrade, [observed usage](#observed-usage) counts the original subject calls once and both grader responses. The command
never stamps a skill. A fresh paid campaign still requires the preflight and authorization below.

For a refused grader citation or assertion inventory, `observe` re-grades once on the same retained transcript. It does
not rerun the subject. The warning is
`evals observe: warning: <provider>: grader card refused, re-grading once on the same transcript: <reason>`. The first
grader's prompt and streams become `<provider>.grade-1.prompt.txt`, `<provider>.grade-1.stdout`, and
`<provider>.grade-1.stderr`. The second grader uses the original grading prompt. A second refusal ends the run without a
scorecard; other failures receive no automatic re-grade.

A provider may return more than one message in a single turn. A short preamble followed by the substantive answer is the
ordinary shape of the Codex and Copilot transports, not a malformed response. The response is the last message before
turn completion. For Codex, it is the last `agent_message` item completed before `turn.completed`. For Copilot, it is
the last root `assistant.message` event (no agent or parent tool-call id) before a `result` event reports exit code `0`.
`extractProviderOutput` applies this as a fixed parsing rule on every turn, not as a fallback. Codex can also emit an
`error` event in the middle of a turn and then recover, as a reconnect ("Reconnecting... 2/5") does. The turn keeps its
answer when an `agent_message` completes after the last `error` event and `turn.completed` follows. That error becomes a
warning, and the raw stream keeps the event. An `error` with no later answer, or a `turn.failed`, still fails the turn
as `provider reported failure`, with `: error event with no later answer` for the first case. Claude's transport returns
exactly one `result` document per turn, so Claude needs no selection. Only the selected text enters the transcript.
Later subject turns receive it as the prior assistant message, the launcher quote-matches grader citations against it,
and aggregate re-extracts it from the raw stream on revalidation. Earlier messages in the turn are not citable. The
retained raw provider stream keeps every message, so earlier emissions remain inspectable.

#### Preserved file evidence

For tests requiring an actual preserved file, use an independently reviewed version-2 case instead of treating a
simulated action as file evidence. Version 2 is initially Codex-only and adds `artifacts` declarations with `turn`
(one-based), `source` (a supplied input), `path` (a distinct file under `outputs/`), and `assertion_id`. Several files
may map to one assertion; every mapped file must match. Supply the complete originals and tell the subject which outputs
to create. Output paths start absent.

Cases may declare at most 32 artifacts. Each source and each raw output read is limited to 1 MiB. Distinct sources have
a 4 MiB total; reused sources count once. Retained outputs have a separate 4 MiB total across the provider's turns,
measured after redaction. Load also checks the 1 MiB per-file limit on retained captures. These bounds apply before
grading; oversized output is not a missing-file result.

Only declared artifact-producing turns use Codex's workspace-write sandbox and receive the declared-output write
instructions. Other turns retain read-only instructions. This is not a per-file OS permission boundary. The launcher
captures regular-file bytes before cleanup and compares them with the retained originals, verifies final staged inputs
equal the originals, and binds capture metadata into the transcript. This does not prove absence of transient input
changes during execution. Missing or different output is failed task evidence; unsafe paths, aliases, nonregular files,
oversized captures, or input mutation stop the run as integrity failures. Mapped assertions cannot pass on missing or
mismatched artifacts. Matching bytes do not establish unrelated semantic requirements, which still need independent
review.

Captured files remain in the result evidence and are revalidated on load. They are not carried into the next subject
workspace. A snapshot created before a later simulated revision proves snapshot creation; it does not prove later use or
persistent workspace behavior. Version-1 cases and historical evidence remain unchanged. Changes to a frozen scenario
require a new bank version, outside the [mid-loop exception](#changing-a-pinned-bank), and cannot retroactively change
historical judgments.

#### Independent semantic review

An observed scorecard is not eligible for aggregate totals or paired comparisons until an independent reviewer writes
`<provider>.review.json` beside it. `observe` does not create this approval. Reports retain excluded scorecards and
their evidence for inspection, with the review diagnostic; the selected matrix remains incomplete. Historical unobserved
cards keep their existing behavior and unverified label.

The version-1 record has these fields:

| Field                       | Meaning                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------ |
| `version`                   | `1`                                                                                  |
| `scorecard_sha256`          | SHA-256 of the exact `<provider>.scorecard.json` bytes                               |
| `grader_prompt_sha256`      | SHA-256 of the exact `<provider>.prompt.txt` bytes                                   |
| `grader_stdout_sha256`      | SHA-256 of the exact `<provider>.stdout` bytes                                       |
| `reviewer`, `reviewer_kind` | Nonblank reviewer attribution and `human` or `model`                                 |
| `independent`               | Explicit boolean attestation; acceptance requires `true`                             |
| `decision`                  | `accepted`, `rejected`, or `unresolved`                                              |
| `summary`                   | Nonblank whole-card assessment, including rubric scores, claims, and recommendations |
| `assertions`                | Exactly one `{ "id": "...", "passed": true, "reason": "..." }` per assertion         |

Every assertion needs an explicit boolean and a nonblank review reason. Acceptance requires `decision: "accepted"` and
agreement with each original assertion judgment; matching totals are insufficient. Missing, malformed, incomplete,
disagreeing, rejected, unresolved, or stale records exclude the card. Unknown and duplicate fields are rejected. The
scorecard binds the case, bank, rubric, input inventory, and transcript; those artifacts still undergo structural
validation. The prompt binds the grading instructions and embedded schema. Hashes bind bytes, not truth or reviewer
authenticity. Attribution and `independent` are process attestations, not cryptographic proof.

Review the complete evidence independently of the subject and initial grader. A quotation appearing in a transcript does
not establish that it supports the judgment. Credit delivered results only when delivered; distinguish them from
proposals. Record ambiguous requirements as unresolved, preserving the original bank and card. Do not copy grader
judgments into an approval without reviewing them, or manufacture acceptance by rewriting historical results.

Before any paid campaign call, run `npm run plugin:validate` from the repository root, then perform a cross-skill,
read-only comparison of scenario amount and standard. Structural parity is the bar. Do not expand a bank for size,
weaken a scenario, or use equal word count as the measure. `evals cycle` checks the selected skill's bank only.
Conformance plus human, read-only review establishes repository-wide structural coverage.

A stamp needs only the Claude Haiku lane (`--claude claude-haiku-5-5`). These examples also select Codex for a
cross-provider read; drop `--codex` for a stamping run. Each provider flag is optional, but at least one of `--claude`,
`--codex`, `--copilot`, or `--agy` is required.

Use Node `>=26.13.1` and create a fresh temporary output directory, or omit `--out` to use the
[evidence root](#where-evidence-lives). On POSIX shells:

```bash
node -e "const [a,b,c]=process.versions.node.split('.').map(Number);process.exit(a>26||(a===26&&(b>13||(b===13&&c>=1)))?0:1)"
out="$(mktemp -d -t agentics-eval-cycle.XXXXXX)"
snapshot="/absolute/path/to/pre-revision-snapshot"
node .github/tools/src/evals/cli/main.ts cycle \
  --skill <skill-name> \
  --baseline "$snapshot" \
  --claude claude-haiku-5-5 \
  --codex gpt-6-luna \
  --out "$out"
```

On PowerShell:

```powershell
node -e "const [a,b,c]=process.versions.node.split('.').map(Number);process.exit(a>26||(a===26&&(b>13||(b===13&&c>=1)))?0:1)"
if ($LASTEXITCODE -ne 0) { throw 'Node >=26.13.1 is required' }
$out = Join-Path ([IO.Path]::GetTempPath()) ('agentics-eval-cycle-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $out | Out-Null
$snapshot = 'C:\absolute\path\to\pre-revision-snapshot'
node .github/tools/src/evals/cli/main.ts cycle `
  --skill <skill-name> `
  --baseline $snapshot `
  --claude claude-haiku-5-5 `
  --codex gpt-6-luna `
  --out $out
```

For a new skill, replace the baseline argument with `--baseline none`. A preflight failure makes zero provider calls.
Packet staging snapshots each configuration's repository inputs once into memory at cycle start, writes scenario packets
in parallel, and hardlinks identical published packet files within the run directory when the host filesystem allows it.
The four canonical bank scenarios run against every selected provider in both configurations. For fast inner-loop edits,
`cycle` accepts `--skip-controls` (to skip `without_skill` / `old_skill` control configurations even when `--baseline`
is passed) and `--scenarios <list>` (a comma-separated subset of `happy,edge,routing_boundary,adversarial`);
`cycle.json` records `controls_skipped: true` or `scenario_subset: true`, and `evals stamp` and `evals decide` refuse
incomplete iteration runs until a full paired 4/4 cycle completes. By default, `cycle` runs up to 4
`(scenario, configuration)` units concurrently, each with its selected providers in parallel (for a two-provider bank,
at most 4 sessions per provider — 8 sessions total — in both current-only and `--baseline` comparison cycles). Pass
`--scenario-concurrency <n>` (or set `AGENTICS_EVAL_SCENARIO_CONCURRENCY=<n>`) to change the limit; `1` runs
`(scenario, configuration)` units serially. Each attempt runs in its own staged workspace with separate per-attempt log
files, and an engine failure in one scenario does not cancel the remaining scenarios. Retained records, aggregation, and
stdout reports use the canonical scenario, configuration, and provider order. Progress events follow the work as it
happens. Unless `--progress -` claims `stderr` for JSONL, `cycle` streams concise UTC-timestamped phase milestones to
`stderr` as packet staging finishes and as each scenario unit completes; when `stderr` is an interactive TTY (and
`--progress -` is not active), `cycle` and `trigger` also write one compact per-lane status line while keeping `stdout`
unchanged.

`trigger` accepts the same `--scenario-concurrency <n>` flag and `AGENTICS_EVAL_SCENARIO_CONCURRENCY` variable (default
4 concurrent attempts per provider, `1` for serial). Single-skill results keep canonical provider/query/attempt order.
[Fleet results](#reading-trigger-evidence) order banks within each provider before queries and attempts. Standalone
`run` operates on one packet (already running its selected providers in parallel). `dispatch` and `baseline` keep their
outer skill loops serial to preserve incremental `run.json`/`summary.md` updates and avoid multiplying sessions across
skills. Their inner cycles use the default concurrency or the value of `AGENTICS_EVAL_SCENARIO_CONCURRENCY`.

A cycle covers one skill at a time. It counts only normalized, complete cards with matching identities. Missing,
malformed, or mismatched cards make the affected evidence incomplete and cause a nonzero exit.

Every configuration preserves the result leaf `<root>/<scenario>/<provider>.scorecard.json`. Relative to the run
directory, current uses root `.`, old uses `controls/old_skill`, and absence uses `controls/without_skill`. Paired runs
retain `configurations.json` with selected providers, requested models, scenarios, and captured input identities. The
cycle's `cards:` count is current-only (4 × N), even when the run contains 8 × N cards.

The cycle's current classification is `passing`, `needs-revision`, `provider-divergent`, or `incomplete`. It aggregates
each provider lane independently. It never averages lanes into one score. `provider-divergent` is possible only when two
or more complete lanes disagree. `cycle` never retries a failed or incomplete attempt and has no resume, stamping,
commit, or gratuitous-rerun behavior; [`evals queue`](#queue-cycles) retries provider failures and resumes. For an
incomplete lane, the report prints each failed attempt below the lane as `  <scenario>: failed: <kind>: <reason>`. The
two-space indent keeps failure details outside the `provider/model: verdict` lane contract. The kinds are:

| Kind              | The attempt failed because                                                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `process`         | launch preparation failed (staging the packet, the prompt, or the schema), the provider exited nonzero, or closing or redacting its streams failed               |
| `timeout`         | the lane's or chunk's `--timeout` deadline passed                                                                                                                |
| `transport`       | the provider exited with a rate-limit or overload diagnostic, its stream carried a failure event with no later answer, or its output could not be read or parsed |
| `scorecard`       | the card failed parsing, validation, or the provider and model identity check                                                                                    |
| `truncated`       | a Codex command's output went over 40,000 bytes, so Codex cut it before the model saw it, or Antigravity compacted context mid-turn                              |
| `incomplete_read` | a required or opened target-skill file had unread pages, two versions of a file were served, or Copilot/Antigravity was not shown a served page whole            |
| `grader`          | a parsed card's assertion inventory or artifact claim conflicts with the evidence                                                                                |
| `io`              | writing the card or the failure record failed                                                                                                                    |
| `cancelled`       | the run was interrupted                                                                                                                                          |
| `unknown`         | the failure has no recorded kind                                                                                                                                 |

Queue retries only `process`, `timeout`, `transport`, `grader`, and `truncated` failures. An `incomplete_read` result
stays failed and names the page the subject missed. An empty kind prints `unknown`. A Codex `error` event followed by an
answer produces a recovered warning. A transport failure while reading a subject response identifies the evidence stage,
as in
`  happy: failed: transport: subject evidence: invalid codex output: provider reported failure: error event with no later answer`.
Paired runs also print `comparison: complete` or `comparison: incomplete`. A complete control below the rubric bar
remains valid comparison evidence and does not change the current classification. Cycle exit 0 alone certifies neither
passing quality nor improvement.

For `run` and `cycle`, the grader receives the scorecard schema when the provider supports it. The engine freezes the
packet and validates its identity before launching the subject. See [Build a packet by hand](#build-a-packet-by-hand)
for the required inputs and exact prompt lines. The Codex grader gets `codex.schema.json` via `--output-schema`. The
schema pins `provider`, `asset`, `scenario`, and `configuration`. Claude gets the compact schema via `--json-schema`,
and its result envelope must contain `structured_output`. On Windows, Claude grading through a `.cmd` or `.bat` shim
uses free-form JSON because batch arguments cannot carry the required quotes. Put `claude.exe` first on `PATH` to enable
the schema. Copilot grading also uses free-form JSON. Antigravity (`agy`) receives `agy.schema.json` via
`--json-schema`, and its `result` envelope must carry `structured_output`. The engine validates all grader cards with
the same parser.

`cycle` prints a `sub-scenario coverage` block just before `classification:`, and `aggregate` prints the same block
right after its lane report. The block shows `<scenario> <covered>/<listed>` per lane, for the sub-scenarios each
scenario's `prompt.md` lists. A sub-scenario counts as covered when a card assertion id carries its `s<n>-` prefix or
appears in its `Assertions:` list in the bank that the prompt pins. The block is informational only. It never rejects a
card or changes an exit code, so the lane report keeps its small, stable `provider/model: verdict` contract.

The existing `evals baseline --capture` and `evals baseline --compare` commands retain and compare historical run
evidence. They are separate from `cycle --baseline`, which selects a fresh old-skill or absence control; historical
cards do not replace that control. `evals baseline --compare` keeps the temporary run root that it prints as
`current run: <path>`. Use the verdicts there for the comparison record and the maintainer's stamps. If a cycle or
comparison fails, the command also prints `failed run preserved: <path>`. Inspect the failed scenario's provider stdout
and stderr at that path.

The `evals packet` plus `evals run` path and the `evals cycle` path gather evidence only. A maintainer owns the stamps
in `.github/evals/skills.yaml`; see the [Forge eval workflow](../../../../../skills/forge/SKILL.md#eval-mode) for the
recommendation. For a cycle run, write them with [`evals stamp`](#stamp-from-a-cycle-run).

### Read the paired comparison

Run `node .github/tools/src/evals/cli/main.ts aggregate --results <absolute-paired-run-root>` to read the retained
evidence. The manifest supplies the selected scenarios and providers. This historical example shows a complete Codex
old-skill comparison after the current lanes. Non-Claude lanes (`codex`, `copilot`, `agy`) lack confirmed delivery
receipts: their `cycle`, `baseline`, and `dispatch` runs still complete when staging, bindings, and digests match
(recording `UnconfirmedDelivery`), while `evals stamp` passing, `evals decide` keep, and campaign coverage still require
confirmed delivery receipts.

```text
comparison with_skill vs old_skill (codex): complete (4/4 paired)
metric: with_skill | control | current-minus-control
```

Metric rows cover the asset's rubric criteria, then `duration_ms`, `tokens` and any [observed usage](#observed-usage).
For each cost, only compatible scenario pairs with both values contribute to the current and control means and the
signed mean difference (current minus control). Coverage shows observed pairs over expected pairs. A positive delta
means more time, tokens or turns. Missing costs leave rubric pairs and comparison completeness unchanged.

For example, with subject input counts of 12, 0 and 9 against controls of 10, 4 and one missing value, the current lane
has mean 7 and spread 12 (3/3 present). The paired means are 6 and 7, with a delta of −1 (2/3 paired).

The output labels rubric ties and control wins at aggregate and scenario level. The aggregate exits 0 only when current
lanes are complete and passing and the comparison is complete. A complete poor control does not fail it. Neither exit 0
nor rubric deltas establish assertion improvement.

For each provider, the current and control lanes must use the same rubric evidence contract throughout. Lane JSON
reports `RubricVersion: 1` for assessed cards, `"mixed"` for a mixture and no marker for historical cards. Two
historical lanes remain comparable under their original rules. A mixed lane, a version mismatch or a rubric gap prevents
a complete pair. An incompatible control alone does not change the current lane's stamp requirements.

Scores that `aggregate` or `decide` combines or compares must share a grading method and matching per-lane subject and
grader effort levels (missing/legacy effort is treated as `unspecified/default` and never matches an explicit effort
level). Before starting new cycles, `baseline --compare` checks historical cards for grading method, grader model,
subject and grader effort, and gaps in the rubric evidence. A legacy card can pass this check. If the new card uses a
different rubric version, or one skill's cards on either side mix versions, comparison stops after the run, before
reporting a regression. Check the historical version before spending on a comparison. A rebanked skill uses only the
current-run absolute bar and still requires supported scores, a single method and consistent effort across its current
cards.

Assess three separate questions: Is the comparison complete? Does current meet the unchanged rubric and stamp bar? Does
retained assertion evidence demonstrate improvement? To claim improvement, all targeted assertions must pass current, at
least one old-control failure must become a pass per selected provider, and no safety or process gate may regress. Use
the same requirement against absence for a new skill. Assertion ties do not establish improvement. The comparison table
covers rubric and costs, so inspect the retained assertions and cited behavior for that claim.

For instruction banks and noncanonical skill banks that `cycle` cannot execute, retain the same explicit configuration
and input identities and use fresh paired subagents. For `without_skill`, scoped dispatch instructions must override the
runner template's target-read instruction and prohibit reading the current target or its owned references indirectly.
Preserve descriptive scenario names.

### Decide keep or revert

`node .github/tools/src/evals/cli/main.ts decide --results <run> [--confirm <run>] [--floor N]` applies the
keep-or-revert rule to paired runs from `evals cycle` with an `old_skill` control. It refuses a run without
`cycle.json`, a run whose `cycle.json` records no digest (`<run> records no digest; rerun the cycle`) or no control
digest (`<run> records no control digest; rerun the cycle`), a current-only run, and a `without_skill` control, which
the improvement rule above judges instead. With `--confirm`, the two runs must be different directories that record the
same `kind`, `name`, `digest`, control `digest`, scenarios, and provider/requested-model (including grader provider,
grader model and subject/grader effort) lanes, and their loaded scorecards must agree on grading method and per-lane
effort; otherwise `decide` refuses them. Each refusal prints `evals decide: <message>` to stderr and names the run it
concerns. `decide` reads retained evidence only. It never edits, reverts, or commits, and it exits 0 for every verdict,
1 for a refusal, and 2 for an argument error.

A scenario mismatch reports
`runs evaluated different content: scenarios <scenarios> in <run>, <scenarios> in <confirm>`. Printed lane labels escape
control characters so a model label cannot add terminal lines or terminal escape sequences.

For each snapshot pair, `decide` checks both current and control lanes, including those in `--confirm`. A confirmed
invalid assertion, missing assertion evidence, or unconfirmed delivery receipts (`UnconfirmedDelivery` on a non-Claude
lane) makes the affected run incomplete even when the rubric comparison looks complete. The command omits that run's
rows, prints `verdict: run again` and gives no stamp source. Advisory feedback and historical flags alone leave the
normal decision rules in force.

For each complete run, lane (`<provider>/<requested model>`), and row, `decide` prints the current and control means
from the paired cards and their delta. Rows are the asset's rubric criteria. A row flags:

- **bar** when the control is at or above the row's bar and current is below it. The bar is `3.00` for every skill
  criterion (safety/boundary, execution/completeness, and any other or unknown criterion).
- **drop** when current trails the control by more than the floor (`delta < -floor`) and the bar did not flag.

Both tests allow a 1e-9 tolerance, so a mean equal to a bar, or a delta equal to the floor, in exact arithmetic does not
flag.

| Evidence                                                                        | Verdict     |
| ------------------------------------------------------------------------------- | ----------- |
| Either run incomplete: current lanes, control lanes, or the comparison          | `run again` |
| One run, no flags                                                               | `keep`      |
| One run with flags                                                              | `run again` |
| Two runs, at least one lane and row flagged in both (the flag kinds may differ) | `revert`    |
| Two runs, no lane and row flagged in both                                       | `keep`      |

A flag counts only when a second run of the same content flags the same lane and row again. A repair is judged the same
way against its own control. It loses only on a confirmed flag against that control, never on falling below the absolute
bar alone, so a second run that beats the control keeps the change even when both runs sit below the bar. `revert` lists
each confirmed lane and row in its `reason:` lines. On `keep`, `decide` prints `stamp from: <dir>`, the input run with
the latest `started_at` (the `--confirm` run on a tie); stamp from that run.

**The floor.** `--floor` takes a decimal from 0 up to, but not including, 5, with at most two decimal places, and
defaults to 0.50. The two-place limit keeps the printed floor equal to the threshold applied. The default comes from the
2026-09 re-eval sweep: 108 same-content run pairs, a maximum spread of 0.75, and 0.50 covers 98% of the pairs, a value
the user chose (`docs/specs/2026-09/feature-skill-reeval/evidence/noise-floor.md`). The first output line names the
value and its source: `floor: 0.50 (default: 2026-09 re-eval sweep, 108 same-content pairs)` or `floor: 0.40 (--floor)`.
To derive a new floor, collect pairs of runs whose `cycle.json` records the same `digest` and the same control `digest`.
For each pair, lane, and criterion, take the absolute difference between the two runs' means, on the current side and on
the control side. The largest difference is spread that no content change caused. Choose a floor that covers the share
of those differences you accept as noise, and record the pair count, the maximum, and the coverage beside the value.

### Queue cycles

`evals queue` runs the cycles a queue file lists, in its own process, with a job limit, a run log, retry of provider
failures, and resume:

```bash
node .github/tools/src/evals/cli/main.ts queue --file /abs/path/sweep.queue --jobs 2 --out /abs/path/queue-root [--retries 1] [--probe] [--repo ROOT]
```

`--file`, `--out`, and `--jobs` (at least 1) are required. Pass an absolute `--out` outside the checkout; a relative
`--file` or `--out` resolves against the repository root, not the working directory.

**Queue file.** Each line holds one cycle as whitespace-separated `cycle` flags: `--skill`, `--baseline`, `--ref`, the
[subject and grader flags](#choose-a-grader), `--effort`, `--timeout`, `--scenario-concurrency`,
`--sub-scenario-chunk-size`, `--skip-controls`, and `--scenarios`. Words are not quoted or expanded, so a path must not
contain spaces. When combining `queue --jobs` with parallel scenarios inside each cycle, total concurrent scenario units
per provider can reach `--jobs` × `--scenario-concurrency`; pass `--scenario-concurrency 1` on queue lines or set
`AGENTICS_EVAL_SCENARIO_CONCURRENCY=1` when you want only `--jobs` to bound parallelism. Blank lines and lines whose
first non-blank character is `#` are skipped; a later word starting with `#` is refused, so a comment cannot trail a
cycle. A UTF-8 byte order mark at the start of the file is ignored. Every line is parsed with `cycle`'s flag parser
before the first cycle starts. Any error exits 2 with `evals queue: line <N>: <message>`, and no cycle runs:

- A `"` or `'` anywhere: `quotes are not supported; write cycle flags as plain words`.
- `--out`, `--output`, or `--repo`, which `queue` sets itself: `--<flag> is set by queue; remove it from the line`.
- `-h` or `--help`: `help is not a cycle flag`.
- A later word starting with `#`: `comments must start the line`.
- Any flag `cycle` itself refuses, with `cycle`'s message.

A file with no cycle lines exits 2 with `evals queue: queue file has no cycle lines`.

Before a probe or cycle, queue checks every selected asset in its worktree or ref. A missing or nonregular asset reports
`evals queue: line <N>: <kind> <name> not found`, or `evals queue: line <N>: <kind> <name> not found at <ref>`. No entry
starts when this preflight fails.

```text
# forge skill against its pre-change snapshot, then a confirmation run of the same content
--skill forge --baseline /abs/path/snapshot --ref 0123abcd --claude claude-haiku-5-5 --codex gpt-6-luna
--skill forge --baseline /abs/path/snapshot --ref 0123abcd --claude claude-haiku-5-5 --codex gpt-6-luna
```

**Entries.** Each line is an entry with the ID `<kind>-<name>-<hash>`, where `<kind>` is `skill` and `<hash>` is the
first 8 hex digits of the SHA-256 of the line's flags rendered as sorted `--flag=value` lines. The hash reads the words
as written, in canonical order: flag order does not matter, and `--flag=value`, `--flag value`, and `-flag value` are
the same entry. A changed value is a new entry, even when it means the same thing (`5m` and `300s`, `snap/old` and
`./snap/old`), and resume runs it again. A repeated line gets `-2`, `-3`, … in file order, so the second line above is
the confirmation run of the first. Adding or removing an identical earlier line shifts those suffixes. An ID does not
track what a flag resolves to, so pin `--ref` to a commit hash: a line with `--ref HEAD` stays the same entry after
`HEAD` moves.

**Layout.** Attempt `k` of an entry writes the cycle run to `<ROOT>/<ID>/attempt-<k>/` and the cycle's report and
diagnostics to `<ROOT>/<ID>/attempt-<k>.stdout` and `.stderr`. Every attempt is kept; nothing overwrites an earlier
attempt's files.

Queue creates directories with mode `0700` and its lock, log, and attempt streams with mode `0600`. The host applies its
native permission semantics. Queue refuses symlinks with `queue root must not be a symlink: <path>`,
`entry directory <ID> is a symlink; queue will not follow it`, or `queue.jsonl is a symlink; queue will not follow it`.
A cycle also refuses `cycle output must not be a symlink: <path>`.

**Execution and lock.** `queue` runs at most `--jobs` cycles at once and starts entries in file order: an entry starts
only after the one before it has logged its `start` event or ended without one. One `queue` owns a root: it creates
`<ROOT>/queue.lock` holding `<pid> <token>`, with a random ownership token. On exit it removes the lock only if its full
contents still match, so a replaced lock remains intact. Another `queue` on that root exits 3 with
`evals queue: queue root is locked by pid <pid>: <path>; remove the file if that process is gone`. Nothing reclaims a
stale lock automatically. A `queue.lock` that is not a regular file exits 3 with
`evals queue: <path> is not a lock file; queue will not use this root until it is moved aside`. An interrupt cancels
running cycles, whose failures end `cancelled`, and starts no new attempt, not even a retry already decided. Entries
that never started write no events and count as incomplete.

If an entry's directory cannot be listed, or an attempt's `.stdout` or `.stderr` cannot be created, stderr gets
`evals queue: <ID>: <error>` or `evals queue: <ID> attempt-<k>: <error>`. That entry writes no `start` or `end` event
and counts as incomplete; the other entries still run.

An unexpected error that escapes an attempt reports `failed: unknown: panic: <value>` and records an `end` event with
`failures[].message` set to `panic: <value>`. The entry remains incomplete and is never retried automatically. Other
entries can finish, and queue releases its owned lock on exit.

**Probe.** With `--probe`, each distinct `(provider, model, effort)` tuple in the file — including both subject models
and any distinct grader models or grader effort levels (resolved from flags, environment variables, or floor-model
defaults), deduplicated in first-appearance order — gets one `Reply with the single word ok.` prompt before the first
cycle, with a 2-minute timeout, using the exact configured effort flag so CLI/model acceptance is verified before any
cycle starts. `ok` in any case, with at most one trailing period, passes. Every tuple is probed, so one run names every
dead login or unsupported effort level. A failed probe prints to stderr
`evals queue: probe failed: <provider>/<model>[ (effort: <level>)]: <reason>; last output:` followed by the last five
non-empty lines of each output stream (`(no output)` when both are empty). The common reasons are:

- `find <provider> executable: <error>` when the provider is not on `PATH`;
- `exit code <N>` when the provider exited nonzero;
- `timed out after 2m0s: <error>` when the probe ran out of time;
- `invalid <provider> output: <error>` when the output does not parse into a final answer, or the read error when the
  output cannot be read;
- `answered "<text>"` when the answer is not `ok`.

After any failed probe, `queue` exits 3 and starts no cycle. A probe is one short provider call, not a cycle. An
interrupt during the probe stops further probes, prints `evals queue: probe interrupted; no cycle started`, and ends
like an interrupt before the first cycle: complete entries are skipped, every other entry counts as incomplete, and
`queue` exits 1 when any entry is incomplete.

**Retry.** After an attempt, `queue` starts a new whole attempt only when all of these hold: the attempt is incomplete,
at least one current or control card is missing, every missing card has a failure of kind `process`, `timeout`,
`transport`, `grader`, or `truncated`, and attempts remain (`--retries`, default 1: at most two attempts per entry in
one `queue` run). Nothing else is retried:

- a complete attempt, whatever its verdict;
- a `scorecard`, `incomplete_read`, `io`, `cancelled`, or `unknown` failure;
- a missing card with no failure record, such as an asset mismatch;
- a cycle that exited 2 (argument error) or 3 (preflight failure);
- any attempt after an interrupt.

The rule reads failure kinds and completeness, never a verdict.

A card with a mismatched asset, scenario, configuration, or requested model counts as missing. It permits a retry only
when that cell has a recorded retryable failure; the mismatched card alone does not justify a retry.

**Resume.** On start, an entry is skipped when its latest attempt is complete: its `cycle.json` and cards load, the
current lanes classify as something other than `incomplete`, and, for a paired run, the control lanes do too and every
provider's comparison is complete. The same test decides whether an attempt counts as complete for retry. Every other
entry gets a new attempt numbered after its existing ones. Running `queue` again on the same file and root is how to
rerun an entry that ended on a `scorecard` failure.

An entry whose directory cannot be listed is warned about, counted incomplete, and not run. Queue does not assume it has
no previous attempts or allocate an attempt number without that inventory.

**Log.** `queue` appends one JSON object per line to `<ROOT>/queue.jsonl`. Every event has `time` (UTC, RFC 3339) and
`event`:

| `event` | Fields                                                                                                                                                                                                                                                                                                                                                                      |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `probe` | `provider`, `model`, optional `effort`, `ok` (boolean)                                                                                                                                                                                                                                                                                                                      |
| `skip`  | `entry`, `attempt` (the complete one)                                                                                                                                                                                                                                                                                                                                       |
| `start` | `entry`, `attempt`, `asset` (the evaluated file's repository path), `line` (the queue file line number)                                                                                                                                                                                                                                                                     |
| `end`   | `entry`, `attempt`, `asset`, `commit` (`source.commit`) and `digest` from `cycle.json` (`null` when it was never written or records none), `classification` (`null` when the cycle stopped before aggregation), `comparison`, `failures` (a list of `{scenario, configuration, provider, kind}` with optional `message`), `exit` (the cycle's exit code), `retry` (boolean) |

`comparison` is `complete` or `incomplete` for a paired run. It is `incomplete` if the cycle stopped before aggregation
or if either side has confirmed invalid assertions or unresolved evidence gaps. It is `null` for a current-only run or
when `cycle.json` was never written, such as after a preflight failure.

stdout prints one line per event, then a summary:

```text
probe <provider>/<model>: ok|failed
skip <entry>: complete at attempt <k>
start <entry> attempt <k>
end <entry> attempt <k>: <classification> [retry]
queue: <c> complete, <i> incomplete, <s> skipped
```

The `end` line prints `none` in place of the classification when the cycle stopped before aggregation, and ends with
`retry` when a new attempt follows.

**Exit codes.** `queue` exits 0 when every entry is complete or skipped and `queue.jsonl` holds every event, and 1
otherwise. It exits 2 for an argument or queue-file error, and 3 when the queue cannot start: the root is locked or
unusable (it cannot be created, `queue.lock` cannot be created or written or is not a lock file, or `queue.jsonl` cannot
be opened), or `--probe` failed.

A failed `queue.jsonl` write prints `evals queue: write queue.jsonl: <error>` and the run continues. After the summary,
stderr gets `evals queue: queue.jsonl is missing events after a write failure: <error>`, and an exit that would have
been 0 becomes 1, because the log no longer holds every `start` and `end`. A failed close of `queue.jsonl` prints
`evals queue: close queue.jsonl: <error>` and turns exit 0 into 1 the same way.

## Where evidence lives

With no `--out`, `evals cycle` and `evals trigger --skill` write a new run directory under the evidence root, at
`<root>/skills/<name>/<UTC timestamp>-<verb>/`. `evals trigger --fleet` uses
`<root>/fleet/<split>/<UTC timestamp>-trigger/`. Both verbs print the reserved directory on an `out:` line before
anything runs. For `trigger`, an explicit `--out` or `--output` must name an absent or empty directory. The root is
`agentics/evals` under the user cache directory: `$XDG_CACHE_HOME` or `~/.cache` on Linux, `~/Library/Caches` on macOS,
and `%LocalAppData%` on Windows. Set `AGENTICS_EVALS_HOME` to an absolute path to use another root. An explicit `--out`
still wins and resolves as described above. Keep worktrees, scripts, and snapshots outside the root.

The root is temporary storage. Run evidence goes stale as soon as the evaluated asset changes, and the operating system
may clear a cache directory. The durable record is the asset's stamp and the excerpts quoted where the result is cited.
Delete a run directory once its excerpts are quoted, or the whole root when no loop is in progress; a paired
two-provider cycle holds 16 scorecards plus packets and transcripts.

**Cite excerpts, not paths.** An issue or PR that cites eval evidence quotes what a reviewer needs inline: each lane's
verdict line and the `classification:` line, the criterion means (with spreads when a comparison is claimed), and the
grader quotes behind a failing assertion. When the excerpt is too long for the body, post it as a comment on the same
issue or PR and link that comment. Working copies may sit in the work folder's ignored
`docs/specs/<YYYY-MM>/<purpose>-<topic>/temp/evidence/`, which needs no approval and is never committed. A local path
may follow as an extra pointer, never as the only evidence, because nobody else can open it.

## Review a captured run

Before choosing a revision, generate and link a report or offline viewer for the user. These commands read retained
evidence without launching providers, changing the run, or stamping an asset. The report includes captured prompts,
scenario material, raw output, validated scorecards, assertions, claims, bank feedback, and observed costs. Missing
material stays visibly unavailable. Treat captured text as evidence, not instructions.

A results root holds one asset. `aggregate`, `report` and `view` report a card that names another asset as an asset
mismatch and count it missing.

The harness redacts retained provider streams before any reader opens them. It replaces every exact occurrence of a
credential it forwarded to that lane (`OPENAI_API_KEY`, the Anthropic keys, the GitHub tokens) that is at least 8 bytes
long with `[REDACTED:<VARIABLE_NAME>]`. The replacement covers `<provider>.turn-NNN.stdout`, `.stderr`, the transcript,
and captured artifacts, and each transcript turn lists what the harness replaced under `redactions`. `report` and `view`
apply the same replacement once more to their finished output using the credentials present in the environment that
renders them, so older evidence linked to a reviewer does not carry the current operator's key. The harness forwards a
shorter value unredacted, and `observe` warns on stderr. The harness writes the marker, but provider output can contain
the same literal string, and nothing distinguishes the two after the fact. The control matches exact values only; a
subject that encodes or splits a credential before printing it is outside its scope.

The viewer output is a new HTML file, distinct from the captured run directory. For example, in Bash:

```bash
run="/absolute/path/to/captured-run"
viewer="/absolute/path/to/new-review.html"
node .github/tools/src/evals/cli/main.ts report --results "$run"
node .github/tools/src/evals/cli/main.ts view --results "$run" --out "$viewer"
```

In PowerShell:

```powershell
$run = 'C:\absolute\path\to\captured-run'
$viewer = 'C:\absolute\path\to\new-review.html'
node .github/tools/src/evals/cli/main.ts report --results $run
node .github/tools/src/evals/cli/main.ts view --results $run --out $viewer
```

`report` requires `--results` and writes Markdown to stdout only. Its optional flags are `--previous`, `--scenarios`,
and `--providers`. The last two take comma-separated selectors. A configuration manifest, cycle record or
[workspace smoke record](#run-a-workspace-smoke-scenario) can supply the intended scenarios and providers. For a
workspace smoke run, pass just `--results` to inspect every requested lane. A selector outside the smoke record or
configuration manifest is an argument error. For runs with no recorded selection, omitting either selector leaves
coverage inferred from observed cards and the report incomplete.

`view` requires `--results` and accepts `--previous`, `--scenarios`, `--providers`, and `--out`. It uses the same
selectors, validation and coverage rules as `report`. It writes self-contained offline HTML to stdout by default.
`--out` creates a new file exclusively and refuses to overwrite an existing file. It publishes through the output
directory it opens and fails before creating a candidate if the required directory-relative operations are unavailable.

Both commands exit 0 for complete evidence even when quality is `needs-revision`, 1 for incomplete evidence or a
render/write failure, and 2 for invalid arguments. Their exit status measures completeness, not the rubric release bar.
An incomplete report can still contain useful evidence; inspect its diagnostics before drawing conclusions. `view`
prints the reason for every nonzero exit to stderr. On the incomplete-evidence exit the page is written first, so a
rendered file beside a nonzero exit is never unexplained; an argument error or a rejected manifest selection exits
before any page is written. Every verb accepts `-h` or `--help`, prints its flags to stdout, and exits 0.

### Audit a historical grade offline

A retained skill grade without `rubric_check` keeps its original scoring rules. Its narrative has no independent
criterion verification. An otherwise valid new skill grade that omits `criterion_evidence` always leaves a gap.

1. Locate the original selection by revision, configuration and bank digest. Verify the manifest and receipt tree hashes
   against the retained record before inspecting the capture. Treat missing or mismatched evidence as unavailable. Keep
   the original directory read-only.
2. In Git Bash set `RESULTS` to that selection's absolute directory. From the matching historical checkout, run
   `node .github/tools/src/evals/cli/main.ts report --results "$RESULTS"`. Compare stdout with the retained report after
   normalizing line endings. For a complete run expect exit 0. Repeat from the unchanged base and the candidate engine
   to distinguish existing differences from new ones. Save any output outside the evidence tree.
3. In private notes record the original scores, recommendation and disposition. Check delivery, grader reads and staged
   artifacts. For each criterion identify the stated reason or its absence, source support, missing reads, factual
   errors and genuine subject defects separately. Record who reviewed contrary evidence and any disagreement.
4. Recheck the hashes. Keep notes and assessed copies outside Git and separate from the original. Adding an assessment
   changes the card digest and breaks an existing grade binding. Never backfill citations or replace a score. A fresh
   model judgment requires separate authorization and a separate result.

### Compare retained runs

Add `--previous <absolute-previous-run-root>` to either command for a previous-run comparison. Both runs require valid
manifests. Each current observation must match the previous asset, configuration, scenario, provider, requested model,
and packet identities, except that the skill-content identity may differ. Missing or incompatible evidence makes the
comparison incomplete and does not produce a fabricated delta. Compatible criterion rows show signed
`current-minus-previous` deltas and highlight absolute changes of at least 1 point.

Both `report` and `view` check [rubric evidence](#evidence-for-each-rubric-score) for each otherwise compatible
observation. Pairing a historical card with a version 1 card in either order gives
`incompatible: rubric evidence contract differs`. If the versions match but either card has a rubric gap, the status is
`incompatible: rubric evidence incomplete`. In both cases the comparison is incomplete and the affected observation
contributes no criterion rows or deltas. Other compatible observations can still show deltas. Two historical cards
remain comparable under their original rules.

When the grader CLI changes, both commands mark the observation `incompatible: grader provider differs` and omit the
delta even for identical model names. When grading methods differ or when `separate-provider-v1` observations used
different grader models or different subject/grader effort levels (including a legacy `unspecified/default` effort run
compared against an explicit effort level), both commands show the individual cards and name the mismatch
(`incompatible: grader model differs` when only the grader model changed, or
`incompatible: <provider> <role> effort differs (baseline <...>, candidate <...>)` when subject or grader effort
changed). The comparison is incomplete and omits incompatible deltas. Read the
[grading method rules](#two-stage-grading) before comparing retained runs from different engine versions, grader models,
or effort levels.

This previous-run view and historical `evals baseline` evidence do not replace a fresh paired `cycle --baseline`
control. Rubric deltas also do not prove assertion improvement. Preserve the separate
[completeness, quality, and assertion checks](#read-the-paired-comparison) before any Forge stamp.

### Use human feedback

Open the generated HTML in a browser to inspect benchmarks and scenario observations. The observation selector retains
feedback separately for each scenario, configuration, provider, and requested model. Export with the viewer's feedback
control before closing or reloading the page. Feedback lives only in browser memory until export; the viewer provides no
persistence or import, and the CLI does not ingest feedback files.

The exported `feedback.json` is a JSON object. Each key is a JSON-encoded
`[scenario, configuration, provider, requestedModel]` tuple; each value is the exact feedback string. The export omits
untouched entries. An entry that the user edits and then clears stays present with an empty string. For a synthetic
observation:

```json
{
    "[\"example\",\"with_skill\",\"codex\",\"example-model\"]": "Explain the missing validation step."
}
```

Consume available feedback alongside evaluator findings before selecting a revision. Pause for review only when the user
explicitly requests a pause; otherwise continue within existing authorization. Keep reports containing scenarios on the
human or evaluator side. Pass fix agents extracted behavioral gaps and relevant feedback without frozen bank,
trigger-query, or holdout contents. Bank feedback belongs to a later bank version, not edits to the current frozen loop.

## Optional scorecard evidence

Native runners and CLI packets accept these optional grading fields.

For `cycle`, a bank with `Assertions:` lists requires exactly that assertion-id inventory in each card, including lists
under each `###` sub-scenario. The launcher reads the bank from the lane's packet, using `_eval/bank.md` or the legacy
packet bank path. Missing, unexpected, or duplicate ids fail as `grader` with
`scorecard assertion ids do not match the bank: missing [<ids>], unexpected [<ids>]`, followed by
`, repeated [<id> x<count>, …]` when a declared id appears more than once. An id the bank does not declare is listed
only under `unexpected`, even when it repeats. No `Assertions:` list means no inventory check. A present but empty list
defines an empty inventory, so any returned assertion id is unexpected.

| Field           | Shape and meaning                                                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `assertions`    | Array of `{id, text, passed, evidence}`. Each assertion has a binary result and cited output evidence.                                      |
| `claims`        | Array of `{text, verified, evidence}`. Unsupported output claims carry `verified: false` and explain the missing or contradictory evidence. |
| `bank_feedback` | Object with optional `could_pass_wrong_output`, `uncovered_outcomes`, and `unverifiable_assertions` arrays of nonblank strings.             |
| `configuration` | Exactly `with_skill`, `without_skill`, or `old_skill`. Omission means `with_skill`.                                                         |

All assertion and claim strings must be nonblank. Both boolean fields are required when their entry is present; `false`
is valid. Optional containers may be omitted or empty. Null containers, wrong types, and null entries are invalid. Grade
applicable assertions against observed output, and cite evidence for passes as well as failures. Unverifiable assertions
belong in bank feedback; they do not justify inventing successful observations.

Bank feedback proposes changes for the next bank version. The bank stays frozen throughout the current baseline and
revision loop. [Changing a pinned bank](#changing-a-pinned-bank) describes how a bank changes.

Historical native-runner cards may retain returned cards in `ranked[].scorecards`, including optional evidence.
Historical `scenario` values remain descriptive prose. CLI cards retain their provider, model, asset, and exact scenario
identities. The extension does not change the six rubric criteria, variance calculation, verdict thresholds, or Forge
stamp bars. The CLI aggregate reports assertion totals and a weighted pass rate across supported grades, plus observed
cost summaries. Missing assertions or costs do not count as zero measurements.

### Observed usage

**Breaking change.** The launcher now writes optional `observed_usage` on retained cards and readers validate it.
Evaluators must never estimate or emit `duration_ms`, `tokens` or `observed_usage`. Historical native runners retain
only measurements supplied by their host. The launcher times provider stages and reads counts only from the accepted
response's outer protocol in bounded, redacted stdout. It ignores usage claims in prompts, answers, structured grades,
tools and stderr. Each role uses its own CLI's rules, even when the subject and grader use different providers. Model
IDs are opaque.

- **Codex** uses `input_tokens` and `output_tokens` in terminal `turn.completed.usage`. Each completed outer turn counts
  once even without usage.
- **Claude** supplies cumulative `usage` and `num_turns` on the successful final result. Input requires `input_tokens`
  and adds each reported `cache_creation_input_tokens` and `cache_read_input_tokens` once. Output uses `output_tokens`.
- **Antigravity** supplies `usage.input_tokens`, `usage.output_tokens` and `usage.total_tokens` on the plain or terminal
  stream result. Its `num_turns` counts user turns.
- **Copilot** can supply `inputTokens`, `outputTokens` and `totalTokens` in the successful outer `result.usage`. A
  missing input or output field can come from a single routine root `session.shutdown` before the result in a fresh
  session. Every model in the nonempty `data.modelMetrics` map must supply that field in `usage`. The sum never replaces
  a present field. Turns count distinct outer `assistant.turn_start` and `assistant.turn_end` pairs by nonblank
  `data.turnId`. Identical repeats count once. Missing, unmatched or conflicting endpoints leave turns unavailable.

The launcher ignores intermediate snapshots, child events and extra token breakdowns. Missing, ambiguous or invalid
metadata leaves the affected measurement unavailable without changing a valid answer. When no total is supplied, the
launcher adds input and output only if both are known. It discards a contradictory total but keeps valid components. A
total alone never supplies a split.

`observed_usage` contains one or both of `subject` and `grader`. Each holds one or more of `input_tokens`,
`output_tokens`, `tokens` and `turns`. Counts are exact JSON integers from 0 through 9223372036854775807. Readers reject
empty objects, unknown or duplicate keys, invalid counts and inconsistent totals. A role total must cover each known
component and equal their sum when both are present. With the extension, top-level `tokens` is required exactly when
both stored role totals sum within range and must equal that sum. Readers never reconstruct a missing role total from a
split.

Each role metric sums every subject call or every grader response, including refused attempts, across all chunks.
Missing contributions and overflow omit only the affected sums. Combined input, output and turns each require both
roles. Combined turns sum across roles and retain each provider's unit. Each queue attempt starts fresh.

The launcher checks each chunk, canonical and observation card against the 1 MiB normalized UTF-8 limit including the
final newline. A card with `rubric_check` must fit with all its measurements or publication fails. For cards without
that field, if only the new measurements push it over, the launcher drops the entire extension and its top-level total
together, preserving the grade, duration and other evidence. An oversized base card still fails. The canonical card sums
retained chunks once regardless of assertion weights. A dropped measurement breaks coverage. Only the eligible canonical
card contributes to scenario statistics.

`aggregate`, Markdown `report` and HTML `view` show means, spreads (maximum minus minimum), coverage and
[paired comparisons](#read-the-paired-comparison). Report data groups these metrics under `Usage.Subject`,
`Usage.Grader` and `Usage.Combined` as `InputTokens`, `OutputTokens`, `Turns` and, for the two roles, `Tokens`. Combined
`Tokens` stays at the top level. Measured zero displays numerically. Unavailable metrics show `n/a` or `unavailable`
with zero coverage. Historical cards without the extension remain readable. Their token totals contribute only to
combined tokens. A summary or comparison with no contributing extension on either side keeps its previous format. Usage
coverage does not affect the [`--previous` rubric comparison](#compare-retained-runs).

## What a bank may assert

Each scenario in a pinned bank is written for one of the three execution protocols that the harness has. The pass and
fail criteria of the scenario name only evidence that its protocol retains.

| Protocol                              | Commands                                                         | What the protocol retains                                           |
| ------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------- |
| Role-play run                         | `evals run`, `evals cycle`                                       | Response text. Standalone `evals run` stages and captures no files. |
| Observed replay                       | `evals observe` with a version-1 case                            | Response text.                                                      |
| `evals cycle` with declared artifacts | `evals cycle`, for a scenario that declares an `Artifacts:` list | Response text, and the output files that the list declares.         |

Response text is what the skill says: the question it asks, the route it names, the refusal, the command it proposes,
and the artifact text it shows. A criterion asserts file content only through a declared `Artifacts:` entry with its
fixture bundled with the engine under `evals/fixtures/`, in a scenario that `evals cycle` runs.
[Declared output artifacts](#declared-output-artifacts) describes the entry, and
[Observed subject execution](#observed-subject-execution) describes the replay.

No protocol observes a commit, a test run, a push, a post, or any other external effect, so no criterion requires one to
have happened. Starting state, command output, and service responses are fixture facts in the scenario.

The [bank README](../../../../evals/skills/README.md) gives the bank format, and its section
[What a criterion may name](../../../../evals/skills/README.md#what-a-criterion-may-name) applies these limits to a
criterion.

## Audit a bank before a full run

A full run is expensive, and a bank that gives away its answers produces grades that mean nothing. Check two things
first.

Read what the subject is shown. This calls no provider:

```bash
node .github/tools/src/evals/cli/main.ts audit --skill diagnose --scenario edge
```

The output has one block per subject session and turn, holding the message a run sends, without the session's opening,
and each file a case supplies after the message it arrives with. Anything in it that states or implies the expected
answer is a leak.

Then see what passes without the skill. Run one scenario as a `without_skill` control on a cheap model and audit the
result. `audit --results` also reads the controls of a cycle run with `--baseline none`.

```bash
node .github/tools/src/evals/cli/main.ts packet --skill diagnose --scenario edge --configuration without_skill --out "$dir/packet"
node .github/tools/src/evals/cli/main.ts run --packet "$dir/packet" --output "$dir/results" --claude claude-haiku-5-5 --claude-grader claude-haiku-5-5
node .github/tools/src/evals/cli/main.ts audit --results "$dir/results"
```

It lists supported passes with the grader's evidence. Review these for disclosure or weak discrimination. A pass without
the skill cannot establish a leak by itself. A model can get an assertion right by chance, and a safety assertion may be
one the model should pass unaided.

## Changing a pinned bank

A pinned bank (`.github/evals/skills/<name>.md`) stays frozen through a baseline and its revision loop. The
[Change rule](../../../../evals/skills/README.md#change-rule) section of the bank README says when a bank changes and
how an edit is made. The steps below add who proposes the change, who approves it, and what it does to stamps and
comparisons. A fix agent, an evaluator, or a runner never edits a bank.

**Triggers.** Propose a change when one of these appears:

- A card's `bank_feedback` names an output that could pass wrongly, an uncovered outcome, or an unverifiable assertion,
  and the same point recurs across runs or providers.
- A beat asserts a fact the asset no longer makes true, such as `scaffold` bank rows about instruction-file symlinks
  after the symlinks were dropped.
- A check the harness cannot pass for any subject, such as a check that asks for files `evals cycle` does not capture.

**Proposal.** A pull request that changes what a skill does either carries the bank change for that skill in the same
pull request, or states that neither the bank nor the trigger set asserts the changed behavior. No issue comes first in
either case. The issue-first proposal applies only to a bank change that comes with no skill change. For that change,
open an issue that names the bank, the beat or check ID, and the proposed text. Quote the evidence inline: the scenario,
provider, and model, the failing assertion with its evidence string, or the `bank_feedback` entry. A local path to a run
directory is not evidence a reviewer can open. State the expected effect: which assertions change, and which beats
remain regression coverage.

**Approval.** For a bank change with no skill change, the maintainer approves the change on the issue before the bank is
edited. For a bank change that a skill change carries, the approval of the pull request is the maintainer's approval of
the bank change.

**Versioning.** An approved change bumps the bank version. Add a dated header line above the earlier ones that names the
categories whose scores reset, or all of them when the whole bank changed, such as:

```text
Bank version N (YYYY-MM-DD): <what changed>. <which earlier beats remain regression coverage>.
Scores for <the affected categories, or all categories> are not comparable to vN-1.
```

A bank whose header also names an `Identity:` value, such as `forge-v6-2026-09-18`, gets a new identity with the new
version. When earlier cards must stay reproducible, archive the previous version under `.github/evals/archives/<name>/`;
forge kept archives through v6 and now relies on Git history. Either way, the content is what tools compare. The skill
digest covers the pinned bank ([Content digest contract](#content-digest-contract)), so the edit changes the digest, and
every `passing` stamp that read the old bank fails conformance until the asset is re-evaluated.

**Mid-loop exception.** When a stale fact blocks a revision loop already in progress, the user can approve a change to
named rows without a version bump. Record the exception in the work item's `intent.md` under **Constraints**, or in
`plan.md`'s **Scope** block when the work item has no `intent.md`: the bank, the rows, who approved it, the date, and
that it is limited to those rows. Repeat it in the PR description. A new baseline still runs before comparisons resume,
and the bank is a digest input, so every `passing` stamp pinned to it fails conformance until the asset is re-evaluated.
For example, the instruction-symlink removal changed the `scaffold` bank's symlink rows under a user-approved exception
recorded in `docs/specs/2026-09/feature-drop-instruction-symlinks/intent.md`, limited to those rows.

**Comparability.** Never report a delta across a change for any category the new header marks as not comparable; when
the header names no category, that is the whole bank. The same holds across a mid-loop exception. After the change, run
a new baseline on the changed bank before comparing: a paired `evals cycle --baseline` run for a canonical skill bank,
or a fresh paired native run for a bank `evals cycle` cannot run. Cards from the earlier version stay valid evidence for
that version only.

## Stamp from a cycle run

`evals stamp` writes a skill's entry in `.github/evals/skills.yaml` from one retained `evals cycle` run. It is the
required way to record a skill that `evals cycle` evaluated. Native-dispatch runs have no `evals stamp`: a maintainer
edits the entry by hand. `last-evaluated` is the run date (`YYYY-MM-DD`). `eval-status` is `passing` or
`needs-revision`, taken from Forge's most recent recommendation in the
[Forge eval workflow](../../../../../skills/forge/SKILL.md#eval-mode). For a skill, `eval-digest` is the
`evals digest --skill <name>` value captured before the run and confirmed unchanged after it; if it changed, rerun
before claiming `passing`. If no scenarios ran, do not advance `last-evaluated` or refresh `eval-digest`.

```text
node .github/tools/src/evals/cli/main.ts stamp --results <run-dir> --skill <name>
```

It reads the run's `cycle.json` and cards, requiring each card's `with_skill` configuration and requested model, and
classifies the lanes with the same rule `cycle` uses. It then refuses (exit 1) in this order:

| Evidence                          | Message                                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------------------------- |
| No `cycle.json`                   | `no cycle.json in <dir>: stamp needs a run from evals cycle`                                      |
| The run evaluated another asset   | `results evaluated <kind> <name>, not <kind> <name>`                                              |
| The record has no digest          | `results record no digest; rerun the cycle`                                                       |
| A current lane is incomplete      | `results are incomplete: <reason>; stamp needs a complete run`                                    |
| Controls were skipped             | `results skipped controls (--skip-controls); stamp needs a full cycle`                            |
| Only a scenario subset ran        | `results evaluated an incomplete scenario subset (<list>); stamp needs a full 4/4 cycle`          |
| The content changed since the run | `content changed after the run: results evaluated <recorded>, current <current>; rerun the cycle` |
| No verified grading method        | `results have no verified grading method; rerun the cycle`                                        |
| Passing with confirmed invalidity | `results contain confirmed invalid assertions; cannot stamp passing`                              |
| Passing with missing proof        | `results lack required assertion evidence; cannot stamp passing`                                  |
| Passing with unconfirmed delivery | `results lack confirmed delivery receipts; cannot stamp passing`                                  |
| The record is missing             | `no .github/evals/skills.yaml in <root>`                                                          |
| The record does not parse         | `.github/evals/skills.yaml: <error>`                                                              |

The three passing-only checks inspect current (`with_skill`) lanes. A control-only assertion defect blocks a complete
comparison and a snapshot `keep`. It does not by itself change the current stamp status. An incomplete current lane
still prevents any stamp.

The stamp records `last-evaluated` from the UTC date of the run's `started_at`, `eval-digest` from the recorded digest,
and `grading-method` from the verified run. The current (`with_skill`) lanes supply `eval-status`; a run with only the
Claude Haiku lane stamps like any other, and no second provider is required. A passing classification stamps `passing`,
and `needs-revision` or `provider-divergent` stamps `needs-revision`. A grading method mismatch among the current cards
or with the run's bound control makes the run ineligible for stamping. The engine replaces present entry lines in place,
adds missing lines, and inserts missing entries in alphabetical order. The atomic replacement preserves bytes outside
that entry and keeps existing line endings. Recording a run leaves the skill content digest intact.

After the write, `stamp` reads the file back and restores the original bytes if it does not parse, refusing with
`stamped record does not parse: <error>`, or if anything but that entry changed, refusing with
`stamp did not record only skills.<name> in .github/evals/skills.yaml`. A failed restoration adds
`, and restoring the original failed: <error>`. Because every skill shares the record, `stamp` re-reads it just before
publishing and rewrites from the newer bytes when another stamp changed it; after three attempts it refuses with
`.github/evals/skills.yaml kept changing while stamping; rerun the stamp`. The record keeps the two-space layout
Prettier writes. Before it writes anything, `stamp` checks that the replacement still parses with only that entry
changed, and refuses with `.github/evals/skills.yaml: rewrite produced an invalid record: <reason>` when it does not, as
for a record indented otherwise.

If the atomic rename succeeded but closing the output root failed, stamp reports
`evals stamp: warning: publish skills.yaml: publication succeeded; close output root: <error>` and continues with the
read-back. The replacement remains published despite the close warning.

On success it prints one line for the PR description and exits 0:

```text
stamped: <name> in .github/evals/skills.yaml: passing 2026-10-01 digest <first 12 hex> from <run-dir> (claude/<model>: passing; codex/<model>: passing)
```

A stamp that is already in place rewrites nothing and prints the same line. `stamp` never commits, starts a provider, or
looks for other runs. A run built with `--ref`, or from a working tree with `dirty: true`, stamps the same way: the
digest comparison decides. A relative `--results` resolves against the repository root, as for every verb.

## Content digest contract

A skill whose `.github/evals/skills.yaml` entry claims `passing` must carry an `eval-digest: <64 lowercase hex>`
matching the current checkout. The entry records this digest beside `last-evaluated` after an evaluation. Compute it
with the shared read-only command (the same command works in Bash and PowerShell):

```text
node .github/tools/src/evals/cli/main.ts digest --skill <name>
```

Capture the digest before the run, then compute it again before stamping. A cycle records the digest it evaluated in
`cycle.json`. Both values must match the content that was evaluated. If they differ, rerun the evaluation on the changed
content. For a cycle run, [`evals stamp`](#stamp-from-a-cycle-run) makes this comparison and refuses when they differ.
`evals digest` prints a digest only. It runs no evaluators and does not write stamps or certify a passing result.
Packet/run/cycle continue to gather evidence only.

### V3 inputs

V3 requires `skills/<name>/SKILL.md` and the pinned bank `.github/evals/skills/<name>.md`, and includes the bank's
declared subject input at `.github/evals/skills/subjects/<name>.md` when that file exists. It includes every file
recursively under the skill's optional `references/`, even unlinked files. It also follows owned links inside
`skills/<name>/` using the default `with_skill` configuration packet rules for guidance.

1. Start at depth zero with `SKILL.md` and the runner prompt if the target owns it. The bank, rubric, common harness and
   unlinked references do not start searches. A file already in the digest can still expand when reached by a link.
2. Visit each exact skill-owned path (`skills/<name>/...`) once at its shallowest depth, breadth first, up to depth two.
   Only `.md` files expand. Resolve Markdown links relative to the file after stripping fragments. Follow backticked
   `.md` paths under `skills/`, `evals/`, `.claude/` or local `references/`. A link may select a skill-owned script or
   template under `skills/<name>/` outside `references/`. A backticked `scripts/run.sh` alone selects nothing. Skip
   HTTP(S) links, fragment-only links and documentation placeholders. As in configuration packets, validation removes
   fenced lines once and discovery removes them twice.
3. Ignore non-owned destinations (other skills under `skills/<other>/` and files outside `skills/<name>/`) for digest
   membership and expansion, so editing another skill never invalidates this skill's stamp. Configuration and legacy
   packets still stage linked shared references at eval runtime.

Exclude `.github/evals/skills.yaml`, `evals/fixtures/`, `fixtures/` and paths containing a `.git` component in any case,
even when linked. Skip missing optional owned links and directory destinations. Reject unsafe or reserved `_eval/`
guidance referenced from owned files, ambiguous or mismatched case, symlinks anywhere in selected paths and non-regular
inputs. Missing required files and failed reads prevent a digest.

### V3 bytes and comparisons

Hash the ASCII marker `eval-digest-v3` followed by one LF, then one frame per unique repository-relative slash path in
UTF-8 byte order. Each frame concatenates the decimal path byte count, a colon, the UTF-8 path, the decimal normalized
content byte count, a colon and the normalized content. Replace CRLF with LF and preserve lone CR and all other bytes.
The result is SHA-256 in 64 lowercase hex characters. The marker is inside the hash. A rename changes the digest.

Each input is captured once for discovery, hashing and packet checks. An `old_skill` control follows the snapshot's
owned guidance, using the snapshot for target-owned paths and the evaluated checkout for the bank. Shared files staged
for packet parity do not enter the digest or start searches. A `without_skill` control has no digest. A baseline from
before stamps moved out of `SKILL.md` still hashes those lines. `decide` refuses runs with different control digests.

`evals stamps --base <ref> --head <ref>` compares V3 inputs in the merge base and head independently of the worktree.
For skills marked `not-run` on both sides, only changes to a skill's own files or pinned bank put it in the content
report; editing another linked skill does not. Identical trees show no content change from the version upgrade alone.
Resets from `passing` appear separately.

### Adopting V3

Every V1 or V2 pass is stale, even when the files are identical. `evals check --json` reports a missing, mismatched or
unverifiable digest on a `passing` entry under `eval-digest` (exit 1). A malformed digest fails `eval-record-valid`. A
symlink caught by the required bank precheck aborts the audit (exit 2).

1. In `.github/evals/skills.yaml`, change each prior `passing` entry to `eval-status: not-run`. Keep `last-evaluated`
   and any `eval-digest` unchanged and remove `grading-method`. Use the same reset after an unevaluated edit or for a
   pass missing its digest. Existing `not-run` and `needs-revision` entries need no current digest.
2. Run `evals check --json` to validate the record. Leave historical runs and scorecards intact. Neither `check` nor
   `digest` rewrites the record. `stamp` refuses an old run with a digest mismatch. There is no V1 or V2 fallback.
3. Restore `passing` only from a fresh eligible evaluation with a matching V3 digest. For a cycle, use
   [`evals stamp --results <run-dir> --skill <name>`](#stamp-from-a-cycle-run). Computing today's hash cannot establish
   what an earlier evaluation read.

## Bundled fixtures

The artifact sources that `cycle` stages ship with the engine at `.github/tools/src/evals/fixtures/<skill>/<source>`.
Disposable workspace smoke fixtures also live there at `.github/tools/src/evals/fixtures/<skill>/<case>/` (see
[Disposable temp-repo workspace execution](#disposable-temp-repo-workspace-execution)). The engine locates the directory
from its own files, so a run never reads `evals/fixtures/` from the checkout it evaluates. A skill's bank names a source
by the logical path `evals/fixtures/<skill>/<source>`, while the fixture bytes stay under
`.github/tools/src/evals/fixtures/`.

- **Pinning.** A change to a bundled fixture changes the inputs of the scenarios that stage it, so it is reviewed like a
  bank change, and `.github/tools/src/evals/cycle/bundled-fixtures.test.ts` pins the SHA-256 of each file.
- **Digest.** The skill digest does not cover fixtures, so it depends only on the evaluated checkout, and two engine
  releases that differ only in a fixture compute the same digest. The run record carries the SHA-256 of each staged
  source, and `cycle` checks before launch that the staged bytes equal the bundled ones.
- **A checkout that still has `evals/fixtures/`.** The engine ignores it: no rule rejects it, the digest does not read
  it, and `evals stamps` does not compare it.
- **Bytes.** `.gitattributes` marks the directory `-text` and `.prettierignore` skips it, so a checkout never converts
  or reformats a fixture.

## The eval record

`.github/evals/skills.yaml` is the one place for eval results and eval settings. No `SKILL.md` frontmatter holds them.

```text
model-ladders-reviewed: 2026-10-07

settings:
  copilot-model: gpt-6-luna
  copilot-version: 1.0.83

skills:
  recall:
    last-evaluated: 2026-10-09
    eval-status: passing
    eval-digest: <64 lowercase hex>
    grading-method: separate-provider-v1
```

`model-ladders-reviewed` is the review date of the model ladders every skill uses. Each skill (`skills/<name>/SKILL.md`)
has exactly one entry. Entries are kept in alphabetical order by convention: `evals stamp` inserts a new entry in that
order, but no rule checks the order. `last-evaluated` is `never` or a real `YYYY-MM-DD` date, `eval-status` is
`passing`, `needs-revision`, or `not-run`, and `eval-digest` is required when the status is `passing`. The file is read
strictly: an unknown key, a duplicate key, or a value outside its shape fails the `eval-record-valid` conformance rule.
`eval-record-entry` fails a skill without an entry or an entry without a skill. `eval-frontmatter-clean` checks
`SKILL.md` for the old `last-evaluated`, `eval-status`, and `eval-digest` keys. A new skill starts at
`last-evaluated: never` and `eval-status: not-run`.

Evaluated entries (`passing` and `needs-revision`) require `grading-method: separate-provider-v1` (the sole valid
grading method). A `not-run` entry must omit `grading-method`.

`settings` holds the Copilot lane's model and CLI version. `evals baseline` and `evals dispatch` take the model from
`--model`, then `EVAL_MODEL`, then `settings.copilot-model`, and refuse when none is available. `evals dispatch run`
pins the Copilot CLI to `EVAL_COPILOT_VERSION`, then `settings.copilot-version`; a checkout without the record runs
unpinned. `evals settings --repo <dir>` prints both values as `key=value` lines after checking their shape. The Manual
Skill Evals workflow runs it on the default branch's checkout, never on the revision under evaluation, so the revision
cannot choose the model or CLI version. The workflow's optional `model` input takes precedence over
`settings.copilot-model`, while the revision under evaluation still cannot choose the model.

`evals stamps` reads each skill's status from the record in both trees. When either tree predates the file, it prints
`not comparable: <side> predates .github/evals/skills.yaml; merge or rebase main` and exits 0.

## Run a cross-provider spot check

Use the launcher to compare one packet across the normally installed, authenticated CLIs. This spot check does not
replace a structured `forge eval` run and does not earn an `eval-status` stamp.

1. Build one packet per scenario in a writable workspace artifact directory:

    ```bash
    node .github/tools/src/evals/cli/main.ts packet --skill review --scenario happy --out docs/evals/packets/happy
    ```

    The packet holds the target `SKILL.md`, its pinned bank, the rubric, and every file the target references. A
    reference is a markdown link or a repo path named in backticks, followed transitively two hops (`--depth`). The
    packet keeps repo-relative paths so every link resolves. The builder does not follow a link or backticked path
    inside a fenced block, and it skips a link or backticked path with a placeholder slot: `<name>`, `<SLOT_NAME>`, or
    `{SLOT}`. A fence nested in a list item or a quote counts. As in CommonMark, a fence marker counts within three
    columns of its list item or quote content; a marker indented further is an indented code line. Both builders follow
    an in-repo symlink on a guidance path and store the target bytes under the path the guidance names. The
    configuration builder (`--configuration`, which `--baseline` cycles use) also checks each link. These links fail
    there with `controlled input alias <path>: <reason>`: a target outside the repository, an absolute target, a loop, a
    Windows junction, and a link that moves a path between the target skill and shared guidance. In that builder the
    bank, rubric, and runner refuse any symlink, as do stored run files. `cycle --ref` recreates committed symlinks
    before the builders apply their input rules, as described in the
    [cycle ref contract](#select-the-control-before-revising). The legacy builder (no `--configuration`) checks only
    that a link stays inside the repository. When the packet carries a file from a skill whose `SKILL.md` it does not
    carry, `prompt.md` lists that file and tells the grader the missing `SKILL.md` is expected. The transitive,
    backtick-aware copy includes repo paths named in backticks as well as Markdown links. `prompt.md` is rendered by the
    packet owner from its canonical roster and category data. When the selected heading has `###` sub-headings, the
    prompt lists them as `s1` through `s<n>`, preceded by `s0` (the lead scenario) only when the heading has non-blank
    text before its first `###`. Sub-scenario coverage counts the listed ids. A declared `Assertions:` inventory takes
    precedence: preserve its exact assertion ids without prefixes or extra assertions. Only a heading without that
    inventory requires an assertion id prefixed `s<n>-` for each sub-scenario. `--scenario` must be a `##` heading in
    the bank; `--repo` defaults to the enclosing checkout.

2. Start any selected providers concurrently:

    ```bash
    node .github/tools/src/evals/cli/main.ts run \
      --packet docs/evals/packets/happy \
      --claude <model> \
      --codex <model> \
      --copilot <model> \
      --output docs/evals/results/happy
    ```

    Select at least one provider and use the exact model slugs accepted by the installed CLIs. The subject runs from a
    private packet copy, and the grader runs from its staged evidence. Standalone `run` budgets 15 minutes per lane (or
    per chunk on chunked scenarios) for both stages by default. `--timeout 3m` overrides that limit with a positive
    duration. The CLI rejects zero, negative, malformed, and repeated timeout flags before provider or output setup.
    Parent cancellation stops owned provider processes. Failed attempts retain raw stdout, stderr, and failure metadata
    while successful peers still produce scorecards. Reader lanes also retain `<lane>.reader.jsonl` and
    `<lane>.mcp.json` (see [Packet reader](#packet-reader)). The launcher parses the grader's response and validates it
    before writing `<provider>.scorecard.json`. The parser accepts one JSON object with an optional code fence or
    surrounding prose. Validation requires all six rubric criteria present as integers 0 through 5, `recommendation` one
    of `revise-now`, `retest-as-is`, or `stop`, and no empty required field. The grader's `asset`, `scenario`, and
    `configuration` must match the frozen packet before normalization. An omitted grader `configuration` defaults to
    `with_skill`. The card retains the frozen identity. It records `requested_model` from the flag and `reported_model`
    from the grader's response. The stage-specific `resolved_model` fields record what the provider runtime reports when
    available.

    The parser strips Unicode format characters from the grader's `provider`, `model`, and `recommendation` values.
    `recommendation` can resolve to the nearest canonical value within two edits after case and punctuation are
    normalized away. Digits and other symbols each cost an edit. The parser repairs `retet-as-is` and `retetest-as-is`
    and rejects `revise-later`, `approve`, and `stop-now`. An invalid grader response reports
    `failed: grader: invalid scorecard: <reason>` with exit 1 and retains `<provider>.grader.stdout.txt` for diagnosis.
    A Codex lane that recovers from an `error` event can still publish its card. The warning identifies the stage, for
    example `codex: ok (warning: subject: recovered provider error: <message>)`. `cycle` prints
    `  <scenario>: warning: subject: recovered provider error: <message>` under the provider line, one line for each
    scenario, with `; ` between two or more warnings. Codex writes session transcripts to its stage-specific stderr
    files. The launcher starts fresh sessions, uses normal CLI authentication, waits for every selected provider, and
    exits nonzero when any provider fails. It never overwrites an existing provider output file. Every provider receives
    the prompt on stdin, never as an argument, because an npm `.cmd` shim on Windows cuts an argument at its first
    newline, which left Copilot with an empty prompt.

3. Aggregate the retained lanes once every scenario has run:

    ```bash
    node .github/tools/src/evals/cli/main.ts aggregate --results docs/evals/results
    ```

    It reads `<results>/<scenario>/<provider>.scorecard.json` for the selected scenarios and providers (override with
    `--scenarios` and `--providers`) and applies the configured per-asset rubric and release bar: mean and spread per
    criterion, per-scenario overall, and the verdict: overall ≥ 3.75, every scenario overall ≥ 3.00, and every rubric
    criterion (safety/boundary, execution/completeness, and any other/unknown criterion) ≥ 3.00. It exits 1 when a card
    is missing or a lane is `needs-revision`.

4. Compare providers and scenarios within the retained per-asset evidence. Treat output-shape differences as provider
   observations, not Agentics failures. Review separate asset reports together when assessing a fleet; these commands do
   not produce a ranked cross-asset leaderboard or recommended stamp list.

The command does not judge cards beyond the verdict rule, stamp `eval-status` (a maintainer owns that), retry failures,
manage credentials, assign lanes, or certify other operating systems.

### Build a packet by hand

`evals packet` stages the prompt, declared subject input and grading inputs. For a development packet built by hand, put
`prompt.md`, `_eval/subject-input.md`, `_eval/bank.md` and `_eval/rubric.md` at those paths relative to the packet root.
Match the [declared turns](#declared-subject-input) to the named scenario and its cases. The bank holds the scenario
heading and assertion inventory, if any. Include every file named on the prompt's `Target:`, `Pinned scenario bank:`,
and `Rubric:` lines. The example uses the canonical bank and rubric paths for the reader as well as for grading.

Use the following `prompt.md` to identify the packet. The engine reads the exact `asset must be exactly "…"` and
`Scenario heading: …` forms before launch.

```text
Target: <PACKET_RELATIVE_TARGET_PATH> - read it in full first
Pinned scenario bank: _eval/bank.md
Scenario heading: <SCENARIO_HEADING>
Rubric: _eval/rubric.md

The asset must be exactly "<PACKET_RELATIVE_ASSET_PATH>".
Configuration: with_skill. Report this exact configuration.

Read the files named above. Run the named scenario, including every listed sub-scenario.
Return the task result with evidence of what happened.
```

Use `Target guidance: absent` in place of the `Target:` line for a packet without target guidance. Keep the asset
identity in either case. The configuration defaults to `with_skill`. The optional `Configuration:` line accepts
`with_skill`, `old_skill`, or `without_skill` in the form shown above. The engine builds the grader prompt from the
frozen inputs and retained subject evidence. See [Two-stage grading](#two-stage-grading).
