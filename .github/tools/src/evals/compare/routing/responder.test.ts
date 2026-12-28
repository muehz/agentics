import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { extractProviderOutput } from "../../provider/response.ts";
import { openRoot, type Root } from "../../storage/root.ts";
import { parseQueries } from "../../trigger/queries.ts";
import { readRoster as readTriggerRoster } from "../../trigger/roster.ts";
import type { Invocation } from "../provider/responders.ts";
import { installShims, mergeShimEnv } from "../shims/install.ts";
import { killRecorded } from "../shims/survivors.ts";
import { cleanEnv } from "../spawn.ts";
import { canonicalTmpdir } from "../testing/tmp.ts";
import {
  routingQueryIds,
  writeRoutingFixture,
  type RoutingFixtureOptions,
} from "./fixture.ts";
import respond from "./responder.ts";

// The shim release refuses a record directory below a link, so the scratch
// directory must not inherit one from the temporary directory (/var on macOS).
const scratch = mkdtempSync(
  join(canonicalTmpdir(), "agentics-routing-responder-"),
);
after(() => rmSync(scratch, { recursive: true, force: true }));
let made = 0;
const fresh = (name: string) => {
  const path = join(scratch, `${made++}-${name}`);
  mkdirSync(path, { recursive: true });
  return path;
};

const responderPath = fileURLToPath(new URL("./responder.ts", import.meta.url));

const markersOf = (text: string) =>
  [...text.matchAll(/ROUTE:([A-Za-z0-9_-]+)/g)].map((match) => match[1]);

function prompt(query: string, roster = ["gate", "ops", "review"]): string {
  return JSON.stringify({
    roster: roster.map((name) => ({ name, description: `Does ${name}.` })),
    query,
    instructions: "Select the single best matching skill for this request.",
  });
}

test("the Claude routing shim wraps the selected name only for a schema request", () => {
  const call = invocation(prompt("ROUTE:gate"), "ok");
  assert.deepEqual(respond({ ...call, argv: ["--json-schema", "{}"] }), {
    text: '{"selection":"gate"}',
  });
  assert.deepEqual(respond(call), { text: "gate" });
});

function invocation(
  stdin: string,
  mode: string | undefined,
  lane = "claude",
): Invocation {
  const env: Record<string, string> = {};
  if (mode !== undefined) env.AGENTICS_EVAL_SHIM_MODE = mode;
  return {
    lane,
    argv: [],
    cwd: scratch,
    cwdFiles: [],
    stdin,
    env,
    pid: 1,
    callIndex: 0,
  };
}

const answer = (query: string, mode?: string, lane?: string) =>
  respond(invocation(prompt(query), mode, lane));

describe("answers by the marker", () => {
  test("a skill name or NONE is the text", () => {
    assert.deepEqual(answer("Is this ready? ROUTE:gate"), { text: "gate" });
    assert.deepEqual(answer("Nothing fits. ROUTE:NONE"), { text: "NONE" });
  });

  test("a name absent from the roster is answered as given", () => {
    assert.deepEqual(answer("ROUTE:ghost"), { text: "ghost" });
  });

  test("BAD answers two words, which no selection accepts", () => {
    assert.deepEqual(answer("ROUTE:BAD"), { text: "two words" });
  });

  test("FAIL exits 1 with a fixed stderr", () => {
    assert.deepEqual(answer("ROUTE:FAIL"), {
      exit: 1,
      stderr: "provider failed\n",
    });
  });

  test("HANG delays past any scenario timeout", () => {
    assert.deepEqual(answer("ROUTE:HANG"), { delayMs: 600000 });
  });

  test("DESCENDANT answers NONE and starts a descendant", () => {
    assert.deepEqual(answer("ROUTE:DESCENDANT"), {
      text: "NONE",
      descendant: true,
    });
  });

  test("an unset or empty mode means ok", () => {
    assert.deepEqual(answer("ROUTE:gate", undefined), { text: "gate" });
    assert.deepEqual(answer("ROUTE:gate", ""), { text: "gate" });
    assert.deepEqual(answer("ROUTE:gate", "ok"), { text: "gate" });
  });

  test("the escapes Go writes for < > and & decode and the marker is found", () => {
    const stdin =
      '{"roster":[{"name":"gate","description":"Reviews \\u003cdiff\\u003e \\u0026 notes."}],' +
      '"query":"Is \\u003cthis\\u003e ready \\u0026 clean? ROUTE:gate","instructions":"x"}';
    assert.ok(stdin.includes("\\u003c") && !stdin.includes("<"));
    assert.deepEqual(respond(invocation(stdin, "ok")), { text: "gate" });
  });

  test("negative: the prompt is decoded as JSON, not searched as text", () => {
    // Raw text has no marker here; only the decoded query does.
    const stdin =
      '{"roster":[{"name":"gate","description":"d"}],"query":"ROUTE:\\u0067ate","instructions":"x"}';
    assert.deepEqual(respond(invocation(stdin, "ok")), { text: "gate" });
  });
});

