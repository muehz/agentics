# THIRD-PARTY NOTICES

This file documents third-party code, skill patterns, prompts, and evaluation approaches used, adapted, or referenced in
this project.

## The Go Authors — BSD-Style License

The hook executables under `hooks/bin/` are built with the Go toolchain and include the Go runtime and standard library.

The encoding helpers under `.github/tools/src/evals/encoding/`, platform helpers under
`.github/tools/src/evals/platform/`, process and provider helpers under `.github/tools/src/evals/process/` and
`.github/tools/src/evals/provider/`, and native Windows filesystem adapters under `.github/tools/src/evals/storage/`
adapt Go 1.27.3 / 1.27.4 standard-library routines and generated Unicode tables. The BSD-style license below applies to
these adaptations as well.

Full license text from <https://go.dev/LICENSE>:

> Copyright 2009 The Go Authors.
>
> Redistribution and use in source and binary forms, with or without modification, are permitted provided that the
> following conditions are met:
>
> - Redistributions of source code must retain the above copyright notice, this list of conditions and the following
>   disclaimer.
> - Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following
>   disclaimer in the documentation and/or other materials provided with the distribution.
> - Neither the name of Google LLC nor the names of its contributors may be used to endorse or promote products derived
>   from this software without specific prior written permission.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
> INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
> DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
> SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
> SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
> WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
> OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## obra/superpowers — MIT License

Source repository: <https://github.com/obra/superpowers>

This repository adapted substantial workflow material from `obra/superpowers`: 11 skills were adapted directly from that
project (see the per-skill provenance table below), and improvements in this repository were also seeded from
approximately 10 additional Superpowers skills and patterns.

Beyond the skill-level adaptations, several Agentics reference files carry substantial wording from `obra/superpowers`
and are listed individually in the per-file provenance manifest below. The largest are
`forge/references/examples/claude-md-testing.md` (near-verbatim from `writing-skills/examples/CLAUDE_MD_TESTING.md`,
moved upstream to `writing-skills/references/CLAUDE_MD_TESTING.md` in v7.0.1),
`forge/references/quality/advanced-patterns.md` and `forge/references/quality/cso-guide.md` (from
`writing-skills/SKILL.md`), `forge/references/governance/governance-details.md` (from
`writing-skills/testing-skills-with-subagents.md`, moved upstream to
`writing-skills/references/testing-skills-with-subagents.md` in v7.0.1), the `diagnose` reference set
(`debugging-checklists.md`, `defense-in-depth.md`, `condition-based-waiting.md`, `root-cause-tracing.md`, and
`find-polluter.sh`, from `systematic-debugging/`; `find-polluter.sh` is heavily hardened by Agentics and sits at ~12%
retention, below the manifest's 20% floor), and the `review` feedback references (`receiving-code-review.md`,
`requesting-review.md`, `interactive-review.md`, plus the rewritten `receiving-feedback.md` companion at 0% retention).

Full license text from <https://github.com/obra/superpowers/blob/main/LICENSE>:

> MIT License
>
> Copyright (c) 2025 Jesse Vincent
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
> documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
> rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
> persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
> Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
> WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
> COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
> OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## anthropics/skills — Apache-2.0 Attribution

Source repository: <https://github.com/anthropics/skills>

This project includes limited adaptations and inspirations from the Apache-2.0-licensed example skills in
`anthropics/skills`:

- `forge` (`skill` mode; originally `skill-authoring` / `skill-creator`) — the evaluation approach was an inspiration
  point only; the implementation in this repository was rewritten from scratch.
- `forge` (`agent` and `instructions` modes; originally `agents-authoring` and `instructions-authoring`) — evaluation
  workflows were inspired by Anthropic skill patterns and rewritten for this repository.
- `docs` (`build` mode; originally `documentation-authoring` / `doc-coauthoring`) — adapted under Apache-2.0. The
  workflow was made platform-neutral (Claude-specific references removed) and integrated into `skills/docs/SKILL.md` and
  `skills/docs/references/co-authoring-workflow.md` (~2% 6-gram retention for the three-stage structure); both files
  carry the pinned Apache-2.0 §4(b) modification header and manifest rows below.
- `mcp-builder` material was vendored into the `forge` skill's `mcp` mode and removed in November 2026 in favour of the
  upstream skill and the MCP documentation.
- The `docx`, `xlsx`, `pptx`, and `pdf` skills are **not** adopted here. Upstream moved all four from a source-available
  license to Apache-2.0 in November 2026 (`2c5958ecac`), and they remain excluded as domain-specific document generators
  outside Agentics's core workflow scope; consumers should install them directly from `anthropics/skills`.

Full license text from <https://www.apache.org/licenses/LICENSE-2.0>:

```text
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS
```

## github/spec-kit — MIT License

Source repository: <https://github.com/github/spec-kit>

Concepts adapted (not vendored) into the `spec` skill:

- The **ambiguity / coverage taxonomy** from `templates/commands/clarify.md` — scanning a draft across functional scope
  and behavior, domain and data model, interaction and UX flow, non-functional concerns, integrations, and edge cases,
  marking each Clear / Partial / Missing and letting that map drive which questions are worth asking. Agentics uses it
  as the gate that decides whether an interview happens at all.
- **Prioritized, independently-testable user stories** from `templates/spec-template.md` — the P1/P2/P3 priority and the
  requirement that a story be independently testable and deliverable. Agentics keeps its own canonical user-story
  sentence form and adds these as annotations.
- **Measurable, technology-agnostic Success Criteria** from the same template.

No spec-kit file is copied into this repository; its scripts, `.specify/` project layout, constitution mechanism, and
command set are not adopted.

## github/gh-stack — MIT License

Source repository: <https://github.com/github/gh-stack>

No content from `gh-stack` is vendored or adapted into this repository. The entry is recorded because the `gh` skill's
`stack` mode takes a deliberate **dependency** on it rather than re-deriving it: `gh-stack` is a GitHub CLI extension
(`gh extension install github/gh-stack`) that ships its own first-party agent skill
(`gh skill install github/gh-stack`), and `skills/gh/references/stack.md` points at that skill for command mechanics
instead of duplicating them. Agentics contributes only the judgment layer — when a change set warrants a stack — and the
Agentics-specific safety rules layered on top (draft-only submission, review-gated merge). The command map in that
reference is factual CLI surface verified against `gh stack --help`.

## mattpocock/skills — MIT License

Source repository: <https://github.com/mattpocock/skills>

This project includes substantial adaptations and inspirations from the MIT-licensed skills in `mattpocock/skills`:

- `deepen` (refactor-time material; upstream name `improve-codebase-architecture`) — substantially adopted. The headline
  framing ("Surface architectural friction and propose deepening opportunities — refactors that turn shallow modules
  into deep ones"), the Glossary terminology (Module, Interface, Implementation, Depth, Seam, Adapter, Leverage,
  Locality), the depth/leverage/locality principles, and the "Use CONTEXT.md vocabulary" instruction are adapted from
  Matt's skill. `references/language.md`, `references/deepening.md`, and `references/interface-design.md` carry
  similarly-adapted content.
- `deepen/references/context-format.md` and `deepen/references/adr-format.md` — adapted from
  `mattpocock/skills/skills/engineering/domain-modeling/` (`CONTEXT-FORMAT.md`, later renamed `GLOSSARY-FORMAT.md`
  upstream, and `ADR-FORMAT.md`). Both carry Agentics customizations (`repo-conventions.md` resolution, `Revisit when`,
  `When a decision changes`, and `deepen`/`docs` integration); each retains roughly two thirds (~66%) of upstream
  wording. The upstream `grill-with-docs` skill is not adopted in agentics; only these two format references are used.
- `challenge` — adapted from Matt's `grilling` (`mattpocock/skills/skills/productivity/grilling/`). The interview core —
  interview the user relentlessly until a shared understanding is reached, map the plan as a decision tree, look up
  facts instead of asking for them, leave decisions to the user, act only after the user confirms — is adapted from the
  upstream skill. The frontier-rounds interview model (ask every currently-answerable question as one numbered round,
  recompute the frontier as answers land), the pinned ❓/➡️ question format (vendored verbatim), the per-question
  recommended answer, and sub-agent fact-finding (waiting for lookups before posting the round, and ending only once
  every needed fact is looked up) are adopted from the current upstream. Agentics layers on its own preflight gate,
  route-away table, caller-scope narrowing, structured summary, and the separate `discern` mode.
