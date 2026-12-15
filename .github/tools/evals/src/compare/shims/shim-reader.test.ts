import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test, type TestContext } from "node:test";
import { buildArgv, readerMcpConfig } from "../../provider/argv.ts";
import { readerPageBytes } from "../../provider/output-budget.ts";
import { extractProviderOutput } from "../../provider/response-core.ts";
import type { Lane, ProviderRequest } from "../../provider/types.ts";
import { checkCoverage, requiredSet } from "../../reader/coverage.ts";
import { footer, header, pagesFor } from "../../reader/paging.ts";
import { READER_PARAGRAPH } from "../../reader/paragraph.ts";
import { cleanEnv } from "../spawn.ts";
import { canonicalTmpdir } from "../testing/tmp.ts";
import { installShims, mergeShimEnv, type InstalledShims } from "./install.ts";
import { killRecorded } from "./survivors.ts";

const serverScript = fileURLToPath(
  new URL("../../reader/server.ts", import.meta.url),
);
const lanes: Lane[] = ["claude", "codex", "copilot"];

// 1,000 lines of 71 bytes: several pages on every lane.
const target = Array.from(
  { length: 1000 },
  (_, i) => `line ${String(i).padStart(6, "0")} ${"x".repeat(58)}`,
).join("\n");
const files: Record<string, string> = {
  "prompt.md": "the prompt\n",
  "skills/demo/SKILL.md": target,
  "_eval/bank.md": "## happy\n\nbank\n",
  "_eval/rubric.md": "rubric\n",
  "other.md": "not required\n",
};
// The required set, written out rather than taken from the engine.
const required = ["skills/demo/SKILL.md", "_eval/bank.md", "_eval/rubric.md"];
const prompt =
  "Run the evaluation.\n" +
  "Target: skills/demo/SKILL.md - read it in full first\n" +
  "Pinned scenario bank: _eval/bank.md\n" +
  "Rubric: _eval/rubric.md\n" +
  READER_PARAGRAPH;

const pageCount = (path: string, pageBytes: number) =>
  pagesFor(Buffer.from(files[path]!), Buffer.byteLength(path), pageBytes)
    .length;

interface Setup {
  base: string;
  root: string;
  log: string;
  config: string;
  records: string;
}

function setup(
  t: TestContext,
  rootName = "stage",
  fileSet: Record<string, string> = files,
): Setup {
  const base = mkdtempSync(join(canonicalTmpdir(), "agentics-shim-reader-"));
  t.after(() =>
    rmSync(base, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );
  const root = join(base, rootName);
  for (const [path, text] of Object.entries(fileSet)) {
    const file = join(root, ...path.split("/"));
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, text);
  }
  const records = join(base, "records");
  mkdirSync(records);
  return {
    base,
    root,
    log: join(base, "out.reader.jsonl"),
    config: join(base, "out.mcp.json"),
    records,
  };
}

function readerRequest(
  lane: Lane,
  s: Setup,
  pageBytes = readerPageBytes.get(lane)!,
  script = serverScript,
): ProviderRequest {
  return {
    lane,
    model: "m",
    packetDir: s.root,
    promptFile: join(s.root, "prompt.md"),
    artifactWrites: [],
    timeoutMs: 60_000,
    stdout: { path: join(s.base, "stdout"), fd: -1 },
    stderr: { path: join(s.base, "stderr"), fd: -1 },
    reader: {
      script,
      pageBytes,
      log: { path: s.log, fd: -1 },
      mcpConfig: { path: s.config, fd: -1 },
    },
  };
}

/** task-4's argv and MCP config for a reader request. */
function wire(request: ProviderRequest, s: Setup): string[] {
  writeFileSync(s.config, readerMcpConfig(request, s.root));
  return buildArgv(request, process.platform, s.root);
}

interface Output {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

// One installation serves every test: on Windows each one compiles a wrapper.
const installDir = mkdtempSync(
  join(canonicalTmpdir(), "agentics-shim-reader-"),
);
let installed: InstalledShims;
before(async () => {
  installed = await installShims(installDir, {
    env: mergeShimEnv(cleanEnv(), {
      AGENTICS_EVAL_SHIM_DIR: join(installDir, "records"),
    }),
  });
});
after(() =>
  rmSync(installDir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  }),
);

