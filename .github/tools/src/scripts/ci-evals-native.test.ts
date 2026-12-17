import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildEngineReceipt,
  checkEngineDownload,
  checkEngineInventory,
  ENGINE_ARTIFACT_PREFIX,
  ENGINE_IDENTITIES,
  engineArtifactName,
  main,
  renderEngineInventory,
  REQUIRED_NATIVE_FILES,
  type EngineWriteOptions,
} from "./ci-evals-native.ts";
import {
  checkPlatformDownload,
  platformArtifactName,
  PLATFORM_RECEIPT_FILE,
  type EngineReceipt,
  type PlatformReceipt,
} from "./ci-platforms.ts";

const TOOLS_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const commit = "0123456789abcdef0123456789abcdef01234567";
const otherCommit = "fedcba9876543210fedcba9876543210fedcba98";
const context = { run: "12345678901234567890", attempt: "2", commit };

const [winProcess = "", winStorage = ""] =
  REQUIRED_NATIVE_FILES["windows-latest"] ?? [];
const [macProcess = "", macStorage = ""] =
  REQUIRED_NATIVE_FILES["xcode-27"] ?? [];

function leg(os: string, shard: string): EngineReceipt {
  const windows = os === "windows-latest";
  // Each Windows shard passes one required file, so the files are judged across shards.
  const files: EngineReceipt["files"] = windows
    ? {
        [shard === "1" ? winProcess : winStorage]: {
          passed: shard === "3" ? 0 : 2,
          failed: 0,
          skipped: shard === "3" ? 1 : 0,
        },
        "src/evals/queue/run.test.ts": { passed: 5, failed: 0, skipped: 1 },
      }
    : {
        [macProcess]: { passed: 6, failed: 0, skipped: 0 },
        [macStorage]: { passed: 4, failed: 0, skipped: 0 },
      };
  return {
    ...context,
    suite: "evals",
    os,
    check: "",
    workspace: "",
    shard,
    conclusion: "success",
    event: "pull_request",
    runnerOs: windows ? "Windows" : "macOS",
    runnerArch: windows ? "x64" : "arm64",
    executed: 9,
    passed: 9,
    failed: 0,
    skipped: 1,
    todo: 0,
    skipReasons: { "requires native Linux": 1 },
    files,
    error: "",
  };
}

const receipts: readonly EngineReceipt[] = [
  leg("windows-latest", "1"),
  leg("windows-latest", "2"),
  leg("windows-latest", "3"),
  leg("xcode-27", ""),
];
const [win1, , win3, mac] = receipts as [
  EngineReceipt,
  EngineReceipt,
  EngineReceipt,
  EngineReceipt,
];
const without = (gone: EngineReceipt) => receipts.filter((r) => r !== gone);
const replace = (gone: EngineReceipt, next: unknown) => [
  ...without(gone),
  next,
];
const pairs = (issues: readonly { kind: string; identity: string }[]) =>
  issues.map(({ kind, identity }) => [kind, identity]);

test("the roster is three Windows shards and one unsharded macOS leg", () => {
  assert.deepEqual(
    ENGINE_IDENTITIES.map(({ suite, os, check, workspace, shard }) => [
      suite,
      os,
      check,
      workspace,
      shard,
    ]),
    [
      ["evals", "windows-latest", "", "", "1"],
      ["evals", "windows-latest", "", "", "2"],
      ["evals", "windows-latest", "", "", "3"],
      ["evals", "xcode-27", "", "", ""],
    ],
  );
});

test("accepts four matching receipts in any order", () => {
  assert.deepEqual(checkEngineInventory(context, [...receipts].reverse()), []);
});