- `diagnose` Phase 1 — the "**This is the skill.** Everything else is mechanical…" framing and the feedback-loop
  construction catalog (failing test, curl/HTTP harness, headless browser, replay, fuzz, bisection, differential, HITL)
  at `references/feedback-loop-construction.md` are adapted from Matt's `diagnose`. Agentics's `diagnose` also draws
  from `obra/superpowers` (see above) — the two upstreams contributed complementary content.
- `triage` — the mandatory AI-attribution rule on every comment posted during triage is adapted from Matt's `triage`;
  Agentics carries its own wording and places the attribution as a trailing footer. The role-based state-machine pattern
  for issue-mode is also adapted from this source. Two reference files under `skills/triage/references/issues/` travel
  near-verbatim from the same upstream skill: `out-of-scope.md` (from `OUT-OF-SCOPE.md`) and `agent-brief.md` (from
  `AGENT-BRIEF.md`).
- `spec` (solution-definition workflow) — the template structure (Problem Statement / Solution / User Stories / Scope
  Decisions / Testing Scope / Out of Scope) and the canonical User Story form
  (`As a <actor>, I want a <feature>, so that <benefit>`) are adapted from Matt's `to-prd`, which upstream now carries
  as `to-spec`. The earlier two-part shape (`spec draft` ↔ Matt's `to-spec`, delivery slicing ↔ Matt's `to-issues`) is
  also adopted; Agentics now keeps solution definition in `spec` and owns delivery slicing in
  `skills/decompose/references/slicing.md`. Two further elements come from the current upstream `to-spec`: the
  **synthesize-from-the-conversation** posture (derive the document from what has already been discussed rather than
  opening with an interview) and the **seams** step (sketch the test seams, preferring existing and highest seams, and
  confirm them before writing). Agentics diverges deliberately at the endpoint — where upstream never interviews, `spec`
  runs an ambiguity scan and hands off to `/challenge` for a cross-examination scoped to whatever remains unresolved.
- `review` — the Standards/Spec two-axis parallel-subagent review mode is adapted from Matt's `code-review` skill
  (originally adopted while in progress).
- `tdd` — the "Anti-Pattern: Horizontal Slices" content (vertical tracer-bullet framing) is adapted from Matt's `tdd`.
- `prototype` (new skill in agentics) — adopted whole, with adaptation. Routes between a runnable terminal app for
  state/business-logic questions (`references/logic.md`) and several radically different UI variations toggleable from
  one route (`references/ui.md`).
- `handoff` (new skill in agentics) — adapted from Matt's `handoff` skill (`skills/productivity/handoff/`, originally
  adopted while in progress). Compacts the current conversation into a handoff document so another agent can pick up the
  work.
- `deepen` (design-time material; upstream name `codebase-design`) — adapted from
  `mattpocock/skills/skills/engineering/codebase-design/` (MIT). The design-time framing (before/as code is written),
  the forward-looking deletion-test clause, the speculative-port resistance, and the testability guidance are adapted
  into Agentics voice and live in `references/language.md` and the skill body's design-time path; the upstream
  `design-it-twice.md` material is merged into `references/interface-design.md`, which carries a dual attribution with
  `improve-codebase-architecture`. The deep-module glossary and dependency-category guide are covered by the
  refactor-time entry above and are not vendored twice.
- `deepen` (domain-modelling material; upstream name `domain-modeling`) — adapted from
  `mattpocock/skills/skills/engineering/domain-modeling/` (MIT). `skills/deepen/references/context-map.md` is adapted
  from the multi-context material in the upstream skill, and the glossary-sharpening moves in the skill's grilling loop
  (challenge a term against the glossary, propose a precise canonical term for an overloaded one, stress-test boundaries
  with concrete scenarios, surface code/statement contradictions) are adapted into Agentics voice. The upstream
  `CONTEXT.md` glossary format and ADR template are covered by the entries above and are not vendored twice.
