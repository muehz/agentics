import assert from "node:assert/strict";
import { hash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { laneCard } from "../../compare/results-fixtures/cards.ts";
import type { Data } from "../../report/types.ts";
import {
  Criteria,
  marshalNormalizedScorecard,
} from "../../results/scorecard.ts";
import type { RunLoaderEnvironment } from "../../runs/configuration-reader.ts";
import {
  committedTree,
  served,
  type CommittedTree,
} from "../../runs/testing.ts";
import { memoryRoot, type Tree } from "../../storage/testing.ts";
import { retainedRunReader } from "../retained-reader.ts";
import { fakeIo } from "../testing/fake-io.ts";
import { runReport, type ReportDependencies } from "./report.ts";
import { workspaceHarness } from "./testing/workspace.ts";
import { runView } from "./view.ts";
import { run as runWorkspace } from "./workspace.ts";

const temporary: string[] = [];
after(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

/** A directory standing for an agentics checkout, with a nested working directory. */
function checkout(): { root: string; nested: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "evals-report-")));
  temporary.push(root);
  mkdirSync(join(root, ".claude-plugin"));
  writeFileSync(join(root, ".claude-plugin", "plugin.json"), "{}\n");
  const nested = join(root, "a", "b");
  mkdirSync(nested, { recursive: true });
  return { root, nested };
}

const RESULTS = join(tmpdir(), "evals-report-results");
const PREVIOUS = join(tmpdir(), "evals-report-previous");

const pinned = () => committedTree("pinned-manifest");

interface Probe {
  environment: RunLoaderEnvironment;
  opened: string[];
}

/** Serves one tree for every root and records the paths the verb opens. */
function serve(tree: CommittedTree): Probe {
  const base = served(tree);
  const opened: string[] = [];
  return {
    opened,
    environment: {
      ...base,
      openRoot: async (path: string) => {
        opened.push(path);
        return memoryRoot(tree);
      },
    },
  };
}

interface Outcome {
  code: number;
  out: string;
  outBytes: Buffer;
  err: string;
}