async function runShim(
  lane: Lane,
  s: Setup,
  argv: string[],
  env: Record<string, string> = {},
  stdin: string = prompt,
): Promise<Output> {
  try {
    const child = spawn(
      join(
        installed.binDir,
        process.platform === "win32" ? `${lane}.exe` : lane,
      ),
      argv,
      {
        cwd: s.root,
        env: mergeShimEnv(installed.env, {
          ...env,
          AGENTICS_EVAL_SHIM_DIR: s.records,
        }),
        windowsHide: true,
      },
    );
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    const code = await new Promise<number | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
      child.stdin.end(stdin);
    });
    return {
      code,
      stdout: Buffer.concat(out),
      stderr: Buffer.concat(err).toString(),
    };
  } finally {
    await killRecorded(s.records);
  }
}

/** The pages each path was served, from the reader log's `ok` read lines. */
function served(log: string): Map<string, number[]> {
  const result = new Map<string, number[]>();
  for (const line of readFileSync(log, "utf8").split("\n")) {
    if (!line) continue;
    const entry = JSON.parse(line) as Record<string, unknown>;
    if (entry.tool !== "read_packet_file" || entry.ok !== true) continue;
    const pages = result.get(entry.path as string) ?? [];
    pages.push(entry.page as number);
    result.set(entry.path as string, pages);
  }
  return result;
}

function expectedPages(lane: Lane): Map<string, number[]> {
  const pageBytes = readerPageBytes.get(lane)!;
  return new Map(
    required.map((path) => [
      path,
      Array.from({ length: pageCount(path, pageBytes) }, (_, i) => i + 1),
    ]),
  );
}

function cardOf(lane: Lane, output: Output): Record<string, unknown> {
  return JSON.parse(
    extractProviderOutput(lane, output.stdout).final.toString("utf8"),
  ) as Record<string, unknown>;
}

/** The text of each Copilot `tool.execution_complete` event in stdout. */
function deliveries(stdout: Buffer): string[] {
  return stdout
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, any>)
    .filter((event) => event.type === "tool.execution_complete")
    .map((event) => {
      assert.equal(event.data.success, true);
      return event.data.result.content as string;
    });
}

// Each script and responder gets its own file, so several can be set up at once.
let written = 0;

function scriptEnv(s: Setup, response: Record<string, unknown>) {
  const file = join(s.base, `script-${++written}.json`);
  writeFileSync(
    file,
    JSON.stringify({ rules: [{ match: "", responses: [response] }] }),
  );
  return { AGENTICS_EVAL_SHIM_SCRIPT: file };
}

function responderEnv(s: Setup, result: Record<string, unknown>) {
  const file = join(s.base, `responder-${++written}.mjs`);
  // The module is constant code that reads its result from a sibling JSON file,
  // so no data is ever spliced into generated source.
  writeFileSync(file.replace(/\.mjs$/, ".json"), JSON.stringify(result));
  writeFileSync(
    file,
    `import { readFileSync } from "node:fs";
export default () =>
  JSON.parse(
    readFileSync(new URL(import.meta.url.replace(/\\.mjs$/, ".json")), "utf8"),
  );
`,
  );
  return { AGENTICS_EVAL_SHIM_RESPONDER: file };
}

const timeout = { timeout: 120_000 };

