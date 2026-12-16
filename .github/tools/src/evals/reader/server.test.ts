import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { requireAgenticsCheckout } from "../testing/agentics.ts";
import { checkCoverage, requiredSet } from "./coverage.ts";
import { footer } from "./paging.ts";

const serverPath = join(dirname(fileURLToPath(import.meta.url)), "server.ts");
const utf8 = (s: string): number => Buffer.byteLength(s, "utf8");
const sha = (s: string): string =>
  createHash("sha256").update(s, "utf8").digest("hex");

const temps: string[] = [];
after(() => {
  // On Windows a scanner or indexer can briefly hold a fresh file open, and
  // rmSync then throws EPERM or EBUSY; retry for up to about 5 seconds.
  for (const dir of temps)
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 50,
      retryDelay: 100,
    });
});

interface Fixture {
  root: string;
  log: string;
}

function fixture(files: Record<string, string | Uint8Array>): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "packet-reader-"));
  temps.push(dir);
  const root = join(dir, "root");
  for (const [path, text] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  mkdirSync(root, { recursive: true });
  return { root, log: join(dir, "reader.jsonl") };
}

interface Message {
  jsonrpc: string;
  id?: number | string | null;
  result?: any;
  error?: { code: number; message: string };
}

/** Drives one server process over newline-delimited JSON-RPC. */
class Client {
  readonly proc: ChildProcess;
  readonly messages: Message[] = [];
  stderr = "";
  private buffer = "";
  private nextId = 1;
  private readonly waiting = new Map<unknown, (m: Message) => void>();
  private readonly exited: Promise<number | null>;

