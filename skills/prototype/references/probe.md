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

Name it `prototype-<name>.<ext>` so it is marked as throwaway, and put it where
[rule 1](../SKILL.md#rules-for-every-mode) says: in the directory of the module under test (for example,
`src/db/prototype-bulk-insert.js` or `lib/parser/prototype-dates.py`), or in the working directory as
`prototype-<topic>.<ext>` when no module directory is named in context (never a root `scratch/` folder).

**Always pick and report a concrete file path.** Use that exact concrete path consistently in the script header comment,
the runnable command, and the closing report / throwaway line. **Never** output a placeholder such as
`<path-to-prototype-script>` or `<path>`, and **never** claim "its path isn't given, so I can't report it" or refuse to
name a path.

Every delivered probe script must be concrete and directly runnable (never pseudocode, a stub, or an offer to write one
later):

- Put the question, observation, any given threshold, concrete file path, and exact runnable command in a comment at the
  top of the script.
- Fix every input at the top of the script and print it with the result.
- Print the facts the result depends on, such as the runtime version (`process.version`, `sys.version`, etc.) and
  whether it ran on this machine or in a container.
- For a timing, include an explicit repetition loop (five runs by default, stopping after a stated time limit of two
  minutes by default) that measures and prints each run and the median.
- Write the script in a plain-language form runnable directly by an already-installed host runtime with no package
  install (for example, plain JavaScript with `node src/db/prototype-inserts.js` or plain Python with
  `python prototype-parse.py`, requiring no uninstalled transpiler or extra dependencies).
- Keep [the rules for every mode](../SKILL.md#rules-for-every-mode): the script calls no production service and uses no
  real credential.

### 4. Run it

Run the script yourself with its one command. Its output is the evidence. A script that failed to run answers nothing:
report the failure, not a verdict.

When benchmark or timing results, runtime environment versions, and scope constraints (such as one machine or one data
size) are supplied in the conversation or context, accept and report them directly as observed probe evidence—including
the exact measured figures, runtime version, and scope caveats—to deliver a concrete verdict. Never dismiss supplied
measurement results as "context only" or return `Verdict: Open`. **Even when timings or measurements are already
summarized in context, or when the session cannot execute commands directly, a `probe` run MUST still deliver the
complete, concrete, runnable plain-language probe script itself (fixed inputs, repetition loop, measurement and
runtime-version printing; already-installed runtime, no package install), its exact runnable command, and an explicitly
named concrete file path to leave in place—never just restate the figures, never offer to write a script instead, never
emit a placeholder path like `<path-to-prototype-script>`, and never say its path isn't given.** By contrast, an
unmeasured figure (a fixture input, a target threshold, or an estimate with no recorded inputs and environment) is not
probe evidence: report it as context only and leave the verdict open until measured.

Always deliver the complete, runnable plain-language script—both when measured figures were supplied in context and when
you cannot execute commands directly: report its **concrete file path** (such as `src/db/prototype-inserts.js` or
`prototype-inserts.js`, never `<path-to-prototype-script>` or "path not given"), its exact installed-runner command
using that concrete path (no package install), and "probe" as the mode, leaving the verdict open only when neither a run
nor supplied observed measurements exist. When the session cannot write files to disk, output the full script text,
explicitly name that concrete target file path to leave in place, state that the script is not yet on disk, and instruct
the user to save it to that concrete path before running the command—never claim the file "remains" on disk while also
saying nothing was created.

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
that named caller with zero user questions, deliver the concrete runnable probe script if not yet written, explicitly
report its **concrete file path** (never a placeholder like `<path-to-prototype-script>` or "its path isn't given") and
exact run command, and leave the script in place. Otherwise, once a verdict exists, record it and close as
[When done](../SKILL.md#when-done) says: remove the script only after the confirmation that section asks for (listing
newly created probe files to delete separately from any existing repo files to restore), and never ask the
removal/recording question while the verdict is still open. In an unattended run, leave the script and report its
concrete path. When the session cannot write files to disk, explicitly state the script is not yet on disk and instruct
the user to save it to that concrete target path before running the command—never say it "remains" on disk when nothing
was created.

## Anti-patterns

- **A benchmark suite.** One question, one script. A suite is code meant to survive, which is ordinary implementation.
- **A verdict from one noisy run.** Repeat timings, and state the spread.
- **A threshold you chose.** A pass or fail line that nobody asked for turns a measurement into a decision the user did
  not make.
- **Dismissing supplied probe measurements.** Benchmark or timing results supplied in context with their runtime version
  and scope constraints are observed evidence—never dismiss them as "context only" and return `Verdict: Open`.
- **Offering or omitting the script when timings are summarized or execution is unavailable.** In `probe` mode, even
  when measurements are already in context or commands cannot run directly, always deliver the complete, concrete,
  runnable plain-language probe script (fixed inputs, repetition loop, measurement and runtime-version printing) and its
  exact installed-runner command (no package install)—never merely restate figures or offer to write a script.
- **Placeholder or refused script paths.** Never output `<path-to-prototype-script>` or `<path>`, and never claim "its
  path isn't given, so I can't report it." Always choose and report a concrete `prototype-<name>.<ext>` path and use it
  consistently in the run command and throwaway line.
