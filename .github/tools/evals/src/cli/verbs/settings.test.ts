import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";
import { recordPath } from "../../record/evalrecord.ts";
import { fakeIo } from "../testing/fake-io.ts";
import { run } from "./settings.ts";

const valid =
  "model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.2.3\nskills:\n  alpha:\n    last-evaluated: never\n    eval-status: not-run\n";

function checkout(record: string | Uint8Array = valid): string {
  const root = mkdtempSync(join(tmpdir(), "agentics-settings-verb-"));
  mkdirSync(join(root, ".github", "evals"), { recursive: true });
  writeFileSync(join(root, ".github/evals/skills.yaml"), record);
  return root;
}

test("actual settings CLI matches Go byte and explicit-tag vectors", async () => {
  const vectors = JSON.parse(
    readFileSync(
      new URL("../../record/vectors/parse.json", import.meta.url),
      "utf8",
    ),
  ) as {
    name: string;
    input: string;
    bytes?: string;
    error?: string;
    record?: { settings: { copilotModel: string; copilotVersion: string } };
  }[];
  const matched = vectors.filter(({ name }) => /^(bytes-|tag-)/.test(name));
  const cli = fileURLToPath(new URL("../main.ts", import.meta.url));
  // Exercise one passing and one failing vector per family via a real child CLI
  // process, and verify every remaining vector in-process through run().
  const spawnNames = new Set(
    ["bytes-", "tag-"].flatMap((prefix) => {
      const family = matched.filter(({ name }) => name.startsWith(prefix));
      return [
        family.find(({ error }) => !error)?.name,
        family.find(({ error }) => Boolean(error))?.name,
      ].filter((name): name is string => name !== undefined);
    }),
  );
  assert.equal(spawnNames.size, 4);
  for (const vector of matched) {
    const root = checkout(
      vector.bytes ? Buffer.from(vector.bytes, "base64") : vector.input,
    );
    const expectedStatus = vector.error ? 1 : 0;
    const expectedStdout = vector.error
      ? ""
      : `copilot-model=${vector.record!.settings.copilotModel}\ncopilot-version=${vector.record!.settings.copilotVersion}\n`;
    const expectedStderr = vector.error
      ? `evals settings: ${vector.error.replaceAll("evals/skills.yaml", recordPath)}\n`
      : "";
    try {
      const io = fakeIo({ cwd: root, env: {} });
      assert.equal(
        await run(["--repo", root], io),
        expectedStatus,
        vector.name,
      );
      assert.equal(io.stdoutText, expectedStdout, vector.name);
      assert.equal(io.stderrText, expectedStderr, vector.name);
      if (spawnNames.has(vector.name)) {
        const actual = spawnSync(
          process.execPath,
          [cli, "settings", "--repo", root],
          { encoding: "utf8", windowsHide: true },
        );
        assert.ifError(actual.error);
        assert.equal(actual.status, expectedStatus, vector.name);
        assert.equal(actual.stdout, expectedStdout, vector.name);
        assert.equal(actual.stderr, expectedStderr, vector.name);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("rejects trailing line terminators with Go's exact record errors", async () => {
  const vectors = JSON.parse(
    readFileSync(
      new URL("../../record/vectors/parse.json", import.meta.url),
      "utf8",
    ),
  ) as { name: string; input: string; error?: string }[];
  for (const vector of vectors.filter((item) =>
    item.name.startsWith("validation-"),
  )) {
    const root = checkout(vector.input);
    try {
      const io = fakeIo({ cwd: root, env: {} });
      assert.equal(await run(["--repo", root], io), 1, vector.name);
      assert.equal(io.stdoutText, "", vector.name);
      assert.equal(
        io.stderrText,
        `evals settings: ${vector.error!.replaceAll("evals/skills.yaml", recordPath)}\n`,
        vector.name,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("prints only recorded settings and uses the repo value as given", async () => {
  const root = checkout();
  try {
    for (const repo of [root, relative(process.cwd(), root)]) {
      const io = fakeIo({
        cwd: join(root, "does-not-exist"),
        env: { EVAL_MODEL: "override", EVAL_COPILOT_VERSION: "9.9.9" },
      });
      assert.equal(await run(["--repo", repo], io), 0);
      assert.equal(
        io.stdoutText,
        "copilot-model=gpt-test\ncopilot-version=1.2.3\n",
        "env leaked into settings",
      );
      assert.equal(io.stderrText, "");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("missing record reports the repository exactly as typed", async () => {
  const root = checkout();
  try {
    rmSync(join(root, ".github/evals/skills.yaml"));
    const repo = relative(process.cwd(), root);
    const io = fakeIo({ cwd: root, env: {} });
    assert.equal(await run(["--repo", repo], io), 1);
    assert.equal(
      io.stderrText,
      `evals settings: .github/evals/skills.yaml is missing in ${repo}\n`,
    );
    assert.equal(io.stdoutText, "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects unsafe settings and renders error controls literally", async () => {
  for (const [record, expected] of [
    [
      valid.replace("gpt-test", "bad model"),
      'evals settings: .github/evals/skills.yaml: settings.copilot-model must be a model identifier, got "bad model"\n',
    ],
    [
      valid + '"bad\\u001bkey": value\n',
      "evals settings: .github/evals/skills.yaml: yaml: unmarshal errors: line 9: field bad\\x1bkey not found in type evalrecord.Record\n",
    ],
  ]) {
    const root = checkout(record);
    try {
      const io = fakeIo({ cwd: root, env: {} });
      assert.equal(await run(["--repo", root], io), 1);
      assert.equal(
        io.stderrText,
        expected,
        "control characters must be escaped",
      );
      assert.equal(io.stdoutText, "");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("requires an explicit repository and rejects positionals", async () => {
  const root = checkout();
  try {
    for (const argv of [[], ["--repo", ""], ["--repo", root, "extra"]]) {
      const io = fakeIo({ cwd: root, env: {} });
      assert.equal(await run(argv, io), 2);
      assert.equal(
        io.stderrText,
        "evals settings: --repo is required; positional arguments are not accepted\n",
      );
      assert.equal(io.stdoutText, "");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("routes flag errors and help to their Go-compatible streams", async () => {
  const io = fakeIo({ cwd: tmpdir(), env: {} });
  assert.equal(await run(["--bogus"], io), 2);
  assert.match(
    io.stderrText,
    /^flag provided but not defined: -bogus\nUsage of evals settings:\n/,
  );
  assert.match(
    io.stderrText,
    /agentics checkout whose \.github\/evals\/skills.yaml is read \(required\)/,
  );
  assert.equal(io.stdoutText, "");
  const help = fakeIo({ cwd: tmpdir(), env: {} });
  assert.equal(await run(["--help"], help), 0);
  assert.equal(
    help.stdoutText,
    io.stderrText.slice(io.stderrText.indexOf("Usage of")),
  );
  assert.equal(help.stderrText, "");
});