- `resolving-merge-conflicts` — adapted from `mattpocock/skills/skills/engineering/resolving-merge-conflicts/` (MIT)
  into the existing `git` skill as its `resolve` mode (`/git resolve`), backed by
  `skills/git/references/merge-conflicts.md`. The five-step workflow (see current state → find the primary sources
  behind each side → resolve each hunk preserving both intents → run the project's own checks → finish without aborting)
  is adapted into Agentics voice; a cross-reference row was added to the `gh` skill so PR-conflict asks route to
  `/git resolve`.
- `gh/references/pull-requests/body.md` — adapted from `mattpocock/skills/skills/engineering/pr/` (MIT), branch
  `release/v1.3` pinned at `2aecca12ea9ff047f76c8178cb64dfeafd192abe` (merged as mattpocock/skills#1120). The visual
  menu (pseudocode, call, component, and file trees, Mermaid, shaped diffs) and its placement guidance are vendored
  close to verbatim; upstream credits that menu to Dex Horthy's `show-me` skill (humanlayer/skills, below). Evidence and
  Merge Danger are rewritten for Agentics: Merge Danger becomes Impact, stated as concrete reversibility and blast
  radius rather than door labels; evidence is limited to work actually performed; and the blocks map into a repository's
  own PR template. Measured retention for the whole file is 15%, below the per-file manifest's 20% floor, so it has no
  manifest row.

Full license text from <https://github.com/mattpocock/skills/blob/main/LICENSE>:

> MIT License
>
> Copyright (c) 2026 Matt Pocock
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
> documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
> rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
> persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
> Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
> WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
> COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
> OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## cursor/plugins (pstack) — MIT License

Source repository: <https://github.com/cursor/plugins> (the `pstack` plugin, author Lauren Tan)

This project adapted material from the MIT-licensed `pstack` Cursor plugin — into existing Agentics skills, and as new
Agentics skills. Cursor-specific mechanics (Task-tool semantics, cross-vendor model slugs, `~/.cursor/` paths) were
rewritten for Agentics's surfaces and model-tier rules throughout:

- `docs` — the four-layer technical-writing standard (Diátaxis mode selection, Google developer style, STE instruction
  rules, Global English ambiguity rules), the worked example, and the sentence-level review checklist are adapted from
  pstack's `technical-writing` into `skills/docs/references/technical-writing.md`.
- `execute` (arena mode) — the candidate-bakeoff workflow (frame → fan out → cross-judge → pick → graft → verify, with
  rubric-based base selection, recorded rejections, and the convergence/divergence signals) is adapted from pstack's
  `arena` into `skills/execute/references/arena-mode.md`. Model diversity is re-based on Agentics's model tiers and
  user-configured alternate-family reviewers.
- `skills/execute/references/flow-state.md`, `hooks/go/internal/flow`, and the frozen scanner fixture
  `hooks/go/internal/shellwords/testdata/flow.sh` — the append-only TSV record, its first-use header, and the cell
  hardening (tab, CR, and LF replaced by a space, and the spreadsheet formula-injection guard that prefixes a cell
  starting with `=`, `+`, `-`, or `@` with a single quote) are adapted from pstack's `show-me-your-work` and its
  `scripts/log.sh`. These files replace the retired decision-trail contract and its two helper scripts, which carried
  the same adaptation. The frozen fixture is test data only and is never a runtime fallback. Agentics wrote the
  nine-column `state.tsv` format, the events, and the `flow` commands itself; they share no wording with the upstream
  beyond that hardening.
- `review` and `challenge` — the multi-reviewer synthesis discipline (consensus weighting, the Act on / Consider / Noted
  / Dismissed verdict buckets with the Dismissed list shown, the agreement map) is adapted from pstack's `interrogate`
  into `skills/review/references/verdict-synthesis.md` and challenge's summary step.
- `diagnose` and `review` (evidence posture) — the confidence-tier epistemics (Direct / Supported / Inferred /
  Speculative / Unknown, calibrated phrasing, the sycophancy trap, null results as findings, the Sources Consulted
  coverage map) is adapted from pstack's `why/references/epistemics.md`. The canonical copy ships once, as
  `skills/explain/references/epistemics.md`; `diagnose`, `review`, and `verdict-synthesis.md` link it.
- `deepen` and `intent` — the design-twice floor (two structurally distinct candidates before synthesis), the design red
  flags (vendored, adapted, as `skills/deepen/references/design-red-flags.md`), and the scrap trigger (repeated friction
  of the same shape forces a redesign) are adapted from pstack's `architect` and its `references/design-red-flags.md`.
- `tdd` — the negative space (prefer no new test over a bad test, the bad-test definition, the impractical-test list)
  and the completion evidence report (failing-before, passing-after) are adapted from pstack's `tdd`.
- `routing` and `decompose` — the design-a-bespoke-workflow rule (the designed playbook is the reviewable artifact) and
  the empirical-fork rule (an experimentally answerable question runs as an experiment via `prototype` instead of being
  asked) are adapted from pstack's `figure-it-out`.
- `execute`, `routing`, `intent`, `decompose`, `gate`, `tdd`, `diagnose`, and `review` — the verbatim playbook-step todo
  discipline (matched workflow steps and checklists copied into the todo list verbatim; a skipped step stays visible as
  `skip: <reason>`) is adapted from pstack's `poteto-mode`. Its canonical rule lives once in
  `skills/forge/references/quality/skill-hardening-checklist.md`, which every hardened skill cites.
- `git` — the worktree prune workflow (audit from `git worktree list`, buckets as advice not permission, the
  uncommitted-work pause, branch refs surviving removal, the before/after disk report) is adapted from pstack's
  `poteto-mode/playbooks/worktree-cleanup.md` into `/git worktrees prune`.
- `explain` (new skill in agentics; **why mode**) — the multi-source code-archaeology workflow from pstack's `why` is
  adapted whole: the seven evidence categories (source control, issue tracker, long-form documents, team chat,
  infrastructure observability, error tracking, product analytics warehouse), one investigator per category, null
  results as first-class findings, the skip rules with written justification, the epistemics confidence framework, and
  the Sources Consulted coverage map. The twelve why-mode files under `skills/explain/references/` (`epistemics.md`,
  `investigator-prompt.md`, `synthesizer-prompt.md`, `source-playbook.md`, `sources/*.md`) are adapted from the upstream
  skill's references, near-verbatim except for surface rewrites. Agentics rewrites the dispatch layer: Cursor
  Task/model/readonly semantics become Claude Code Agent semantics with Agentics model ladders, and MCP discovery
  follows Agentics project charter principle 10 ([docs/CHARTER.md](docs/CHARTER.md)) — detect what the host exposes at
  run time and degrade to git and `gh` CLI when nothing is configured.
- `explain` (**how mode**) — adapted from pstack's `how`: the two shapes (explain default, critique on explicit
  request), the complexity gate (simple = one pass, complex = 2–4 parallel explorers then one explainer), the output
  contract (Overview / Key concepts / How it works / Where things live / Gotchas), critique's explain-first rule, and
  the Act on / Consider / Noted / Dismissed lead-judgment buckets. The four how-mode reference files
  (`explorer-prompt.md`, `explainer-prompt.md`, `critic-prompt.md`, `critique-rubric.md`) are adapted from upstream and
  listed in the per-file provenance manifest below. Agentics diverges deliberately on dispatch: upstream's multi-vendor
  critic panel (one critic per configured model) is replaced by a fixed-size panel of Claude-family critics
  differentiated by assigned rubric lenses, and upstream's per-skill model configuration is replaced by the model
  ladders. Upstream consolidated `why/references/*`, `how/references/*`, `architect/references/design-red-flags.md`,
  `reflect/references/*`, and `interrogate/references/*` into single-file skills in November 2026 (`bf0c7cd80a`,
  `2f87c854fe`); Agentics deliberately retains on-demand `references/` for floor-model reliability (Charter §6, §17).
- `docs` (`unslop` mode) — the 31-pattern AI-tell catalog (content, language, style, communication artifacts, filler,
  jargon, plain speech) and the "adding soul" section from pstack's `unslop` skill are vendored near-verbatim into
  `skills/docs/references/slop-patterns.md`, with an Agentics-added scope guard for repo house styles and reserved
  vocabulary. The mode wiring — Unslop mode dispatch, the Build-mode slop sweep, and the fix-report requirement — is
  Agentics's own; the upstream skill itself is not adopted as a standalone skill.
- `explain` (**teach mode**) — adapted from `pstack/skills/teach/`. The teaching core is adopted: pick the few takeaways
  from why the person is asking, open with a plain definition before the case at hand, the target-density example, one
  name per concept, build diagrams up one part at a time instead of one crowded diagram, no pacing theater or framing
  labels, conversation over lecture, and the reply-is-the-explanation contract. Adapted for Agentics: the upstream skill
  invoked pstack's `how`, `why`, and `unslop` skills — Agentics's `explain` (teach mode) invokes its own how mode
  (mechanism) and why mode (history) for subsystem investigation, keeps direct reads for small changes, and carries the
  density and style rules inline.
- `recall` — adapted from `cursor/plugins/pstack/skills/recall/` (MIT). The workflow core — scope locking before any
  search (window, topic, workspace; never quietly narrowing "all" to a recent subset), parallel cheap-model subagents
  over transcript slices with raw transcripts kept out of the main thread, the shared-record sweep as the default for
  any named target, live-state verification with `git` and `gh`, and the output contract (capsule of at most 5 bullets,
  status-tagged threads, at most 5 problems, one next move) — is adapted from the upstream skill. Agentics ports the
  transcript location from Cursor's `~/.cursor/projects/<slug>/agent-transcripts/` layout to Claude Code's
  `~/.claude/projects/<slug>/` layout, replaces the upstream `why`/`unslop`/`session-pickup`/`automate-me`
  cross-references with the Agentics roster equivalents (a conditional `explain` why-mode delegation that degrades to
  `git`/`gh`, and routing rows for `handoff`, `diagnose`, `docs`, and `execute`), and adds its own preflight gate and
  pressure-resilience clauses.
- `review` (**impact mode**) — adapted from `pstack/skills/blast-radius/`. The five-step evidence ladder (said so /
  pointed at the line / walked the failure / ran it / reproduced in the running app), the "find the one fact the change
  is safe because of" method with its prove-it-by-running-real-code discipline, the output contract (What it does / The
  one fact / Risks / Cleared / Before you merge), and the never-round-up rule on unproven facts are preserved from
  upstream. Agentics rewrites the Cursor-specific mechanics: the upstream `arena` multi-model step becomes
  independent-subagent fan-out (Claude Code Agent semantics), and cross-references to pstack's `how`, `why`, and
  `unslop` skills are removed or repointed to Agentics skills (`gh` for pulling PR history; `review`/`challenge` at the
  routing boundary). Agentics layers on its own preflight gate, `## Don't use when` table, and the declinable-proof /
  non-waivable-marker pressure rule.
- `reflect` — adapted into the existing `forge` skill as its `reflect` mode (`/forge reflect`) rather than shipped as a
  standalone skill. The workflow shape (locate the active transcript, fan out three parallel reviewer subagents —
  judgment, tooling, divergent — synthesize into Accepted / Rejected / Backlog, apply a structural-enforcement check,
  present for explicit user approval before any edit) is adapted from `pstack/skills/reflect/SKILL.md`. The four prompt
  templates are vendored with adaptation into `skills/forge/references/reflect/` (`judgment-reviewer.md`,
  `tooling-reviewer.md`, `divergent-reviewer.md`, `synthesizer.md`): Cursor Task dispatch and cross-vendor model pins
  were rewritten to Agentics's surface-dispatch and model tiers, `~/.cursor/` transcript and skill paths became their
  `~/.claude/` equivalents, routings through Cursor's built-in `create-skill` became routings through `forge`'s own
  authoring flow, and automatic backlog filing became present-to-the-user (Agentics skills never auto-post). The
  prompt-injection hardening and the accept/reject criteria travel near-verbatim.