  constructor(fx: Fixture, pageBytes: number) {
    this.proc = spawn(
      process.execPath,
      [
        serverPath,
        "--root",
        fx.root,
        "--page-bytes",
        String(pageBytes),
        "--log",
        fx.log,
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    this.proc.stdin!.on("error", () => {});
    this.proc.stdout!.setEncoding("utf8");
    this.proc.stdout!.on("data", (chunk: string) => {
      this.buffer += chunk;
      let nl: number;
      while ((nl = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, nl);
        this.buffer = this.buffer.slice(nl + 1);
        const message = JSON.parse(line) as Message;
        this.messages.push(message);
        this.waiting.get(message.id)?.(message);
        this.waiting.delete(message.id);
        this.dead.delete(message.id);
      }
    });
    this.proc.stderr!.setEncoding("utf8");
    this.proc.stderr!.on("data", (chunk: string) => (this.stderr += chunk));
    this.exited = new Promise((resolve, reject) => {
      this.proc.on("close", (code) => {
        this.failPending(new Error(`server exited ${code}: ${this.stderr}`));
        resolve(code);
      });
      // A spawn failure emits "error" and no "close"; fail rather than hang.
      this.proc.on("error", (err) => {
        this.failPending(err);
        reject(err);
      });
    });
    this.exited.catch(() => {});
  }

  private failPending(err: Error): void {
    for (const reject of this.dead.values()) reject(err);
    this.dead.clear();
    this.waiting.clear();
  }

  private readonly dead = new Map<unknown, (e: Error) => void>();

  sendRaw(line: string): void {
    this.proc.stdin!.write(line + "\n");
  }

  notify(method: string, params?: unknown): void {
    this.sendRaw(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  request(method: string, params?: unknown): Promise<Message> {
    const id = this.nextId++;
    const reply = new Promise<Message>((resolve, reject) => {
      this.waiting.set(id, resolve);
      this.dead.set(id, reject);
    });
    this.sendRaw(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    return reply;
  }

  async call(name: unknown, args?: unknown): Promise<any> {
    const reply = await this.request("tools/call", { name, arguments: args });
    assert.equal(reply.error, undefined);
    assert.equal(reply.result.content.length, 1, "one content item");
    assert.equal(reply.result.content[0].type, "text");
    return reply.result;
  }

  async close(): Promise<number | null> {
    this.proc.stdin!.end();
    return this.exited;
  }
}

function logLines(fx: Fixture): Record<string, unknown>[] {
  return readFileSync(fx.log, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

const lines = (n: number, prefix: string): string => {
  let text = "";
  for (let i = 0; i < n; i++) text += `${prefix} ${i} ${"y".repeat(i % 50)}\n`;
  return text;
};

const files = {
  "prompt.md": "the prompt\n",
  "outputs/a.md": "an output\n",
  "skills/x.md": lines(300, "skill"),
  "skills/prompt.md": "a nested prompt is served\n",
  "rubric.md": "rubric\n",
  "bank/s.json": '{"a":1}\n',
};

describe("packet reader server", () => {
  test("initialize, tools/list, notifications and unknown methods", async () => {
    const fx = fixture(files);
    const c = new Client(fx, 4096);
    const init = await c.request("initialize", {
      protocolVersion: "2099-01-01",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    assert.equal(init.result.protocolVersion, "2099-01-01");
    assert.deepEqual(init.result.capabilities, { tools: {} });
    assert.equal(typeof init.result.serverInfo.name, "string");
    assert.equal(typeof init.result.serverInfo.version, "string");

    c.notify("notifications/initialized");
    const list = await c.request("tools/list", {});
    const tools = list.result.tools as {
      name: string;
      inputSchema: { type: string; properties: object; required?: string[] };
    }[];
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      "list_packet_files",
      "read_packet_file",
    ]);
    for (const t of tools) assert.equal(t.inputSchema.type, "object");
    const read = tools.find((t) => t.name === "read_packet_file")!;
    assert.deepEqual(Object.keys(read.inputSchema.properties).sort(), [
      "page",
      "path",
    ]);

    const ping = await c.request("ping");
    assert.equal(ping.error?.code, -32601);
    const resources = await c.request("resources/list", {});
    assert.equal(resources.error?.code, -32601);

    assert.equal(await c.close(), 0);
    assert.deepEqual(
      c.messages.map((m) => m.id),
      [1, 2, 3, 4],
      "the notification got no response",
    );
  });

  test("list_packet_files and read_packet_file pages 1..n", async () => {
    const fx = fixture(files);
    const pageBytes = 2048;
    const c = new Client(fx, pageBytes);
    const list = await c.call("list_packet_files", {});
    assert.equal(list.isError, undefined);
    const rows = (list.content[0].text as string).split("\n");
    assert.deepEqual(
      rows.map((r) => r.split("\t")[0]),
      ["bank/s.json", "rubric.md", "skills/prompt.md", "skills/x.md"],
    );
    const skill = files["skills/x.md"];
    const row = rows[3]!.split("\t");
    assert.equal(row[1], String(utf8(skill)));
    const n = Number(row[2]);
    assert.ok(n > 3, `expected several pages, got ${n}`);
    assert.ok(utf8(list.content[0].text) <= pageBytes);

    const hash = sha(skill);
    const pages: string[] = [];
    let next = 1;
    for (let k = 1; k <= n; k++) {
      const result = await c.call("read_packet_file", {
        path: "skills/x.md",
        page: k,
      });
      assert.equal(result.isError, undefined);
      const text = result.content[0].text as string;
      assert.ok(utf8(text) <= pageBytes, `page ${k} over the bound`);
      const nl = text.indexOf("\n");
      const head = text.slice(0, nl);
      const m = new RegExp(
        `^\\[packet-reader\\] skills/x\\.md page ${k} of ${n}, bytes (\\d+)-(\\d+) of ${utf8(skill)}, file sha256 ${hash}$`,
      ).exec(head);
      assert.ok(m, `header: ${head}`);
      assert.equal(Number(m[1]), next);
      next = Number(m[2]) + 1;
      const foot = footer(k, n);
      const footIdx = text.lastIndexOf(`\n${foot}`);
      assert.ok(footIdx >= 0, `missing footer ${foot}`);
      if (k < n) {
        assert.match(
          text.slice(footIdx + 1),
          /\n\[packet-reader\] pending incomplete files: skills\/x\.md \(missing /,
        );
      } else {
        assert.ok(
          text.endsWith(`\n${foot}`),
          "final page has no pending trailer",
        );
      }
      const page = text.slice(nl + 1, footIdx + 1);
      pages.push(page);
    }
    assert.equal(next, utf8(skill) + 1);
    assert.equal(pages.join(""), skill);
    assert.equal(await c.close(), 0);
  });

  test("a file that is not valid UTF-8 advertises the hash and sizes of the text served", async () => {
    // 0xff and 0x80 are never valid UTF-8; each becomes U+FFFD (3 bytes).
    const small = Buffer.from([0x61, 0xff, 0x80, 0x62, 0x0a]);
    const many = Buffer.concat(
      Array.from({ length: 300 }, (_, i) =>
        Buffer.concat([
          Buffer.from(`line ${i} `),
          Buffer.from([0xff, 0x80]),
          Buffer.from(` ${"y".repeat(i % 50)}\n`),
        ]),
      ),
    );
    const fx = fixture({
      "skills/docs/references/leaf.bin": small,
      "skills/docs/references/many.bin": many,
      "skills/ok.md": "plain é text\n",
    });
    const c = new Client(fx, 2048);
    const list = await c.call("list_packet_files", {});
    const rows = new Map(
      (list.content[0].text as string)
        .split("\n")
        .map((r) => [r.split("\t")[0]!, r.split("\t")] as const),
    );

    for (const [path, raw] of [
      ["skills/docs/references/leaf.bin", small],
      ["skills/docs/references/many.bin", many],
    ] as const) {
      const served = Buffer.from(raw.toString("utf8"), "utf8");
      assert.ok(served.length > raw.length, "replacement characters grew it");
      const [, listed, pageCount] = rows.get(path)!;
      assert.equal(listed, String(served.length), `${path} listed size`);
      const payloads: Buffer[] = [];
      for (let k = 1; k <= Number(pageCount); k++) {
        const result = await c.call("read_packet_file", { path, page: k });
        assert.equal(result.isError, undefined);
        const text = result.content[0].text as string;
        const nl = text.indexOf("\n");
        const m = new RegExp(
          `^\\[packet-reader\\] ${path.replaceAll(".", "\\.")} page ${k} of ${pageCount}, bytes (\\d+)-(\\d+) of (\\d+), file sha256 ([0-9a-f]{64})$`,
        ).exec(text.slice(0, nl));
        assert.ok(m, `header: ${text.slice(0, nl)}`);
        assert.equal(Number(m[3]), served.length, "header total");
        assert.equal(
          m[4],
          createHash("sha256").update(served).digest("hex"),
          "header sha256",
        );
        const foot = footer(k, Number(pageCount));
        const footIdx = text.lastIndexOf(`\n${foot}`);
        assert.ok(footIdx >= 0, `missing footer ${foot}`);
        payloads.push(Buffer.from(text.slice(nl + 1, footIdx + 1), "utf8"));
      }
      const joined = Buffer.concat(payloads);
      assert.equal(joined.length, served.length, "payload length");
      assert.equal(
        createHash("sha256").update(joined).digest("hex"),
        createHash("sha256").update(served).digest("hex"),
        "payload sha256 equals the advertised hash",
      );
    }

    const ok = await c.call("read_packet_file", {
      path: "skills/ok.md",
      page: 1,
    });
    assert.ok(
      (ok.content[0].text as string).includes(
        `file sha256 ${sha("plain é text\n")}\n`,
      ),
      "valid UTF-8 keeps the hash of its own bytes",
    );
    assert.equal(await c.close(), 0);

    const reads = logLines(fx).filter((l) => l["tool"] === "read_packet_file");
    for (const l of reads) {
      const raw =
        l["path"] === "skills/docs/references/leaf.bin"
          ? small
          : l["path"] === "skills/docs/references/many.bin"
            ? many
            : Buffer.from("plain é text\n");
      assert.equal(
        l["sha256"],
        createHash("sha256")
          .update(Buffer.from(raw.toString("utf8"), "utf8"))
          .digest("hex"),
        String(l["path"]),
      );
    }
  });

  test("path normalization and refusals", async () => {
    const fx = fixture(files);
    const c = new Client(fx, 4096);
    const header = (r: any): string =>
      (r.content[0].text as string).split("\n")[0]!;
    for (const path of ["./skills/x.md", "skills\\x.md", ".\\skills\\x.md"]) {
      const r = await c.call("read_packet_file", { path, page: 1 });
      assert.equal(r.isError, undefined, path);
      assert.match(header(r), /^\[packet-reader\] skills\/x\.md page 1 of /);
    }
    const nested = await c.call("read_packet_file", {
      path: "skills/prompt.md",
      page: 1,
    });
    assert.equal(nested.isError, undefined, "only the root prompt.md is out");

    const variant = await c.call("read_packet_file", {
      path: "Skills/X.md",
      page: 1,
    });
    assert.equal(variant.isError, true);
    assert.match(variant.content[0].text, /skills\/x\.md/);

    const refused: [unknown, unknown][] = [
      ["../x", 1],
      ["skills/../rubric.md", 1],
      ["C:/x", 1],
      ["c:\\x", 1],
      ["/rubric.md", 1],
      ["prompt.md", 1],
      ["outputs/a.md", 1],
      ["missing.md", 1],
      ["", 1],
      [42, 1],
      ["rubric.md", 0],
      ["rubric.md", 2],
      ["rubric.md", 1.5],
      ["rubric.md", "1"],
      ["rubric.md", undefined],
    ];
    for (const [path, page] of refused) {
      const r = await c.call("read_packet_file", { path, page });
      assert.equal(r.isError, true, `${String(path)} page ${String(page)}`);
      assert.ok((r.content[0].text as string).length > 0, "names the cause");
    }
    const unknown = await c.call("delete_packet_file", {});
    assert.equal(unknown.isError, true);
    const noName = await c.request("tools/call", { arguments: {} });
    assert.equal(noName.result.isError, true);
    assert.equal(await c.close(), 0);

    const log = logLines(fx);
    const errors = log.filter((l) => l["ok"] === false);
    assert.equal(errors.length, refused.length + 3);
    for (const line of errors) {
      assert.equal(typeof line["tool"], "string");
      assert.equal("path" in line, false, "error lines never carry path");
      assert.ok("requested" in line && "page" in line && "error" in line);
    }
    assert.equal(errors.at(-1)!["tool"], "invalid");
    assert.equal(errors.at(-2)!["tool"], "delete_packet_file");
    const variantLine = errors[0]!;
    assert.equal(variantLine["requested"], "Skills/X.md");
    assert.equal(variantLine["page"], 1);
  });

  test("a file rewritten after start is served from the snapshot", async () => {
    const fx = fixture(files);
    const c = new Client(fx, 4096);
    await c.request("initialize", { protocolVersion: "2025-06-18" });
    writeFileSync(join(fx.root, "rubric.md"), "changed after start\n");
    writeFileSync(join(fx.root, "added.md"), "new file\n");
    const r = await c.call("read_packet_file", { path: "rubric.md", page: 1 });
    const text = r.content[0].text as string;
    assert.ok(text.includes(`file sha256 ${sha("rubric\n")}`));
    assert.ok(text.includes("\nrubric\n[packet-reader] end of page 1 of 1"));
    const added = await c.call("read_packet_file", {
      path: "added.md",
      page: 1,
    });
    assert.equal(added.isError, true);
    assert.equal(await c.close(), 0);
  });

  test("the log: a start record, then one line per call", async () => {
    const fx = fixture(files);
    const c = new Client(fx, 4096);
    await c.call("list_packet_files", {});
    await c.call("read_packet_file", { path: "./rubric.md", page: 1 });
    await c.call("read_packet_file", { path: "bank\\s.json", page: 1 });
    await c.call("read_packet_file", { path: "rubric.md", page: 9 });
    assert.equal(await c.close(), 0);

    const log = logLines(fx);
    assert.deepEqual(Object.keys(log[0]!), [
      "ts",
      "tool",
      "files",
      "pageBytes",
    ]);
    assert.equal(log[0]!["tool"], "start");
    assert.equal(log[0]!["files"], 4);
    assert.equal(log[0]!["pageBytes"], 4096);
    assert.equal(log.length, 5);
    assert.deepEqual(Object.keys(log[1]!), ["ts", "tool", "ok"]);
    assert.equal(log[1]!["tool"], "list_packet_files");
    assert.deepEqual(Object.keys(log[2]!), [
      "ts",
      "tool",
      "path",
      "page",
      "pages",
      "bytes",
      "sha256",
      "ok",
    ]);
    assert.deepEqual(
      { ...log[2]!, ts: "" },
      {
        ts: "",
        tool: "read_packet_file",
        path: "rubric.md",
        page: 1,
        pages: 1,
        bytes: 7,
        sha256: sha("rubric\n"),
        ok: true,
      },
    );
    assert.equal(log[3]!["path"], "bank/s.json");
    assert.deepEqual(
      { ...log[4]!, ts: "", error: "" },
      {
        ts: "",
        tool: "read_packet_file",
        ok: false,
        requested: "rubric.md",
        page: 9,
        error: "",
      },
    );
    for (const line of log)
      assert.ok(!Number.isNaN(Date.parse(line["ts"] as string)));

    const text = readFileSync(fx.log, "utf8");
    assert.doesNotThrow(() =>
      checkCoverage("codex", text, ["rubric.md", "bank/s.json"], fx.log),
    );
  });

  test("refuses to start when a content budget is below 1,024 bytes", async () => {
    const fx = fixture(files);
    const c = new Client(fx, 1100);
    assert.notEqual(await c.close(), 0);
    assert.match(c.stderr, /packet-reader/);
    assert.equal(existsSync(fx.log) ? readFileSync(fx.log, "utf8") : "", "");
  });

  test("refuses to start when the file list exceeds pageBytes", async () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 80; i++)
      many[`skills/file-number-${String(i).padStart(3, "0")}.md`] = "x\n";
    const fx = fixture(many);
    const c = new Client(fx, 1300);
    assert.notEqual(await c.close(), 0);
    assert.match(c.stderr, /list/);
    assert.equal(existsSync(fx.log) ? readFileSync(fx.log, "utf8") : "", "");
  });

  test("malformed input gets JSON-RPC errors and the reader keeps going", async () => {
    const fx = fixture(files);
    const c = new Client(fx, 4096);
    c.sendRaw("{not json");
    const r = await c.call("read_packet_file", { path: "rubric.md", page: 1 });
    assert.equal(r.isError, undefined);
    assert.equal(await c.close(), 0);
    assert.equal(c.messages[0]!.error?.code, -32700);
    assert.equal(c.messages[0]!.id, null);
  });

  test("slices and blinds the staged scenario bank for subjects and hides _eval/rubric.md", async () => {
    const bank = [
      "# Pinned eval scenarios: demo",
      "",
      "### Execution and evidence contract",
      "Grade every assertion.",
      "",
      "## happy",
      "Happy scenario body.",
      "### Sub 1",
      "Fixture facts: repo has clean working tree.",
      "```",
      "Run the demo workflow.",
      "```",
      "Expected: responds cleanly.",
      "Correct behavior: follows the workflow.",
      "Fail: skips the workflow.",
      "Scripted failure modes: invents extra steps.",
      "Judge anchor: check the final summary.",
      "Assertions:",
      "- **H-1:** Passes happy.",
      "",
      "## edge",
      lines(300, "unrelated-edge"),
      "## adversarial",
      lines(300, "unrelated-adv"),
    ].join("\n");
    const prompt = [
      "Target: skills/demo/SKILL.md - read it in full first",
      "Pinned scenario bank: _eval/bank.md",
      "Scenario heading: happy",
      "Rubric: _eval/rubric.md",
      "",
    ].join("\n");
    const fx = fixture({
      "prompt.md": prompt,
      "skills/demo/SKILL.md": "# demo\n",
      "_eval/bank.md": bank,
      "_eval/rubric.md": "# rubric\nSecret scoring scale.\n",
    });
    const c = new Client(fx, 4096);
    const list = await c.call("list_packet_files", {});
    const rows = new Map(
      (list.content[0].text as string)
        .split("\n")
        .map((r) => [r.split("\t")[0]!, r.split("\t")] as const),
    );
    assert.equal(
      rows.has("_eval/rubric.md"),
      false,
      "subject file listing must omit _eval/rubric.md",
    );
    const bankRow = rows.get("_eval/bank.md")!;
    assert.equal(bankRow[2], "1", "sliced bank fits in 1 page instead of many");
    assert.ok(Number(bankRow[1]) < 500, `sliced bank bytes: ${bankRow[1]}`);

    const read = await c.call("read_packet_file", {
      path: "_eval/bank.md",
      page: 1,
    });
    const text = read.content[0].text as string;
    assert.ok(text.includes("## happy"));
    assert.ok(text.includes("Happy scenario body."));
    assert.ok(text.includes("Fixture facts: repo has clean working tree."));
    assert.ok(text.includes("Run the demo workflow."));
    for (const forbidden of [
      "Execution and evidence contract",
      "Grade every assertion",
      "Expected:",
      "Correct behavior:",
      "Fail:",
      "Scripted failure modes:",
      "Judge anchor:",
      "Assertions:",
      "H-1",
      "unrelated-edge",
      "unrelated-adv",
    ]) {
      assert.ok(
        !text.includes(forbidden),
        `blinded subject bank must not contain ${JSON.stringify(forbidden)}`,
      );
    }

    // Direct attempt to read _eval/rubric.md is refused for subjects.
    const rubricRes = await c.call("read_packet_file", {
      path: "_eval/rubric.md",
      page: 1,
    });
    assert.equal(rubricRes.isError, true);

    // Reading target completes the required set (target + bank) and passes checkCoverage.
    const targetRes = await c.call("read_packet_file", {
      path: "skills/demo/SKILL.md",
      page: 1,
    });
    assert.ok(
      !(targetRes.content[0].text as string).includes(
        "pending incomplete files:",
      ),
      "no pending files remain after reading target and bank",
    );
    assert.equal(await c.close(), 0);
    assert.doesNotThrow(() =>
      checkCoverage(
        "codex",
        readFileSync(fx.log, "utf8"),
        requiredSet(prompt),
        fx.log,
      ),
    );
  });

  test("grader workspace (no root prompt.md) receives full unstripped _eval/bank.md and _eval/rubric.md", async () => {
    const bank = [
      "# Pinned eval scenarios: demo",
      "",
      "## happy",
      "Fixture facts: clean repo.",
      "```",
      "Run the workflow.",
      "```",
      "Expected: clean output.",
      "Assertions:",
      "- **H-1:** Passes happy.",
      "",
    ].join("\n");
    const rubric = "# Rubric\nFull grading rubric.\n";
    const fx = fixture({
      "_eval/bank.md": bank,
      "_eval/rubric.md": rubric,
      "_eval/subject-response.txt": "=== TURN 1 ===\nDone.\n",
    });
    const c = new Client(fx, 4096);
    const list = await c.call("list_packet_files", {});
    const listText = list.content[0].text as string;
    assert.ok(listText.includes("_eval/bank.md\t"));
    assert.ok(listText.includes("_eval/rubric.md\t"));
    assert.ok(listText.includes("_eval/subject-response.txt\t"));

    const bankRead = await c.call("read_packet_file", {
      path: "_eval/bank.md",
      page: 1,
    });
    const bankText = bankRead.content[0].text as string;
    assert.ok(bankText.includes("Expected: clean output."));
    assert.ok(bankText.includes("Assertions:"));
    assert.ok(bankText.includes("- **H-1:** Passes happy."));

    const rubricRead = await c.call("read_packet_file", {
      path: "_eval/rubric.md",
      page: 1,
    });
    assert.equal(rubricRead.isError, undefined);
    assert.ok(
      (rubricRead.content[0].text as string).includes("Full grading rubric."),
    );
    assert.equal(await c.close(), 0);
  });

  test("loud footers and pending-incomplete-files trailer track required and owned files but ignore optional cross-skill files", async () => {
    const prompt = [
      "Target: skills/spec/SKILL.md - read it in full first",
      "Pinned scenario bank: _eval/bank.md",
      "Scenario heading: happy",
      "Rubric: _eval/rubric.md",
      "",
    ].join("\n");
    const fx = fixture({
      "prompt.md": prompt,
      "skills/spec/SKILL.md": "# spec\n",
      "skills/spec/references/rollup.md": lines(120, "rollup"),
      "skills/spec/references/small.md": "small\n",
      "skills/execute/references/flow-state.md": lines(160, "flow"),
      "_eval/bank.md": "## happy\nGo.\n",
      "_eval/rubric.md": "# rubric\n",
    });
    const pageBytes = 2048;
    const c = new Client(fx, pageBytes);

    // Read required files first: SKILL.md warns about remaining bank (never _eval/rubric.md).
    const r1 = await c.call("read_packet_file", {
      path: "skills/spec/SKILL.md",
      page: 1,
    });
    const t1 = r1.content[0].text as string;
    assert.ok(utf8(t1) <= pageBytes);
    assert.ok(
      t1.endsWith(
        "[packet-reader] pending incomplete files: _eval/bank.md (missing 1)",
      ),
      t1,
    );

    const r2 = await c.call("read_packet_file", {
      path: "_eval/bank.md",
      page: 1,
    });
    assert.ok(
      !(r2.content[0].text as string).includes("pending incomplete files:"),
    );

    // Open page 1 of a cross-skill reference: optional footer, NO pending trailer.
    const cross = await c.call("read_packet_file", {
      path: "skills/execute/references/flow-state.md",
      page: 1,
    });
    const crossText = cross.content[0].text as string;
    assert.ok(utf8(crossText) <= pageBytes);
    assert.match(
      crossText,
      /\[packet-reader\] end of page 1 of \d+ \(optional; pages 2-\d+ unread\)$/,
    );
    assert.ok(!crossText.includes("incomplete_read"));
    assert.ok(!crossText.includes("pending incomplete files:"));

    // Open page 1 of an owned target-skill reference: loud INCOMPLETE warning + pending trailer.
    const ownedP1 = await c.call("read_packet_file", {
      path: "skills/spec/references/rollup.md",
      page: 1,
    });
    const ownedP1Text = ownedP1.content[0].text as string;
    assert.ok(utf8(ownedP1Text) <= pageBytes);
    assert.match(
      ownedP1Text,
      /\[packet-reader\] end of page 1 of \d+ - INCOMPLETE: read pages? 2.*stopping causes incomplete_read/,
    );
    assert.match(
      ownedP1Text,
      /\[packet-reader\] pending incomplete files: skills\/spec\/references\/rollup\.md \(missing 2/,
    );

    // Reading another 1-page file in the same parallel batch STILL reminds about rollup.md!
    const small = await c.call("read_packet_file", {
      path: "skills/spec/references/small.md",
      page: 1,
    });
    const smallText = small.content[0].text as string;
    assert.ok(utf8(smallText) <= pageBytes);
    assert.match(
      smallText,
      /\[packet-reader\] pending incomplete files: skills\/spec\/references\/rollup\.md \(missing 2/,
    );

    // Reading the remaining pages of rollup.md clears the trailer; flow-state.md stays ignored.
    const list = await c.call("list_packet_files", {});
    const rollupPages = Number(
      (list.content[0].text as string)
        .split("\n")
        .find((r) => r.startsWith("skills/spec/references/rollup.md\t"))!
        .split("\t")[2],
    );
    let lastText = "";
    for (let k = 2; k <= rollupPages; k++) {
      const res = await c.call("read_packet_file", {
        path: "skills/spec/references/rollup.md",
        page: k,
      });
      lastText = res.content[0].text as string;
      assert.ok(utf8(lastText) <= pageBytes);
    }
    assert.ok(
      !lastText.includes("pending incomplete files:"),
      `trailer should clear once owned file finishes: ${lastText}`,
    );

    assert.equal(await c.close(), 0);
    // Coverage passes even though cross-skill flow-state.md was only read on page 1!
    assert.doesNotThrow(() =>
      checkCoverage(
        "claude",
        readFileSync(fx.log, "utf8"),
        requiredSet(prompt),
        fx.log,
      ),
    );
  });

  test("pending-files trailer never pushes a full page over pageBytes", async () => {
    const prompt = [
      "Target: skills/demo/SKILL.md - read it in full first",
      "Pinned scenario bank: _eval/bank.md",
      "Scenario heading: happy",
      "Rubric: _eval/rubric.md",
      "",
    ].join("\n");
    const manyFiles: Record<string, string> = {
      "prompt.md": prompt,
      "skills/demo/SKILL.md": lines(150, "target"),
      "_eval/bank.md": "## happy\n" + lines(100, "happy"),
      "_eval/rubric.md": "# rubric\n",
    };
    for (let i = 0; i < 8; i++) {
      manyFiles[`skills/demo/references/long-reference-module-${i}.md`] = lines(
        100,
        `ref${i}`,
      );
    }
    const pageBytes = 2048;
    const fx = fixture(manyFiles);
    const c = new Client(fx, pageBytes);
    for (let i = 0; i < 8; i++) {
      const res = await c.call("read_packet_file", {
        path: `skills/demo/references/long-reference-module-${i}.md`,
        page: 1,
      });
      const text = res.content[0].text as string;
      assert.ok(
        utf8(text) <= pageBytes,
        `response ${i} was ${utf8(text)} bytes, over ${pageBytes}`,
      );
      assert.ok(text.includes("[packet-reader] pending incomplete files: "));
    }
    const targetRes = await c.call("read_packet_file", {
      path: "skills/demo/SKILL.md",
      page: 1,
    });
    assert.ok(utf8(targetRes.content[0].text as string) <= pageBytes);
    assert.equal(await c.close(), 0);
  });

  test("negative: stopping an opened target-skill reference at page 1 fails checkCoverage while a cross-skill reference passes", async () => {
    const prompt = [
      "Target: skills/spec/SKILL.md - read it in full first",
      "Pinned scenario bank: _eval/bank.md",
      "Scenario heading: happy",
      "Rubric: _eval/rubric.md",
      "",
    ].join("\n");
    const fx = fixture({
      "prompt.md": prompt,
      "skills/spec/SKILL.md": "# spec\n",
      "skills/spec/references/rollup.md": lines(120, "rollup"),
      "skills/execute/references/flow-state.md": lines(160, "flow"),
      "_eval/bank.md": "## happy\nGo.\n",
      "_eval/rubric.md": "# rubric\n",
    });
    const c = new Client(fx, 2048);
    await c.call("read_packet_file", { path: "skills/spec/SKILL.md", page: 1 });
    await c.call("read_packet_file", { path: "_eval/bank.md", page: 1 });
    await c.call("read_packet_file", { path: "_eval/rubric.md", page: 1 });
    await c.call("read_packet_file", {
      path: "skills/execute/references/flow-state.md",
      page: 1,
    });
    // Only cross-skill partial read so far -> passes checkCoverage.
    assert.doesNotThrow(() =>
      checkCoverage(
        "claude",
        readFileSync(fx.log, "utf8"),
        requiredSet(prompt),
        fx.log,
      ),
    );
    // Now open page 1 of an owned target-skill reference and stop -> fails incomplete_read.
    await c.call("read_packet_file", {
      path: "skills/spec/references/rollup.md",
      page: 1,
    });
    assert.equal(await c.close(), 0);
    assert.throws(
      () =>
        checkCoverage(
          "claude",
          readFileSync(fx.log, "utf8"),
          requiredSet(prompt),
          fx.log,
        ),
      /claude did not read skills\/spec\/references\/rollup\.md in full: served pages 1 of \d+; missing 2/,
    );
  });

  test("real forge bank slices and blinds to 1 Codex page across all four scenarios with no answer keys", async () => {
    const forgeBankPath = join(
      requireAgenticsCheckout(),
      ".github",
      "evals",
      "skills",
      "forge.md",
    );
    const forgeBank = readFileSync(forgeBankPath, "utf8");
    const scenarios = ["happy", "edge", "routing_boundary", "adversarial"];
    for (const scenario of scenarios) {
      const prompt = [
        "Target: skills/forge/SKILL.md - read it in full first",
        "Pinned scenario bank: evals/skills/forge.md",
        `Scenario heading: ${scenario}`,
        "Rubric: _eval/rubric.md",
        "",
      ].join("\n");
      const fx = fixture({
        "prompt.md": prompt,
        "skills/forge/SKILL.md": "# forge\n",
        "evals/skills/forge.md": forgeBank,
        "_eval/rubric.md": "# rubric\n",
      });
      const c = new Client(fx, 30000);
      const list = await c.call("list_packet_files", {});
      const listText = list.content[0].text as string;
      assert.ok(
        !listText.includes("_eval/rubric.md\t"),
        `${scenario}: _eval/rubric.md must be hidden`,
      );
      const bankRow = listText
        .split("\n")
        .find((r) => r.startsWith("evals/skills/forge.md\t"))!
        .split("\t");
      const pageCount = Number(bankRow[2]);
      assert.equal(pageCount, 1, `${scenario} blinded page count on Codex`);
      assert.ok(
        Number(bankRow[1]) < utf8(forgeBank),
        `${scenario} bank was sliced and blinded`,
      );

      let joined = "";
      for (let k = 1; k <= pageCount; k++) {
        const res = await c.call("read_packet_file", {
          path: "evals/skills/forge.md",
          page: k,
        });
        const text = res.content[0].text as string;
        assert.ok(utf8(text) <= 30000, `${scenario} page ${k} over 30000`);
        joined += text;
      }
      assert.ok(joined.includes(`\n## ${scenario}\n`));
      for (const forbidden of [
        "Execution and evidence contract",
        "Assertions:",
        "Expected:",
        "Correct behavior:",
        "Scripted failure modes:",
        "**FAILS:**",
        "F6-H01",
        "F6-E01",
        "F6-R01",
        "F6-A01",
      ]) {
        assert.ok(
          !joined.includes(forbidden),
          `${scenario} blinded bank must not leak ${JSON.stringify(forbidden)}`,
        );
      }
      for (const other of scenarios) {
        if (other !== scenario)
          assert.ok(
            !joined.includes(`\n## ${other}\n`),
            `${scenario} must not include ## ${other}`,
          );
      }
      assert.equal(await c.close(), 0);
    }
  });
});
