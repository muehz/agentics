import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { ArtifactDeclaration } from "../evidence/bindings.ts";
import type { ProviderRequest, ProviderResult } from "../provider/types.ts";
import { AssetKind } from "../results/kind.ts";
import type { SelectionRequest, Transport } from "../run/run.ts";
import type { OutputHandle } from "../run/outputs.ts";
import type { ArtifactStage, InputReader } from "./artifacts.ts";
import {
  contextError,
  openStreamPair,
  readBounded,
  stage,
  type Selection,
  type StageDependencies,
} from "./stage.ts";

const win32 = process.platform === "win32";
const limit = 16 << 20;
const claudeAnswer =
  '{"type":"result","subtype":"success","is_error":false,"result":"the answer"}\n';
const exists = win32 ? "The file exists." : "file exists";
const missing = win32
  ? "The system cannot find the file specified."
  : "no such file or directory";
const second = 1_000_000_000n;

function bytes(text: string): Buffer {
  return Buffer.from(text);
}

interface Dirs {
  output: string;
  /** The parent the stage creates its temporary tree in; private to one test. */
  temp: string;
}

async function withDirs(body: (dirs: Dirs) => Promise<void>): Promise<void> {
  const base = await mkdtemp(path.join(tmpdir(), "agentics-stage-test-"));
  try {
    const dirs = {
      output: path.join(base, "out"),
      temp: path.join(base, "tmp"),
    };
    await mkdir(dirs.output);
    await mkdir(dirs.temp);
    await body(dirs);
  } finally {
    await rm(base, { recursive: true, force: true, maxRetries: 5 });
  }
}

function transportRequest(extra: Partial<SelectionRequest> = {}) {
  return (): SelectionRequest => ({
    lane: "claude",
    model: "test-model",
    artifactWrites: [],
    preExecution: async () => {},
    verify: async () => {},
    ...extra,
  });
}

const unusedReader: InputReader = async () => {
  throw new Error("no input is read without an artifact stage");
};

function selection(extra: Partial<Selection> = {}): Selection {
  return {
    readInput: unusedReader,
    name: "claude",
    model: "test-model",
    configuration: "",
    kind: AssetKind.Skill,
    schema: new Uint8Array(),
    artifacts: null,
    transport: transportRequest(),
    validateRetained: async () => {},
    publishCard: async () => {},
    env: {},
    ...extra,
  };
}

function ok(request: ProviderRequest, durationMs = 7): ProviderResult {
  return {
    stdoutPath: request.stdout.path,
    stderrPath: request.stderr.path,
    exitCode: 0,
    cancelled: false,
    durationMs,
    redactions: [],
    errors: [],
  };
}

interface Recorder {
  requests: ProviderRequest[];
  transport: Transport;
}

// Stands in for the provider run: it writes the answer and, like the real
// one, closes both streams it was handed.
function runner(
  during: (request: ProviderRequest) => Promise<void> | void = () => {},
  finish: (request: ProviderRequest) => ProviderResult = ok,
  stdout: Uint8Array = bytes(claudeAnswer),
): Recorder {
  const requests: ProviderRequest[] = [];
  return {
    requests,
    transport: async (request) => {
      requests.push(request);
      try {
        writeSync(request.stdout.fd, stdout);
        await during(request);
      } finally {
        closeSync(request.stdout.fd);
        closeSync(request.stderr.fd);
      }
      return finish(request);
    },
  };
}

function deps(dirs: Dirs, recorder: Recorder): StageDependencies {
  return { transport: recorder.transport, tempRoot: async () => dirs.temp };
}

const files = new Map<string, Uint8Array>([
  ["a.txt", bytes("alpha\n")],
  ["_eval/case.json", bytes("{}\n")],
]);