- `zealot` (new skill in agentics; adopted as `decomment`, renamed `zealot`) — adapted from pstack's `no-comments` skill
  and its Comment Sicko agent. The wrapper workflow (scope resolution, report audit, one-rerun budget,
  trivial-fix/root-cause split, constraint-conversion-with-approval) is adapted from `no-comments`; the finder charter
  at `skills/zealot/references/comments/comment-zealot.md` is adapted from `comment-sicko.md` with the persona renamed
  **Comment Zealot**. Agentics structural changes: the persona is an embedded references/ charter dispatched into a
  general-purpose subagent (not a registered agent), upstream's `/how`, `/why`, and `/architect` skill calls become
  direct code investigation and a one-shot design consult, and the upstream `principle-*` skill references are inlined
  as intent.
- `skills/forge/references/quality/adversarial-pair-pattern.md` — Agentics's generalization of the
  wrapper-plus-extremist review pattern the pair demonstrates (calibration by leash, inverted burden of proof,
  capability bound, wrapper-owned judgment, rerun budget). The mechanisms are distilled from the upstream pair; the
  write-up is Agentics's own.
- `principles` (new skill) — pstack's 21 `principle-*` leaf skills are adapted into one Agentics skill: a compact index
  in `skills/principles/SKILL.md` and one reference file per adapted principle under `skills/principles/references/`
  (each listed in the per-file provenance manifest below; `record-the-reason.md` is a 22nd, maintainer-owned principle).
  The citation discipline — when a principle shapes a decision, name the principle and the specific choice it changed; a
  citation with no decision behind it is invalid — is adapted from pstack's `poteto-mode` skill. Cursor-specific
  mechanics (links to pstack-only skills, Cursor Task semantics) are rewritten for Agentics; the principle content
  itself travels close to verbatim. Every leaf closes with a `## Self-test` section. Four of those are adapted from the
  upstream test sections (`principle-boundary-discipline`, `principle-minimize-reader-load`,
  `principle-make-operations-idempotent`, `principle-type-system-discipline`); upstream carries no test section for the
  other seventeen, so those questions are Agentics's own.
- `scaffold` feedback-loops author/audit modes — adapted from **two** upstream skills. `/scaffold feedback-loops author`
  is adapted from `pstack/skills/create-verification-skill` (repo-first interview; the six generated sections
  Launch/Doctor/Drive/Evidence/Cleanup/Helpers; the seeded feature map with its four fixed H2s; the
  prove-the-generated-skill-once rule). `/scaffold feedback-loops audit` is adapted from
  `pstack/skills/maintain-verification-skill` (the three outcomes clean/changed/blocked; the edit-scope rule; the
  per-feature source wave; the live pass with its three invariants; the doc-drift / harness-gap / product-regression
  triage rule). The feature-map example under `skills/scaffold/references/feedback-loops/feature-map-example/` is
  vendored from the upstream `create-verification-skill/references/feature-map-example/` and recorded in the per-file
  provenance manifest below. Agentics diverges deliberately: the generated skill lands in `.claude/skills/verify-<app>/`
  instead of `.cursor/skills/`, the Drive recipes are ported from Cursor control skills to Claude Code equivalents
  (`skills/scaffold/references/feedback-loops/drive-recipes.md` — browser tools for web, tmux/PTY for CLI/TUI, curl for
  services), and the mode structure follows Agentics's `ops` runbook author/audit pattern.
- `hillclimb` (new skill in agentics) — adapted from the `hillclimb` playbook in pstack's `poteto-mode` skill
  (`pstack/skills/poteto-mode/playbooks/hillclimb.md`). The core discipline is preserved: one change, one measurement,
  keep or revert; a frozen measurement harness with proven sensitivity; a stop predicate pairing a target with a floor
  on attempts; a gitignored `decision.tsv` decision log read before each attempt; pushing past the first plateau; never
  relaxing the predicate to declare victory. Cursor Task/model semantics were rewritten to Claude Code subagent
  semantics and Agentics model-ladder guidance, and pstack-internal skill references (principles, playbooks) were
  replaced with Agentics equivalents or inlined.

Full license text from <https://github.com/cursor/plugins/blob/main/pstack/LICENSE>:

> MIT License
>
> Copyright (c) 2026 Lauren Tan
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
> documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
> rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
> persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
> Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
> WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
> COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
> OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## gitleaks — MIT License (adapted detector rules)

Source repository: <https://github.com/gitleaks/gitleaks>

Agentics adapts eight detector rows from Gitleaks v8.28.0 at commit `4fb43823ef3d152d239e92d7d5cb04783b548062`. The
exact upstream source files used for this adaptation are:

- `config/gitleaks.toml` — SHA-256 `c3bee40d87bb4689e3f5ffa5cc0315f7e6e4d43f4e9388397fca59f29407b432`
- `LICENSE` — SHA-256 `e3884b252b3bfc045e55be43a34d1e80da070bc6f804ac95bf4660e97d62ebc6`

The adapted matching rows and their shared capture, keyword, entropy, and rule-local allowlist metadata are in
`hooks/go/internal/secretpatterns/upstream.go`. The corresponding license text is retained in
`hooks/go/internal/secretpatterns/LICENSE.gitleaks`. Agentics deliberately keeps the legacy `AWS_ACCESS_KEY` rule as the
owner of AKIA tokens, including its low-entropy behavior, and the adapted `aws-access-token` row excludes AKIA to avoid
duplicate findings while retaining the upstream ASIA/A3T/ABIA/ACCA coverage. Agentics also retains only adapted rows
rather than vendoring the full upstream configuration or runtime.

Full license text is retained in `hooks/go/internal/secretpatterns/LICENSE.gitleaks`.

## humanlayer/skills — MIT License

Source repository: <https://github.com/humanlayer/skills>

The visual menu in `skills/gh/references/pull-requests/body.md` (pseudocode, call trees, component trees, file trees,
Mermaid, and shaped diffs, with their placement guidance) originates in Dex Horthy's `show-me` skill
(`plugins/show-me/skills/show-me/SKILL.md`) and reached Agentics through `mattpocock/skills`' `pr` skill, which credits
it.

Full license text from <https://github.com/humanlayer/skills/blob/main/LICENSE>:

> MIT License
>
> Copyright (c) 2026 HumanLayer
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
> documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
> rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
> persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
> Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
> WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
> COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
> OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Per-file provenance manifest

**Attribution for this repository lives in this file only.** Shipped skill files under `skills/` carry no attribution
headers, so a reader looking for the source of a given file looks here. The one exception is noted below.

Every path below is relative to `skills/`. **Upstream path** records the path at adaptation time (where an upstream
later moved or consolidated files into a single `SKILL.md`, the historical path is preserved for provenance and noted in
the corresponding source section above). **Retained** is the share of the Agentics file's 6-gram text that also appears
in the named upstream file — a measure of copied _expression_, not of how much the workflow was changed. It was produced
by diffing this checkout against each upstream's default branch; treat the figures as provenance evidence with a margin,
not as exact percentages, since upstreams move independently of Agentics.

A file absent from this table either has no measurable upstream text or falls below a 20% retention floor. Absence from
the table is not a claim of independent authorship — the per-source sections above remain the authoritative statement of
what was adapted, including concept-level adoption that leaves no shared wording.

**Apache-2.0 modification notices.** Every file identified above as adapted under Apache-2.0 keeps an in-file header.
Apache-2.0 §4(b) requires modified files to carry prominent notice that they were changed; a central manifest does not
discharge that per-file obligation the way MIT's single-notice condition does. Do not strip those headers as part of a
context-reduction pass.

