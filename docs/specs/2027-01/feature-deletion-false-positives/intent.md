# Intent: stop refusing unrelated text as file deletion

- **Change:** The command guard stops treating unrelated `rm`, `del` or `unlink` text as deletion of a `.env` or `.git`
  path.
- **Why now:** Ordinary search, read and edit commands are refused, which interrupts agent sessions.
- **Out of scope:** This change adds no new detection and leaves the refusal causes tracked in #432 to #436 alone.
- **Risk:** A looser rule could let through a real deletion that the guard refuses today.
- **Source:** Issue #431 and the user's answers in this session, after the user asked to start on the deletion warnings.

## Problem

The command guard reports `destructive_file_ops` for commands that delete no protected file. The user asked to start on
these "deletion warnings" (issue #431).

Two text rules in `hooks/go/internal/commandguard/patterns.go` refuse a command when `rm`, `del` or `unlink` appears
anywhere before `.env` or `.git`. The text between them can cross commands, options, quoted text and here-document
bodies. The rules are switched off only when the guard can account for every part of the command, so one unrecognized
part turns them back on for all of it. `hooks/REFERENCE.md` already says the deletion check does not infer deletion from
unrelated flags or later search patterns.

Reproduced on `main` at `3542c6d5` through the `pre-tool` hook, with placeholder paths:

```bash
rm alpha.tmp; grep -n version --exclude-dir=.git catalog/alpha.go
rg -n 'unlink|mkdir|process\.env' catalog -g '*.go'
rm alpha.tmp && cat >> catalog/alpha.go <<'END'
const label = process.env.NAME;
END
docker run --rm -v /workspace/.git:/meta:ro image git status
rm alpha.tmp; head -n 1 .git/HEAD
rm alpha.tmp; git log -1 -- .env
```

## Outcome

- Each command above is allowed, or this work records why that form cannot be proved safe.
- A command that deletes a `.env` file or the `.git` directory and is refused today is still refused.
- Each newly allowed form has a protected control beside it, and both are checked on every provider adapter.
- Each new test fails when the change is removed.

## Affected users and systems

- People and coding agents who run Agentics hooks, on every provider adapter.
- The command guard in `hooks/go/internal/commandguard`, its tests and `hooks/REFERENCE.md`.
- The guard's allow or refuse decision is a trust boundary. The guard reads command text and stores no new data.

## Constraints

- No blanket exception for a flag, a container runtime or a filename substring (issue #431).
- Unrecognized wrappers, child commands the guard cannot inspect, pipelines with unresolved effects and deletion embedded
  in another operation stay refused (issue #431).
- `rm catalog/.env`, alone or after another command, stays refused (issue #431).
- The first reproduction above is the red test: it must be refused before the change and allowed after it (diagnosis).

## Decisions

- **Which refusals to clear (user accepted the recommendation):** the four forms in issue #431 and read-only commands,
  such as `head` or `git log`, that are refused after an unrelated `rm`.
- **How far the guard may loosen (user accepted the recommendation):** a command may be allowed when the only link
  between the delete word and the protected name is that both appear somewhere in the command text. Refusal stays where
  one part of the command holds both, or the guard cannot tell what will run. Deletion through an alias, a shell
  function, a variable or a pipe to a shell stays refused.
- **Reading of the two answers above (assistant, confirmed by approving this intent):** where the guard knows the role of
  every argument in one part, such as a search pattern, an option name or a mount, those words are not a delete command
  and its target. The `rg` and container forms depend on this reading.
- **Boundary (user accepted the recommendation):** the change covers false refusals only.
- **Next owner (assistant routing judgment):** spec, to define how the guard establishes which text is a delete command
  and which is its target.
- **Challenge record:**
    1. `intent.md`, direction: which refusals to clear, how far the guard may loosen, and where the change stops.
    2. 2027-01-01, 1 round asked and answered, Q1 to Q3.
    3. Q1, clear all four forms and the read-only commands: user accepted the recommendation. Q2, allow commands whose
       only link is that both words appear: user accepted the recommendation. Q3, keep the change to false refusals: user
       accepted the recommendation.
    4. none
    5. Matching only within one command might lose refusals of indirect deletion: resolved-by-answer (Q2). A run of the
       built hook showed that the alias, function, variable and pipe-to-shell forms also draw a second refusal.

## Open questions

- `downstream`: whether the container-mount form can be proved safe when the child command runs inside an image (spec
  draft).
- `downstream`: whether the rules are narrowed to one part of a command or more commands are proved, or both (spec
  draft).
- `downstream`: how `del` and `erase` forms that keep the raw checks today are treated (spec draft).
