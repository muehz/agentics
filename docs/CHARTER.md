# Agentics Charter

What a skill, instruction, hook, or MCP server has to do to earn its place here. These are opinions, not a checklist.

## 1. Each asset type has exactly one job

Skills are workflows. Instructions are persistent rules. Hooks are guardrails. MCP servers are integrations. If one is
doing another's job, fix the boundary.

## 2. Trigger boundaries must be explicit; ambiguity must be handled

It should be clear which skill owns a request. When two match, say which wins. If overlap adds nothing, merge or narrow.

## 3. Routing beats execution

A skill that hands off to specialists beats one giant one. Before adding a branch to a skill, ask whether it is really a
new skill.

## 4. Skills own _how_

A skill is a recipe: steps, checks, and stopping points. It doesn't give the agent a persona. A second kind of work gets
its own skill.

## 5. Hook failure posture matches consequence; required features fail loud

A guard whose absence would silently remove protection fails closed. Formatting and reporting hooks may fail open. A
hook is never the only home of a feature people need.

## 6. Reference content loads on demand

`SKILL.md` is the entry point. Long material lives in `references/`. Context is a budget the whole suite shares.

## 7. Instructions are rules, not playbooks

"Always do X" is an instruction. "When asked to Y, follow these steps" is a skill.

## 8. A hard rule may carry the failure it prevents

One line saying what breaks without a rule helps it hold. Put longer reasons in `references/`, and history in `git log`.

## 9. Surface support is declared in the contract that owns it

"Available", "packaged", and "verified" are different claims. Cross-platform is the default. Anything narrower is stated
openly.

## 10. MCP servers are infrastructure, not products

Agentics ships none. A skill may use a server you run, and must still work without it.

## 11. The suite gets pruned, not just appended to

Rarely used assets that aren't guardrails are candidates for deletion.

## 12. No backwards-compatibility shims

When an asset changes, its callers change with it.

## 13. Workflow intent is language-agnostic; commands follow the project

Workflow skills use the project's own tooling. Only language or framework skills prescribe an ecosystem.

## 14. Use the harness, don't fight it

Use the coding tool's own plans, task lists, and approval prompts first. Detect the feature, not the product name. When
there is no native slot, use a file (see `skills/routing/references/session-storage.md`).

## 15. Interactive sessions are the product boundary

Agentics supports a person working with an agent. It does not provide CI/CD automation for consumers, though it uses CI
to build itself.

## 16. Built for a second team, proven on the first

Anything that only suits this repository should be a default you can change, not a rule.

## 17. Write for the floor model, escalate for review

Skills are detailed so that the weakest models worth running, currently the GPT Luna and Claude Haiku lines, can follow
them. Don't strip steps or stopping points because a frontier model would infer them.
