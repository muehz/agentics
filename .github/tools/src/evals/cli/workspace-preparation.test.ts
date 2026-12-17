import assert from "node:assert/strict";
import { hash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { minimal, put, tree } from "../packet/testing/configuration.ts";
import { windowsCodexWorkspaceOptInEnv } from "../provider/argv.ts";
import { fakeIo } from "./testing/fake-io.ts";
import { prepareWorkspace } from "./workspace-preparation.ts";

test("help describes workspace selection and leaves checkout and providers alone", async () => {
  for (const flag of ["--help", "-h"]) {
    const io = fakeIo({ cwd: process.cwd(), env: {} });
    assert.equal(await prepareWorkspace([flag], io), 0);
    assert.match(io.stdoutText, /Usage of evals workspace:/);
    for (const name of [
      "repo",
      "skill",
      "scenario",
      "out",
      "depth",
      "codex",
      "timeout",
    ])
      assert.ok(io.stdoutText.includes(` -${name} `), name);
    assert.doesNotMatch(
      io.stdoutText,
      /-progress|-configuration|-sub-scenario-chunk-size/,
    );
    assert.equal(io.stderrText, "");
  }
});

const selection = [
  "--skill",
  "docs",
  "--scenario",
  "smoke",
  "--out",
  "results/run",
];
const args = [...selection, "--codex", "vendor/id-v2"];
const resolve = (name: string) => "fake-" + name;
const offline = { platform: "linux", resolve } as const;
const source = ".github/evals/workspace/docs.md";
const bank = "## smoke\r\n### case\r\nWorkspace:\r\n- **fixture:** `empty`\r\n";

function checkout(t: TestContext) {
  const { repo, scratch } = minimal(t);
  put(repo, source, bank);
  unlinkSync(join(repo, ".github/evals/skills/docs.md"));
  put(repo, "skills/docs/SKILL.md", "[first](references/first.md)");
  return { repo, scratch, out: join(repo, "results/run") };
}

test("refuses invalid selections before reading any workspace bank or creating output", async (t) => {
  const { repo, scratch, out } = checkout(t);
  unlinkSync(join(repo, source));
  for (const argv of [
    ...[0, 2, 4, 6].map((i) => args.toSpliced(i, 2)),
    ...[
      "--skill=docs",
      "--scenario=smoke",
      "--out=results/run",
      "--codex=model",
      "--bank=any.md",
      "--configuration=with_skill",
      "--snapshot=somewhere",
      "--sub-scenario-chunk-size=1",
      "--timeout=0",
      "extra",
    ].map((flag) => [...args, flag]),
    ...["0", "-1", "x", "9223372036854775808"].map((n) => [
      ...args,
      "--depth",
      n,
    ]),
    [...args, "--depth=2", "-depth", "3"],
    [...args, "--repo", repo, "--repo", repo],
    args.with(1, "../git"),
    args.with(3, "a/b"),
    args.with(3, "Packets"),
    args.with(5, "../elsewhere"),
  ]) {
    const io = fakeIo({ cwd: repo, env: {} });
    assert.equal(await prepareWorkspace(argv, io, offline), 2, argv.join(" "));
    assert.ok(io.stderrText, argv.join(" "));
    assert.equal(existsSync(out), false);
  }
  const io = fakeIo({ cwd: scratch, env: {} });
  assert.equal(await prepareWorkspace(args, io, offline), 2);
  assert.match(io.stderrText, /no agentics checkout/);
});

test("refuses the whole request for any unsupported subject, including a later mixed lane", async (t) => {
  const { repo, out } = checkout(t);
  for (const platform of ["linux", "darwin", "win32", "freebsd"] as const) {
    for (const optIn of [undefined, "0", "1"]) {
      const env = { [windowsCodexWorkspaceOptInEnv]: optIn };
      const refused = ["copilot", "agy"];
      if (platform === "win32" || platform === "freebsd")
        refused.push("claude");
      if (platform === "freebsd" || (platform === "win32" && optIn !== "1"))
        refused.push("codex");
      for (const lane of refused) {
        const alone = [...selection, "--" + lane, "model"];
        const cases = [alone];
        if (!refused.includes("codex"))
          cases.push([...alone, "--codex", "second"]);
        for (const argv of cases) {
          const io = fakeIo({ cwd: repo, env });
          assert.equal(
            await prepareWorkspace(argv, io, { platform, resolve }),
            2,
            `${platform} ${lane} optIn=${optIn}`,
          );
          assert.ok(io.stderrText.includes(lane), io.stderrText);
          assert.equal(existsSync(out), false);
        }
      }
    }
  }
});

test("bank and fixture failures identify the input before reserving any output", async (t) => {
  const { repo, out } = checkout(t);
  for (const [body, diagnostic] of [
    ["## smoke\n### no declaration", /Workspace:/],
    [
      bank.replace("empty", "evals/fixtures/git/work-branch-clean"),
      /git|skill/,
    ],
    [
      bank.replace("empty", "evals/fixtures/docs/no-fixture"),
      /no-fixture|docs/,
    ],
    [null, /workspace.*docs\.md/i],
  ] as const) {
    if (body === null) unlinkSync(join(repo, source));
    else put(repo, source, body);
    const io = fakeIo({ cwd: repo, env: {} });
    assert.equal(await prepareWorkspace(args, io, offline), 1);
    assert.match(io.stderrText, diagnostic);
    assert.equal(existsSync(out), false);
  }
});

test("discovery publishes the exact two-hop packet, ordered subjects and empty lane directory before launch", async (t) => {
  const { repo, out } = checkout(t);
  const io = fakeIo({ cwd: join(repo, "skills/docs"), env: {} });
  const ready = await prepareWorkspace(
    [...args, "--claude", "subject", "--timeout", "7s", "--progress", "-"],
    io,
    offline,
  );
  assert.ok(
    typeof ready !== "number",
    io.stderrText || "expected a prepared run",
  );
  assert.equal(ready.hostRepoRoot, repo);
  assert.equal(ready.outputRoot, out);
  assert.equal(ready.packetDir, join(out, "packets/smoke"));
  assert.equal(ready.laneDir, join(out, "smoke"));
  assert.equal(ready.timeout, 7_000_000_000n);
  assert.equal(ready.progress, "-");
  assert.equal(ready.fixture.spec.fixture.kind, "empty");
  assert.deepEqual(
    ready.selections.map((x) => x.model),
    ["subject", "vendor/id-v2"],
  );
  assert.deepEqual(readdirSync(out).sort(), [
    "packets",
    "smoke",
    "workspace-smoke.json",
  ]);
  assert.deepEqual(readdirSync(ready.laneDir), []);
  assert.deepEqual(readdirSync(join(out, "packets")), ["smoke"]);
  assert.deepEqual(Object.keys(tree(ready.packetDir)).sort(), [
    "_eval/bank.md",
    "_eval/context.json",
    "_eval/rubric.md",
    "_eval/runner.md",
    "prompt.md",
    "skills/docs/SKILL.md",
    "skills/docs/references/first.md",
    "skills/docs/references/second.md",
  ]);
  assert.equal(
    readFileSync(join(ready.packetDir, "_eval/bank.md"), "utf8"),
    bank,
  );
  const record = JSON.parse(
    readFileSync(join(out, "workspace-smoke.json"), "utf8"),
  );
  assert.deepEqual(record, {
    version: 1,
    kind: "workspace-smoke",
    skill: "docs",
    scenario: "smoke",
    providers: ["claude", "codex"],
    bank: source,
    bank_sha256: hash("sha256", bank),
    prompt_sha256: hash(
      "sha256",
      readFileSync(join(ready.packetDir, "prompt.md")),
    ),
  });
  assert.deepEqual(ready.smoke, record);
  assert.equal(io.stderrText, "");
});

test("contention reserves one output root without creating a packet for the loser", async (t) => {
  const { repo, out } = checkout(t);
  put(repo, source, bank + bank.replace("## smoke", "## other"));
  const attempts = await Promise.all(
    ["smoke", "other"].map(async (scenario) => {
      const io = fakeIo({ cwd: repo, env: {} });
      return {
        scenario,
        io,
        result: await prepareWorkspace(args.with(3, scenario), io, offline),
      };
    }),
  );
  const owner = attempts.find((x) => typeof x.result !== "number");
  const loser = attempts.find((x) => x.result === 1);
  assert.ok(owner && loser);
  assert.deepEqual(readdirSync(join(out, "packets")), [owner.scenario]);
  assert.equal(existsSync(join(out, loser.scenario)), false);
  assert.match(loser.io.stderrText, /exist/i);
  assert.equal(
    JSON.parse(readFileSync(join(out, "workspace-smoke.json"), "utf8"))
      .scenario,
    owner.scenario,
  );
});

test("reuse leaves existing empty and populated directories untouched", async (t) => {
  const { repo, out } = checkout(t);
  mkdirSync(out, { recursive: true });
  for (const populated of [false, true]) {
    if (populated) put(out, "important", Buffer.from([127, 0, 255]));
    const expected = tree(out);
    const io = fakeIo({ cwd: repo, env: {} });
    const result = await prepareWorkspace(args, io, offline);
    assert.deepEqual(readdirSync(out), Object.keys(expected));
    assert.deepEqual(tree(out), expected);
    assert.equal(result, 1);
    assert.match(io.stderrText, /exist/i);
  }
});

test("explicit checkout accepts POSIX subjects and opted-in Windows Codex with a separate grader", async (t) => {
  const { scratch, repo } = checkout(t);
  for (const [platform, subjects] of [
    ["linux", ["codex"]],
    ["linux", ["claude"]],
    ["darwin", ["claude"]],
    ["darwin", ["codex"]],
    ["darwin", ["codex", "claude"]],
    ["win32", ["codex"]],
  ] as const) {
    const env =
      platform === "win32" ? { [windowsCodexWorkspaceOptInEnv]: "1" } : {};
    const io = fakeIo({ cwd: scratch, env });
    const out = platform + "-" + subjects.join("-");
    const argv = [
      ...selection.with(5, out),
      "--repo",
      "repo",
      "--depth=0x1",
      ...subjects.flatMap((name) => ["--" + name, "model"]),
      "--" + subjects[0] + "-grader-provider",
      "copilot",
      "--" + subjects[0] + "-grader",
      "custom/judge",
    ];
    const ready = await prepareWorkspace(argv, io, { platform, resolve });
    assert.ok(typeof ready !== "number", io.stderrText);
    assert.equal(ready.hostRepoRoot, repo);
    assert.equal(ready.outputRoot, join(repo, out));
    assert.equal(ready.progress, "");
    assert.deepEqual(ready.smoke.providers, [...subjects].sort());
    const subject = ready.selections.find((s) => s.name === subjects[0])!;
    assert.equal(subject.graderProvider, "copilot");
    assert.equal(subject.graderExecutable, "fake-copilot");
    assert.equal(subject.graderModel, "custom/judge");
    assert.ok(
      existsSync(join(ready.packetDir, "skills/docs/references/first.md")),
    );
    assert.ok(
      !existsSync(join(ready.packetDir, "skills/docs/references/second.md")),
    );
  }
});

test("a missing grader executable refuses the entire selection before reservation", async (t) => {
  const { repo, out } = checkout(t);
  const io = fakeIo({ cwd: repo, env: {} });
  const result = await prepareWorkspace(
    [...args, "--codex-grader-provider", "copilot", "--codex-grader", "judge"],
    io,
    {
      platform: "linux",
      resolve(name) {
        if (name === "copilot") throw new Error("missing CLI");
        return resolve(name);
      },
    },
  );
  assert.equal(result, 2);
  assert.match(io.stderrText, /find copilot: missing CLI/);
  assert.equal(existsSync(out), false);
});

test("a packet failure retains the reservation without a smoke record", async (t) => {
  const { repo, out } = checkout(t);
  unlinkSync(
    join(repo, "skills/forge/references/evals/skill-eval-criteria.md"),
  );
  const io = fakeIo({ cwd: repo, env: {} });
  assert.equal(await prepareWorkspace(args, io, offline), 1);
  assert.match(io.stderrText, /skill-eval-criteria/);
  assert.ok(existsSync(out));
  assert.ok(!existsSync(join(out, "workspace-smoke.json")));
});

test("--image admits a Claude subject on Windows and hands it the image", async (t) => {
  const { repo, out } = checkout(t);
  const claude = [...selection, "--claude", "subject"];
  const win32 = { platform: "win32", resolve } as const;
  const refused = fakeIo({ cwd: repo, env: {} });
  assert.equal(await prepareWorkspace(claude, refused, win32), 2);
  assert.equal(existsSync(out), false);
  const io = fakeIo({ cwd: repo, env: {} });
  const ready = await prepareWorkspace(
    [...claude, "--image", "node:26-bookworm"],
    io,
    win32,
  );
  assert.ok(typeof ready !== "number", io.stderrText);
  assert.deepEqual(
    ready.selections.map((x) => x.workspaceImage),
    ["node:26-bookworm"],
  );
});

test("--image refuses a value docker would read as an option, and a non-Claude subject", async (t) => {
  const { repo, out } = checkout(t);
  for (const [argv, diagnostic] of [
    [
      [...selection, "--claude", "subject", "--image=--privileged"],
      /must name a Docker image/,
    ],
    [[...args, "--image", "node:26-bookworm"], /needs a claude subject/],
  ] as const) {
    const io = fakeIo({ cwd: repo, env: {} });
    assert.equal(await prepareWorkspace([...argv], io, offline), 2);
    assert.match(io.stderrText, diagnostic);
    assert.equal(existsSync(out), false);
  }
});

test("--without-skill builds the packet for the without_skill configuration", async (t) => {
  for (const [flags, configuration] of [
    [[], "with_skill"],
    [["--without-skill"], "without_skill"],
  ] as const) {
    const { repo } = checkout(t);
    const io = fakeIo({ cwd: repo, env: {} });
    const ready = await prepareWorkspace([...args, ...flags], io, offline);
    assert.ok(typeof ready !== "number", io.stderrText);
    assert.equal(ready.configuration, configuration);
    assert.equal(
      existsSync(join(ready.packetDir, "skills/docs/SKILL.md")),
      configuration === "with_skill",
    );
  }
});
