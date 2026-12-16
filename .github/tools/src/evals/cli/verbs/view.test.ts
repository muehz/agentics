import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { Data } from "../../report/types.ts";
import type { RunLoaderEnvironment } from "../../runs/configuration-reader.ts";
import {
  committedTree,
  served,
  type CommittedTree,
} from "../../runs/testing.ts";
import { memoryRoot } from "../../storage/testing.ts";
import {
  defaultViewPublicationDeps,
  publishViewFile,
} from "../../storage/view-publication.ts";
import type { Io } from "../io.ts";
import { retainedRunReader } from "../retained-reader.ts";
import { fakeIo } from "../testing/fake-io.ts";
import { runView, type ViewDependencies } from "./view.ts";
import { runReport } from "./report.ts";
import { workspaceBank, workspaceHarness } from "./testing/workspace.ts";
import { run as runWorkspace } from "./workspace.ts";

test("workspace smoke coverage uses declared IDs from a bank larger than 1 MiB in Markdown and HTML", async (t) => {
  const h = workspaceHarness(t);
  const bank = workspaceBank + "padding\n".repeat(1 << 17);
  writeFileSync(join(h.repo, ".github/evals/workspace/git.md"), bank);
  assert.equal(
    await runWorkspace(h.argv, h.io, h.deps),
    0,
    h.io.stderrText + h.io.stdoutText,
  );
  const record = JSON.parse(
    readFileSync(join(h.out, "workspace-smoke.json"), "utf8"),
  );
  for (const read of [runReport, runView]) {
    const io = fakeIo({ cwd: h.repo, env: {} });
    assert.equal(await read(["--results", h.out], io), 0, io.stderrText);
    for (const expected of [
      "Workspace smoke",
      ".github/evals/workspace/git.md",
      record.bank_sha256,
      "smoke 2/2",
      "packets/smoke/prompt.md",
      "packets/smoke/_eval/bank.md",
      "Draft exists on disk.",
      "Review exists on disk.",
    ])
      assert.ok(
        io.stdoutText.includes(expected),
        read.name + " missing " + expected,
      );
    assert.ok(!io.stdoutText.includes("Canonical decoy"));
  }
});

const temporary: string[] = [];
after(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "evals-view-")));
  temporary.push(dir);
  return dir;
}

/** A directory standing for an agentics checkout, with a nested working directory. */
function checkout(): { root: string; nested: string } {
  const root = scratch();
  mkdirSync(join(root, ".claude-plugin"));
  writeFileSync(join(root, ".claude-plugin", "plugin.json"), "{}\n");
  const nested = join(root, "a", "b");
  mkdirSync(nested, { recursive: true });
  return { root, nested };
}

const RESULTS = join(tmpdir(), "evals-view-results");
const PREVIOUS = join(tmpdir(), "evals-view-previous");

const pinned = () => committedTree("pinned-manifest");