test("each stage runs one provider over its own fresh tree and removes it", async () => {
  await withDirs(async (dirs) => {
    const seen: Record<string, string>[] = [];
    const modes: number[] = [];
    const recorder = runner((request) => {
      const dir = request.packetDir;
      seen.push({
        a: readFileSync(path.join(dir, "a.txt"), "utf8"),
        c: readFileSync(path.join(dir, "_eval", "case.json"), "utf8"),
        prompt: readFileSync(request.promptFile, "utf8"),
      });
      modes.push(
        statSync(dir).mode & 0o777,
        statSync(path.join(dir, "_eval")).mode & 0o777,
        statSync(path.join(dir, "_eval", "case.json")).mode & 0o777,
        statSync(request.stdout.path).mode & 0o777,
        statSync(request.stderr.path).mode & 0o777,
      );
    });
    const controller = new AbortController();
    const first = await stage(
      controller.signal,
      selection(),
      files,
      dirs.output,
      "claude.turn-001",
      bytes("first prompt"),
      1_500_000n,
      deps(dirs, recorder),
    );
    await stage(
      controller.signal,
      selection(),
      files,
      dirs.output,
      "claude.turn-002",
      bytes("second prompt"),
      90n * second,
      deps(dirs, recorder),
    );

    const [one, two] = recorder.requests as [ProviderRequest, ProviderRequest];
    assert.notEqual(one.packetDir, two.packetDir);
    for (const request of [one, two]) {
      assert.equal(path.dirname(request.packetDir), dirs.temp);
      assert.match(path.basename(request.packetDir), /^agentics-observe-/);
      assert.equal(existsSync(request.packetDir), false);
    }
    assert.deepEqual(readdirSync(dirs.temp), []);
    assert.deepEqual(seen, [
      { a: "alpha\n", c: "{}\n", prompt: "first prompt" },
      { a: "alpha\n", c: "{}\n", prompt: "second prompt" },
    ]);
    if (!win32)
      assert.deepEqual(modes.slice(0, 5), [0o700, 0o700, 0o600, 0o600, 0o600]);

    assert.equal(
      one.promptFile,
      path.join(dirs.output, "claude.turn-001.prompt.txt"),
    );
    assert.equal(
      one.stdout.path,
      path.join(dirs.output, "claude.turn-001.stdout"),
    );
    assert.equal(
      one.stderr.path,
      path.join(dirs.output, "claude.turn-001.stderr"),
    );
    // The budget keeps its sub-millisecond part; it is never truncated.
    assert.equal(one.timeoutMs, 1.5);
    assert.equal(two.timeoutMs, 90_000);
    assert.equal(one.signal, controller.signal);
    assert.equal(one.lane, "claude");
    assert.equal(one.outputSchemaPath, undefined);

    assert.equal(first.final.toString(), "the answer");
    assert.equal(Buffer.from(first.raw).toString(), claudeAnswer);
    assert.deepEqual(first.redactions, []);
    assert.equal(first.durationMs, 7);
    assert.deepEqual(readdirSync(dirs.output).sort(), [
      "claude.turn-001.prompt.txt",
      "claude.turn-001.stderr",
      "claude.turn-001.stdout",
      "claude.turn-002.prompt.txt",
      "claude.turn-002.stderr",
      "claude.turn-002.stdout",
    ]);
  });
});

test("the provider's redactions and duration are returned", async () => {
  await withDirs(async (dirs) => {
    const redactions = [{ name: "ANTHROPIC_API_KEY", count: 2 }];
    const recorder = runner(undefined, (request) => ({
      ...ok(request, 1234.5),
      redactions,
    }));
    const result = await stage(
      new AbortController().signal,
      selection(),
      new Map(),
      dirs.output,
      "claude",
      bytes("p"),
      second,
      deps(dirs, recorder),
    );
    assert.deepEqual(result.redactions, redactions);
    assert.equal(result.durationMs, 1234.5);
  });
});

test("negative: a prompt over the retained evidence limit is refused before anything is written", async () => {
  await withDirs(async (dirs) => {
    const recorder = runner();
    await assert.rejects(
      stage(
        new AbortController().signal,
        selection(),
        files,
        dirs.output,
        "claude",
        Buffer.alloc(limit + 1, 0x61),
        second,
        deps(dirs, recorder),
      ),
      { message: "observation prompt exceeds retained evidence limit" },
    );
    assert.deepEqual(readdirSync(dirs.output), []);
    assert.deepEqual(readdirSync(dirs.temp), []);
    assert.equal(recorder.requests.length, 0);
  });
});

test("a prompt of exactly the retained evidence limit is accepted", async () => {
  await withDirs(async (dirs) => {
    const recorder = runner();
    await stage(
      new AbortController().signal,
      selection(),
      new Map(),
      dirs.output,
      "claude",
      Buffer.alloc(limit, 0x61),
      second,
      deps(dirs, recorder),
    );
    assert.equal(recorder.requests.length, 1);
    assert.equal(
      statSync(path.join(dirs.output, "claude.prompt.txt")).size,
      limit,
    );
  });
});

