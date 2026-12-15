import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { retainedRunReader } from "../cli/retained-reader.ts";
import {
  createQueueSink,
  encodeQueueEvent,
  queueHead,
  rfc3339Seconds,
} from "./events.ts";
import {
  queueLogFile,
  Status,
  type Dependencies,
  type EndEvent,
  type Event,
  type QueueLog,
} from "./types.ts";

const fixed = new Date("2026-11-11T12:34:56.789Z");
const clock = () => fixed;
const t = "2026-11-11T12:34:56Z";

function endEvent(overrides: Partial<EndEvent> = {}): EndEvent {
  return {
    ...queueHead("end", clock),
    entry: "e",
    attempt: 1n,
    asset: "skills/x/SKILL.md",
    commit: null,
    digest: null,
    classification: null,
    comparison: null,
    failures: [],
    exit: 0,
    retry: false,
    ...overrides,
  };
}

/** Accepts its first `accepted` writes, then throws each listed error in turn. */
function failingLog(accepted: number, errors: string[]) {
  const lines: string[] = [];
  let writes = 0;
  const log: QueueLog = {
    write(data) {
      writes++;
      if (writes > accepted) {
        throw new Error(errors[Math.min(writes - accepted, errors.length) - 1]);
      }
      lines.push(Buffer.from(data).toString("utf8"));
    },
  };
  return { log, lines };
}

/** Renders observed events as short labels so order and texts compare exactly. */
function recorder() {
  const seen: string[] = [];
  const observe = (event: Event) => {
    if (event.event === "diagnostic")
      seen.push(`diagnostic: ${event.error.message}`);
    else seen.push(event.event);
  };
  return { seen, observe };
}

describe("encodeQueueEvent", () => {
  it("writes an end event with every optional field absent in Go order", () => {
    assert.equal(
      encodeQueueEvent(endEvent()),
      `{"time":"${t}","event":"end","entry":"e","attempt":1,"asset":"skills/x/SKILL.md","commit":null,"digest":null,"classification":null,"comparison":null,"failures":[],"exit":0,"retry":false}\n`,
    );
  });

  it("writes present pointer fields as strings in place", () => {
    assert.equal(
      encodeQueueEvent(
        endEvent({
          commit: "c1",
          digest: "d1",
          classification: "passing",
          comparison: "improved",
          exit: 1,
          retry: true,
        }),
      ),
      `{"time":"${t}","event":"end","entry":"e","attempt":1,"asset":"skills/x/SKILL.md","commit":"c1","digest":"d1","classification":"passing","comparison":"improved","failures":[],"exit":1,"retry":true}\n`,
    );
  });

  it("negative: an empty failure message is omitted, a set one is HTML-escaped", () => {
    const line = encodeQueueEvent(
      endEvent({
        failures: [
          {
            scenario: "happy",
            configuration: "with_skill",
            provider: "claude",
            kind: "process",
            message: "",
          },
          {
            scenario: "s",
            configuration: "c",
            provider: "p",
            kind: "",
            message: "a<b>&c\u2028",
          },
        ],
        exit: 1,
      }),
    );
    assert.equal(
      line,
      `{"time":"${t}","event":"end","entry":"e","attempt":1,"asset":"skills/x/SKILL.md","commit":null,"digest":null,"classification":null,"comparison":null,"failures":[{"scenario":"happy","configuration":"with_skill","provider":"claude","kind":"process"},{"scenario":"s","configuration":"c","provider":"p","kind":"","message":"a\\u003cb\\u003e\\u0026c\\u2028"}],"exit":1,"retry":false}\n`,
    );
  });

  it("writes the empty strings of the panic form", () => {
    const line = encodeQueueEvent(
      endEvent({
        failures: [
          {
            scenario: "",
            configuration: "",
            provider: "",
            kind: "",
            message: "panic: boom",
          },
        ],
        exit: 1,
      }),
    );
    assert.equal(
      line,
      `{"time":"${t}","event":"end","entry":"e","attempt":1,"asset":"skills/x/SKILL.md","commit":null,"digest":null,"classification":null,"comparison":null,"failures":[{"scenario":"","configuration":"","provider":"","kind":"","message":"panic: boom"}],"exit":1,"retry":false}\n`,
    );
  });

  it("writes start, skip and probe events in Go order", () => {
    assert.equal(
      encodeQueueEvent({
        ...queueHead("start", clock),
        entry: "e",
        attempt: 2n,
        asset: "skills/x/SKILL.md",
        line: 7,
      }),
      `{"time":"${t}","event":"start","entry":"e","attempt":2,"asset":"skills/x/SKILL.md","line":7}\n`,
    );
    assert.equal(
      encodeQueueEvent({
        ...queueHead("skip", clock),
        entry: "e",
        attempt: 3n,
      }),
      `{"time":"${t}","event":"skip","entry":"e","attempt":3}\n`,
    );
    assert.equal(
      encodeQueueEvent({
        ...queueHead("probe", clock),
        provider: "claude",
        model: "m",
        ok: true,
      }),
      `{"time":"${t}","event":"probe","provider":"claude","model":"m","ok":true}\n`,
    );
  });

  it("negative: writes every int64 attempt as its exact decimal, as Go's int does", () => {
    for (const [attempt, text] of [
      [9007199254740993n, "9007199254740993"],
      [9223372036854775807n, "9223372036854775807"],
      [-9223372036854775808n, "-9223372036854775808"],
    ] as const) {
      assert.equal(
        encodeQueueEvent({ ...queueHead("skip", clock), entry: "e", attempt }),
        `{"time":"${t}","event":"skip","entry":"e","attempt":${text}}\n`,
      );
      assert.equal(
        encodeQueueEvent({
          ...queueHead("start", clock),
          entry: "e",
          attempt,
          asset: "a",
          line: 1,
        }),
        `{"time":"${t}","event":"start","entry":"e","attempt":${text},"asset":"a","line":1}\n`,
      );
      assert.match(
        encodeQueueEvent(endEvent({ attempt })),
        new RegExp(`"entry":"e","attempt":${text},"asset"`),
      );
    }
  });
});