/** Serves one tree for every root and records the paths the verb opens. */
function serve(tree: CommittedTree): {
  environment: RunLoaderEnvironment;
  opened: string[];
} {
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

const withTree = (tree: CommittedTree): ViewDependencies => ({
  environment: serve(tree).environment,
});

/** Serves `previous` for the previous root and `current` for every other root. */
function twoRuns(
  current: CommittedTree,
  previous: CommittedTree,
): ViewDependencies {
  return {
    environment: {
      ...served(current),
      openRoot: async (path: string) =>
        memoryRoot(path === PREVIOUS ? previous : current),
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
  deps: ViewDependencies,
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<Outcome> {
  const io = fakeIo({ cwd: options.cwd ?? RESULTS, env: options.env ?? {} });
  const code = await runView(argv, io, {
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

const refusal =
  "evals view: --results is required; --out must name a new file; positional arguments are unsupported\n";

const usage =
  "Usage of evals view:\n" +
  "  -out string\n    \tnew offline HTML file (default: stdout)\n" +
  "  -previous string\n    \tprevious captured run root\n" +
  "  -providers string\n    \tselected provider names\n" +
  "  -results string\n    \tcaptured run root\n" +
  "  -scenarios string\n    \tselected scenario names\n";

/** A reader that fails the test when an invocation that must be refused loads it. */
const forbiddenReader: ViewDependencies = {
  reader: async () => {
    throw new Error("the reader must not be loaded");
  },
};

const without = (name: string): CommittedTree => {
  const tree = pinned();
  delete tree[name];
  return tree;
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
    const code = await runView(["--results", RESULTS], io, withTree(pinned()));
    assert.equal(io.stderrText, "");
    assert.equal(code, 0);
    assert.match(io.stdoutText, /Execution completeness: complete/);
  });
});

describe("the page and the exit code", () => {
  // oracle: TestViewDispatchOfflineEvidence
  test("a complete run exits 0 and writes the page to stdout alone", async () => {
    const result = await exec(["--results", RESULTS], withTree(pinned()));
    assert.equal(result.err, "");
    assert.equal(result.code, 0);
    assert.match(result.out, /^<!doctype html>/i);
    assert.match(result.out, /manifest-selected matrix/);
    assert.match(result.out, /Execution completeness: complete/);
  });

  // oracle: TestViewIncompleteAndRevision (revision)
  test("a complete run that needs revision still exits 0 with nothing on stderr", async () => {
    const result = await exec(
      ["--results", RESULTS],
      withTree(lowScores(pinned())),
    );
    assert.equal(result.code, 0);
    assert.equal(result.err, "");
    assert.match(result.out, /needs-revision/);
  });

  // oracle: TestViewIncompleteAndRevision (incomplete)
  test("negative: incomplete evidence writes the page, exits 1 and names the cause on stderr", async () => {
    const result = await exec(
      ["--results", RESULTS],
      withTree(without("happy/codex.stdout")),
    );
    assert.equal(result.code, 1);
    assert.match(result.out, /Execution completeness: incomplete/);
    const lines = result.err.split("\n");
    assert.equal(
      lines[0],
      "evals view: incomplete evidence (manifest-selected matrix)",
    );
    assert.match(lines[1]!, /^evals view: .*happy\/codex\.stdout/);
  });

  test("negative: the page is written before the incompleteness diagnostics", async () => {
    const events: string[] = [];
    const base = fakeIo({ cwd: RESULTS, env: {} });
    const io: Io = {
      ...base,
      stdout: { write: () => void events.push("stdout") },
      stderr: { write: () => void events.push("stderr") },
    };
    const code = await runView(["--results", RESULTS], io, {
      reader: async () => retainedRunReader,
      ...withTree(without("happy/codex.stdout")),
    });
    assert.equal(code, 1);
    assert.equal(events[0], "stdout");
    assert.ok(events.slice(1).every((event) => event === "stderr"));
    assert.ok(events.length > 2);
  });

  // oracle: TestViewUnknownManifestSelection (invalid manifest)
  test("negative: a manifest that does not decode renders the page and exits 1, not 2", async () => {
    const tree = pinned();
    tree["configurations.json"] = Buffer.from("{");
    const result = await exec(
      ["--results", RESULTS, "--providers", "claude"],
      withTree(tree),
    );
    assert.equal(result.code, 1);
    assert.match(result.out, /Execution completeness: incomplete/);
    assert.match(result.err, /^evals view: incomplete evidence \(/);
  });

  // oracle: TestViewUnknownManifestSelection (unknown selection)
  test("negative: a valid manifest with a refused selection exits 2 with each diagnostic and no page", async () => {
    for (const args of [
      ["--providers", "claude"],
      ["--scenarios", "missing"],
    ]) {
      const result = await exec(
        ["--results", RESULTS, ...args],
        withTree(pinned()),
      );
      assert.equal(result.code, 2, args.join(" "));
      assert.equal(result.out, "");
      assert.match(result.err, /^evals view: unknown aggregate selection/);
      for (const line of result.err.trimEnd().split("\n"))
        assert.ok(line.startsWith("evals view: "), line);
    }
  });

  // oracle: TestViewUnknownManifestSelection (no page published)
  test("negative: a refused selection publishes no file", async () => {
    const { root } = checkout();
    const result = await exec(
      [
        "--results",
        RESULTS,
        "--out",
        join(root, "page.html"),
        "--providers",
        "claude",
      ],
      withTree(pinned()),
      { cwd: root },
    );
    assert.equal(result.code, 2);
    assert.equal(existsSync(join(root, "page.html")), false);
  });

  // oracle: TestViewLegacyCoverage
  // oracle: TestViewLegacySelectors (scenario only)
  test("negative: a legacy-style incomplete run is explained on stderr", async () => {
    const tree = pinned();
    delete tree["configurations.json"];
    const result = await exec(
      ["--results", RESULTS, "--scenarios", "happy"],
      withTree(tree),
    );
    assert.equal(result.code, 1);
    assert.match(
      result.err,
      /^evals view: incomplete evidence \(inferred observed coverage; intended matrix unavailable\)\n/,
    );
  });
});

describe("--out", () => {
  test("rooted viewer publication: CLI parent swap", async (t) => {
    const { root } = checkout();
    const destination = join(root, "destination");
    const original = join(root, "original");
    const replacement = join(root, "replacement");
    mkdirSync(destination);
    mkdirSync(replacement);
    writeFileSync(join(replacement, "sentinel"), "untouched");
    let refusalCode: string | undefined;
    let bytes: Buffer | undefined;
    const result = await exec(
      ["--results", RESULTS, "--out", join(destination, "page.html")],
      {
        ...withTree(pinned()),
        publish: (output, body) => {
          bytes = Buffer.from(body);
          return publishViewFile(output, body, {
            openRoot: async (dir) => {
              const opened = await defaultViewPublicationDeps.openRoot(dir);
              try {
                renameSync(destination, original);
              } catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                if (
                  process.platform !== "win32" ||
                  !code ||
                  !["EBUSY", "EACCES", "EPERM"].includes(code)
                ) {
                  await defaultViewPublicationDeps.closeRoot(opened);
                  throw error;
                }
                t.diagnostic(
                  `native rename refused while root was held (${code})`,
                );
                refusalCode = code;
                return opened;
              }
              try {
                renameSync(replacement, destination);
              } catch (error) {
                await defaultViewPublicationDeps.closeRoot(opened);
                throw error;
              }
              return opened;
            },
          });
        },
      },
      { cwd: root },
    );
    assert.equal(result.code, 0, result.err);
    assert.equal(result.out, "");
    assert.equal(result.err, "");
    assert.ok(bytes);
    const publishedDir = refusalCode ? destination : original;
    const replacementDir = refusalCode ? replacement : destination;
    assert.deepEqual(readdirSync(publishedDir), ["page.html"]);
    assert.deepEqual(readFileSync(join(publishedDir, "page.html")), bytes);
    assert.deepEqual(readdirSync(replacementDir), ["sentinel"]);
    assert.equal(
      readFileSync(join(replacementDir, "sentinel"), "utf8"),
      "untouched",
    );
  });

  // oracle: TestViewOutputAndErrors (new file)
  test("negative: a new file receives the page, and stdout and stderr stay empty", async () => {
    const { root } = checkout();
    const output = join(root, "page.html");
    const result = await exec(
      ["--results", RESULTS, "--out", output],
      withTree(pinned()),
      { cwd: root },
    );
    assert.equal(result.code, 0);
    assert.equal(result.out, "");
    assert.equal(result.err, "");
    const page = readFileSync(output, "utf8");
    assert.match(page, /^<!doctype html>/i);
    assert.match(page, /Execution completeness: complete/);
    assert.deepEqual(readdirSync(root).sort(), [
      ".claude-plugin",
      "a",
      "page.html",
    ]);
  });

  // oracle: TestViewOutputAndErrors (second run)
  test("negative: a second run with the same --out exits 1, leaves the file unchanged and leaves no candidate", async () => {
    const { root } = checkout();
    const output = join(root, "page.html");
    const argv = ["--results", RESULTS, "--out", output];
    const first = await exec(argv, withTree(pinned()), { cwd: root });
    assert.equal(first.code, 0);
    const before = readFileSync(output);
    const second = await exec(argv, withTree(lowScores(pinned())), {
      cwd: root,
    });
    assert.equal(second.code, 1);
    assert.equal(second.out, "");
    assert.match(
      second.err,
      /^evals view: write: publish viewer: linkat \.page\.html\.[A-Z2-7]{26}\.tmp page\.html: /,
    );
    assert.deepEqual(readFileSync(output), before);
    assert.deepEqual(readdirSync(root).sort(), [
      ".claude-plugin",
      "a",
      "page.html",
    ]);
  });

  // oracle: TestViewAdapterPublicationWritersAndPreviousDiagnostics (existing destination)
  test("negative: an existing destination is refused without incompleteness lines after the write failure", async () => {
    const { root } = checkout();
    const output = join(root, "page.html");
    writeFileSync(output, "keep");
    const result = await exec(
      ["--results", RESULTS, "--out", output],
      withTree(without("happy/codex.stdout")),
      { cwd: root },
    );
    assert.equal(result.code, 1);
    assert.equal(readFileSync(output, "utf8"), "keep");
    assert.match(result.err, /^evals view: write: publish viewer: /);
    assert.doesNotMatch(result.err, /incomplete evidence/);
    assert.equal(result.err.trimEnd().split("\n").length, 1);
  });

  test("negative: a missing output directory fails the write without the publish prefix", async () => {
    const { root } = checkout();
    const missing = join(root, "nowhere");
    const result = await exec(
      ["--results", RESULTS, "--out", join(missing, "page.html")],
      withTree(pinned()),
      { cwd: root },
    );
    assert.equal(result.code, 1);
    assert.equal(result.out, "");
    assert.ok(
      result.err.startsWith(`evals view: write: open ${missing}: `),
      result.err,
    );
    assert.doesNotMatch(result.err, /publish viewer/);
    assert.equal(existsSync(missing), false);
  });

  test("negative: an incomplete run publishes the page and then exits 1 with the diagnostics", async () => {
    const { root } = checkout();
    const output = join(root, "page.html");
    const result = await exec(
      ["--results", RESULTS, "--out", output],
      withTree(without("happy/codex.stdout")),
      { cwd: root },
    );
    assert.equal(result.code, 1);
    assert.equal(result.out, "");
    assert.match(
      readFileSync(output, "utf8"),
      /Execution completeness: incomplete/,
    );
    assert.match(
      result.err,
      /^evals view: incomplete evidence \(manifest-selected matrix\)\nevals view: .*happy\/codex\.stdout/,
    );
  });

  // oracle: TestViewReportAggregateResolveRelativePathsAgainstRepoRoot (relative out)
  test("negative: a relative --out resolves against the repository root, not the working directory", async () => {
    const { root, nested } = checkout();
    const result = await exec(
      ["--results", RESULTS, "--out", "review.html"],
      withTree(pinned()),
      { cwd: nested },
    );
    assert.equal(result.code, 0, result.err);
    assert.equal(existsSync(join(root, "review.html")), true);
    assert.equal(existsSync(join(nested, "review.html")), false);
  });

  test("negative: the publication step receives the resolved path and the redacted page", async () => {
    const calls: [string, string][] = [];
    const { root } = checkout();
    const result = await exec(
      ["--results", RESULTS, "--out", "review.html"],
      {
        ...withTree(pinned()),
        publish: async (output, body) => {
          calls.push([output, Buffer.from(body).toString("utf8")]);
        },
      },
      { cwd: root },
    );
    assert.equal(result.code, 0, result.err);
    assert.equal(result.out, "");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]![0], join(root, "review.html"));
    assert.match(calls[0]![1], /^<!doctype html>/i);
  });

  test("negative: a publication failure reports the cause after write: and exits 1", async () => {
    const result = await exec(
      ["--results", RESULTS, "--out", join(RESULTS, "x.html")],
      {
        ...withTree(pinned()),
        publish: async () => {
          throw new Error("disk full");
        },
      },
    );
    assert.equal(result.code, 1);
    assert.equal(result.err, "evals view: write: disk full\n");
  });
});

describe("write and render failures", () => {
  // oracle: TestViewOutputAndErrors (short writer)
  // oracle: TestViewAdapterPublicationWritersAndPreviousDiagnostics (short write)
  test("negative: a stdout sink that takes half the page exits 1 with short write", async () => {
    const base = fakeIo({ cwd: RESULTS, env: {} });
    const io: Io = {
      ...base,
      stdout: { write: (chunk) => Math.floor(chunk.length / 2) },
    };
    const code = await runView(["--results", RESULTS], io, {
      reader: async () => retainedRunReader,
      ...withTree(pinned()),
    });
    assert.equal(code, 1);
    assert.equal(base.stderrText, "evals view: write: short write\n");
  });

  // oracle: TestViewOutputAndErrors (failing writer)
  // oracle: TestViewAdapterPublicationWritersAndPreviousDiagnostics (writer error)
  test("negative: a stdout sink that fails exits 1 with its cause and no incompleteness lines", async () => {
    const base = fakeIo({ cwd: RESULTS, env: {} });
    const io: Io = {
      ...base,
      stdout: {
        write: () => {
          throw new Error("closed pipe");
        },
      },
    };
    const code = await runView(["--results", RESULTS], io, {
      reader: async () => retainedRunReader,
      ...withTree(without("happy/codex.stdout")),
    });
    assert.equal(code, 1);
    assert.equal(base.stderrText, "evals view: write: closed pipe\n");
  });

  test("negative: a render failure exits 1 as render: <cause> and publishes nothing", async () => {
    const published: string[] = [];
    const result = await exec(
      ["--results", RESULTS, "--out", join(RESULTS, "x.html")],
      {
        ...withTree(pinned()),
        render: () => {
          throw new Error("cannot encode evidence");
        },
        publish: async (output) => void published.push(output),
      },
    );
    assert.equal(result.code, 1);
    assert.equal(result.out, "");
    assert.equal(result.err, "evals view: render: cannot encode evidence\n");
    assert.deepEqual(published, []);
  });

  test("negative: a render failure writes nothing to stdout", async () => {
    const result = await exec(["--results", RESULTS], {
      ...withTree(pinned()),
      render: () => {
        throw new Error("bad");
      },
    });
    assert.equal(result.code, 1);
    assert.equal(result.outBytes.length, 0);
    assert.equal(result.err, "evals view: render: bad\n");
  });
});

describe("--previous", () => {
  test("incompatible previous grading keeps both scorecards and the current overview, and missing grading is rejected", async () => {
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
    const args = ["--results", RESULTS];
    const normal = await exec(args, withTree(pinned()));
    const result = await exec(
      [...args, "--previous", PREVIOUS],
      twoRuns(pinned(), previous),
    );
    assert.equal(result.code, 1);
    assert.match(result.err, /previous comparison: .*grader model differs/);
    assert.match(
      result.out,
      /Previous validated scorecard[\s\S]*separate-provider-v1/,
    );
    assert.match(result.out, /Supporting evidence and full scorecard/);
    assert.doesNotMatch(
      result.out,
      /Scores and changes since the previous|current-minus-previous/,
    );
    const overview = /<section\s+id="benchmarks"[\s\S]*?<\/section>/;
    assert.match(normal.out.match(overview)![0], /Average score/);
    assert.equal(
      result.out.match(overview)![0],
      normal.out.match(overview)![0],
    );

    const missing = pinned();
    const card = JSON.parse(missing["happy/codex.scorecard.json"]!.toString());
    delete card.grading;
    missing["happy/codex.scorecard.json"] = Buffer.from(JSON.stringify(card));
    const missingResult = await exec(
      [...args, "--previous", PREVIOUS],
      twoRuns(pinned(), missing),
    );
    assert.equal(missingResult.code, 1);
    assert.match(
      missingResult.err,
      /previous run incomplete \(manifest-selected matrix\)/,
    );
    assert.match(
      missingResult.err,
      /previous comparison: unavailable: previous observation absent or invalid/,
    );
    assert.equal(
      missingResult.out.match(overview)![0],
      normal.out.match(overview)![0],
    );
  });

  // oracle: TestViewPreviousAndFeedback
  test("a compatible previous run attaches the comparison and exits 0", async () => {
    const result = await exec(
      ["--results", RESULTS, "--previous", PREVIOUS],
      twoRuns(pinned(), pinned()),
    );
    assert.equal(result.code, 0, result.err);
    assert.equal(result.err, "");
    assert.match(result.out, /Previous run comparison/);
  });

  test("negative: the previous run is prepared without the selections of the current one", async () => {
    const calls: unknown[][] = [];
    const { prepare } = await import("../../report/prepare.ts");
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
      {
        ...twoRuns(pinned(), pinned()),
        prepare: (...args) => {
          calls.push(args.slice(1, 6));
          return prepare(...args);
        },
      },
    );
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(calls, [
      [RESULTS, ["happy", "edge"], ["codex"], true, true],
      [PREVIOUS, null, null, false, false],
    ]);
  });

  test("negative: a refused run still attaches the previous run before it exits 2", async () => {
    const { prepare } = await import("../../report/prepare.ts");
    const { attachPrevious } = await import("../../report/previous.ts");
    const events: string[] = [];
    const result = await exec(
      [
        "--results",
        RESULTS,
        "--previous",
        PREVIOUS,
        "--out",
        join(RESULTS, "x.html"),
        "--scenarios",
        "happy,edge",
        "--providers",
        "claude",
      ],
      {
        ...twoRuns(pinned(), pinned()),
        prepare: (...args) => {
          events.push(
            args[1] === PREVIOUS ? "prepare previous" : "prepare current",
          );
          return prepare(...args);
        },
        attachPrevious: (...args) => {
          events.push("attach");
          return attachPrevious(...args);
        },
        publish: async () => {
          events.push("publish");
        },
      },
    );
    assert.equal(result.code, 2);
    assert.equal(result.out, "");
    assert.match(result.err, /^evals view: unknown aggregate selection/);
    assert.deepEqual(events, ["prepare current", "prepare previous", "attach"]);
  });

  test("negative: both runs are read through the injected environment", async () => {
    const probe = serve(pinned());
    const result = await exec(["--results", RESULTS, "--previous", PREVIOUS], {
      environment: probe.environment,
    });
    assert.equal(result.code, 0, result.err);
    assert.equal(probe.opened[0], RESULTS);
    assert.ok(probe.opened.includes(PREVIOUS));
  });

  // oracle: TestViewPreviousIncompleteDiagnostic
  test("negative: an incomplete previous run prints its coverage and its own diagnostics after the current ones", async () => {
    const result = await exec(
      ["--results", RESULTS, "--previous", PREVIOUS],
      twoRuns(pinned(), without("happy/codex.stdout")),
    );
    assert.equal(result.code, 1);
    const lines = result.err.trimEnd().split("\n");
    assert.equal(
      lines[0],
      "evals view: incomplete evidence (manifest-selected matrix)",
    );
    assert.equal(
      lines[1],
      "evals view: previous run incomplete (manifest-selected matrix)",
    );
    assert.match(lines[2]!, /^evals view: .*happy\/codex\.stdout/);
    assert.equal(lines.length, 3);
  });

  test("negative: a previous run without a card prints the comparison status once, last", async () => {
    const result = await exec(
      ["--results", RESULTS, "--previous", PREVIOUS],
      twoRuns(pinned(), without("happy/codex.scorecard.json")),
    );
    assert.equal(result.code, 1);
    assert.equal(
      result.err,
      "evals view: incomplete evidence (manifest-selected matrix)\n" +
        "evals view: previous run incomplete (manifest-selected matrix)\n" +
        "evals view: previous comparison: unavailable: previous observation absent or invalid\n",
    );
  });

  async function withStatuses(
    statuses: string[],
    options: { keepPrevious: boolean },
  ): Promise<Outcome> {
    // The real comparison would overwrite crafted statuses, so substitute it.
    return exec(["--results", RESULTS, "--previous", PREVIOUS], {
      ...twoRuns(pinned(), pinned()),
      attachPrevious: (_reader, current: Data, previous: Data) => {
        current.Complete = false;
        if (options.keepPrevious) current.Previous = previous;
        let next = 0;
        for (const config of current.Configurations ?? [])
          for (const observation of config.Observations ?? [])
            observation.PreviousStatus = statuses[next++ % statuses.length]!;
      },
    });
  }

  // oracle: TestViewAdapterPublicationWritersAndPreviousDiagnostics (previous comparison diagnostics)
  test("negative: each distinct non-compatible status is printed once, in first-seen order", async () => {
    const result = await withStatuses(
      [
        "compatible",
        "incompatible: asset differs",
        "incompatible: asset differs",
        "",
      ],
      { keepPrevious: true },
    );
    assert.equal(result.code, 1);
    const status = result.err
      .split("\n")
      .filter((line) => line.startsWith("evals view: previous comparison: "));
    assert.deepEqual(status, [
      "evals view: previous comparison: incompatible: asset differs",
    ]);
  });

  test("negative: compatible and empty statuses are never listed", async () => {
    const result = await withStatuses(["compatible", ""], {
      keepPrevious: true,
    });
    assert.doesNotMatch(result.err, /previous comparison: (compatible)?\n/);
  });

  test("negative: statuses are listed only when a previous run was attached", async () => {
    const result = await withStatuses(["incompatible: asset differs"], {
      keepPrevious: false,
    });
    assert.equal(result.code, 1);
    assert.doesNotMatch(result.err, /previous comparison/);
    assert.doesNotMatch(result.err, /previous run incomplete/);
  });
});

test("omitted grading is rejected at parse time while valid observations remain", async () => {
  const missingTree = pinned();
  const missing = JSON.parse(
    missingTree["happy/codex.scorecard.json"]!.toString(),
  );
  delete missing.grading;
  missingTree["happy/codex.scorecard.json"] = Buffer.from(
    JSON.stringify(missing),
  );
  const missingResult = await exec(
    ["--results", RESULTS],
    withTree(missingTree),
  );
  assert.equal(missingResult.code, 1);
  assert.equal(
    missingResult.err,
    "evals view: incomplete evidence (manifest-selected matrix)\n",
  );
  const overview = missingResult.out.match(
    /<section\s+id="benchmarks"[\s\S]*?<\/section>/,
  )![0];
  assert.match(overview, /\b3\s*<small>valid observations<\/small>/);
  assert.match(missingResult.out, /grading.*separate-provider-v1/);
});

describe("argument refusals", () => {
  // oracle: TestViewOutputAndErrors (no arguments)
  test("negative: a missing --results is refused with the Go text and exit 2", async () => {
    const result = await exec([], forbiddenReader);
    assert.equal(result.code, 2);
    assert.equal(result.err, refusal);
    assert.equal(result.out, "");
  });

  // oracle: TestViewOutputAndErrors (positional argument)
  // oracle: TestViewAdapterPublicationWritersAndPreviousDiagnostics (positional argument)
  test("negative: a positional argument is refused with the Go text and exit 2", async () => {
    const result = await exec(["--results", RESULTS, "extra"], forbiddenReader);
    assert.equal(result.code, 2);
    assert.equal(result.err, refusal);
  });

  // oracle: TestViewOutputAndErrors (empty out)
  // oracle: TestViewAdapterPublicationWritersAndPreviousDiagnostics (empty out)
  test("negative: an explicit empty --out is refused with the Go text and exit 2", async () => {
    const result = await exec(
      ["--results", RESULTS, "--out="],
      forbiddenReader,
    );
    assert.equal(result.code, 2);
    assert.equal(result.err, refusal);
    assert.equal(result.out, "");
  });

  // oracle: TestViewOutputAndErrors (empty previous)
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

  test("negative: a flag parse error prints the flag diagnostics and then names the verb with the cause", async () => {
    const result = await exec(["--bogus"], forbiddenReader);
    assert.equal(result.code, 2);
    assert.equal(
      result.err,
      `flag provided but not defined: -bogus\n${usage}evals view: flag provided but not defined: -bogus\n`,
    );
    assert.equal(result.out, "");
  });

  // oracle: TestViewParseErrorDiagnostic
  test("negative: a flag missing its value is named after the flag diagnostics", async () => {
    const result = await exec(
      ["--results", RESULTS, "--scenarios"],
      forbiddenReader,
    );
    assert.equal(result.code, 2);
    assert.equal(
      result.err,
      `flag needs an argument: -scenarios\n${usage}evals view: flag needs an argument: -scenarios\n`,
    );
  });

  test("-h prints the usage on stdout and exits 0", async () => {
    const result = await exec(["-h"], forbiddenReader);
    assert.equal(result.code, 0);
    assert.equal(result.out, usage);
    assert.equal(result.err, "");
  });
});

describe("selections", () => {
  // oracle: TestViewOutputAndErrors (unsafe scenario)
  test("negative: an explicit unsafe scenario is refused with exit 2 before any run is read", async () => {
    const result = await exec(["--results", RESULTS, "--scenarios", "../x"], {
      ...forbiddenReader,
    });
    assert.equal(result.code, 2);
    assert.equal(result.out, "");
    assert.equal(
      result.err,
      'evals view: unsafe or duplicate aggregate selection "../x"\n',
    );
  });

  // oracle: TestViewOutputAndErrors (duplicate provider)
  test("negative: an explicit duplicate provider is refused with exit 2", async () => {
    const result = await exec(["--results", RESULTS, "--providers", "a,a"], {
      ...forbiddenReader,
    });
    assert.equal(result.code, 2);
    assert.equal(
      result.err,
      'evals view: unsafe or duplicate aggregate selection "a"\n',
    );
  });

  test("negative: selections that were not given are not validated", async () => {
    const result = await exec(["--results", RESULTS], withTree(pinned()));
    assert.equal(result.code, 0);
    assert.equal(result.err, "");
  });

  // oracle: TestViewOutputAndErrors (empty selection)
  test("an explicit empty selection is validated and refused", async () => {
    const result = await exec(["--results", RESULTS, "--providers="], {
      ...forbiddenReader,
    });
    assert.equal(result.code, 2);
    assert.match(result.err, /^evals view: .+\n$/);
    assert.equal(result.out, "");
  });
});

describe("path resolution", () => {
  const escape = (name: string, value: string, root: string) =>
    `evals view: --${name} "${value}" resolves outside the repository root ${root}: ${join(root, "..", value.replace(/^\.\.\//, ""))}\n`;

  test("negative: relative --results and --previous resolve against the repository root", async () => {
    const { root, nested } = checkout();
    const probe = serve(pinned());
    const result = await exec(
      ["--results", join("out", "run"), "--previous", join("out", "old")],
      { environment: probe.environment },
      { cwd: nested },
    );
    assert.equal(result.code, 0, result.err);
    assert.equal(probe.opened[0], join(root, "out", "run"));
    assert.ok(probe.opened.includes(join(root, "out", "old")));
  });

  // oracle: TestViewReportAggregateResolveRelativePathsAgainstRepoRoot (view results)
  test("negative: a --results that escapes the repository root exits 2 with the escape text", async () => {
    const { root, nested } = checkout();
    const result = await exec(["--results", "../x"], forbiddenReader, {
      cwd: nested,
    });
    assert.equal(result.code, 2);
    assert.equal(result.err, escape("results", "../x", root));
    assert.equal(result.out, "");
  });

  // oracle: TestViewReportAggregateResolveRelativePathsAgainstRepoRoot (view previous)
  test("negative: a --previous that escapes the repository root exits 2 with the escape text", async () => {
    const { root, nested } = checkout();
    const result = await exec(
      ["--results", RESULTS, "--previous", "../x"],
      forbiddenReader,
      { cwd: nested },
    );
    assert.equal(result.code, 2);
    assert.equal(result.err, escape("previous", "../x", root));
  });

  // oracle: TestViewReportAggregateResolveRelativePathsAgainstRepoRoot (view out)
  test("negative: an --out that escapes the repository root exits 2 with the escape text and writes nothing", async () => {
    const { root, nested } = checkout();
    // A name no other test or run can have created beside the checkout.
    const value = `../escape-${process.pid}-${Date.now()}`;
    const result = await exec(
      ["--results", RESULTS, "--out", value],
      forbiddenReader,
      { cwd: nested },
    );
    assert.equal(result.code, 2);
    assert.equal(result.err, escape("out", value, root));
    assert.equal(existsSync(join(root, value)), false);
  });

  test("negative: --results is refused before --previous, and --previous before --out", async () => {
    const { root, nested } = checkout();
    const all = await exec(
      ["--results", "../r", "--previous", "../p", "--out", "../o"],
      forbiddenReader,
      { cwd: nested },
    );
    assert.equal(all.err, escape("results", "../r", root));
    const later = await exec(
      ["--results", RESULTS, "--previous", "../p", "--out", "../o"],
      forbiddenReader,
      { cwd: nested },
    );
    assert.equal(later.err, escape("previous", "../p", root));
  });
});

describe("redaction", () => {
  const withValue = (value: string) => {
    const tree = pinned();
    tree["happy/codex.stdout"] = Buffer.from(`token ${value} end`);
    return tree;
  };

  // oracle: TestViewAndReportRedactCurrentEnvironmentSecrets (view)
  test("negative: a credential of at least 8 bytes is replaced by its marker on stdout", async () => {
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

  test("negative: the same credential is replaced in the published file", async () => {
    const { root } = checkout();
    const fake = "fakevalue0123";
    const output = join(root, "page.html");
    const result = await exec(
      ["--results", RESULTS, "--out", output],
      withTree(withValue(fake)),
      { cwd: root, env: { OPENAI_API_KEY: fake } },
    );
    assert.equal(result.code, 0, result.err);
    const page = readFileSync(output, "utf8");
    assert.ok(page.includes("token [REDACTED:OPENAI_API_KEY] end"));
    assert.ok(!page.includes(fake));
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
    const kept = await exec(
      ["--results", RESULTS],
      withTree(withValue(seven)),
      {
        env: { OPENAI_API_KEY: seven },
      },
    );
    assert.ok(kept.out.includes(`token ${seven} end`));
    const eight = "abcdefgh";
    const masked = await exec(
      ["--results", RESULTS],
      withTree(withValue(eight)),
      {
        env: { OPENAI_API_KEY: eight },
      },
    );
    assert.ok(masked.out.includes("token [REDACTED:OPENAI_API_KEY] end"));
    assert.ok(!masked.out.includes(eight));
  });

  test("negative: an incomplete run is redacted too", async () => {
    const fake = "fakevalue0123";
    const tree = withValue(fake);
    delete tree["edge/codex.stdout"];
    const result = await exec(["--results", RESULTS], withTree(tree), {
      env: { OPENAI_API_KEY: fake },
    });
    assert.equal(result.code, 1);
    assert.ok(!result.out.includes(fake));
    assert.ok(!result.err.includes(fake));
  });

  test("negative: view --previous reports effort mismatch on stderr, omits deltas, and exits 1", async () => {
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
    const previous = withEffortTree("low", "low");
    const current = withEffortTree("low", "high");
    const result = await exec(["--results", RESULTS, "--previous", PREVIOUS], {
      environment: {
        ...served(current),
        openRoot: async (path: string) =>
          memoryRoot(path === PREVIOUS ? previous : current),
      },
    });
    assert.equal(result.code, 1);
    assert.match(
      result.err,
      /evals view: previous comparison: incompatible: codex grader effort differs \(baseline low, candidate high\)/,
    );
    assert.doesNotMatch(result.out, /Delta \(current-minus-previous\)/);
  });
});