test("expected exclusions are listed with their reasons and do not fail", () => {
  const issues = checkEngineInventory(context, receipts);
  assert.deepEqual(issues, []);
  const markdown = renderEngineInventory(receipts, issues);
  assert.match(
    markdown,
    /\| evals\/windows-latest\/1 \| requires native Linux \| 1 \|/u,
  );
  assert.match(
    markdown,
    /\| evals\/xcode-27 \| 12345678901234567890\/2 \| success \| macOS \| arm64 \| 9 \| 9 \| 0 \| 1 \| 0 \|/u,
  );
  assert.match(markdown, /All native eval engine legs passed\./u);
});

test("names each missing leg", () => {
  for (const gone of receipts) {
    const label = gone.shard
      ? `evals/${gone.os}/${gone.shard}`
      : `evals/${gone.os}`;
    const issues = checkEngineInventory(context, without(gone));
    const missing = issues.find((issue) => issue.kind === "missing");
    assert.equal(
      missing?.message,
      `Missing native eval engine receipt for ${label}`,
    );
  }
});

test("names a duplicate that replaces one Windows shard", () => {
  const issues = checkEngineInventory(context, replace(win3, win1));
  assert.deepEqual(pairs(issues), [
    ["duplicate", "evals/windows-latest/1"],
    ["missing", "evals/windows-latest/3"],
  ]);
  assert.equal(
    issues[0]?.message,
    "Duplicate native eval engine receipt for evals/windows-latest/1",
  );
});

test("names an unexpected shard and an unexpected runner", () => {
  const issues = checkEngineInventory(context, [
    ...receipts,
    { ...win3, shard: "4" },
    { ...mac, os: "macos-15" },
  ]);
  assert.deepEqual(pairs(issues), [
    ["unexpected", "evals/windows-latest/4"],
    ["unexpected", "evals/macos-15"],
  ]);
  assert.equal(
    issues[0]?.message,
    "Unexpected native eval engine evals/windows-latest/4",
  );
});

test("names a receipt from another attempt and requires the current one", () => {
  const issues = checkEngineInventory(
    context,
    replace(win3, { ...win3, attempt: "1" }),
  );
  assert.deepEqual(issues, [
    {
      kind: "wrong-attempt",
      identity: "evals/windows-latest/3",
      message: "evals/windows-latest/3 belongs to attempt 1, expected 2",
    },
    {
      kind: "missing",
      identity: "evals/windows-latest/3",
      message: "Missing native eval engine receipt for evals/windows-latest/3",
    },
  ]);
});

test("names a receipt from another run even when every leg is present", () => {
  const issues = checkEngineInventory(context, [
    ...receipts,
    { ...mac, run: "99" },
  ]);
  assert.deepEqual(pairs(issues), [["wrong-run", "evals/xcode-27"]]);
  assert.equal(
    issues[0]?.message,
    "evals/xcode-27 belongs to run 99, expected 12345678901234567890",
  );
});

test("names a receipt from another commit even when the roster is complete", () => {
  const issues = checkEngineInventory(
    context,
    replace(win1, { ...win1, commit: otherCommit }),
  );
  assert.deepEqual(issues, [
    {
      kind: "wrong-commit",
      identity: "evals/windows-latest/1",
      message: `evals/windows-latest/1 tested commit ${otherCommit}, expected ${commit}`,
    },
    // The other-commit shard no longer counts toward the required files.
    {
      kind: "required-file",
      identity: "evals/windows-latest",
      message: `evals/windows-latest did not run required native test file ${winProcess} on any shard`,
    },
  ]);
});

test("treats a commit that is not 40 lowercase hex characters as malformed", () => {
  for (const bad of [commit.toUpperCase(), commit.slice(1), `${commit}0`, 7]) {
    const issues = checkEngineInventory(
      context,
      replace(mac, { ...mac, commit: bad }),
    );
    assert.deepEqual(pairs(issues), [
      ["malformed", "evals/xcode-27"],
      ["missing", "evals/xcode-27"],
    ]);
  }
  assert.deepEqual(
    pairs(checkEngineInventory({ ...context, commit: "abc" }, receipts)),
    [["malformed", "run context"]],
  );
});