describe("modes", () => {
  test("negative: fail-all overrides the marker", () => {
    assert.deepEqual(answer("ROUTE:gate", "fail-all"), {
      exit: 1,
      stderr: "provider failed\n",
    });
  });

  test("negative: a lane entry fails only its lane", () => {
    const mode = "ok,codex=fail-all";
    assert.deepEqual(answer("ROUTE:gate", mode, "claude"), { text: "gate" });
    assert.deepEqual(answer("ROUTE:gate", mode, "codex"), {
      exit: 1,
      stderr: "provider failed\n",
    });
  });

  test("a lane entry wins over a bare fail-all default", () => {
    assert.deepEqual(answer("ROUTE:gate", "fail-all,claude=ok", "claude"), {
      text: "gate",
    });
  });

  test("negative: an unknown mode is refused", () => {
    assert.throws(
      () => answer("ROUTE:gate", "ok,codex=sleep"),
      new Error('responder: AGENTICS_EVAL_SHIM_MODE: unknown mode "sleep"'),
    );
    assert.throws(
      () => answer("ROUTE:gate", "corpus:review"),
      new Error(
        'responder: AGENTICS_EVAL_SHIM_MODE: unknown mode "corpus:review"',
      ),
    );
  });

  test("negative: a repeated mode is refused", () => {
    assert.throws(
      () => answer("ROUTE:gate", "ok,codex=ok,codex=fail-all"),
      new Error(
        "responder: AGENTICS_EVAL_SHIM_MODE: mode is given twice for codex",
      ),
    );
    assert.throws(
      () => answer("ROUTE:gate", "ok,fail-all"),
      new Error(
        "responder: AGENTICS_EVAL_SHIM_MODE: mode is given twice for every lane",
      ),
    );
  });

  test("negative: a lane without a mode is refused", () => {
    assert.throws(
      () => answer("ROUTE:gate", "codex=ok", "claude"),
      new Error("responder: AGENTICS_EVAL_SHIM_MODE: no mode for lane claude"),
    );
  });
});

describe("prompt checks", () => {
  test("negative: a query with no marker is refused", () => {
    assert.throws(
      () => answer("Is this ready?"),
      new Error("responder: the query has no single ROUTE: marker"),
    );
  });

  test("negative: a query with two markers is refused", () => {
    assert.throws(
      () => answer("ROUTE:gate then ROUTE:ops"),
      new Error("responder: the query has no single ROUTE: marker"),
    );
  });

  test("negative: stdin that is not JSON is refused", () => {
    assert.throws(
      () => respond(invocation("Reply with the single word ok.", "ok")),
      new Error("responder: the routing prompt is not JSON"),
    );
  });

  test("negative: JSON without a string query and a roster array is refused", () => {
    for (const stdin of [
      "[]",
      "null",
      '{"roster":[]}',
      '{"query":"ROUTE:gate"}',
      '{"roster":{},"query":"ROUTE:gate"}',
      '{"roster":[],"query":7}',
    ])
      assert.throws(
        () => respond(invocation(stdin, "ok")),
        new Error("responder: the routing prompt is not JSON"),
        stdin,
      );
  });

  test("negative: the module imports only the shim's types", () => {
    const source = readFileSync(responderPath, "utf8");
    const imports = source.split("\n").filter((line) => /^import\b/.test(line));
    assert.deepEqual(imports, [
      'import type { Invocation, ResponderResult } from "../provider/responders.ts";',
    ]);
    assert.ok(!/\brequire\(|\bimport\(/.test(source));
  });
});

// Every file under a root, relative and `/`-separated, with its bytes.
function snapshot(root: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else
        files.set(
          relative(root, path).split("\\").join("/"),
          readFileSync(path),
        );
    }
  };
  walk(root);
  return files;
}