for (const lane of lanes) {
  test(
    `${lane}: the shim reads every page of the required set through the reader`,
    timeout,
    async (t) => {
      const s = setup(t);
      const output = await runShim(lane, s, wire(readerRequest(lane, s), s));
      assert.equal(output.stderr, "");
      assert.equal(output.code, 0);
      assert.equal(cardOf(lane, output).provider, lane);
      assert.deepEqual(served(s.log), expectedPages(lane));
      assert.ok(
        pageCount("skills/demo/SKILL.md", readerPageBytes.get(lane)!) > 1,
      );
      const log = readFileSync(s.log, "utf8");
      assert.match(log.split("\n")[0]!, /"tool":"start"/);
      assert.match(log, /"tool":"list_packet_files","ok":true/);
      checkCoverage(lane, log, required, s.log);
    },
  );

  test(
    `${lane}: skipPage in script mode leaves exactly that page unread`,
    timeout,
    async (t) => {
      const s = setup(t);
      const output = await runShim(
        lane,
        s,
        wire(readerRequest(lane, s), s),
        scriptEnv(s, {
          mode: "card",
          skipPage: { path: "skills/demo/SKILL.md", page: 2 },
        }),
      );
      assert.equal(output.stderr, "");
      assert.equal(output.code, 0);
      const expected = expectedPages(lane);
      expected.set(
        "skills/demo/SKILL.md",
        expected.get("skills/demo/SKILL.md")!.filter((page) => page !== 2),
      );
      assert.deepEqual(served(s.log), expected);
      assert.throws(
        () => checkCoverage(lane, readFileSync(s.log, "utf8"), required, s.log),
        /did not read skills\/demo\/SKILL\.md in full: .*missing 2$/,
      );
    },
  );

  test(
    `${lane}: skipPage from a responder leaves exactly that page unread`,
    timeout,
    async (t) => {
      const s = setup(t);
      const output = await runShim(
        lane,
        s,
        wire(readerRequest(lane, s), s),
        responderEnv(s, {
          text: "answer",
          skipPage: { path: "_eval/rubric.md", page: 1 },
        }),
      );
      assert.equal(output.stderr, "");
      assert.equal(output.code, 0);
      const expected = expectedPages(lane);
      expected.delete("_eval/rubric.md");
      assert.deepEqual(served(s.log), expected);
    },
  );

  test(
    `${lane}: without reader wiring the shim starts no reader`,
    timeout,
    async (t) => {
      const s = setup(t);
      const { reader: _, ...plain } = readerRequest(lane, s);
      const output = await runShim(lane, s, buildArgv(plain, process.platform));
      assert.equal(output.stderr, "");
      assert.equal(output.code, 0);
      assert.equal(existsSync(s.log), false);
      assert.equal(existsSync(s.config), false);
      assert.deepEqual(deliveries(output.stdout), []);
      assert.equal(cardOf(lane, output).provider, lane);
    },
  );

  test(
    `${lane}: a reader that refuses to start still gets the card written`,
    timeout,
    async (t) => {
      const s = setup(t);
      // The file list fits, but no content budget does.
      const output = await runShim(
        lane,
        s,
        wire(readerRequest(lane, s, 1100), s),
      );
      assert.equal(output.code, 0);
      assert.equal(output.stderr, "");
      assert.equal(cardOf(lane, output).provider, lane);
      assert.equal(existsSync(s.log), false);
      assert.deepEqual(deliveries(output.stdout), []);
    },
  );
}

test(
  "copilot: each read page is delivered as a tool.execution_complete event before the answer",
  timeout,
  async (t) => {
    const s = setup(t);
    const output = await runShim(
      "copilot",
      s,
      wire(readerRequest("copilot", s), s),
    );
    assert.equal(output.code, 0);
    const results = deliveries(output.stdout);
    const pages = expectedPages("copilot");
    const total = [...pages.values()].reduce((n, list) => n + list.length, 0);
    assert.equal(results.length, total);
    for (const [path, list] of pages)
      for (const k of list) {
        const n = list.length;
        const prefix =
          header(path, k, n, 0, 0, 0, "").split(", bytes")[0] + ",";
        assert.ok(
          results.some(
            (text) =>
              text.split("\n").some((line) => line.startsWith(prefix)) &&
              text.includes(footer(k, n)),
          ),
          `${path} page ${k} of ${n} was delivered`,
        );
      }
    // The events come before the answer, and the engine still finds the card.
    const lines = output.stdout.toString("utf8").split("\n").filter(Boolean);
    const kinds = lines.map((line) => JSON.parse(line).type as string);
    assert.deepEqual(kinds, [
      ...Array(total).fill("tool.execution_complete"),
      "assistant.message",
      "result",
    ]);
    assert.equal(cardOf("copilot", output).provider, "copilot");
  },
);

test(
  "copilot: a skipped page gets no event and suppressDelivery drops exactly one",
  timeout,
  async (t) => {
    const s = setup(t);
    const output = await runShim(
      "copilot",
      s,
      wire(readerRequest("copilot", s), s),
      responderEnv(s, {
        text: "answer",
        skipPage: { path: "skills/demo/SKILL.md", page: 1 },
        suppressDelivery: { path: "skills/demo/SKILL.md", page: 3 },
      }),
    );
    assert.equal(output.code, 0);
    assert.equal(output.stderr, "");
    const n = pageCount(
      "skills/demo/SKILL.md",
      readerPageBytes.get("copilot")!,
    );
    const delivered = deliveries(output.stdout)
      .map((text) => /^\[packet-reader\] (\S+) page (\d+) of/.exec(text)!)
      .filter((m) => m[1] === "skills/demo/SKILL.md")
      .map((m) => Number(m[2]));
    assert.deepEqual(
      delivered,
      Array.from({ length: n }, (_, i) => i + 1).filter(
        (k) => k !== 1 && k !== 3,
      ),
    );
    // The suppressed page was still read.
    assert.ok(served(s.log).get("skills/demo/SKILL.md")!.includes(3));
  },
);