| File (under `skills/`)                                                  | Upstream                | License    | Upstream path                                                                           | Retained |
| ----------------------------------------------------------------------- | ----------------------- | ---------- | --------------------------------------------------------------------------------------- | -------- |
| `deepen/references/adr-format.md`                                       | mattpocock/skills       | MIT        | `skills/engineering/domain-modeling/ADR-FORMAT.md`                                      | 66%      |
| `deepen/references/context-format.md`                                   | mattpocock/skills       | MIT        | `skills/engineering/domain-modeling/CONTEXT-FORMAT.md`                                  | 66%      |
| `deepen/references/deepening.md`                                        | mattpocock/skills       | MIT        | `skills/engineering/codebase-design/DEEPENING.md`                                       | 77%      |
| `deepen/references/design-red-flags.md`                                 | cursor/plugins (pstack) | MIT        | `pstack/skills/architect/references/design-red-flags.md`                                | 78%      |
| `deepen/references/interface-design.md`                                 | mattpocock/skills       | MIT        | `skills/engineering/codebase-design/DESIGN-IT-TWICE.md`                                 | 56%      |
| `deepen/references/language.md`                                         | mattpocock/skills       | MIT        | `skills/engineering/codebase-design/SKILL.md`                                           | 63%      |
| `diagnose/references/condition-based-waiting.md`                        | obra/superpowers        | MIT        | `skills/systematic-debugging/condition-based-waiting.md`                                | 48%      |
| `diagnose/references/debugging-checklists.md`                           | obra/superpowers        | MIT        | `skills/systematic-debugging/SKILL.md`                                                  | 69%      |
| `diagnose/references/defense-in-depth.md`                               | obra/superpowers        | MIT        | `skills/systematic-debugging/defense-in-depth.md`                                       | 58%      |
| `diagnose/references/feedback-loop-construction.md`                     | mattpocock/skills       | MIT        | `skills/engineering/diagnosing-bugs/SKILL.md`                                           | 53%      |
| `diagnose/references/root-cause-tracing.md`                             | obra/superpowers        | MIT        | `skills/systematic-debugging/root-cause-tracing.md`                                     | 39%      |
| `docs/SKILL.md`                                                         | anthropics/skills       | Apache-2.0 | `skills/doc-coauthoring/SKILL.md`                                                       | <20%     |
| `docs/references/co-authoring-workflow.md`                              | anthropics/skills       | Apache-2.0 | `skills/doc-coauthoring/SKILL.md`                                                       | <20%     |
| `docs/references/slop-patterns.md`                                      | cursor/plugins (pstack) | MIT        | `pstack/skills/unslop/SKILL.md`                                                         | 71%      |
| `docs/references/technical-writing.md`                                  | cursor/plugins (pstack) | MIT        | `pstack/skills/technical-writing/SKILL.md`                                              | 57%      |
| `execute/references/arena-mode.md`                                      | cursor/plugins (pstack) | MIT        | `pstack/skills/arena/SKILL.md`                                                          | 30%      |
| `explain/references/critic-prompt.md`                                   | cursor/plugins (pstack) | MIT        | `pstack/skills/how/references/critic-prompt.md`                                         | 71%      |
| `explain/references/critique-rubric.md`                                 | cursor/plugins (pstack) | MIT        | `pstack/skills/how/references/critique-rubric.md`                                       | 98%      |
| `explain/references/epistemics.md`                                      | cursor/plugins (pstack) | MIT        | `pstack/skills/why/references/epistemics.md`                                            | 96%      |
| `explain/references/explainer-prompt.md`                                | cursor/plugins (pstack) | MIT        | `pstack/skills/how/references/explainer-prompt.md`                                      | 72%      |
| `explain/references/explorer-prompt.md`                                 | cursor/plugins (pstack) | MIT        | `pstack/skills/how/references/explorer-prompt.md`                                       | 98%      |
| `explain/references/investigator-prompt.md`                             | cursor/plugins (pstack) | MIT        | `pstack/skills/why/references/investigator-prompt.md`                                   | 96%      |
| `explain/references/source-playbook.md`                                 | cursor/plugins (pstack) | MIT        | `pstack/skills/why/references/source-playbook.md`                                       | 68%      |
| `explain/references/sources/code-archaeology.md`                        | cursor/plugins (pstack) | MIT        | `pstack/skills/why/references/sources/code-archaeology.md`                              | 99%      |
| `explain/references/sources/databricks.md`                              | cursor/plugins (pstack) | MIT        | `pstack/skills/why/references/sources/databricks.md`                                    | 100%     |
| `explain/references/sources/datadog.md`                                 | cursor/plugins (pstack) | MIT        | `pstack/skills/why/references/sources/datadog.md`                                       | 100%     |
| `explain/references/sources/incident-postmortem.md`                     | cursor/plugins (pstack) | MIT        | `pstack/skills/why/references/sources/incident-postmortem.md`                           | 100%     |
| `explain/references/sources/linear.md`                                  | cursor/plugins (pstack) | MIT        | `pstack/skills/why/references/sources/linear.md`                                        | 87%      |
| `explain/references/sources/notion.md`                                  | cursor/plugins (pstack) | MIT        | `pstack/skills/why/references/sources/notion.md`                                        | 100%     |
| `explain/references/sources/sentry.md`                                  | cursor/plugins (pstack) | MIT        | `pstack/skills/why/references/sources/sentry.md`                                        | 98%      |
| `explain/references/sources/slack.md`                                   | cursor/plugins (pstack) | MIT        | `pstack/skills/why/references/sources/slack.md`                                         | 95%      |
| `explain/references/synthesizer-prompt.md`                              | cursor/plugins (pstack) | MIT        | `pstack/skills/why/references/synthesizer-prompt.md`                                    | 98%      |
| `explain/references/teach/teach-mode.md`                                | cursor/plugins (pstack) | MIT        | `pstack/skills/teach/SKILL.md`                                                          | 39%      |
| `forge/references/examples/claude-md-testing.md`                        | obra/superpowers        | MIT        | `skills/writing-skills/examples/CLAUDE_MD_TESTING.md`                                   | 94%      |
| `forge/references/governance/governance-details.md`                     | obra/superpowers        | MIT        | `skills/writing-skills/testing-skills-with-subagents.md`                                | 53%      |
| `forge/references/quality/advanced-patterns.md`                         | obra/superpowers        | MIT        | `skills/writing-skills/SKILL.md`                                                        | 77%      |
| `forge/references/quality/cso-guide.md`                                 | obra/superpowers        | MIT        | `skills/writing-skills/SKILL.md`                                                        | 60%      |
| `forge/references/reflect/divergent-reviewer.md`                        | cursor/plugins (pstack) | MIT        | `pstack/skills/reflect/references/divergent-reviewer.md`                                | 78%      |
| `forge/references/reflect/judgment-reviewer.md`                         | cursor/plugins (pstack) | MIT        | `pstack/skills/reflect/references/judgment-reviewer.md`                                 | 72%      |
| `forge/references/reflect/synthesizer.md`                               | cursor/plugins (pstack) | MIT        | `pstack/skills/reflect/references/synthesizer.md`                                       | 75%      |
| `forge/references/reflect/tooling-reviewer.md`                          | cursor/plugins (pstack) | MIT        | `pstack/skills/reflect/references/tooling-reviewer.md`                                  | 82%      |
| `gate/references/preflight.md`                                          | obra/superpowers        | MIT        | `skills/verification-before-completion/SKILL.md`                                        | 26%      |
| `principles/references/boundary-discipline.md`                          | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-boundary-discipline/SKILL.md`                                  | 76%      |
| `principles/references/build-the-lever.md`                              | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-build-the-lever/SKILL.md`                                      | 66%      |
| `principles/references/encode-lessons-in-structure.md`                  | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-encode-lessons-in-structure/SKILL.md`                          | 57%      |
| `principles/references/exhaust-the-design-space.md`                     | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-exhaust-the-design-space/SKILL.md`                             | 39%      |
| `principles/references/experience-first.md`                             | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-experience-first/SKILL.md`                                     | 60%      |
| `principles/references/fix-root-causes.md`                              | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-fix-root-causes/SKILL.md`                                      | 55%      |
| `principles/references/foundational-thinking.md`                        | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-foundational-thinking/SKILL.md`                                | 62%      |
| `principles/references/guard-the-context-window.md`                     | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-guard-the-context-window/SKILL.md`                             | 46%      |
| `principles/references/laziness-protocol.md`                            | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-laziness-protocol/SKILL.md`                                    | 66%      |
| `principles/references/make-operations-idempotent.md`                   | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-make-operations-idempotent/SKILL.md`                           | 74%      |
| `principles/references/migrate-callers-then-delete-legacy-apis.md`      | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-migrate-callers-then-delete-legacy-apis/SKILL.md`              | 55%      |
| `principles/references/minimize-reader-load.md`                         | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-minimize-reader-load/SKILL.md`                                 | 68%      |
| `principles/references/model-the-domain.md`                             | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-model-the-domain/SKILL.md`                                     | 72%      |
| `principles/references/never-block-on-the-human.md`                     | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-never-block-on-the-human/SKILL.md`                             | 54%      |
| `principles/references/outcome-oriented-execution.md`                   | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-outcome-oriented-execution/SKILL.md`                           | 52%      |
| `principles/references/prove-it-works.md`                               | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-prove-it-works/SKILL.md`                                       | 68%      |
| `principles/references/redesign-from-first-principles.md`               | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-redesign-from-first-principles/SKILL.md`                       | 43%      |
| `principles/references/separate-before-serializing-shared-state.md`     | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-separate-before-serializing-shared-state/SKILL.md`             | 61%      |
| `principles/references/sequence-verifiable-units.md`                    | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-sequence-verifiable-units/SKILL.md`                            | 62%      |
| `principles/references/subtract-before-you-add.md`                      | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-subtract-before-you-add/SKILL.md`                              | 59%      |
| `principles/references/type-system-discipline.md`                       | cursor/plugins (pstack) | MIT        | `pstack/skills/principle-type-system-discipline/SKILL.md`                               | 91%      |
| `prototype/references/logic.md`                                         | mattpocock/skills       | MIT        | `skills/engineering/prototype/LOGIC.md`                                                 | 28%      |
| `prototype/references/ui.md`                                            | mattpocock/skills       | MIT        | `skills/engineering/prototype/UI.md`                                                    | 59%      |
| `recall/SKILL.md`                                                       | cursor/plugins (pstack) | MIT        | `pstack/skills/recall/SKILL.md`                                                         | 20%      |
| `review/references/feedback/receiving-code-review.md`                   | obra/superpowers        | MIT        | `skills/receiving-code-review/SKILL.md`                                                 | 67%      |
| `review/references/feedback/requesting-review.md`                       | obra/superpowers        | MIT        | `skills/requesting-code-review/SKILL.md`                                                | 46%      |
| `review/references/impact/impact-mode.md`                               | cursor/plugins (pstack) | MIT        | `pstack/skills/blast-radius/SKILL.md`                                                   | 45%      |
| `review/references/interactive/interactive-review.md`                   | obra/superpowers        | MIT        | `skills/requesting-code-review/code-reviewer.md`                                        | 31%      |
| `scaffold/references/feedback-loops/audit.md`                           | cursor/plugins (pstack) | MIT        | `pstack/skills/maintain-verification-skill/SKILL.md`                                    | 64%      |
| `scaffold/references/feedback-loops/author.md`                          | cursor/plugins (pstack) | MIT        | `pstack/skills/create-verification-skill/SKILL.md`                                      | 78%      |
| `scaffold/references/feedback-loops/feature-map-example/README.md`      | cursor/plugins (pstack) | MIT        | `pstack/skills/create-verification-skill/references/feature-map-example/README.md`      | 100%     |
| `scaffold/references/feedback-loops/feature-map-example/create-note.md` | cursor/plugins (pstack) | MIT        | `pstack/skills/create-verification-skill/references/feature-map-example/create-note.md` | 100%     |
| `scaffold/references/feedback-loops/feature-map-example/search.md`      | cursor/plugins (pstack) | MIT        | `pstack/skills/create-verification-skill/references/feature-map-example/search.md`      | 100%     |
| `tdd/references/tdd-pitfalls.md`                                        | obra/superpowers        | MIT        | `skills/test-driven-development/SKILL.md`                                               | 40%      |
| `triage/references/issues/agent-brief.md`                               | mattpocock/skills       | MIT        | `skills/engineering/triage/AGENT-BRIEF.md`                                              | 98%      |
| `triage/references/issues/out-of-scope.md`                              | mattpocock/skills       | MIT        | `skills/engineering/triage/OUT-OF-SCOPE.md`                                             | 98%      |
| `zealot/references/comments/comment-zealot.md`                          | cursor/plugins (pstack) | MIT        | `pstack/agents/comment-sicko.md`                                                        | 72%      |