test("names failed, cancelled and skipped legs", () => {
  for (const [conclusion, kind] of [
    ["failure", "failed"],
    ["cancelled", "failed"],
    ["skipped", "skipped"],
  ]) {
    const issues = checkEngineInventory(
      context,
      replace(win1, { ...win1, conclusion }),
    );
    assert.deepEqual(issues, [
      {
        kind,
        identity: "evals/windows-latest/1",
        message: `evals/windows-latest/1 concluded ${conclusion}`,
      },
    ]);
  }
});

test("names a leg whose actual OS does not match its runner label", () => {
  const issues = checkEngineInventory(
    context,
    replace(win3, { ...win3, runnerOs: "Linux" }),
  );
  assert.deepEqual(issues, [
    {
      kind: "wrong-os",
      identity: "evals/windows-latest/3",
      message: "evals/windows-latest/3 ran on Linux, expected Windows",
    },
  ]);
});

test("requires arm64 on xcode-27 only", () => {
  const issues = checkEngineInventory(
    context,
    replace(mac, { ...mac, runnerArch: "x64" }),
  );
  assert.deepEqual(issues, [
    {
      kind: "wrong-arch",
      identity: "evals/xcode-27",
      message: "evals/xcode-27 ran on x64, expected arm64",
    },
  ]);
  assert.deepEqual(
    checkEngineInventory(
      context,
      replace(win1, { ...win1, runnerArch: "arm64" }),
    ),
    [],
  );
});

test("names a leg that executed zero tests", () => {
  const issues = checkEngineInventory(
    context,
    replace(win3, {
      ...win3,
      executed: 0,
      passed: 0,
      skipped: 0,
      skipReasons: {},
      files: {},
    }),
  );
  assert.deepEqual(issues, [
    {
      kind: "no-tests",
      identity: "evals/windows-latest/3",
      message: "evals/windows-latest/3 executed no tests",
    },
  ]);
});

test("names a leg whose writer reported an error", () => {
  const issues = checkEngineInventory(
    context,
    replace(win1, {
      ...win1,
      conclusion: "failure",
      error: "the heavy group left no readable counts",
    }),
  );
  assert.deepEqual(pairs(issues), [
    ["failed", "evals/windows-latest/1"],
    ["error", "evals/windows-latest/1"],
  ]);
  assert.equal(
    issues[1]?.message,
    "evals/windows-latest/1 reported an error: the heavy group left no readable counts",
  );
});

test("a required file that passed on one shard passes", () => {
  // win3 skipped the storage file entirely; win2 passed it.
  assert.equal(win3.files[winStorage]?.passed, 0);
  assert.deepEqual(checkEngineInventory(context, receipts), []);
});

test("a required file absent from every shard fails", () => {
  const { [macStorage]: _gone, ...files } = mac.files;
  const issues = checkEngineInventory(context, replace(mac, { ...mac, files }));
  assert.deepEqual(issues, [
    {
      kind: "required-file",
      identity: "evals/xcode-27",
      message: `evals/xcode-27 did not run required native test file ${macStorage} on any shard`,
    },
  ]);
});

test("a required file whose tests all skipped is a skipped native capability", () => {
  const skipped = { passed: 0, failed: 0, skipped: 3 };
  const issues = checkEngineInventory(context, [
    leg("windows-latest", "1"),
    { ...leg("windows-latest", "2"), files: { [winStorage]: skipped } },
    { ...leg("windows-latest", "3"), files: { [winStorage]: skipped } },
    mac,
  ]);
  assert.deepEqual(issues, [
    {
      kind: "skipped-capability",
      identity: "evals/windows-latest",
      message: `evals/windows-latest skipped native capability: every test in ${winStorage} skipped`,
    },
  ]);
});