test(
  "codex: a staged root whose path holds a quote is parsed from the TOML basic string",
  timeout,
  async (t) => {
    const s = setup(t, "stage O'B");
    const argv = wire(readerRequest("codex", s), s);
    const escapedRoot = JSON.stringify(s.root);
    assert.ok(
      argv.some(
        (arg) =>
          arg.startsWith("mcp_servers.packet={") && arg.includes(escapedRoot),
      ),
    );
    const output = await runShim("codex", s, argv);
    assert.equal(output.stderr, "");
    assert.equal(output.code, 0);
    assert.deepEqual(served(s.log), expectedPages("codex"));
  },
);

test(
  "a prompt whose target, bank and rubric paths contain spaces is read in full, as the engine requires",
  timeout,
  async (t) => {
    const spaced = {
      "skills/my skill/SKILL.md": "skill\n",
      "scenario banks/demo.md": "## happy\n\nbank\n",
      "_eval/my rubric.md": "rubric\n",
    };
    const s = setup(t, "stage", { "prompt.md": "the prompt\n", ...spaced });
    const spacedPrompt =
      "Run the evaluation.\n" +
      "Target: skills/my skill/SKILL.md - read it in full first\n" +
      "Pinned scenario bank: scenario banks/demo.md\n" +
      "Rubric: _eval/my rubric.md\n" +
      READER_PARAGRAPH;
    const output = await runShim(
      "claude",
      s,
      wire(readerRequest("claude", s), s),
      {},
      spacedPrompt,
    );
    assert.equal(output.stderr, "");
    assert.equal(output.code, 0);
    assert.deepEqual(
      [...served(s.log).keys()].sort(),
      Object.keys(spaced).sort(),
    );
    checkCoverage(
      "claude",
      readFileSync(s.log, "utf8"),
      requiredSet(spacedPrompt),
      s.log,
    );
  },
);

/** A Claude config naming a fake reader that starts, then misbehaves. */
function fakeReader(s: Setup, body: string): string[] {
  const script = join(s.base, "fake-reader.mjs");
  writeFileSync(
    script,
    `import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize")
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } }) + "\\n");
  else { ${body} }
});
`,
  );
  const request = readerRequest("claude", s);
  writeFileSync(
    s.config,
    JSON.stringify({
      mcpServers: {
        packet: { type: "local", command: process.execPath, args: [script] },
      },
    }),
  );
  return buildArgv(request, process.platform, s.root);
}

test(
  "a reader that started and then exits non-zero makes the shim exit 70",
  timeout,
  async (t) => {
    const s = setup(t);
    const output = await runShim(
      "claude",
      s,
      fakeReader(s, "process.exit(3);"),
    );
    assert.equal(output.code, 70);
    assert.equal(output.stdout.length, 0);
    assert.match(output.stderr, /^shim reader failed/);
  },
);

test(
  "a reader that started and then hangs makes the shim exit 70",
  timeout,
  async (t) => {
    const s = setup(t);
    const output = await runShim("claude", s, fakeReader(s, "/* no reply */"));
    assert.equal(output.code, 70);
    assert.equal(output.stdout.length, 0);
    assert.match(output.stderr, /^shim reader failed/);
  },
);

test(
  "a malformed skipPage or suppressDelivery is refused in both modes",
  timeout,
  async (t) => {
    const s = setup(t);
    const argv = wire(readerRequest("copilot", s), s);
    for (const env of [
      scriptEnv(s, { mode: "card", skipPage: { path: "a", page: 0 } }),
      scriptEnv(s, { mode: "card", suppressDelivery: { path: "a" } }),
      responderEnv(s, { skipPage: { path: "", page: 1 } }),
      responderEnv(s, { suppressDelivery: { path: "a", page: 1, x: 1 } }),
    ]) {
      const output = await runShim("copilot", s, argv, env);
      assert.equal(output.code, 70);
      assert.equal(output.stdout.length, 0);
      assert.equal(existsSync(s.log), false);
    }
  },
);