test("negative: an aborted signal is refused as a cancelled context before anything is written", async () => {
  await withDirs(async (dirs) => {
    const recorder = runner();
    const reason = new Error("operator pressed stop");
    const attempt = (signal: AbortSignal, prompt: Uint8Array = bytes("p")) =>
      stage(
        signal,
        selection(),
        files,
        dirs.output,
        "claude",
        prompt,
        second,
        deps(dirs, recorder),
      );
    await assert.rejects(attempt(AbortSignal.abort(reason)), (error: Error) => {
      assert.equal(error.message, "context canceled");
      assert.equal(error.cause, reason);
      return true;
    });
    await assert.rejects(
      attempt(AbortSignal.abort(new DOMException("anything", "TimeoutError"))),
      { message: "context deadline exceeded" },
    );
    // The context is checked before the prompt size.
    await assert.rejects(
      attempt(AbortSignal.abort(reason), Buffer.alloc(limit + 1)),
      { message: "context canceled" },
    );
    assert.deepEqual(readdirSync(dirs.output), []);
    assert.deepEqual(readdirSync(dirs.temp), []);
    assert.equal(recorder.requests.length, 0);
  });
});

test("contextError is null for a live signal", () => {
  assert.equal(contextError(new AbortController().signal), null);
});

test("negative: a file name that is not a portable path is refused before the provider runs", async () => {
  await withDirs(async (dirs) => {
    const recorder = runner();
    const cases: [string, string][] = [
      ["../escape.txt", 'unsafe portable path "../escape.txt"'],
      ["C:/escape.txt", 'unsafe portable path "C:/escape.txt"'],
      ["sub/../a.txt", 'unsafe portable path "sub/../a.txt"'],
    ];
    for (const [i, [name, message]] of cases.entries()) {
      const stageName = `claude.turn-00${i + 1}`;
      await assert.rejects(
        stage(
          new AbortController().signal,
          selection(),
          new Map([
            ["good.txt", bytes("good")],
            [name, bytes("bad")],
          ]),
          dirs.output,
          stageName,
          bytes("p"),
          second,
          deps(dirs, recorder),
        ),
        { message },
      );
      // The prompt is published first; the streams are created last.
      assert.deepEqual(
        readdirSync(dirs.output).filter((entry) => entry.startsWith(stageName)),
        [`${stageName}.prompt.txt`],
      );
    }
    assert.deepEqual(readdirSync(dirs.temp), []);
    assert.equal(recorder.requests.length, 0);
  });
});

test("negative: an existing stdout file is never reused", async () => {
  await withDirs(async (dirs) => {
    const recorder = runner();
    const stdout = path.join(dirs.output, "claude.stdout");
    writeFileSync(stdout, "earlier evidence");
    await assert.rejects(
      stage(
        new AbortController().signal,
        selection(),
        files,
        dirs.output,
        "claude",
        bytes("p"),
        second,
        deps(dirs, recorder),
      ),
      { message: `open ${stdout}: ${exists}` },
    );
    assert.equal(recorder.requests.length, 0);
    assert.equal(readFileSync(stdout, "utf8"), "earlier evidence");
    assert.deepEqual(readdirSync(dirs.output).sort(), [
      "claude.prompt.txt",
      "claude.stdout",
    ]);
    assert.deepEqual(readdirSync(dirs.temp), []);
  });
});

test("negative: an existing stderr file is never reused and the new stdout is left empty", async () => {
  await withDirs(async (dirs) => {
    const recorder = runner();
    const stderr = path.join(dirs.output, "claude.stderr");
    writeFileSync(stderr, "earlier evidence");
    await assert.rejects(
      stage(
        new AbortController().signal,
        selection(),
        files,
        dirs.output,
        "claude",
        bytes("p"),
        second,
        deps(dirs, recorder),
      ),
      { message: `open ${stderr}: ${exists}` },
    );
    assert.equal(recorder.requests.length, 0);
    assert.equal(readFileSync(stderr, "utf8"), "earlier evidence");
    assert.equal(statSync(path.join(dirs.output, "claude.stdout")).size, 0);
    assert.deepEqual(readdirSync(dirs.temp), []);
  });
});