test("a required file that only failed is named", () => {
  const issues = checkEngineInventory(
    context,
    replace(mac, {
      ...mac,
      files: {
        ...mac.files,
        [macProcess]: { passed: 0, failed: 2, skipped: 0 },
      },
    }),
  );
  assert.deepEqual(issues, [
    {
      kind: "required-file",
      identity: "evals/xcode-27",
      message: `evals/xcode-27 passed no test in required native test file ${macProcess}`,
    },
  ]);
});

test("each OS requires at least one process and one storage file that exist", () => {
  assert.deepEqual(Object.keys(REQUIRED_NATIVE_FILES).sort(), [
    "windows-latest",
    "xcode-27",
  ]);
  for (const files of Object.values(REQUIRED_NATIVE_FILES)) {
    assert.ok(files.some((file) => file.startsWith("src/evals/process/")));
    assert.ok(files.some((file) => file.startsWith("src/evals/storage/")));
    for (const file of files) {
      assert.match(file, /^src\/evals\/[^\\]+\.test\.ts$/u);
      assert.ok(existsSync(join(TOOLS_ROOT, file)), `${file} exists`);
    }
  }
});

test("artifact names carry the run, attempt, runner label and shard", () => {
  assert.deepEqual(receipts.map(engineArtifactName), [
    "evals-native-12345678901234567890-2-windows-latest-1",
    "evals-native-12345678901234567890-2-windows-latest-2",
    "evals-native-12345678901234567890-2-windows-latest-3",
    "evals-native-12345678901234567890-2-xcode-27",
  ]);
});

function glob(pattern: string): RegExp {
  return new RegExp(`^${pattern.split("*").join(".*")}$`, "u");
}

test("neither download pattern matches the other's artifacts", () => {
  const platform: PlatformReceipt = {
    run: context.run,
    attempt: context.attempt,
    suite: "ts",
    os: "windows-latest",
    check: "",
    workspace: "ts-tools",
    shard: "1",
    conclusion: "success",
  };
  const platformPattern = glob(
    `ci-platform-${context.run}-${context.attempt}-*`,
  );
  const enginePattern = glob(`${ENGINE_ARTIFACT_PREFIX}*`);
  for (const receipt of receipts) {
    const name = engineArtifactName(receipt);
    assert.match(name, enginePattern);
    assert.doesNotMatch(name, platformPattern);
  }
  assert.match(platformArtifactName(platform), platformPattern);
  assert.doesNotMatch(platformArtifactName(platform), enginePattern);
});

function scratch(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "agentics-evals-native-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function store(directory: string, name: string, receipt: unknown): void {
  mkdirSync(join(directory, name), { recursive: true });
  writeFileSync(
    join(directory, name, PLATFORM_RECEIPT_FILE),
    `${JSON.stringify(receipt)}\n`,
  );
}

test("a download of four correctly named receipts passes", (t) => {
  const directory = scratch(t);
  for (const receipt of receipts)
    store(directory, engineArtifactName(receipt), receipt);
  const result = checkEngineDownload(context, directory, "success");
  assert.deepEqual(result.issues, []);
  assert.equal(result.receipts.length, 4);
  assert.deepEqual(
    pairs(checkEngineDownload(context, directory, "failure").issues),
    [["download", "download"]],
  );
});

test("an engine receipt under a platform name is wrongly named", (t) => {
  const directory = scratch(t);
  for (const receipt of without(win1))
    store(directory, engineArtifactName(receipt), receipt);
  store(
    directory,
    `ci-platform-${context.run}-2-evals-windows-latest-run-1`,
    win1,
  );
  const { issues } = checkEngineDownload(context, directory, "success");
  assert.deepEqual(
    issues.map(({ message }) => message),
    ["Wrong native eval engine artifact name for evals/windows-latest/1"],
  );
});