## Per-skill provenance summary

| Skill                                                                                                                     | Source                                | License          | Action Taken                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| intent (was `brainstorming`)                                                                                              | obra/superpowers                      | MIT              | Adapted and extended, renamed                                                                                                                                             |
| review (was `code-review`)                                                                                                | obra/superpowers                      | MIT              | Adapted and extended                                                                                                                                                      |
| execute (was `plan-implementation`; originally `executing-plans`)                                                         | obra/superpowers                      | MIT              | Adapted and extended, renamed                                                                                                                                             |
| gate (branch mode; was `wrap`; originally `finishing-a-dev-branch`)                                                       | obra/superpowers                      | MIT              | Adapted and extended                                                                                                                                                      |
| execute (absorbs swarm; was `subagent-driven-development`; merged from `parallelizing-independent-tasks`)                 | obra/superpowers                      | MIT              | Renamed, merged patterns                                                                                                                                                  |
| diagnose (was `debugging`; originally `systematic-debugging`)                                                             | obra/superpowers                      | MIT              | Adapted and extended, renamed                                                                                                                                             |
| tdd                                                                                                                       | obra/superpowers                      | MIT              | Adapted and extended                                                                                                                                                      |
| git (worktrees reference; was `using-worktrees`)                                                                          | obra/superpowers                      | MIT              | Adapted with cross-platform                                                                                                                                               |
| gate (preflight reference; was `pre-merge-verification`; originally `verification-before-completion`)                     | obra/superpowers                      | MIT              | Adapted and extended, renamed                                                                                                                                             |
| decompose (was `building-plans`; originally `writing-plans`)                                                              | obra/superpowers                      | MIT              | Adapted and extended, renamed                                                                                                                                             |
| forge (skill-authoring mode; was `skill-authoring`, upstream `skill-creator`)                                             | obra/superpowers + anthropics/skills  | MIT + Apache-2.0 | 3-way merge, eval rewritten                                                                                                                                               |
| receiving-feedback (reference)                                                                                            | obra/superpowers                      | MIT              | Adapted as reference doc                                                                                                                                                  |
| forge (agents-authoring eval; was `agents-creator`)                                                                       | anthropics/skills                     | Apache-2.0       | Eval approach inspired, rewritten                                                                                                                                         |
| forge (instructions-authoring eval; was `instructions-creator`)                                                           | anthropics/skills                     | Apache-2.0       | Eval approach inspired, rewritten                                                                                                                                         |
| docs (`build` mode; was `documentation`, originally `doc-coauthoring`)                                                    | anthropics/skills                     | Apache-2.0       | Adapted, platform-neutral rewrite (`SKILL.md` + `references/co-authoring-workflow.md`)                                                                                    |
| deepen (refactor-time material; was `improve-codebase-architecture`)                                                      | mattpocock/skills                     | MIT              | Adapted and extended, renamed                                                                                                                                             |
| challenge (interview core, frontier rounds, ❓/➡️ format, sub-agent fact-finding; upstream `grilling`)                    | mattpocock/skills                     | MIT              | Interview core adapted; frontier-rounds model + recommended answers adopted; question format vendored verbatim; preflight/discern are Agentics                            |
| deepen/references/context-format.md                                                                                       | mattpocock/skills (`domain-modeling`) | MIT              | Adapted from `CONTEXT-FORMAT.md` (now `GLOSSARY-FORMAT.md` upstream)                                                                                                      |
| deepen/references/adr-format.md                                                                                           | mattpocock/skills (`domain-modeling`) | MIT              | Adapted from `ADR-FORMAT.md` with Agentics conventions and `Revisit when`                                                                                                 |
| diagnose (Phase 1 + feedback-loop catalog)                                                                                | mattpocock/skills + obra/superpowers  | MIT + MIT        | Phase 1 framing + catalog from mattpocock; broader workflow and `find-polluter.sh` from obra                                                                              |
| triage (AI-attribution rule + role-state-machine for issue-mode)                                                          | mattpocock/skills                     | MIT              | Attribution rule adapted (Agentics wording, trailing footer); role-state-machine adapted                                                                                  |
| spec (solution definition, spec template, User Story form, synthesis-first posture, seams step)                           | mattpocock/skills                     | MIT              | Former two-part shape and template syntax adapted from to-prd/to-spec + to-issues; slicing now belongs to `decompose`; synthesis-first and seams from to-spec             |
| spec (ambiguity/coverage taxonomy, story priority + independent testability, Success Criteria)                            | github/spec-kit                       | MIT              | Concepts adapted from `clarify` and `spec-template`; no files vendored                                                                                                    |
| review (Standards/Spec axes mode; upstream `code-review`)                                                                 | mattpocock/skills                     | MIT              | Two-axis parallel-subagent mode adapted                                                                                                                                   |
| tdd (horizontal-slice anti-pattern)                                                                                       | mattpocock/skills                     | MIT              | Vertical tracer-bullet anti-pattern adapted                                                                                                                               |
| prototype (new skill)                                                                                                     | mattpocock/skills                     | MIT              | LOGIC + UI mode shapes adapted                                                                                                                                            |
| deepen (design-time material; upstream codebase-design)                                                                   | mattpocock/skills                     | MIT              | Adapted to design-time; upstream `design-it-twice.md` merged into `interface-design.md` (dual attribution); testability guidance in `language.md`                         |
| deepen/references/context-map.md (upstream domain-modeling)                                                               | mattpocock/skills                     | MIT              | Adapted; multi-context map material plus the glossary-sharpening moves in `deepen`'s grilling loop                                                                        |
| resolving-merge-conflicts (→ `git` `resolve` mode)                                                                        | mattpocock/skills                     | MIT              | Adapted into the `git` skill as `/git resolve` (`references/merge-conflicts.md`); `gh` cross-reference added                                                              |
| gh/references/pull-requests/body.md (PR body contract)                                                                    | mattpocock/skills + humanlayer/skills | MIT + MIT        | Visual menu vendored close to verbatim; Evidence and Impact rewritten for Agentics                                                                                        |
| handoff (new skill; upstream `productivity/handoff`)                                                                      | mattpocock/skills                     | MIT              | Adapted from upstream `handoff` with Agentics evidence buckets and `resume` mode                                                                                          |
| docs (technical-writing reference; upstream `technical-writing`)                                                          | cursor/plugins (pstack)               | MIT              | Four layers + worked example + review checklist vendored, adapted                                                                                                         |
| execute (arena mode; upstream `arena`)                                                                                    | cursor/plugins (pstack)               | MIT              | Bakeoff workflow adapted; diversity re-based on Agentics tiers                                                                                                            |
| execute/references/flow-state.md + Go flow port + frozen flow.sh (upstream `show-me-your-work`)                           | cursor/plugins (pstack)               | MIT              | Append-only TSV rule + log.sh cell hardening adapted into hooks/go/internal/flow; frozen copy in hooks/go/internal/shellwords/testdata/flow.sh                            |
| review + challenge (verdict synthesis; upstream `interrogate`)                                                            | cursor/plugins (pstack)               | MIT              | Consensus weighting, verdict buckets, agreement map adapted                                                                                                               |
| explain/references/epistemics.md (canonical epistemics; upstream `why`)                                                   | cursor/plugins (pstack)               | MIT              | Confidence tiers + coverage map adapted; diagnose, review, and verdict-synthesis link it                                                                                  |
| deepen + intent (design-twice, red flags, scrap trigger; upstream `architect`)                                            | cursor/plugins (pstack)               | MIT              | Red flags vendored, adapted; design-twice floor + scrap trigger adopted                                                                                                   |
| tdd (negative space + evidence report)                                                                                    | cursor/plugins (pstack)               | MIT              | Bad-test/impractical-test rules + evidence report adapted                                                                                                                 |
| routing + decompose (bespoke workflow + empirical fork; upstream `figure-it-out`)                                         | cursor/plugins (pstack)               | MIT              | Playbook-as-artifact + experiment-over-question rules adapted                                                                                                             |
| execute, routing, intent, decompose, gate, tdd, diagnose, review (verbatim step discipline; upstream `poteto-mode`)       | cursor/plugins (pstack)               | MIT              | Verbatim todo copying + visible skip: <reason> adapted; canonical rule in forge's hardening checklist                                                                     |
| git (worktree prune; upstream `poteto-mode` worktree-cleanup playbook)                                                    | cursor/plugins (pstack)               | MIT              | Safety-gated prune mode adapted (no Cursor/simulator specifics)                                                                                                           |
| explain (why mode; upstream `why`)                                                                                        | cursor/plugins (pstack)               | MIT              | Seven-category archaeology workflow + all references adapted; dispatch and MCP discovery rewritten for Agentics (Agent semantics, ladders, project charter principle 10)  |
| explain (how mode; upstream `how`)                                                                                        | cursor/plugins (pstack)               | MIT              | Modes, complexity gate, output contract, explain-first rule, and judgment buckets adapted; critic panel re-based on lenses + Agentics model ladders                       |
| docs (`unslop` mode + `references/slop-patterns.md`)                                                                      | cursor/plugins (pstack `unslop`)      | MIT              | 31-pattern AI-tell catalog + adding-soul section vendored near-verbatim as a reference; mode wiring and scope guard are Agentics                                          |
| explain teach mode                                                                                                        | cursor/plugins (pstack)               | MIT              | Teaching core adapted; investigation delegates to `explain` (how + why modes), style rules inline                                                                         |
| recall (new skill)                                                                                                        | cursor/plugins (pstack)               | MIT              | Adapted; transcript layout ported Cursor → Claude Code; sweep delegates to `explain` why mode, degrading to git/gh                                                        |
| review impact mode                                                                                                        | cursor/plugins (pstack)               | MIT              | Evidence ladder, one-fact proof, output contract, never-round-up preserved; arena → subagent fan-out; pstack cross-refs removed or repointed                              |
| reflect (→ `forge` `reflect` mode)                                                                                        | cursor/plugins (pstack)               | MIT              | Workflow adapted into `/forge reflect`; four prompt templates vendored with adaptation into `forge/references/reflect/`                                                   |
| zealot (new skill; was `no-comments` + Comment Sicko; adopted as `decomment`)                                             | cursor/plugins (pstack)               | MIT              | Wrapper + finder charter adapted; persona renamed Comment Zealot, embedded charter (not a registered agent)                                                               |
| forge/references/quality/adversarial-pair-pattern.md                                                                      | cursor/plugins (pstack)               | MIT              | Pattern mechanisms distilled from the upstream pair; write-up is Agentics's own                                                                                           |
| principles (new skill)                                                                                                    | cursor/plugins (pstack)               | MIT              | 21 `principle-*` skills merged into one indexed skill (index + 21 adapted references; `record-the-reason.md` is maintainer-owned); citation discipline from `poteto-mode` |
| scaffold feedback-loops (`author` mode from `create-verification-skill`, `audit` mode from `maintain-verification-skill`) | cursor/plugins (pstack)               | MIT              | Two upstream skills merged into one two-mode skill; feature-map example vendored; Drive recipes ported to Claude Code equivalents                                         |
| hillclimb (new skill)                                                                                                     | cursor/plugins (pstack)               | MIT              | Adapted from the poteto-mode hillclimb playbook; Cursor Task semantics rewritten for Agentics                                                                             |