// oracle: TestOpenStageStreams
test("negative: the first stream is closed when the second cannot be opened", () => {
  const first: OutputHandle = { path: "first", fd: 11 };
  const failure = new Error("open second: file exists");
  const open = (name: string): OutputHandle => {
    if (name === "second") throw failure;
    return first;
  };
  const closed: OutputHandle[] = [];
  assert.throws(
    () => openStreamPair(open, "first", "second", (h) => closed.push(h)),
    (error) => error === failure,
  );
  assert.deepEqual(closed, [first]);

  // A close failure is joined after the open failure.
  assert.throws(
    () =>
      openStreamPair(open, "first", "second", () => {
        throw new Error("close first: bad file descriptor");
      }),
    {
      message: "open second: file exists\nclose first: bad file descriptor",
    },
  );

  // A first open that fails opens and closes nothing else.
  const opened: string[] = [];
  assert.throws(
    () =>
      openStreamPair(
        (name) => {
          opened.push(name);
          throw failure;
        },
        "first",
        "second",
        (h) => closed.push(h),
      ),
    (error) => error === failure,
  );
  assert.deepEqual(opened, ["first"]);
  assert.equal(closed.length, 1);

  const pair = openStreamPair(
    (name) => ({ path: name, fd: name.length }),
    "first",
    "second",
  );
  assert.deepEqual(pair, [
    { path: "first", fd: 5 },
    { path: "second", fd: 6 },
  ]);
});

test("negative: the provider's reported errors fail the stage and keep the raw streams", async () => {
  await withDirs(async (dirs) => {
    const single = new Error(
      "exit code 3 (stderr: x): managed command wait failed\nexit status 3",
    );
    const one = runner(undefined, (request) => ({
      ...ok(request),
      exitCode: 3,
      failure: "process",
      errors: [single],
    }));
    await assert.rejects(
      stage(
        new AbortController().signal,
        selection(),
        files,
        dirs.output,
        "claude.turn-001",
        bytes("p"),
        second,
        deps(dirs, one),
      ),
      (error) => error === single,
    );

    // An expired stage reads as the provider reports it, with no budget label.
    const several = runner(undefined, (request) => ({
      ...ok(request),
      failure: "timeout",
      errors: [
        new Error("context deadline exceeded"),
        new Error("signal: killed"),
      ],
    }));
    await assert.rejects(
      stage(
        new AbortController().signal,
        selection(),
        files,
        dirs.output,
        "claude.turn-002",
        bytes("p"),
        second,
        deps(dirs, several),
      ),
      { message: "context deadline exceeded\nsignal: killed" },
    );

    assert.equal(existsSync(one.requests[0]!.packetDir), false);
    assert.deepEqual(readdirSync(dirs.temp), []);
    assert.deepEqual(readdirSync(dirs.output).sort(), [
      "claude.turn-001.prompt.txt",
      "claude.turn-001.stderr",
      "claude.turn-001.stdout",
      "claude.turn-002.prompt.txt",
      "claude.turn-002.stderr",
      "claude.turn-002.stdout",
    ]);
  });
});

test("negative: a runner that rejects fails the stage and the tree is still removed", async () => {
  await withDirs(async (dirs) => {
    const failure = new Error("runner broke");
    const recorder = runner(() => {
      throw failure;
    });
    await assert.rejects(
      stage(
        new AbortController().signal,
        selection(),
        files,
        dirs.output,
        "claude",
        bytes("p"),
        second,
        deps(dirs, recorder),
      ),
      (error) => error === failure,
    );
    assert.equal(existsSync(recorder.requests[0]!.packetDir), false);
    assert.equal(existsSync(path.join(dirs.output, "claude.stdout")), true);
    assert.equal(existsSync(path.join(dirs.output, "claude.stderr")), true);
  });
});

test("negative: a failed removal of the tree is reported after the stage's own error, or alone", async () => {
  await withDirs(async (dirs) => {
    const removal = new Error("remove tree: device busy");
    const removed: string[] = [];
    const failing = (recorder: Recorder): StageDependencies => ({
      ...deps(dirs, recorder),
      remove: async (dir) => {
        removed.push(dir);
        throw removal;
      },
    });

    const failed = runner(undefined, (request) => ({
      ...ok(request),
      errors: [new Error("run failed")],
    }));
    await assert.rejects(
      stage(
        new AbortController().signal,
        selection(),
        files,
        dirs.output,
        "claude.turn-001",
        bytes("p"),
        second,
        failing(failed),
      ),
      { message: "run failed\nremove tree: device busy" },
    );

    const passed = runner();
    await assert.rejects(
      stage(
        new AbortController().signal,
        selection(),
        files,
        dirs.output,
        "claude.turn-002",
        bytes("p"),
        second,
        failing(passed),
      ),
      (error) => error === removal,
    );
    assert.deepEqual(removed, [
      failed.requests[0]!.packetDir,
      passed.requests[0]!.packetDir,
    ]);
  });
});