test("a platform receipt under an engine name is wrongly named", (t) => {
  const directory = scratch(t);
  const platform: PlatformReceipt = {
    run: context.run,
    attempt: context.attempt,
    suite: "smoke",
    os: "windows-11-arm",
    check: "",
    workspace: "",
    shard: "",
    conclusion: "success",
  };
  store(
    directory,
    `${ENGINE_ARTIFACT_PREFIX}${context.run}-2-windows-11-arm`,
    platform,
  );
  const { errors } = checkPlatformDownload(context, directory, "success");
  assert.ok(
    errors.includes("Wrong platform artifact name for smoke/windows-11-arm"),
    errors.join("\n"),
  );
});

function summaryDocument(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    platform: "win32",
    ok: true,
    exitCode: 0,
    shard: "2/3",
    groups: [
      { name: "fast", files: 10, exitCode: 0, reported: true },
      { name: "heavy", files: 2, exitCode: 0, reported: true },
    ],
    executed: 7,
    passed: 7,
    failed: 0,
    skipped: 2,
    todo: 1,
    skipReasons: { "requires native Linux": 2 },
    files: {
      [winStorage]: { passed: 3, failed: 0, skipped: 0 },
      "src/evals/queue/run.test.ts": { passed: 4, failed: 0, skipped: 2 },
    },
    ...overrides,
  };
}

function writeOptions(
  directory: string,
  overrides: Partial<EngineWriteOptions> = {},
): EngineWriteOptions {
  return {
    summary: join(directory, "summary.json"),
    runner: "windows-latest",
    run: context.run,
    attempt: context.attempt,
    commit,
    event: "push",
    conclusion: "success",
    output: join(directory, "receipt"),
    ...overrides,
  };
}

const windowsEnv = { RUNNER_OS: "Windows", RUNNER_ARCH: "X64" };

test("the writer copies the summary counts and takes the shard from the document", (t) => {
  const directory = scratch(t);
  const document = summaryDocument();
  writeFileSync(join(directory, "summary.json"), JSON.stringify(document));
  const receipt = buildEngineReceipt(writeOptions(directory), windowsEnv);
  assert.deepEqual(receipt, {
    run: context.run,
    attempt: context.attempt,
    suite: "evals",
    os: "windows-latest",
    check: "",
    workspace: "",
    shard: "2",
    conclusion: "success",
    commit,
    event: "push",
    runnerOs: "Windows",
    runnerArch: "x64",
    executed: 7,
    passed: 7,
    failed: 0,
    skipped: 2,
    todo: 1,
    skipReasons: document.skipReasons,
    files: document.files,
    error: "",
  });
});

test("the writer lower-cases RUNNER_ARCH and accepts an unsharded xcode-27 summary", (t) => {
  const directory = scratch(t);
  writeFileSync(
    join(directory, "summary.json"),
    JSON.stringify(summaryDocument({ shard: null, platform: "darwin" })),
  );
  const receipt = buildEngineReceipt(
    writeOptions(directory, { runner: "xcode-27" }),
    { RUNNER_OS: "macOS", RUNNER_ARCH: "ARM64" },
  );
  assert.equal(receipt.shard, "");
  assert.equal(receipt.runnerArch, "arm64");
  assert.equal(receipt.runnerOs, "macOS");
});

test("the writer rejects a shard total other than 3 and an unsharded Windows summary", (t) => {
  const directory = scratch(t);
  for (const [shard, pattern] of [
    ["1/4", /shard 1\/4 is not <index>\/3/u],
    ["4/3", /shard 4\/3 is not <index>\/3/u],
    ["1", /shard 1 is not <index>\/3/u],
    [null, /unsharded summary is valid only for xcode-27/u],
  ] as const) {
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(summaryDocument({ shard })),
    );
    assert.throws(
      () => buildEngineReceipt(writeOptions(directory), windowsEnv),
      pattern,
    );
  }
});

