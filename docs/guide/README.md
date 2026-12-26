# Agentics user guide

How to install Agentics and what to type to get work done. Start with [setup](01-setup.md), then jump to the page you
need.

| Page                                                         | Use it to                                    |
| ------------------------------------------------------------ | -------------------------------------------- |
| [01. Setup](01-setup.md)                                     | Install and check that it loaded             |
| [02. Routing](02-routing.md)                                 | Word a request so it reaches the right skill |
| [03. Plan](03-plan.md)                                       | Agree on what to build before any code       |
| [04. Build](04-build.md)                                     | Run an approved plan                         |
| [05. Verify](05-verify.md)                                   | Review, debug, and check security            |
| [06. Ship](06-ship.md)                                       | Run the final check, open a PR, and hand off |
| [07. Hooks](07-hooks.md)                                     | Deal with a blocked command or file          |
| [08. Extend](08-extend.md)                                   | Add your own skills and verification         |
| [09. Recipes and pitfalls](09-recipes-and-pitfalls.md)       | Copy a full prompt sequence                  |
| [10. Update and troubleshoot](10-update-and-troubleshoot.md) | Update, remove, or fix an install            |
| [Understand](side-understand.md)                             | Learn how code works or where you left off   |
| [Operate](side-operate.md)                                   | Handle incidents and improve metrics         |

Plain requests work everywhere. To name a skill directly, type `/agentics:<skill>` in Claude Code, Copilot CLI, or VS
Code Chat, `$agentics:<skill>` in Codex, and `/<skill>` in Antigravity. This guide shows the `/agentics:` form.

Tools behave differently; see the [tool pages](../surfaces/README.md). For the whole workflow with approvals and risk
levels, see the [Agentics AI SDLC](../AISDLC.md).
