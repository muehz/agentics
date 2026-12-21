import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { Config, Provider } from "../cycle/config.ts";
import { formatDuration } from "../encoding/time.ts";
import { terminalLiteral } from "../encoding/text.ts";
import { MaxEvidenceBytes } from "../runs/reader.ts";
import {
  probe,
  probeAnswerOk,
  probePrompt,
  probeTail,
  probeTargets,
  probeTimeout,
  type ProbeDependencies,
} from "./probe.ts";
import type {
  Entry,
  ProbeEvent,
  ProbeFailureEvent,
  ProbeResult,
} from "./types.ts";

function entry(id: string, providers: Provider[]): Entry {
  return { id, line: 1, config: { providers } as unknown as Config };
}

function pair(name: string, model: string): Provider {
  return { name, model };
}

async function withDir<T>(body: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "queue-probe-"));
  try {
    return await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function stream(dir: string, name: string, bytes: Uint8Array | string) {
  const file = path.join(dir, name);
  await writeFile(file, bytes);
  return file;
}

const identity = (line: string) => line;

describe("probeAnswerOk", () => {
  for (const accepted of ["ok", "OK.", " OK. ", "oK", "ok\u0085", "\tok\n"]) {
    // oracle: TestProbeTailBoundsAndEscapes (answer " OK. " accepted)
    it(`accepts ${JSON.stringify(accepted)}`, () => {
      assert.equal(
        probeAnswerOk(accepted),
        true,
        `expected ${JSON.stringify(accepted)} to be accepted`,
      );
    });
  }
  for (const rejected of [
    "okay",
    "ok..",
    "yes",
    "ok .",
    "ok ok",
    "\ufeffok",
    "",
  ]) {
    // oracle: TestProbeTailBoundsAndEscapes (answer "ok ok" rejected)
    it(`rejects ${JSON.stringify(rejected)}`, () => {
      assert.equal(
        probeAnswerOk(rejected),
        false,
        `expected ${JSON.stringify(rejected)} to be rejected`,
      );
    });
  }
});

describe("constants", () => {
  it("holds the prompt and the two-minute timeout", () => {
    assert.equal(probePrompt, "Reply with the single word ok.");
    assert.equal(probeTimeout, 120_000_000_000n);
    assert.equal(formatDuration(probeTimeout), "2m0s");
  });
});

describe("probeTail", () => {
  // oracle: TestProbeTailBoundsAndEscapes
  it("keeps the last five non-empty trimmed lines of a stream", async () => {
    await withDir(async (dir) => {
      const file = await stream(dir, "out", "1\n2\n\n  3  \n4\n5\n6\n7\n");
      assert.equal(await probeTail(identity, file), "  3\n  4\n  5\n  6\n  7");
    });
  });

  it("reports no output for blank streams", async () => {
    await withDir(async (dir) => {
      const file = await stream(dir, "out", "\n  \n\t\n");
      assert.equal(await probeTail(identity, file), "  (no output)");
      assert.equal(await probeTail(identity), "  (no output)");
    });
  });

  it("skips a missing file and keeps the other stream", async () => {
    await withDir(async (dir) => {
      const file = await stream(dir, "out", "kept\n");
      assert.equal(
        await probeTail(identity, path.join(dir, "missing"), file),
        "  kept",
      );
    });
  });

  // oracle: TestProbeTailBoundsAndEscapes (escapes)
  it("escapes control characters through the supplied literal", async () => {
    await withDir(async (dir) => {
      const file = await stream(dir, "out", "a\u001bb\n");
      assert.equal(await probeTail(terminalLiteral, file), "  a\\x1bb");
    });
  });

  it("trims carriage returns and drops Unicode-space-only lines", async () => {
    await withDir(async (dir) => {
      const file = await stream(dir, "out", "one\r\ntwo\r\n\u0085\n");
      assert.equal(await probeTail(identity, file), "  one\n  two");
    });
  });

  it("writes one replacement character per invalid byte", async () => {
    await withDir(async (dir) => {
      const file = await stream(
        dir,
        "out",
        Uint8Array.from([0x61, 0xe2, 0x82, 0x0a]),
      );
      assert.equal(await probeTail(terminalLiteral, file), "  a\ufffd\ufffd");
    });
  });

  it("negative: the cap applies to each stream", async () => {
    await withDir(async (dir) => {
      const lines = (tag: string) =>
        Array.from({ length: 7 }, (_, i) => `${tag}${i + 1}`).join("\n");
      const first = await stream(dir, "a", lines("a"));
      const second = await stream(dir, "b", lines("b"));
      const tail = (await probeTail(identity, first, second)).split("\n");
      assert.equal(
        tail.length,
        10,
        `expected 10 tail lines, got ${tail.length}`,
      );
      assert.deepEqual(
        tail.map((line) => line.trim()),
        ["a3", "a4", "a5", "a6", "a7", "b3", "b4", "b5", "b6", "b7"],
      );
    });
  });

  it("negative: a stream over the evidence limit is skipped whole", async () => {
    await withDir(async (dir) => {
      const big = await stream(
        dir,
        "big",
        Buffer.alloc(MaxEvidenceBytes + 1, "x\n"),
      );
      const small = await stream(dir, "small", "kept\n");
      assert.equal(
        await probeTail(identity, big, small),
        "  kept",
        "expected the over-limit stream to be skipped",
      );
    });
  });
});

describe("probeTargets", () => {
  it("lists each distinct pair in first-appearance order", () => {
    const targets = probeTargets([
      entry("a", [pair("claude", "a"), pair("codex", "b")]),
      entry("b", [pair("claude", "a"), pair("claude", "b")]),
    ]);
    assert.deepEqual(targets, [
      pair("claude", "a"),
      pair("codex", "b"),
      pair("claude", "b"),
    ]);
  });

  it("collapses entries that share one pair", () => {
    const shared = [pair("claude", "a")];
    assert.equal(
      probeTargets([entry("a", shared), entry("b", shared), entry("c", shared)])
        .length,
      1,
    );
  });

  it("does not merge pairs whose joined text collides", () => {
    const targets = probeTargets([
      entry("a", [pair("a/b", "c"), pair("a", "b/c")]),
    ]);
    assert.equal(targets.length, 2);
  });

  it("returns fresh objects", () => {
    const source = pair("claude", "a");
    const [target] = probeTargets([entry("a", [source])]);
    assert.notEqual(target, source);
    assert.deepEqual(target, source);
  });

  it("negative: a repeated pair is listed once", () => {
    const targets = probeTargets([
      entry("a", [pair("claude", "a"), pair("claude", "a")]),
      entry("b", [pair("claude", "a"), pair("codex", "b")]),
    ]);
    assert.equal(
      targets.length,
      2,
      `expected ${2} targets, got ${targets.length}`,
    );
  });

  it("includes distinct grader models deduplicated in first-appearance order", () => {
    const targets = probeTargets([
      entry("a", [
        {
          name: "claude",
          model: "claude-haiku-5-5",
          graderModel: "claude-sonnet-5-6",
        },
        {
          name: "codex",
          model: "gpt-6-luna",
          graderModel: "gpt-6.1-terra",
        },
      ]),
      entry("b", [
        // Grader model already probed as grader above is not probed twice when used as subject.
        {
          name: "claude",
          model: "claude-sonnet-5-6",
          graderModel: "claude-sonnet-5-6",
        },
        // Explicit same-model grader does not duplicate the subject pair.
        {
          name: "copilot",
          model: "gpt-5.4-mini",
          graderModel: "gpt-5.4-mini",
        },
      ]),
    ]);
    assert.deepEqual(targets, [
      pair("claude", "claude-haiku-5-5"),
      pair("claude", "claude-sonnet-5-6"),
      pair("codex", "gpt-6-luna"),
      pair("codex", "gpt-6.1-terra"),
      pair("copilot", "gpt-5.4-mini"),
    ]);
  });

  it("includes effort levels and probes distinct subject/grader efforts deduplicated", () => {
    const targets = probeTargets([
      entry("a", [
        {
          name: "claude",
          model: "claude-haiku-5-5",
          graderModel: "claude-sonnet-5-6",
          effort: "high",
        },
        {
          name: "codex",
          model: "gpt-6-luna",
          effort: "medium",
          graderEffort: "high",
        },
      ]),
      entry("b", [
        {
          name: "claude",
          model: "claude-haiku-5-5",
          graderModel: "claude-sonnet-5-6",
          effort: "high",
        },
        {
          name: "claude",
          model: "claude-haiku-5-5",
          effort: "low",
        },
      ]),
    ]);
    assert.deepEqual(targets, [
      { name: "claude", model: "claude-haiku-5-5", effort: "high" },
      { name: "claude", model: "claude-sonnet-5-6", effort: "high" },
      { name: "codex", model: "gpt-6-luna", effort: "medium" },
      { name: "codex", model: "gpt-6-luna", effort: "high" },
      { name: "claude", model: "claude-haiku-5-5", effort: "low" },
    ]);
  });
});

interface Recorder {
  log: string[];
  events: ProbeEvent[];
  failures: ProbeFailureEvent[];
  calls: { target: Provider; timeout: bigint }[];
  deps: ProbeDependencies;
}

function recorder(
  answer: (target: Provider, call: number, signal: AbortSignal) => ProbeResult,
): Recorder {
  const r: Recorder = {
    log: [],
    events: [],
    failures: [],
    calls: [],
    deps: {
      async probe(signal, target, timeout) {
        r.calls.push({ target, timeout });
        return answer(target, r.calls.length, signal);
      },
      emit(event) {
        r.events.push(event);
        r.log.push(`probe:${event.provider}/${event.model}:${event.ok}`);
      },
      notify(event) {
        r.failures.push(event);
        r.log.push(`failure:${event.target.name}/${event.target.model}`);
      },
    },
  };
  return r;
}

const okResult = (): ProbeResult => ({ answer: "ok", tail: "", error: null });
const three = [
  entry("a", [pair("claude", "a"), pair("codex", "b"), pair("gemini", "c")]),
];

describe("probe", () => {
  it("negative: every target is probed", async () => {
    const r = recorder((_target, call) =>
      call === 2 ? { answer: "no", tail: "  tail", error: null } : okResult(),
    );
    const passed = await probe(new AbortController().signal, three, r.deps);
    assert.equal(
      r.events.length,
      3,
      `expected 3 probe events, got ${r.events.length}`,
    );
    assert.deepEqual(
      r.events.map((event) => event.ok),
      [true, false, true],
    );
    assert.equal(passed, false);
    assert.equal(r.failures.length, 1);
    assert.deepEqual(r.failures[0], {
      event: "probe-failure",
      target: pair("codex", "b"),
      answer: "no",
      tail: "  tail",
      error: null,
    });
  });

  it("emits logged probe events with the Go fields", async () => {
    const r = recorder(okResult);
    const passed = await probe(
      new AbortController().signal,
      [entry("a", [pair("claude", "m")])],
      r.deps,
    );
    assert.equal(passed, true);
    const [event] = r.events;
    assert.equal(event!.event, "probe");
    assert.equal(event!.provider, "claude");
    assert.equal(event!.model, "m");
    assert.equal(event!.ok, true);
    assert.match(event!.time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    assert.equal(r.failures.length, 0);
  });

  it("negative: a call that aborts the signal emits nothing", async () => {
    const controller = new AbortController();
    const r = recorder(() => {
      controller.abort();
      return okResult();
    });
    const passed = await probe(controller.signal, three, r.deps);
    assert.equal(
      r.events.length,
      0,
      `expected no probe event after abort, got ${r.events.length}`,
    );
    assert.equal(r.failures.length, 0);
    assert.equal(r.calls.length, 1);
    assert.equal(passed, false);
  });

  it("calls the probe once for a signal aborted beforehand", async () => {
    const controller = new AbortController();
    controller.abort();
    const r = recorder(okResult);
    const passed = await probe(controller.signal, three, r.deps);
    assert.equal(r.calls.length, 1);
    assert.equal(r.events.length, 0);
    assert.equal(passed, false);
  });

  // oracle: TestProbeTimeoutPolicy (a probe error fails the probe)
  it("treats an error as a failure even when the answer is ok", async () => {
    const failure = new Error("x");
    const r = recorder(() => ({ answer: "ok", tail: "  t", error: failure }));
    const passed = await probe(
      new AbortController().signal,
      [entry("a", [pair("claude", "m")])],
      r.deps,
    );
    assert.equal(passed, false);
    assert.equal(r.events[0]!.ok, false);
    assert.equal(r.failures[0]!.answer, "ok");
    assert.equal(r.failures[0]!.tail, "  t");
    assert.equal(r.failures[0]!.error, failure);
  });

  it("emits the probe event before observing its failure", async () => {
    const r = recorder((target) =>
      target.name === "codex"
        ? { answer: "no", tail: "", error: null }
        : okResult(),
    );
    await probe(new AbortController().signal, three, r.deps);
    assert.deepEqual(r.log, [
      "probe:claude/a:true",
      "probe:codex/b:false",
      "failure:codex/b",
      "probe:gemini/c:true",
    ]);
  });

  // oracle: TestProbeTimeoutPolicy
  it("passes the default timeout and honors an override", async () => {
    const first = recorder(okResult);
    await probe(
      new AbortController().signal,
      [entry("a", [pair("claude", "m")])],
      first.deps,
    );
    assert.equal(first.calls[0]!.timeout, probeTimeout);
    const second = recorder(okResult);
    await probe(
      new AbortController().signal,
      [entry("a", [pair("claude", "m")])],
      second.deps,
      5n,
    );
    assert.equal(second.calls[0]!.timeout, 5n);
  });

  it("awaits targets one at a time", async () => {
    let running = 0;
    let peak = 0;
    const r = recorder(okResult);
    r.deps.probe = async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return okResult();
    };
    await probe(new AbortController().signal, three, r.deps);
    assert.equal(peak, 1);
  });

  it("propagates a rejected probe", async () => {
    const r = recorder(okResult);
    r.deps.probe = async () => {
      throw new Error("bug");
    };
    await assert.rejects(
      probe(new AbortController().signal, three, r.deps),
      /^Error: bug$/,
    );
  });

  it("records effort on logged probe events only when set", async () => {
    const r = recorder(okResult);
    const passed = await probe(
      new AbortController().signal,
      [
        entry("a", [
          { name: "claude", model: "m1", effort: "high" },
          { name: "codex", model: "m2" },
        ]),
      ],
      r.deps,
    );
    assert.equal(passed, true);
    assert.equal(r.events[0]!.effort, "high");
    assert.equal(Object.hasOwn(r.events[1]!, "effort"), false);
  });
});

it("cross-provider targets retain the CLI even when model IDs coincide", () => {
  assert.deepEqual(
    probeTargets([
      entry("a", [
        { name: "agy", model: "future", graderProvider: "codex" },
        {
          name: "copilot",
          model: "future",
          graderProvider: "codex",
          graderModel: "future",
          graderEffort: "high",
        },
      ]),
    ]),
    [
      pair("agy", "future"),
      pair("codex", "future"),
      pair("copilot", "future"),
      { ...pair("codex", "future"), effort: "high" },
    ],
  );
});