test("a missing or unreadable summary yields a failed receipt naming the reason", (t) => {
  const directory = scratch(t);
  const missing = buildEngineReceipt(
    writeOptions(directory, { shard: "3/3" }),
    windowsEnv,
  );
  assert.equal(missing.conclusion, "failure");
  assert.equal(missing.shard, "3");
  assert.equal(missing.executed, 0);
  assert.equal(
    missing.error,
    "the test summary document could not be read (ENOENT)",
  );

  writeFileSync(join(directory, "summary.json"), "{not json");
  const broken = buildEngineReceipt(writeOptions(directory), windowsEnv);
  assert.equal(broken.conclusion, "failure");
  assert.equal(broken.error, "the test summary document is not valid JSON");

  writeFileSync(
    join(directory, "summary.json"),
    JSON.stringify(summaryDocument({ schemaVersion: 2 })),
  );
  const wrongSchema = buildEngineReceipt(writeOptions(directory), windowsEnv);
  assert.equal(wrongSchema.conclusion, "failure");
  assert.match(wrongSchema.error, /does not match schema version 1/u);

  writeFileSync(
    join(directory, "summary.json"),
    JSON.stringify(summaryDocument({ passed: -1 })),
  );
  const badCounts = buildEngineReceipt(writeOptions(directory), windowsEnv);
  assert.equal(badCounts.conclusion, "failure");
  assert.equal(badCounts.shard, "2");
  assert.match(badCounts.error, /malformed counts/u);
});

test("a summary that is not ok fails the leg even when the test step succeeded", (t) => {
  const directory = scratch(t);
  writeFileSync(
    join(directory, "summary.json"),
    JSON.stringify(
      summaryDocument({
        ok: false,
        exitCode: 0,
        groups: [
          { name: "fast", files: 10, exitCode: 0, reported: true },
          { name: "heavy", files: 2, exitCode: 0, reported: false },
        ],
      }),
    ),
  );
  const receipt = buildEngineReceipt(writeOptions(directory), windowsEnv);
  assert.equal(receipt.conclusion, "failure");
  assert.equal(
    receipt.error,
    "the test summary is not ok (exit 0); the heavy group left no readable counts",
  );

  // An unreported group fails the leg even if the document claims ok.
  writeFileSync(
    join(directory, "summary.json"),
    JSON.stringify(
      summaryDocument({
        groups: [{ name: "heavy", files: 2, exitCode: 0, reported: false }],
      }),
    ),
  );
  const unreported = buildEngineReceipt(writeOptions(directory), windowsEnv);
  assert.equal(unreported.conclusion, "failure");
  assert.equal(unreported.error, "the heavy group left no readable counts");
  assert.deepEqual(
    pairs(
      checkEngineInventory(context, replace(receipts[1]!, unreported)),
    ).filter(([kind]) => kind !== "required-file"),
    [
      ["failed", "evals/windows-latest/2"],
      ["error", "evals/windows-latest/2"],
    ],
  );
});

test("the writer keeps a cancelled or skipped test step's conclusion", (t) => {
  const directory = scratch(t);
  writeFileSync(
    join(directory, "summary.json"),
    JSON.stringify(summaryDocument()),
  );
  for (const conclusion of ["cancelled", "skipped", "failure"]) {
    const receipt = buildEngineReceipt(
      writeOptions(directory, { conclusion }),
      windowsEnv,
    );
    assert.equal(receipt.conclusion, conclusion);
  }
});

test("the writer refuses inputs that cannot form a valid receipt", (t) => {
  const directory = scratch(t);
  writeFileSync(
    join(directory, "summary.json"),
    JSON.stringify(summaryDocument()),
  );
  for (const overrides of [
    { commit: commit.toUpperCase() },
    { conclusion: "passed" },
    { run: "0" },
  ]) {
    assert.throws(
      () => buildEngineReceipt(writeOptions(directory, overrides), windowsEnv),
      /Invalid native eval engine receipt/u,
    );
  }
  assert.throws(
    () => buildEngineReceipt(writeOptions(directory), {}),
    /Invalid native eval engine receipt/u,
  );
  // A failed receipt for a missing summary still needs valid inputs.
  for (const overrides of [
    { conclusion: "passed" },
    { commit: "abc" },
    { shard: "1/4" },
  ]) {
    assert.throws(() =>
      buildEngineReceipt(
        writeOptions(directory, {
          summary: join(directory, "absent.json"),
          ...overrides,
        }),
        windowsEnv,
      ),
    );
  }
});