## Maintainer-owned assets and guidance

Not every skill or subsystem in Agentics comes from a third-party upstream. The areas below are authored and maintained
directly in this repository, distinct from the third-party adaptations recorded above:

- **Wholly maintainer-owned skills (no third-party adaptation):**
    - `skills/ops/` — incident response (`response`), postmortems (`postmortem`), tabletop drills (`drill`), and runbook
      authoring/auditing (`author`, `audit`).
    - `skills/threat-model/` — STRIDE design threat modeling (`SKILL.md`, workflow, and template).
- **Maintainer-owned core workflows in mixed skills:**
    - `skills/routing/` — intent routing, proportional delivery chain, model ladders, forwarding protocol, session
      storage, and all shared contracts under `skills/routing/references/contracts/` (only the bespoke-workflow,
      empirical-fork, and verbatim-step rules were adapted from `pstack`).
    - `skills/gh/` — GitHub issue, PR, release, and posting-envelope workflows (only the visual menu in
      `references/pull-requests/body.md` is adapted; `references/stack.md` is a CLI dependency on `github/gh-stack`).
    - `skills/git/` — git safety protocol, commit/push workflows, branching, and the AI-attribution prohibition (only
      `worktrees` and `resolve`/`merge-conflicts.md` were adapted).
    - `skills/gate/` — `check`, `release`, and `change` modes plus gate contracts (only `branch` mode and
      `references/preflight.md` were adapted).
    - `skills/scaffold/` — `init`, repository governance, CI/CD, and workspace templates (only `feedback-loops`
      `author`/`audit` modes and `feature-map-example/` were adapted).
    - `skills/triage/` — PR, CI check, bot-review, Checkmarx, Copilot, and GitHub security/code-quality triage plus
      idempotent rollup publishing (only the AI-attribution footer, issue-mode role state machine, and
      `issues/{agent-brief,out-of-scope}.md` were adapted).
    - `skills/docs/` — `maintain` mode, `mermaid-diagrams.md`, `readme-template.md`, `refresh-documentation.md`,
      `ste-exclusions.md`, and `principles.md` (only `build` mode structure, `technical-writing.md`, and
      `slop-patterns.md` were adapted).
    - `skills/principles/` — `references/record-the-reason.md` and 17 of the 21 adapted leaves' `## Self-test` sections.
    - `skills/forge/` — `agent`, `instructions`, `hook`, `mcp`, and `eval` modes, `skill-hardening-checklist.md`, and
      the `adversarial-pair-pattern.md` write-up (only selected `skill` references and `reflect` templates were
      adapted).
    - `skills/challenge/` — `discern` mode, preflight gate, route-away table, caller-scope narrowing, and summary
      contract.
    - `skills/handoff/` — `resume` capsule mode, evidence buckets, and redaction/storage contracts.
