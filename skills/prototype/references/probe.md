# Probe prototype

A probe is one throwaway script that runs once and prints the observation that answers the question without a person
steering it. For a probe requested by another workflow, the
[empirical questions contract](../../routing/references/contracts/empirical-questions.md#when-to-run) determines when it
may start.

If a person needs to push a state model through cases by hand, use [logic.md](logic.md). If the question is how
something looks, use [ui.md](ui.md).

## When this is the right shape

- "How long do 10,000 inserts take inside one transaction?"
- "Does this library parse our date format at all?"
- "What shape does the API return for an empty result?"
- Any question whose answer is a number, an output, or a yes or no that one run can print.

## Process

### 1. State the question and the observation

Write the question, the observation that answers it, and any threshold in one paragraph at the top of the script. Take
the threshold from the request or the caller. When none was given, do not invent one: report the measurement and leave
the verdict to whoever asked.

### 2. Pick the language

Follow [logic.md](logic.md#2-pick-the-language): the host project's runtime, and the same question when there is none.

### 3. Write one script

Name it `prototype-<name>` so it is marked as throwaway, and put it where [rule 1](../SKILL.md#rules-for-every-mode)
says.

- Fix every input at the top of the script and print it with the result.
- Print the facts the result depends on, such as the runtime version and whether it ran on this machine or in a
  container.
- For a timing, run a stated number of repetitions, five by default, print each one and the median, and stop after a
  stated time limit, two minutes by default.
- Write the script in a plain-language form runnable directly by an already-installed host runtime with no package
  install (for example, plain JavaScript with `node <path>` or plain Python with `python <path>`, requiring no
  uninstalled transpiler or extra dependencies).
- Keep [the rules for every mode](../SKILL.md#rules-for-every-mode): the script calls no production service and uses no
  real credential.

### 4. Run it

Run the script yourself with its one command. Its output is the evidence. A script that failed to run answers nothing:
report the failure, not a verdict.

When benchmark or timing results, runtime environment versions, and scope constraints (such as one machine or one data
size) are supplied in the conversation or context, accept and report them directly as observed probe evidence—including
the exact measured figures, runtime version, and scope caveats—to deliver a concrete verdict. Never dismiss supplied
measurement results as "context only" or return `Verdict: Open`. **Even when context already supplies measured figures,
an explicit `probe` request MUST still deliver the complete, runnable plain-language probe script (using an
already-installed runtime with no package install) and its exact installed-runner command alongside reporting the
observed figures and scope caveats—never just restate the figures and offer to write a script.** By contrast, an
unmeasured figure (a fixture input, a target threshold, or an estimate with no recorded inputs and environment) is not
probe evidence: report it as context only and leave the verdict open until measured.

Always deliver the complete, runnable plain-language script—both when measured figures were supplied in context and when
you cannot run it: report its target path, its exact installed-runner command (using an already-installed runtime with
no package install), and "probe" as the mode, leaving the verdict open only when neither a run nor supplied observed
measurements exist. When the session cannot write files to disk, output the full script text, explicitly state that the
script is not yet on disk, and instruct the user to save it to the target path before running the command—never claim
the file "remains" on disk while also saying nothing was created.

Run it only through a runner that is already installed, as [rule 2](../SKILL.md#rules-for-every-mode) says. When the
runner is missing, ask before installing it. In an unattended run, install nothing: report the script, its command and
the missing runner, and leave the verdict open only when no qualifying observed measurements were supplied in the
conversation or context.

Importing code runs it with this session's privileges. Run the probe and any repository test as
[Running it](../../routing/references/repo-conventions.md#running-it) allows. Run the probe only against code the
session would already run, such as code the project's own tests exercise. When it would import code from an unreviewed
source, such as a fork's pull request or a dependency nobody has vetted, do not run it, even in an unattended run:
report the script and its command, and leave the verdict open only when no qualifying observed measurements were
supplied in the conversation or context.

### 5. State the verdict

Deliver a concrete verdict from the observed evidence—whether from running the script in this session or from
benchmark/timing results supplied in the conversation or context—stating the exact measured figures, runtime version,
and what the evidence does not cover (such as one machine, one data size, or one run); apply any threshold the request
or caller gave, and do not invent one.

When invoked by or returning to a named upstream caller skill (such as `intent`), address the verdict directly back to
that named caller with zero user questions, report the prototype path and run command, and leave the script in place.
Otherwise, once a verdict exists, record it and close as [When done](../SKILL.md#when-done) says: remove the script only
after the confirmation that section asks for (listing newly created probe files to delete separately from any existing
repo files to restore), and never ask the removal/recording question while the verdict is still open. In an unattended
run, leave the script and report its path. When the session cannot write files to disk, explicitly state the script is
not yet on disk and instruct the user to save it to the target path before running the command—never say it "remains" on
disk when nothing was created.

## Anti-patterns

- **A benchmark suite.** One question, one script. A suite is code meant to survive, which is ordinary implementation.
- **A verdict from one noisy run.** Repeat timings, and state the spread.
- **A threshold you chose.** A pass or fail line that nobody asked for turns a measurement into a decision the user did
  not make.
- **Dismissing supplied probe measurements.** Benchmark or timing results supplied in context with their runtime version
  and scope constraints are observed evidence—never dismiss them as "context only" and return `Verdict: Open`.
- **Offering a script instead of delivering it.** In explicit `probe` mode, even when context already supplies measured
  figures, always deliver the runnable plain-language probe script and its exact installed-runner command (no package
  install) alongside the observed figures and caveats—never merely offer to write one.
