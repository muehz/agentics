# Agentics

Agentics is a plugin for AI coding assistants. Its workflows and hooks give an agent a process for working through an
idea, planning the changes, writing the code, and checking what it actually did.

> **Heads up: this is my playground, not a product.** Skills, hooks, and file layouts change often, sometimes without
> notice. There's no compatibility promise, and I can't promise a fix on any timeline. If you pin a version, skim the
> release notes before you upgrade.

I started putting this together because the inconsistency from one session to the next drove me insane. As agents have
taken on most of the coding, I've wanted to give them more room to work. I'm a lot more comfortable doing that when
there are clear rules, checks, and places to stop and involve me.

## Get started

1. Follow the [setup guide](docs/guide/01-setup.md) to verify a release package and install it in your coding tool.
2. Ask for a workflow in plain language:

    ```text
    Use Agentics scaffold to get this repo ready for coding agents.
    ```

3. Use the [guide](docs/guide/README.md) for day-to-day prompts.

It works with Google Antigravity, Claude Code, Codex, GitHub Copilot CLI, and VS Code Copilot Chat. What loads and what
has been verified differs between them; see the [provider pages](docs/surfaces/README.md).

## What's in here

Agentics installs as one plugin, `agentics@muehz`.

- [Skills](skills/README.md) describe how to do the work: planning, debugging, testing, review, docs, and handoffs.
- [Hooks](hooks/README.md) check tool calls before they run, including risky commands, secrets, and deployments.
- [Evaluations](.github/evals/README.md) check how the skills behave.

The [architecture guide](docs/ARCHITECTURE.md) shows how it fits together. To change the plugin, start with
[CONTRIBUTING.md](CONTRIBUTING.md).

## Why the skills are this detailed

A skill can look heavy next to a loose prompt. That's deliberate. Skills are evaluated against smaller, cheaper models,
currently the GPT Luna and Claude Haiku lines (see the [eval lanes](.github/evals/README.md#eval-lanes)). The goal is
for a cheap model to carry a difficult task on its own and call in a stronger one mainly to review it (see the
[model ladders](skills/routing/references/model-ladders.md)).

## Where this is going

The end goal is a governance baseline a team could install, configure, and audit. It isn't there yet. Today it's my
testing ground for that idea, and the release machinery is further along than the evidence that the workflows help.

A lot of the good ideas aren't mine. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) records what came from where. The
[charter](docs/CHARTER.md) explains what belongs in Agentics, and the [documentation index](docs/README.md) lists the
rest.