- **Maintainer-owned code, tooling, and documentation:**
    - `hooks/go/` — Go hook runtime, command/release/secrets guardians, provider adapters, and `agx` CLI (excluding the
      eight adapted Gitleaks rows in `internal/secretpatterns/upstream.go` and the TSV cell-hardening adapted into
      `internal/flow` and frozen fixture `internal/shellwords/testdata/flow.sh`).
    - `.github/tools/`, provider manifests (`.claude-plugin/`, `.codex-plugin/`, `.antigravity-plugin/`,
      `.github/plugin/`, `.agents/plugins/`), `.github/evals/` scenario banks, and repository documentation (`docs/`,
      `AGENTS.md`, `CONTRIBUTING.md`).

## Upstream review log

Each review inspects the current upstream tree against Agentics's adapted files and Charter (`docs/CHARTER.md`), and
records an **Adopt**, **Adapt**, or **Leave** decision per source.

### Review — 2026-12-10

| Source                      | Revision reviewed                            | Decision  | Summary and actions taken                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------- | -------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The Go Authors (Go runtime) | `go 1.27.4` (`hooks/go/go.mod`)              | **Leave** | Toolchain pin is current in `hooks/go/go.mod`; BSD license text retained above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `obra/superpowers`          | `22f0b463e7` (`v7.0.2`, 2026-11-03)          | **Adapt** | **Adapted (`review`):** replaced `awk '{print $1}'` with `cut -d' ' -f1` in `skills/review/references/feedback/requesting-review.md` so Claude Code argument substitution cannot rewrite `$1` (upstream `#2361`), and removed the stray `<!-- metadata.source: "obra/superpowers (adapted)" -->` line in `skills/review/references/feedback/receiving-feedback.md`. **Leave** v6.4–v7.0 brainstorming/writing-plans/SDD rewrites and `diagnosing-superpowers`: Agentics already fixed the `${IDENTITY:+set}` secret-leak example (`diagnose/references/debugging-checklists.md`), hardened `diagnose/references/find-polluter.sh` beyond upstream `#2011`, enforces a 24,000 B `SKILL.md` cap (ADR 0025), and maintains floor-model workflows (Charter §17). |
| `anthropics/skills`         | `c82f95bc9d` (2026-12-04)                    | **Leave** | `doc-coauthoring` is unchanged since `00756142ab` (2025-12-04). `docx`/`pdf`/`pptx`/`xlsx` moved to Apache-2.0 (`2c5958ecac`, 2026-11-06) — notices updated above — and remain intentionally excluded (Charter §11). Full Apache-2.0 license text added above to satisfy §4(a).                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `github/spec-kit`           | `b10918fb77` (`v1.5.0`, 2026-12-10)          | **Leave** | Reviewed `clarify.md` (`98eb2fb4fc`, #4507 — bounding planning deferral) and `spec-template.md` (`a283c9d469`, `b10918fb77`). Agentics `skills/spec/references/draft.md` already has no unbounded "defer to planning" escape hatch; all `Partial`/`Missing` categories route to `/agentics:challenge`.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `github/gh-stack`           | `80b6d6e910` (`v0.3.0`, 2026-11-16)          | **Adapt** | **Adapted (`gh`):** synced two drifted CLI facts in `skills/gh/references/stack.md` against upstream `v0.3.0` — stack metadata is shared across Git worktrees in `gh-stack` v0.2.0+ (`#521`/`#528`/`#529`), and `gh stack push` defaults to atomic pushes in `gh-stack` v0.3.0+ (`#596`). Left Agentics's judgment and draft/merge safety rules unchanged.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `mattpocock/skills`         | `de544d8daf` (2026-12-10)                    | **Adapt** | **Adapted (`challenge`, `deepen`):** updated `skills/challenge/SKILL.md` to wait on fact-finding subagents before posting the round and to treat the frontier as empty only once every needed fact is looked up (`grilling` `#1553`/`#1574`), and added `When a decision changes` to `skills/deepen/references/adr-format.md` adapted from `domain-modeling` `#1507` while keeping Agentics's `Status` and `Revisit when` fields. **Leave** the rest: `handoff` already carries `**Date:**` and strict verification buckets (`#1554`), `review` already handles uncommitted diffs (`#1532`), and `#1577` was reverted upstream (`#1578`).                                                                                                                    |
| `cursor/plugins` (`pstack`) | `aa9d1dfec8` (2026-12-04; repo `ac570a8c0d`) | **Adapt** | **Adapted (`forge`):** added `pstack` `#800`'s (`7054003c37`) plugin-cache guard to `skills/forge/references/authoring-details.md` so `forge reflect` never edits skills under `plugins/cache/` and routes edits to a writable source or local skill directory, and removed the dangling `ADR-0085` note from `skills/forge/references/forging/forging-instructions.md`. **Leave** Nov 2026 single-file skill compression (`bf0c7cd80a`, `2f87c854fe`) — conflicts with Charter §6 and §17 — and new upstream skills (`/no-prose`, `/reframe`, `/statechart` Lean 4, three extra `principle-*` skills) that duplicate existing Agentics skills or fall outside scope (Charter §11).                                                                          |
| `gitleaks/gitleaks`         | `5f6ec56cfa` (`v8.30.1`, 2026-10-23)         | **Leave** | Diffed `config/gitleaks.toml` from pinned `4fb43823` (`v8.28.0`) to `5f6ec56c`: none of Agentics's eight adapted rules changed. Upstream only added Airtable PAT, Amazon Bedrock API key, Looker client ID/secret, and updated Sonar tokens; keep current pin.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `humanlayer/skills`         | `4d69d20f6e` (2026-11-01)                    | **Leave** | `show-me` only added `disable-model-invocation: true` (`bba9d13ab3`) and Unicode box-drawing glyphs (`4d8d644ca7`); the visual menu is already integrated in `skills/gh/references/pull-requests/body.md`, and `rpi` overlaps Agentics's delivery chain.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