test("the write and check commands round-trip through artifacts and the job summary", (t) => {
  const directory = scratch(t);
  const downloads = join(directory, "downloads");
  const output = join(directory, "github-output");
  const stepSummary = join(directory, "step-summary.md");
  writeFileSync(output, "");
  const legs = [
    ["windows-latest", "1/3", winProcess],
    ["windows-latest", "2/3", winStorage],
    ["windows-latest", "3/3", "src/evals/queue/run.test.ts"],
    ["xcode-27", null, macProcess],
  ] as const;
  for (const [runner, shard, file] of legs) {
    const files: Record<string, unknown> = {
      [file]: { passed: 7, failed: 0, skipped: 2 },
    };
    if (runner === "xcode-27")
      files[macStorage] = { passed: 1, failed: 0, skipped: 0 };
    const summary = join(directory, `${runner}-${shard?.[0] ?? "0"}.json`);
    writeFileSync(summary, JSON.stringify(summaryDocument({ shard, files })));
    const env = {
      RUNNER_OS: runner === "xcode-27" ? "macOS" : "Windows",
      RUNNER_ARCH: runner === "xcode-27" ? "ARM64" : "X64",
      GITHUB_OUTPUT: output,
    };
    const staging = join(directory, "staging");
    const code = main(
      [
        "write",
        "--summary",
        summary,
        "--runner",
        runner,
        "--run",
        context.run,
        "--attempt",
        context.attempt,
        "--commit",
        commit,
        "--event",
        "schedule",
        "--conclusion",
        "success",
        "--output",
        staging,
      ],
      env,
    );
    assert.equal(code, 0);
    const name =
      /artifact=(.+)\n$/u.exec(readFileSync(output, "utf8"))?.[1] ?? "";
    assert.ok(name.startsWith(ENGINE_ARTIFACT_PREFIX));
    // Upload and download place the single receipt file in a folder named after the artifact.
    mkdirSync(join(downloads, name), { recursive: true });
    writeFileSync(
      join(downloads, name, PLATFORM_RECEIPT_FILE),
      readFileSync(join(staging, PLATFORM_RECEIPT_FILE)),
    );
  }

  const check = (outcome: string, env: NodeJS.ProcessEnv) =>
    main(
      [
        "check",
        "--directory",
        downloads,
        "--run",
        context.run,
        "--attempt",
        context.attempt,
        "--commit",
        commit,
        "--download-outcome",
        outcome,
      ],
      env,
    );
  assert.equal(check("success", { GITHUB_STEP_SUMMARY: stepSummary }), 0);
  const markdown = readFileSync(stepSummary, "utf8");
  assert.match(markdown, /### Native eval engine/u);
  assert.match(
    markdown,
    /\| evals\/windows-latest\/2 \| requires native Linux \| 2 \|/u,
  );
  assert.match(markdown, /All native eval engine legs passed\./u);

  assert.equal(check("failure", {}), 1);
  rmSync(join(downloads, engineArtifactName(mac)), { recursive: true });
  writeFileSync(stepSummary, "");
  assert.equal(check("success", { GITHUB_STEP_SUMMARY: stepSummary }), 1);
  assert.match(
    readFileSync(stepSummary, "utf8"),
    /- Missing native eval engine receipt for evals\/xcode-27/u,
  );
});

test("the commands reject unknown commands and missing options", () => {
  assert.equal(main([]), 2);
  assert.equal(main(["write", "--summary", "x"]), 2);
  assert.equal(main(["check", "--run", "1", "--surplus", "1"]), 2);
});