function build(options?: RoutingFixtureOptions) {
  const root = fresh("fixture");
  return { root, fixture: writeRoutingFixture(root, options) };
}

async function withRoot<T>(
  directory: string,
  body: (root: Root) => Promise<T>,
): Promise<T> {
  const root = await openRoot(directory);
  try {
    return await body(root);
  } finally {
    await root.close();
  }
}

const bankPath = (repo: string, skill = "gate") =>
  join(repo, ".github", "evals", "skills", `${skill}.trigger.json`);
const bankOf = (repo: string, skill = "gate") =>
  parseQueries(readFileSync(bankPath(repo, skill)));
const markerByQuery = (repo: string) =>
  Object.fromEntries(
    bankOf(repo).queries.map((query) => {
      const found = markersOf(query.query);
      assert.equal(found.length, 1, `${query.id} holds one marker`);
      return [query.id, found[0]];
    }),
  );

describe("the fixture", () => {
  test("returns absolute paths and the names the scenarios use", () => {
    const { root, fixture } = build();
    assert.equal(fixture.repo, root);
    assert.ok(isAbsolute(fixture.repo));
    assert.equal(fixture.skill, "gate");
    assert.equal(fixture.ghost, "ghost");
    assert.deepEqual(
      routingQueryIds,
      [...Array(12).keys()]
        .map((i) => `d${String(i + 1).padStart(2, "0")}`)
        .concat(
          [...Array(8).keys()].map((i) => `h${String(i + 1).padStart(2, "0")}`),
        ),
    );
  });

  test("the trigger bank passes the query parser with the declared classes", () => {
    const { fixture } = build();
    const set = bankOf(fixture.repo);
    assert.equal(set.version, 1n);
    assert.deepEqual(
      set.queries.map((query) => query.id),
      routingQueryIds,
    );
    const positives = set.queries.filter((query) => query.shouldTrigger);
    assert.deepEqual(
      positives.map((query) => query.id),
      [..."123456"]
        .map((n) => `d0${n}`)
        .concat([..."1234"].map((n) => `h0${n}`)),
    );
    for (const query of set.queries)
      assert.equal(
        query.split,
        query.id.startsWith("d") ? "development" : "holdout",
      );
  });

  test("the default markers make every attempt a hit or a correct negative", () => {
    const { fixture } = build();
    const gate = new Set([
      "d01",
      "d02",
      "d03",
      "d04",
      "d05",
      "d06",
      "h01",
      "h02",
      "h03",
      "h04",
    ]);
    const expected = Object.fromEntries(
      routingQueryIds.map((id) => [
        id,
        gate.has(id) ? "gate" : id === "d12" || id === "h08" ? "ops" : "NONE",
      ]),
    );
    assert.deepEqual(markerByQuery(fixture.repo), expected);
  });

  test("the trigger roster lists every skill directory, the disabled one included", async () => {
    const { fixture } = build();
    const roster = await withRoot(fixture.repo, readTriggerRoster);
    assert.deepEqual(
      roster.map((entry) => entry.name),
      ["gate", "ops", "quiet", "review"],
    );
    assert.equal(
      roster.find((entry) => entry.name === "review")?.description,
      "Reviews <diff> & notes.",
    );
  });

  test("every file is fixed LF text, identical across writes", () => {
    const first = snapshot(build().fixture.repo);
    const second = snapshot(build().fixture.repo);
    assert.deepEqual([...first.keys()].sort(), [...second.keys()].sort());
    for (const [name, bytes] of first) {
      assert.ok(bytes.equals(second.get(name)!), name);
      const text = bytes.toString("utf8");
      assert.ok(text.endsWith("\n"), name);
      assert.ok(!text.includes("\r"), name);
      assert.ok(!/[\u200b\u2028\u2029]/u.test(text), name);
    }
  });

  test("marker hang marks one development query", () => {
    const { fixture } = build({ marker: "hang" });
    const markers = markerByQuery(fixture.repo);
    assert.equal(markers.d01, "HANG");
    assert.equal(Object.values(markers).filter((m) => m === "HANG").length, 1);
  });

  test("marker descendant marks one development negative", () => {
    const { fixture } = build({ marker: "descendant" });
    const markers = markerByQuery(fixture.repo);
    assert.equal(markers.d07, "DESCENDANT");
    assert.equal(
      Object.values(markers).filter((m) => m === "DESCENDANT").length,
      1,
    );
    assert.equal(
      bankOf(fixture.repo).queries.find((query) => query.id === "d07")
        ?.shouldTrigger,
      false,
    );
  });

  test("marker failures marks two development queries", () => {
    const { fixture } = build({ marker: "failures" });
    const markers = markerByQuery(fixture.repo);
    assert.deepEqual([markers.d01, markers.d02], ["BAD", "FAIL"]);
    assert.equal(
      Object.values(markers).filter((m) => m === "BAD" || m === "FAIL").length,
      2,
    );
  });

  test("bank mixed answers one of eight development positives and one development negative with the target", () => {
    const { fixture } = build({ bank: "mixed" });
    const set = bankOf(fixture.repo);
    const markers = markerByQuery(fixture.repo);
    const development = set.queries.filter((q) => q.split === "development");
    const holdout = set.queries.filter((q) => q.split === "holdout");
    const positive = (list: typeof set.queries) =>
      list.filter((query) => query.shouldTrigger).map((query) => query.id);
    assert.deepEqual(positive(development), [
      "d01",
      "d02",
      "d03",
      "d04",
      "d05",
      "d06",
      "d07",
      "d08",
    ]);
    assert.deepEqual(positive(holdout), ["h01", "h02"]);
    assert.deepEqual(
      markers,
      Object.fromEntries(
        routingQueryIds.map((id) => [
          id,
          ["d01", "d09", "h01", "h02"].includes(id) ? "gate" : "NONE",
        ]),
      ),
    );
  });

  test("bank none writes no trigger bank", () => {
    const { root, fixture } = build({ bank: "none" });
    assert.ok(!existsSync(bankPath(fixture.repo)));
    assert.ok(!existsSync(join(root, ".github", "evals", "skills")));
  });

  test("ghostBank adds a byte copy of the default bank for a skill with no directory", async () => {
    const { fixture } = build({ ghostBank: true });
    assert.ok(
      readFileSync(bankPath(fixture.repo, "ghost")).equals(
        readFileSync(bankPath(fixture.repo)),
      ),
    );
    assert.ok(!existsSync(join(fixture.repo, "skills", "ghost")));
    const roster = await withRoot(fixture.repo, readTriggerRoster);
    assert.ok(!roster.some((entry) => entry.name === "ghost"));
    const without = build().fixture;
    assert.ok(!existsSync(bankPath(without.repo, "ghost")));
  });
});