describe("queueHead", () => {
  it("negative: stamps UTC at second precision, truncating milliseconds", () => {
    assert.deepEqual(queueHead("skip", clock), { time: t, event: "skip" });
    assert.equal(
      rfc3339Seconds(new Date("2026-01-02T03:04:05.999Z")),
      "2026-01-02T03:04:05Z",
    );
  });

  it("stamps the current time when no clock is given", () => {
    const pattern = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
    for (let i = 0; i < 100; i++) {
      const before = Math.floor(Date.now() / 1000) * 1000;
      const head = queueHead("start");
      assert.match(head.time, pattern);
      const stamped = Date.parse(head.time);
      assert.ok(stamped >= before && stamped <= Date.now(), head.time);
    }
  });
});

describe("createQueueSink", () => {
  it("names the log file as Go does", () => {
    assert.equal(queueLogFile, "queue.jsonl");
  });

  it("appends one whole line per event, then notifies the observer", () => {
    const { log, lines } = failingLog(Infinity, []);
    const { seen, observe } = recorder();
    const sink = createQueueSink({ log, observe });
    sink.emit({ ...queueHead("skip", clock), entry: "e", attempt: 1n });
    sink.emit(endEvent());
    assert.deepEqual(lines, [
      `{"time":"${t}","event":"skip","entry":"e","attempt":1}\n`,
      encodeQueueEvent(endEvent()),
    ]);
    assert.deepEqual(seen, ["skip", "end"]);
  });

  it("negative: logExit sends nothing and keeps the status when no write failed", () => {
    const { log } = failingLog(Infinity, []);
    const { seen, observe } = recorder();
    const sink = createQueueSink({ log, observe });
    sink.emit(endEvent());
    assert.equal(sink.logExit(Status.Complete), "complete");
    assert.deepEqual(seen, ["end"]);
  });

  it("negative: a failed write sends its diagnostic before the event", () => {
    const { log, lines } = failingLog(0, ["disk full"]);
    const { seen, observe } = recorder();
    const sink = createQueueSink({ log, observe });
    sink.emit({
      ...queueHead("start", clock),
      entry: "e",
      attempt: 1n,
      asset: "a",
      line: 1,
    });
    assert.deepEqual(lines, []);
    assert.deepEqual(seen, [
      "diagnostic: write queue.jsonl: disk full",
      "start",
    ]);
  });

  // oracle: TestQueueLogFailureCannotClaimSuccess
  it("negative: every failed write is reported and the first error is kept", () => {
    const { log } = failingLog(1, ["disk full", "quota"]);
    const { seen, observe } = recorder();
    const sink = createQueueSink({ log, observe });
    sink.emit({ ...queueHead("skip", clock), entry: "a", attempt: 1n });
    sink.emit({ ...queueHead("skip", clock), entry: "b", attempt: 1n });
    sink.emit({ ...queueHead("skip", clock), entry: "c", attempt: 1n });
    assert.deepEqual(seen, [
      "skip",
      "diagnostic: write queue.jsonl: disk full",
      "skip",
      "diagnostic: write queue.jsonl: quota",
      "skip",
    ]);
    seen.length = 0;
    const status = sink.logExit(Status.Complete);
    assert.equal(status, "incomplete", "expected incomplete");
    assert.deepEqual(seen, [
      "diagnostic: queue.jsonl is missing events after a write failure: disk full",
    ]);
  });

  it("negative: a failed write warns for every status and downgrades only complete", () => {
    const { log } = failingLog(0, ["disk full"]);
    const { seen, observe } = recorder();
    const sink = createQueueSink({ log, observe });
    sink.emit(endEvent());
    seen.length = 0;
    assert.equal(sink.logExit(Status.ProbeRejected), "probe-rejected");
    assert.equal(sink.logExit(Status.Incomplete), "incomplete");
    assert.deepEqual(seen, [
      "diagnostic: queue.jsonl is missing events after a write failure: disk full",
      "diagnostic: queue.jsonl is missing events after a write failure: disk full",
    ]);
  });

  it("warn and notify reach the observer without writing", () => {
    const { log, lines } = failingLog(Infinity, []);
    const observed: Event[] = [];
    const sink = createQueueSink({ log, observe: (e) => observed.push(e) });
    sink.warn("close queue.jsonl: bad descriptor");
    const failure = new Error("exit 1");
    sink.notify({
      event: "probe-failure",
      target: { name: "claude", model: "m" },
      answer: "no",
      tail: "t",
      error: failure,
    });
    sink.notify({ event: "panic", entry: "e", attempt: 1n, message: "boom" });
    sink.notify({ event: "summary", complete: 1, incomplete: 2, skipped: 3 });
    assert.deepEqual(lines, []);
    assert.equal(observed.length, 4);
    const [diagnostic, ...rest] = observed;
    assert.ok(diagnostic?.event === "diagnostic");
    assert.equal(diagnostic.error.message, "close queue.jsonl: bad descriptor");
    assert.deepEqual(
      rest.map((e) => e.event),
      ["probe-failure", "panic", "summary"],
    );
    assert.equal(sink.logExit(Status.Complete), "complete");
  });

  it("works without an observer", () => {
    const { log, lines } = failingLog(0, ["disk full"]);
    const sink = createQueueSink({ log });
    sink.emit(endEvent());
    sink.warn("x");
    assert.deepEqual(lines, []);
    assert.equal(sink.logExit(Status.Complete), "incomplete");
  });

  it("stamps heads with its clock", () => {
    const sink = createQueueSink({ log: failingLog(0, []).log, now: clock });
    assert.deepEqual(sink.head("probe"), { time: t, event: "probe" });
  });
});

describe("Dependencies", () => {
  it("accepts the retained run reader as its reader hooks", async () => {
    const deps: Dependencies = {
      reader: retainedRunReader,
      run: async () => {
        throw new Error("unused");
      },
      probe: async () => ({ answer: "ok", tail: "", error: null }),
    };
    assert.deepEqual(
      await deps.probe(AbortSignal.abort(), { name: "c", model: "m" }, 1n),
      { answer: "ok", tail: "", error: null },
    );
  });
});