test("negative: retained stdout over the evidence limit is refused", async () => {
  await withDirs(async (dirs) => {
    const recorder = runner(undefined, ok, Buffer.alloc(limit + 1, 0x61));
    const stdout = path.join(dirs.output, "claude.stdout");
    await assert.rejects(
      stage(
        new AbortController().signal,
        selection(),
        new Map(),
        dirs.output,
        "claude",
        bytes("p"),
        second,
        deps(dirs, recorder),
      ),
      { message: `read ${stdout}: input exceeds 16777216-byte limit` },
    );
    assert.deepEqual(readdirSync(dirs.temp), []);
  });
});

test("negative: stdout without a completed answer fails the stage", async () => {
  await withDirs(async (dirs) => {
    const recorder = runner(undefined, ok, new Uint8Array());
    await assert.rejects(
      stage(
        new AbortController().signal,
        selection(),
        new Map(),
        dirs.output,
        "claude",
        bytes("p"),
        second,
        deps(dirs, recorder),
      ),
      { message: "EOF" },
    );
  });
});

test("the selection's output schema path replaces whatever the transport set", async () => {
  await withDirs(async (dirs) => {
    const recorder = runner();
    const transport = transportRequest({ outputSchemaPath: "stale.json" });
    await stage(
      new AbortController().signal,
      selection({ transport, outputSchemaPath: "_eval/grader-schema.json" }),
      new Map(),
      dirs.output,
      "claude.turn-001",
      bytes("p"),
      second,
      deps(dirs, recorder),
    );
    await stage(
      new AbortController().signal,
      selection({ transport }),
      new Map(),
      dirs.output,
      "claude.turn-002",
      bytes("p"),
      second,
      deps(dirs, recorder),
    );
    assert.equal(
      recorder.requests[0]!.outputSchemaPath,
      "_eval/grader-schema.json",
    );
    assert.equal("outputSchemaPath" in recorder.requests[1]!, false);
  });
});

test("negative: without an artifact stage no capture hook is installed", async () => {
  await withDirs(async (dirs) => {
    const recorder = runner();
    const received: (ArtifactStage | null)[] = [];
    await stage(
      new AbortController().signal,
      selection({
        transport: (artifacts) => {
          received.push(artifacts);
          return transportRequest()();
        },
      }),
      new Map(),
      dirs.output,
      "claude.turn-001",
      bytes("p"),
      second,
      deps(dirs, recorder),
    );
    assert.deepEqual(received, [null]);
    assert.equal(recorder.requests[0]!.postExecution, undefined);

    // A hook the transport itself carries is the transport's business.
    const own = async () => {};
    await stage(
      new AbortController().signal,
      selection({ transport: transportRequest({ postExecution: own }) }),
      new Map(),
      dirs.output,
      "claude.turn-002",
      bytes("p"),
      second,
      deps(dirs, recorder),
    );
    assert.equal(recorder.requests[1]!.postExecution, own);
  });
});

const declaration: ArtifactDeclaration = {
  turn: 1,
  source: "fixtures/original.txt",
  path: "outputs/revised.txt",
  assertion_id: "A1",
};

// Reads from the directory the hook was given; the root's own checks are the
// capture module's concern and are covered by its tests.
function diskReader(dir: () => string): InputReader {
  return async (_root, rel) => {
    try {
      return await readFile(path.join(dir(), ...rel.split("/")));
    } catch (cause) {
      throw new Error(`read ${rel} failed`, { cause });
    }
  };
}