describe("through the shim", () => {
  test(
    "a claude call prints a Claude envelope whose final text is the marked skill",
    { timeout: 60_000 },
    async () => {
      const install = fresh("install");
      const cwd = fresh("cwd");
      const installed = await installShims(install, {
        lanes: ["claude"],
        env: mergeShimEnv(cleanEnv(), {
          AGENTICS_EVAL_SHIM_RESPONDER: responderPath,
        }),
      });
      try {
        const stdin =
          '{"roster":[{"name":"gate","description":"Reviews \\u003cdiff\\u003e \\u0026 notes."}],' +
          '"query":"Is \\u003cthis\\u003e ready \\u0026 clean? ROUTE:gate","instructions":"x"}';
        const child = spawn(
          join(
            installed.binDir,
            process.platform === "win32" ? "claude.exe" : "claude",
          ),
          [
            "-p",
            "--model",
            "m",
            "--safe-mode",
            "--no-session-persistence",
            "--output-format",
            "json",
          ],
          { cwd, env: installed.env, windowsHide: true },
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
        assert.equal(Buffer.concat(err).toString(), "");
        assert.equal(code, 0);
        const { final } = extractProviderOutput("claude", Buffer.concat(out));
        assert.equal(final.toString("utf8").trim(), "gate");
      } finally {
        await killRecorded(installed.env.AGENTICS_EVAL_SHIM_DIR!);
      }
    },
  );
});