async function exec(
  argv: string[],
  deps: ReportDependencies,
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<Outcome> {
  const io = fakeIo({ cwd: options.cwd ?? RESULTS, env: options.env ?? {} });
  const code = await runReport(argv, io, {
    reader: async () => retainedRunReader,
    ...deps,
  });
  return {
    code,
    out: io.stdoutText,
    outBytes: io.stdoutBytes,
    err: io.stderrText,
  };
}

const withTree = (tree: CommittedTree): ReportDependencies => ({
  environment: serve(tree).environment,
});

const refusal =
  "evals report: --results is required and positional arguments are unsupported\n";

const usage =
  "Usage of evals report:\n" +
  "  -previous string\n    \tprevious captured run root\n" +
  "  -providers string\n    \tselected provider names\n" +
  "  -results string\n    \tcaptured run root\n" +
  "  -scenarios string\n    \tselected scenario names\n";

/** A reader that fails the test when an invocation that must be refused loads it. */
const forbiddenReader: ReportDependencies = {
  reader: async () => {
    throw new Error("the reader must not be loaded");
  },
};

/** Lowers every score of every card in the tree, so each lane needs revision. */
function lowScores(tree: CommittedTree): CommittedTree {
  return Object.fromEntries(
    Object.entries(tree).map(([name, bytes]): [string, Buffer] => {
      if (!name.endsWith(".scorecard.json")) return [name, bytes];
      const card = JSON.parse(bytes.toString("utf8")) as {
        scores: Record<string, number>;
      };
      const scores = Object.fromEntries(
        Object.keys(card.scores).map((key): [string, number] => [key, 2]),
      );
      return [name, Buffer.from(JSON.stringify({ ...card, scores }))];
    }),
  );
}

describe("the default reader", () => {
  test("negative: a run with no injected reader loads through the retained-run reader", async () => {
    const io = fakeIo({ cwd: RESULTS, env: {} });
    const code = await runReport(
      ["--results", RESULTS],
      io,
      withTree(pinned()),
    );
    assert.equal(io.stderrText, "");
    assert.equal(code, 0);
    assert.match(io.stdoutText, /Execution completeness: complete\n/);
  });
});

describe("exit codes and the rendered body", () => {
  test("a complete run exits 0 and writes the Markdown report to stdout alone", async () => {
    const result = await exec(["--results", RESULTS], withTree(pinned()));
    assert.equal(result.err, "");
    assert.equal(result.code, 0);
    assert.match(result.out, /^# Evaluation report\n\n/);
    assert.match(result.out, /Execution completeness: complete\n/);
  });

  // oracle: TestReportCompleteNeedsRevision
  test("negative: a complete run that needs revision still exits 0 because quality is not completeness", async () => {
    const result = await exec(
      ["--results", RESULTS],
      withTree(lowScores(pinned())),
    );
    assert.equal(result.code, 0);
    assert.equal(result.err, "");
    assert.match(result.out, /needs-revision/);
    assert.match(result.out, /Execution completeness: complete\n/);
  });

  // oracle: TestReportIncompleteEvidence (missing stdout)
  test("negative: incomplete evidence exits 1, writes the whole report and prints nothing on stderr", async () => {
    const tree = pinned();
    delete tree["happy/codex.stdout"];
    const result = await exec(["--results", RESULTS], withTree(tree));
    assert.equal(result.code, 1);
    assert.equal(result.err, "");
    assert.match(result.out, /Execution completeness: incomplete\n/);
    assert.match(result.out, /happy\/codex\.stdout/);
  });

  // oracle: TestReportIncompleteEvidence (invalid manifest)
  // oracle: TestReportPartialReadFailureAndUnknownSelection (an invalid manifest is not an argument error)
  test("negative: a manifest that does not decode leaves the page to render and exits 1, not 2", async () => {
    const tree = pinned();
    tree["configurations.json"] = Buffer.from("{");
    const result = await exec(["--results", RESULTS], withTree(tree));
    assert.equal(result.code, 1);
    assert.equal(result.err, "");
    assert.match(result.out, /Execution completeness: incomplete\n/);
  });

  // oracle: TestReportPartialReadFailureAndUnknownSelection (unknown selection)
  test("negative: a valid manifest with a refused selection prints each diagnostic and exits 2 with nothing on stdout", async () => {
    const result = await exec(
      ["--results", RESULTS, "--providers", "claude"],
      withTree(pinned()),
    );
    assert.equal(result.code, 2);
    assert.equal(result.out, "");
    assert.match(result.err, /^evals report: .*claude/);
    for (const line of result.err.trimEnd().split("\n"))
      assert.ok(line.startsWith("evals report: "), line);
  });

  test("evidence bytes that are not valid UTF-8 reach stdout unchanged", async () => {
    const tree = pinned();
    tree["happy/codex.stdout"] = Buffer.from([0x61, 0xff, 0xfe, 0x62]);
    const result = await exec(["--results", RESULTS], withTree(tree));
    assert.equal(result.code, 0);
    assert.ok(result.outBytes.includes(Buffer.from([0x61, 0xff, 0xfe, 0x62])));
  });
});

describe("--previous", () => {
  test("incompatible previous grading renders both scorecards without a criterion comparison and missing grading is rejected", async () => {
    const current = pinned();
    const previous = pinned();
    const manifest = JSON.parse(previous["configurations.json"]!.toString());
    manifest.providers[0].grader_model = "other-grader";
    previous["configurations.json"] = Buffer.from(JSON.stringify(manifest));
    for (const path of Object.keys(previous).filter((path) =>
      path.endsWith(".scorecard.json"),
    )) {
      const card = JSON.parse(previous[path]!.toString());
      card.grader_model = "other-grader";
      card.grading.grader.requested_model = "other-grader";
      previous[path] = Buffer.from(JSON.stringify(card));
    }
    const result = await exec(["--results", RESULTS, "--previous", PREVIOUS], {
      environment: {
        ...served(current),
        openRoot: async (path) =>
          memoryRoot(path === PREVIOUS ? previous : current),
      },
    });
    assert.equal(result.code, 1);
    assert.match(result.out, /Execution completeness: incomplete\n/);
    assert.match(result.out, /incompatible: grader model differs/);
    assert.match(
      result.out,
      /Previous validated scorecard\n\n```\n\{[\s\S]*"method": "separate-provider-v1"/,
    );
    assert.match(result.out, /\nValidated scorecard\n\n```\n\{/);
    assert.doesNotMatch(result.out, /Delta \(current-minus-previous\)/);

    const missing = pinned();
    for (const path of Object.keys(missing).filter((path) =>
      path.endsWith(".scorecard.json"),
    )) {
      const card = JSON.parse(missing[path]!.toString());
      delete card.grading;
      missing[path] = Buffer.from(JSON.stringify(card));
    }
    const missingResult = await exec(
      ["--results", RESULTS, "--previous", PREVIOUS],
      {
        environment: {
          ...served(current),
          openRoot: async (path) =>
            memoryRoot(path === PREVIOUS ? missing : current),
        },
      },
    );
    assert.equal(missingResult.code, 1);
    assert.match(missingResult.out, /Execution completeness: incomplete\n/);
    assert.match(
      missingResult.out,
      /unavailable: previous observation absent or invalid/,
    );
    assert.doesNotMatch(missingResult.out, /Delta \(current-minus-previous\)/);

    const missingCurrent = pinned();
    const currentCard = JSON.parse(
      missingCurrent["happy/codex.scorecard.json"]!.toString(),
    );
    delete currentCard.grading;
    missingCurrent["happy/codex.scorecard.json"] = Buffer.from(
      JSON.stringify(currentCard),
    );
    const currentResult = await exec(
      ["--results", RESULTS],
      withTree(missingCurrent),
    );
    assert.equal(currentResult.code, 1);
    assert.match(currentResult.out, /grading.*separate-provider-v1/);
  });

  test("negative: report --previous marks cross-effort runs incompatible, keeps both scorecards, omits deltas, and exits 1", async () => {
    const withEffortTree = (effort?: string, graderEffort?: string) => {
      const tree = pinned();
      const manifest = JSON.parse(
        Buffer.from(tree["configurations.json"] as Uint8Array).toString("utf8"),
      );
      for (const p of manifest.providers) {
        if (effort !== undefined) p.effort = effort;
        if (graderEffort !== undefined && graderEffort !== effort)
          p.grader_effort = graderEffort;
      }
      tree["configurations.json"] = Buffer.from(JSON.stringify(manifest));
      for (const key of Object.keys(tree)) {
        if (!key.endsWith(".scorecard.json")) continue;
        const card = JSON.parse(
          Buffer.from(tree[key] as Uint8Array).toString("utf8"),
        );
        card.grading = {
          method: "separate-provider-v1",
          subject: {
            provider: card.provider,
            requested_model: card.requested_model,
            ...(effort !== undefined && { effort }),
          },
          grader: {
            provider: card.provider,
            requested_model: card.requested_model,
            ...((graderEffort ?? effort) !== undefined && {
              effort: graderEffort ?? effort,
            }),
          },
        };
        tree[key] = Buffer.from(JSON.stringify(card));
      }
      return tree;
    };
    const previous = withEffortTree();
    const current = withEffortTree(undefined, "high");
    const result = await exec(["--results", RESULTS, "--previous", PREVIOUS], {
      environment: {
        ...served(current),
        openRoot: async (path: string) =>
          memoryRoot(path === PREVIOUS ? previous : current),
      },
    });
    assert.equal(result.code, 1);
    assert.match(result.out, /Execution completeness: incomplete\n/);
    assert.match(
      result.out,
      /incompatible: codex grader effort differs \(baseline unspecified\/default, candidate high\)/,
    );
    assert.match(result.out, /Previous validated scorecard/);
    assert.match(result.out, /\nValidated scorecard\n/);
    assert.doesNotMatch(result.out, /Delta \(current-minus-previous\)/);
  });

  // oracle: TestReportPreviousCommand
  test("negative: a previous run attaches the comparison section and the current root opens first", async () => {
    const probe = serve(pinned());
    const without = await exec(["--results", RESULTS], withTree(pinned()));
    assert.doesNotMatch(without.out, /Previous run comparison/);
    const result = await exec(["--results", RESULTS, "--previous", PREVIOUS], {
      environment: probe.environment,
    });
    assert.equal(result.code, 0);
    assert.equal(result.err, "");
    assert.match(result.out, /Previous run comparison/);
    assert.match(result.out, /Previous comparison status/);
    assert.equal(probe.opened[0], RESULTS);
    assert.ok(probe.opened.includes(PREVIOUS));
  });

  test("negative: an incomplete previous run makes the current report incomplete and exits 1", async () => {
    const complete = pinned();
    const broken = pinned();
    delete broken["happy/codex.stdout"];
    const environment: RunLoaderEnvironment = {
      ...served(complete),
      openRoot: async (path: string) =>
        memoryRoot(path === PREVIOUS ? broken : complete),
    };
    const result = await exec(["--results", RESULTS, "--previous", PREVIOUS], {
      environment,
    });
    assert.equal(result.code, 1);
    assert.match(result.out, /Execution completeness: incomplete\n/);
  });

  test("negative: the previous run is prepared without the selections of the current one", async () => {
    const calls: unknown[][] = [];
    const { prepare } = await import("../../report/prepare.ts");
    const spy: ReportDependencies["prepare"] = (...args) => {
      calls.push(args.slice(1, 6));
      return prepare(...args);
    };
    const result = await exec(
      [
        "--results",
        RESULTS,
        "--previous",
        PREVIOUS,
        "--scenarios",
        "happy,edge",
        "--providers",
        "codex",
      ],
      { environment: serve(pinned()).environment, prepare: spy },
    );
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(calls, [
      [RESULTS, ["happy", "edge"], ["codex"], true, true],
      [PREVIOUS, null, null, false, false],
    ]);
  });

  test("negative: a refused run still prepares the previous run before its diagnostics", async () => {
    const argv = [
      "--results",
      RESULTS,
      "--scenarios",
      "happy,edge",
      "--providers",
      "claude",
    ];
    const alone = await exec(argv, withTree(pinned()));
    const calls: unknown[][] = [];
    const { prepare } = await import("../../report/prepare.ts");
    const spy: ReportDependencies["prepare"] = (...args) => {
      calls.push(args.slice(1, 6));
      return prepare(...args);
    };
    const probe = serve(pinned());
    const result = await exec(["--previous", PREVIOUS, ...argv], {
      environment: probe.environment,
      prepare: spy,
    });
    assert.equal(result.code, 2);
    assert.equal(result.out, "");
    assert.ok(probe.opened.includes(PREVIOUS));
    assert.deepEqual(calls, [
      [RESULTS, ["happy", "edge"], ["claude"], true, true],
      [PREVIOUS, null, null, false, false],
    ]);
    assert.equal(result.err, alone.err);
    for (const line of result.err.trimEnd().split("\n"))
      assert.ok(line.startsWith("evals report: "), line);
  });
});

describe("selections", () => {
  // oracle: TestReportArgumentErrors (unsafe scenario)
  test("negative: an explicit unsafe scenario is refused with exit 2 before any run is read", async () => {
    const result = await exec(["--results", RESULTS, "--scenarios", "../x"], {
      ...forbiddenReader,
    });
    assert.equal(result.code, 2);
    assert.equal(result.out, "");
    assert.equal(
      result.err,
      'evals report: unsafe or duplicate aggregate selection "../x"\n',
    );
  });

  // oracle: TestReportArgumentErrors (duplicate provider)
  test("negative: an explicit duplicate provider is refused with exit 2", async () => {
    const result = await exec(["--results", RESULTS, "--providers", "a,a"], {
      ...forbiddenReader,
    });
    assert.equal(result.code, 2);
    assert.equal(
      result.err,
      'evals report: unsafe or duplicate aggregate selection "a"\n',
    );
  });

  test("negative: selections that were not given are not validated", async () => {
    const result = await exec(["--results", RESULTS], withTree(pinned()));
    assert.equal(result.code, 0);
    assert.equal(result.err, "");
  });

  // oracle: TestReportArgumentErrors (empty selection)
  test("an explicit empty selection is validated and refused", async () => {
    const result = await exec(["--results", RESULTS, "--scenarios="], {
      ...forbiddenReader,
    });
    assert.equal(result.code, 2);
    assert.match(result.err, /^evals report: .+\n$/);
    assert.equal(result.out, "");
  });
});

describe("argument refusals", () => {
  // oracle: TestReportArgumentErrors (no arguments)
  // oracle: TestReportAdapterFlagsSelectorsAndExits (missing results)
  test("negative: a missing --results is refused with the Go text and exit 2", async () => {
    const result = await exec([], forbiddenReader);
    assert.equal(result.code, 2);
    assert.equal(result.err, refusal);
    assert.equal(result.out, "");
  });

  // oracle: TestReportArgumentErrors (positional argument)
  test("negative: a positional argument is refused with the Go text and exit 2", async () => {
    const result = await exec(["--results", RESULTS, "extra"], forbiddenReader);
    assert.equal(result.code, 2);
    assert.equal(result.err, refusal);
  });

  // oracle: TestReportArgumentErrors (empty previous)
  test("negative: an explicit empty --previous is refused with the Go text and exit 2", async () => {
    const result = await exec(
      ["--results", RESULTS, "--previous="],
      forbiddenReader,
    );
    assert.equal(result.code, 2);
    assert.equal(result.err, refusal);
  });

  test("an empty --results is refused like a missing one", async () => {
    const result = await exec(["--results="], forbiddenReader);
    assert.equal(result.code, 2);
    assert.equal(result.err, refusal);
  });

  // oracle: TestReportAdapterFlagsSelectorsAndExits (unknown flag)
  test("a flag parse error prints only the flag diagnostics and exits 2", async () => {
    const result = await exec(["--bogus"], forbiddenReader);
    assert.equal(result.code, 2);
    assert.equal(result.err, `flag provided but not defined: -bogus\n${usage}`);
    assert.equal(result.out, "");
  });

  // oracle: TestReportAdapterFlagsSelectorsAndExits (help)
  test("-h prints the usage on stdout and exits 0", async () => {
    const result = await exec(["-h"], forbiddenReader);
    assert.equal(result.code, 0);
    assert.equal(result.out, usage);
    assert.equal(result.err, "");
  });
});

describe("path resolution", () => {
  test("negative: relative --results and --previous resolve against the repository root", async () => {
    const { root, nested } = checkout();
    const probe = serve(pinned());
    const result = await exec(
      ["--results", join("out", "run"), "--previous", join("out", "old")],
      { environment: probe.environment },
      { cwd: nested },
    );
    assert.equal(result.err, "");
    assert.equal(result.code, 0);
    assert.equal(probe.opened[0], join(root, "out", "run"));
    assert.ok(probe.opened.includes(join(root, "out", "old")));
  });

  test("an absolute path is used as given", async () => {
    const { nested } = checkout();
    const probe = serve(pinned());
    const result = await exec(
      ["--results", RESULTS],
      { environment: probe.environment },
      { cwd: nested },
    );
    assert.equal(result.code, 0);
    assert.equal(probe.opened[0], RESULTS);
  });

  // oracle: TestViewReportAggregateResolveRelativePathsAgainstRepoRoot (report results)
  test("negative: a --results that escapes the repository root exits 2 with the escape text", async () => {
    const { root, nested } = checkout();
    const result = await exec(["--results", "../x"], forbiddenReader, {
      cwd: nested,
    });
    assert.equal(result.code, 2);
    assert.equal(
      result.err,
      `evals report: --results "../x" resolves outside the repository root ${root}: ${join(root, "..", "x")}\n`,
    );
    assert.equal(result.out, "");
  });

  // oracle: TestViewReportAggregateResolveRelativePathsAgainstRepoRoot (report previous)
  test("negative: a --previous that escapes the repository root exits 2 with the escape text", async () => {
    const { root, nested } = checkout();
    const result = await exec(
      ["--results", RESULTS, "--previous", "../x"],
      forbiddenReader,
      { cwd: nested },
    );
    assert.equal(result.code, 2);
    assert.equal(
      result.err,
      `evals report: --previous "../x" resolves outside the repository root ${root}: ${join(root, "..", "x")}\n`,
    );
  });
});

describe("redaction", () => {
  const withValue = (value: string) => {
    const tree = pinned();
    tree["happy/codex.stdout"] = Buffer.from(`token ${value} end`);
    return tree;
  };

  // oracle: TestViewAndReportRedactCurrentEnvironmentSecrets (report)
  // oracle: TestReportAdapterShortWriteAndEnvironmentRedaction (redaction)
  test("negative: a credential of at least 8 bytes in the environment is replaced by its marker", async () => {
    const fake = "fakevalue0123";
    const result = await exec(
      ["--results", RESULTS],
      withTree(withValue(fake)),
      {
        env: { OPENAI_API_KEY: fake },
      },
    );
    assert.equal(result.code, 0);
    assert.ok(result.out.includes("token [REDACTED:OPENAI_API_KEY] end"));
    assert.ok(!result.out.includes(fake));
  });

  test("negative: the credential is read from the invocation environment, not the process", async () => {
    const fake = "iovalue45678";
    assert.notEqual(process.env.OPENAI_API_KEY, fake);
    const result = await exec(
      ["--results", RESULTS],
      withTree(withValue(fake)),
      {
        env: { OPENAI_API_KEY: fake },
      },
    );
    assert.ok(!result.out.includes(fake));
  });

  test("negative: a credential of 7 bytes is left alone and one of 8 is replaced", async () => {
    const seven = "abcdefg";
    const eight = "abcdefgh";
    const short = await exec(
      ["--results", RESULTS],
      withTree(withValue(seven)),
      { env: { OPENAI_API_KEY: seven } },
    );
    assert.ok(short.out.includes(`token ${seven} end`));
    assert.ok(!short.out.includes("[REDACTED:"));
    const long = await exec(
      ["--results", RESULTS],
      withTree(withValue(eight)),
      {
        env: { OPENAI_API_KEY: eight },
      },
    );
    assert.ok(long.out.includes("[REDACTED:OPENAI_API_KEY]"));
  });

  test("negative: the redactor runs over the rendered bytes before they are written", async () => {
    const seen: string[] = [];
    const result = await exec(["--results", RESULTS], {
      ...withTree(pinned()),
      redact: (rendered) => {
        seen.push("redact");
        return Buffer.from(
          Buffer.from(rendered)
            .toString("utf8")
            .replace("# Evaluation", "# Redacted"),
        );
      },
    });
    assert.deepEqual(seen, ["redact"]);
    assert.match(result.out, /^# Redacted report/);
  });
});

describe("writing and rendering", () => {
  // oracle: TestReportWriterFailure (short writer)
  // oracle: TestReportAdapterShortWriteAndEnvironmentRedaction (short write)
  test("negative: a sink that accepts half the bytes exits 1 with the short write diagnostic", async () => {
    const io = fakeIo({ cwd: RESULTS, env: {} });
    io.stdout = { write: (chunk) => Math.floor(Buffer.from(chunk).length / 2) };
    const code = await runReport(["--results", RESULTS], io, {
      reader: async () => retainedRunReader,
      ...withTree(pinned()),
    });
    assert.equal(code, 1);
    assert.equal(io.stderrText, "evals report: render: short write\n");
  });

  // oracle: TestReportWriterFailure (failing writer)
  // oracle: TestReportAdapterShortWriteAndEnvironmentRedaction (writer error)
  test("negative: a sink that throws exits 1 with the render prefix and the cause", async () => {
    const io = fakeIo({ cwd: RESULTS, env: {} });
    io.stdout = {
      write: () => {
        throw new Error("disk full");
      },
    };
    const code = await runReport(["--results", RESULTS], io, {
      reader: async () => retainedRunReader,
      ...withTree(pinned()),
    });
    assert.equal(code, 1);
    assert.equal(io.stderrText, "evals report: render: disk full\n");
  });

  test("negative: a render failure exits 1 with the render prefix and writes no partial body", async () => {
    const result = await exec(["--results", RESULTS], {
      ...withTree(pinned()),
      render: (_data: Data) => {
        throw new Error("cannot marshal");
      },
    });
    assert.equal(result.code, 1);
    assert.equal(result.err, "evals report: render: cannot marshal\n");
    assert.equal(result.out, "");
  });

  test("the body is written to stdout in one write", async () => {
    const writes: number[] = [];
    const io = fakeIo({ cwd: RESULTS, env: {} });
    io.stdout = {
      write: (chunk) => {
        writes.push(Buffer.from(chunk).length);
      },
    };
    const code = await runReport(["--results", RESULTS], io, {
      reader: async () => retainedRunReader,
      ...withTree(pinned()),
    });
    assert.equal(code, 0);
    assert.equal(writes.length, 1);
  });
});

test("workspace smoke evidence in Markdown and HTML", async (t) => {
  const record = "workspace-smoke.json";
  const prompt = "packets/smoke/prompt.md";
  const bank = "packets/smoke/_eval/bank.md";
  const score = "smoke/codex.scorecard.json";
  const stdout = "smoke/codex.stdout";
  const prefix = "smoke/codex.workspace";
  const secret = "synthetic-workspace-credential";
  const files = [
    ".json",
    ".checks.json",
    ".diff",
    ".working-tree.diff",
    ".staged.diff",
  ].map((ext) => prefix + ext);
  const tree: CommittedTree = {};
  const h = workspaceHarness(t);
  assert.equal(
    await runWorkspace([...h.argv, "--claude", "claude-test"], h.io, h.deps),
    0,
    h.io.stderrText + h.io.stdoutText,
  );
  for (const file of [record, prompt, bank, score, stdout, ...files])
    tree[file] = readFileSync(join(h.out, file));
  const json = (value: unknown) => Buffer.from(JSON.stringify(value));
  const parsed = (path: string) => JSON.parse(tree[path]!.toString());
  const both = { ...tree };
  for (const file of [score, stdout, ...files]) {
    const sibling = file.replace("codex", "claude");
    both[sibling] = readFileSync(join(h.out, sibling));
  }
  tree[record] = json({ ...parsed(record), providers: ["codex"] });
  const replacePrompt = (text: string) => ({
    ...tree,
    [prompt]: Buffer.from(text),
    [record]: json({ ...parsed(record), prompt_sha256: hash("sha256", text) }),
  });

  for (const read of [runReport, runView]) {
    async function inspect(
      input: CommittedTree,
      exit: number,
      args: string[] = [],
      linked = "",
    ) {
      const opened: string[] = [];
      const lookups: string[] = [];
      const environment: RunLoaderEnvironment = {
        ...served(input),
        openRoot: async () => {
          const root = memoryRoot(input);
          return {
            ...root,
            readDir: async (path, options) => {
              lookups.push(path);
              return root.readDir(path, options);
            },
            lstat: async (path) => {
              lookups.push(path.replaceAll("\\", "/"));
              const info = await root.lstat(path);
              return path.replaceAll("\\", "/") === linked
                ? { ...info, isSymbolicLink: () => true }
                : info;
            },
            open: async (path, ...options) => {
              opened.push(path.replaceAll("\\", "/"));
              return root.open(path, ...options);
            },
          };
        },
      };
      const io = fakeIo({ cwd: RESULTS, env: { OPENAI_API_KEY: secret } });
      const code = await read(["--results", RESULTS, ...args], io, {
        environment,
      });
      assert.equal(code, exit, io.stderrText || io.stdoutText.slice(0, 500));
      return { out: io.stdoutText, err: io.stderrText, opened, lookups };
    }

    for (const mismatch of ["asset", "configuration"]) {
      await t.test(
        read.name + " preserves Codex after a Claude " + mismatch + " mismatch",
        async () => {
          const sibling = "smoke/claude.scorecard.json";
          const wrong = JSON.parse(both[sibling]!.toString());
          wrong.evidence = "invalid-claude-evidence";
          if (mismatch === "asset") wrong.asset = "skills/other/SKILL.md";
          else wrong.configuration = "old_skill";
          const { out } = await inspect(
            {
              ...both,
              [sibling]: json(wrong),
              [score]: json({
                ...parsed(score),
                evidence: "valid-codex-evidence",
              }),
            },
            1,
          );
          assert.ok(
            out.includes("valid-codex-evidence"),
            "valid sibling discarded",
          );
          assert.ok(
            !out.includes("invalid-claude-evidence"),
            "wrong card displayed",
          );
          assert.equal(out.match(/smoke 2\/2/g)?.length, 1);
          assert.ok(out.includes("claude.scorecard.json"));
          assert.match(out, /workspace (?:identity|asset) mismatch/);
        },
      );
    }

    await t.test(
      read.name +
        " reads one packet for intended lanes and supports narrower inspection only",
      async () => {
        const partial = {
          ...tree,
          [record]: json({ ...parsed(record), providers: ["claude", "codex"] }),
          "smoke/claude.failure.json": json({ reason: "failed-sibling" }),
        };
        const all = await inspect(partial, 1);
        assert.ok(all.out.includes("failed-sibling"));
        assert.ok(all.out.includes("smoke 2/2"));
        for (const file of [prompt, bank])
          assert.equal(
            all.opened.filter((path) => path === file).length,
            1,
            file,
          );
        const narrowed = await inspect(partial, 0, [
          "--providers",
          "codex",
          "--scenarios",
          "smoke",
        ]);
        assert.ok(narrowed.out.includes("smoke 2/2"));
        assert.ok(!narrowed.out.includes("failed-sibling"));
        for (const args of [
          ["--providers", "copilot"],
          ["--scenarios", "other"],
        ]) {
          const { out, err } = await inspect(partial, 2, args);
          assert.equal(out, "");
          assert.match(err, /unknown aggregate selection/);
        }
        const previous = await inspect(tree, 1, ["--previous", PREVIOUS]);
        assert.ok(
          previous.out.includes(
            "incompatible: validated manifest identity unavailable",
          ),
        );
        assert.ok(previous.out.includes("smoke 2/2"));
      },
    );

    await t.test(
      read.name + " requires each workspace file and bounded regular inputs",
      async () => {
        for (const file of [...files, prompt, bank, stdout, score]) {
          const input = { ...tree };
          delete input[file];
          const { out } = await inspect(input, 1);
          if (file === score) assert.match(out, /missing/i);
          else assert.ok(out.includes(file), file);
        }
        const large = Buffer.alloc((16 << 20) + 1);
        for (const file of [prefix + ".diff", bank]) {
          const { out } = await inspect({ ...tree, [file]: large }, 1);
          assert.ok(out.includes(file), file);
          const { opened } = await inspect(tree, 1, [], file);
          assert.ok(!opened.includes(file));
        }
      },
    );

    await t.test(
      read.name + " requires a JSON object summary and array of checks",
      async () => {
        for (const [suffix, wrong] of [
          [".json", []],
          [".checks.json", {}],
        ] as const) {
          const file = prefix + suffix;
          for (const invalid of [
            json(wrong),
            json(null),
            Buffer.from("{"),
            Buffer.from([91, 34, 255, 34, 93]),
          ]) {
            const { out } = await inspect({ ...tree, [file]: invalid }, 1);
            assert.ok(out.includes(file));
            assert.match(out, /expected JSON (object|array)/);
          }
        }
      },
    );

    await t.test(
      read.name +
        " displays empty and failed checks and empty diffs without regrading",
      async () => {
        const input = {
          ...tree,
          [prefix + ".json"]: json({}),
          [prefix + ".checks.json"]: json([]),
          [prefix + ".diff"]: Buffer.alloc(0),
          [prefix + ".working-tree.diff"]: Buffer.alloc(0),
          [prefix + ".staged.diff"]: Buffer.alloc(0),
        };
        const { out } = await inspect(input, 0);
        for (const file of files) assert.ok(out.includes(file), file);
        const changed = await inspect(
          {
            ...input,
            [prefix + ".checks.json"]: json([
              { id: "failed-check", passed: false },
            ]),
            [prefix + ".diff"]: Buffer.from(
              "```\n<script>hostile</script>\n" + secret,
            ),
          },
          0,
        );
        assert.ok(changed.out.includes("failed-check"));
        assert.ok(!changed.out.includes(secret));
        assert.ok(changed.out.includes("[REDACTED:OPENAI_API_KEY]"));
        if (read === runView) {
          assert.ok(!changed.out.includes("<script>hostile"));
          assert.ok(changed.out.includes("&lt;script&gt;hostile"));
        } else assert.match(changed.out, /````[^\n]*\n```\n<script>hostile/);
      },
    );

    await t.test(
      read.name +
        " omits coverage for cards outside the selected workspace identity",
      async () => {
        for (const change of [
          { asset: "skills/other/SKILL.md" },
          { configuration: "old_skill" },
          { scenario: "other" },
          { provider: "claude" },
        ]) {
          const { out } = await inspect(
            {
              ...tree,
              [score]: json({
                ...parsed(score),
                evidence: "invalid-card-evidence",
                ...change,
              }),
            },
            1,
          );
          assert.doesNotMatch(out, /smoke \d\/2/);
          assert.doesNotMatch(out, /invalid-card-evidence/);
          assert.match(out, /mismatch|missing/i);
        }
      },
    );

    const line = "Configuration: with_skill. Report this exact configuration.";
    for (const [change, replacement] of Object.entries({
      missing: "",
      unknown: line.replace("with_skill", "unknown"),
      duplicate: line + "\n" + line,
    })) {
      await t.test(
        read.name +
          " rejects " +
          change +
          " configuration in the controlled prompt",
        async () => {
          const original = tree[prompt]!.toString();
          const { out } = await inspect(
            replacePrompt(original.replace(line, replacement)),
            1,
          );
          assert.ok(out.includes("prompt.md: identity mismatch"));
          assert.doesNotMatch(out, /smoke \d\/2/);
        },
      );
    }

    await t.test(
      read.name +
        " rejects changed bytes, wrong prompt identities and ambiguous pins before coverage",
      async () => {
        const original = tree[prompt]!.toString();
        const pin = "Pinned scenario bank: _eval/bank.md";
        const decoy = "packets/smoke/.github/evals/skills/git.md";
        const cases = [
          { ...tree, [bank]: Buffer.concat([tree[bank]!, Buffer.from("\r")]) },
          { ...tree, [prompt]: Buffer.from(original + "\n") },
          replacePrompt(
            original.replace(
              "Scenario heading: smoke",
              "Scenario heading: other",
            ),
          ),
          replacePrompt(
            original.replaceAll("skills/git/SKILL.md", "skills/other/SKILL.md"),
          ),
          replacePrompt(
            original.replace(
              "Configuration: with_skill.",
              "Configuration: old_skill.",
            ),
          ),
          replacePrompt(original.replace(pin, "")),
          replacePrompt(original + "\n" + pin),
          replacePrompt(
            original.replace(
              pin,
              "Pinned scenario bank: .github/evals/skills/git.md",
            ),
          ),
        ];
        for (const input of cases) {
          const { out, opened, lookups } = await inspect(
            { ...input, [decoy]: Buffer.from("DECOY") },
            1,
          );
          assert.ok(!opened.includes(decoy));
          assert.ok(!lookups.includes("packets/smoke/evals"));
          assert.doesNotMatch(out, /smoke \d\/2|DECOY/);
          assert.match(out, /hash mismatch|identity mismatch|bank pin/);
        }
      },
    );
  }
});

describe("the historical bank of a legacy run", () => {
  const canonical = "packets/happy/.github/evals/skills/gate.md";
  const legacyCopy = "packets/happy/.claude/evals/skills/gate.md";

  /** A run with no manifest whose only card names the gate skill. */
  function legacyRun(extra: Tree): Tree {
    const lane = {
      provider: "codex",
      vectors: Object.fromEntries(Criteria.map((c) => [c, [5]])),
      recommendations: ["stop"],
    };
    return {
      "happy/codex.scorecard.json": marshalNormalizedScorecard(
        laneCard(lane, ["happy"], 0),
      ),
      "happy/codex.stdout": Buffer.from("raw"),
      "packets/happy/prompt.md": Buffer.from("historical prompt"),
      [legacyCopy]: Buffer.from("LEGACY_BANK_CONTENT"),
      ...extra,
    };
  }

  const cases: [string, Tree, number, string][] = [
    [
      "a missing canonical bank falls back to the dot-claude copy",
      {},
      0,
      "LEGACY_BANK_CONTENT",
    ],
    [
      "a canonical bank is read instead of the dot-claude copy",
      { [canonical]: Buffer.from("CANONICAL_BANK_CONTENT") },
      0,
      "CANONICAL_BANK_CONTENT",
    ],
    [
      "a canonical bank that is a directory exits 1 without the fallback",
      { [canonical]: "dir" },
      1,
      "not a regular file",
    ],
    [
      "a case alias of the canonical bank exits 1 without the fallback",
      { "packets/happy/.github/evals/skills/Gate.md": Buffer.from("alias") },
      1,
      "ambiguous case alias",
    ],
  ];
  for (const [name, extra, code, want] of cases) {
    // oracle: TestReportHistoricalBankFallback (missing, canonical, directory and case alias)
    test(`negative: ${name}`, async () => {
      const tree = legacyRun(extra);
      const result = await exec(
        ["--results", RESULTS, "--providers", "codex", "--scenarios", "happy"],
        {
          environment: {
            ...served({}),
            openRoot: async () => memoryRoot(tree),
          },
        },
      );
      assert.equal(result.code, code, result.err);
      assert.ok(result.out.includes(want), want);
      if (want === "LEGACY_BANK_CONTENT")
        assert.ok(result.out.includes(legacyCopy));
      else assert.ok(!result.out.includes("LEGACY_BANK_CONTENT"));
    });
  }
});