test("an artifact stage installs a capture hook that redacts the credentials sampled before the run", async () => {
  await withDirs(async (dirs) => {
    const before = "sk-ant-before-0123456789";
    const after = "sk-ant-after-9876543210";
    const env: NodeJS.ProcessEnv = { ANTHROPIC_API_KEY: before };
    const artifacts: ArtifactStage = {
      declarations: [declaration],
      records: [],
      totalBytes: { value: 0 },
    };
    const carried = async () => {
      throw new Error("the transport's own hook must be replaced");
    };
    let packet = "";
    const recorder = runner(async (request) => {
      packet = request.packetDir;
      // The real run hands the hook its private staged copy; the packet
      // directory stands in for it here.
      await mkdir(path.join(packet, "outputs"));
      writeFileSync(
        path.join(packet, "outputs", "revised.txt"),
        `old ${before} new ${after}\n`,
      );
      env.ANTHROPIC_API_KEY = after;
      await request.postExecution!(packet);
    });
    const received: (ArtifactStage | null)[] = [];
    await stage(
      new AbortController().signal,
      selection({
        env,
        artifacts,
        readInput: diskReader(() => packet),
        transport: (stageArtifacts) => {
          received.push(stageArtifacts);
          return transportRequest({ postExecution: carried })();
        },
      }),
      new Map([["fixtures/original.txt", bytes("original\n")]]),
      dirs.output,
      "claude.turn-001",
      bytes("p"),
      second,
      deps(dirs, recorder),
    );
    assert.deepEqual(received, [artifacts]);
    const captured = "claude.turn-001.artifact-001.bin";
    assert.equal(
      readFileSync(path.join(dirs.output, captured), "utf8"),
      `old [REDACTED:ANTHROPIC_API_KEY] new ${after}\n`,
    );
    assert.equal(artifacts.records.length, 1);
    assert.equal(artifacts.records[0]!.file, captured);
    assert.equal(artifacts.records[0]!.present, true);
    assert.equal(artifacts.records[0]!.matches, false);
  });
});

test("negative: a capture failure fails the hook", async () => {
  await withDirs(async (dirs) => {
    const artifacts: ArtifactStage = {
      declarations: [declaration],
      records: [],
      totalBytes: { value: 0 },
    };
    let packet = "";
    let hookError: unknown;
    const recorder = runner(async (request) => {
      packet = request.packetDir;
      writeFileSync(path.join(packet, "fixtures", "original.txt"), "edited\n");
      try {
        await request.postExecution!(packet);
      } catch (error) {
        hookError = error;
      }
    });
    await stage(
      new AbortController().signal,
      selection({ artifacts, readInput: diskReader(() => packet) }),
      new Map([["fixtures/original.txt", bytes("original\n")]]),
      dirs.output,
      "claude",
      bytes("p"),
      second,
      deps(dirs, recorder),
    );
    assert.equal(
      (hookError as Error).message,
      "observation artifact staged input changed: fixtures/original.txt",
    );
    assert.deepEqual(artifacts.records, []);
  });
});

test("negative: an unknown provider name forwards no credential instead of failing the hook setup", async () => {
  await withDirs(async (dirs) => {
    const artifacts: ArtifactStage = {
      declarations: [],
      records: [],
      totalBytes: { value: 0 },
    };
    const recorder = runner();
    // The stage gets as far as running the provider; only the answer
    // extraction refuses the name.
    await assert.rejects(
      stage(
        new AbortController().signal,
        selection({ name: "other", artifacts }),
        new Map(),
        dirs.output,
        "other",
        bytes("p"),
        second,
        deps(dirs, recorder),
      ),
      { message: "unsupported provider" },
    );
    assert.equal(recorder.requests.length, 1);
    assert.equal(typeof recorder.requests[0]!.postExecution, "function");
  });
});

test("readBounded returns a file's bytes within the bound", async () => {
  await withDirs(async (dirs) => {
    const small = path.join(dirs.output, "small.bin");
    writeFileSync(small, "0123456789");
    assert.equal(
      Buffer.from(await readBounded(small, 1 << 20)).toString(),
      "0123456789",
    );
    assert.equal(
      Buffer.from(await readBounded(small, 10)).toString(),
      "0123456789",
    );
    assert.equal(
      Buffer.from(await readBounded(small, limit)).toString(),
      "0123456789",
    );
  });
});

test("negative: readBounded refuses a file over the bound and names a missing one twice", async () => {
  await withDirs(async (dirs) => {
    const small = path.join(dirs.output, "small.bin");
    writeFileSync(small, "0123456789");
    await assert.rejects(readBounded(small, 9), {
      message: `read ${small}: input exceeds 9-byte limit`,
    });
    const absent = path.join(dirs.output, "absent.bin");
    for (const bound of [1 << 20, limit])
      await assert.rejects(readBounded(absent, bound), {
        message: `open ${absent}: open ${absent}: ${missing}`,
      });
  });
});
