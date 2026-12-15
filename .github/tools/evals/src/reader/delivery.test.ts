import assert from "node:assert/strict";
import test from "node:test";
import { FailureKind } from "../runs/failure.ts";
import { CoverageError } from "./coverage.ts";
import { checkDelivery } from "./delivery.ts";
import { footer, footerPrefix, headerPrefix } from "./paging.ts";

// Copilot CLI 1.0.109 streams, from the spike's copilot-pass2-8000 and
// copilot-pass2-32000 runs: trimmed to the events around the one tool call,
// page bodies cut to a few lines, and ids, paths and skill lists masked.
const sha8000 =
  "0be3a6e2656a99b0b7e268291daf3e5a7446e1742eaaab76a076badfee563085";
const sha32000 =
  "b491ffc111f330c384cffda0c6ddbe4ab67d3a1194fdc56b5383588413194a4c";
const line = (n: string, tag: string) =>
  `line ${n} ${tag} lorem ipsum dolor sit amet consectetur adipiscing\n`;
const page8000 =
  `[packet-reader] sentinel.txt page 1 of 8, bytes 1-7768 of 60066, file sha256 ${sha8000}\n` +
  "SENTINEL-76387171f40f7b1c\n" +
  line("000000", "76387171f40f7b1c") +
  line("000097", "76387171f40f7b1c") +
  "[packet-reader] end of page 1 of 8";
const page32000 =
  `[packet-reader] sentinel.txt page 1 of 4, bytes 1-31784 of 96011, file sha256 ${sha32000}\n` +
  "SENTINEL-ccdddddd668c3766\n" +
  line("000000", "ccdddddd668c3766") +
  line("000401", "ccdddddd668c3766") +
  "[packet-reader] end of page 1 of 4";
const spillPreview =
  "Output too large to read at once (31.2 KB). Saved to: <TEMP>\\<SPILL>-copilot-tool-output-<ID>.txt\n" +
  "Consider using tools like grep (for searching), head/tail (for viewing start/end), view with view_range (for specific sections), or jq (for JSON) to examine portions of the output.\n\n" +
  "Preview (first 500 chars):\n" +
  page32000.slice(0, page32000.indexOf("line ")) +
  ["000000", "000001", "000002", "000003"]
    .map((n) => line(n, "ccdddddd668c3766"))
    .join("") +
  "line 000004 ccd";

const event = (value: unknown) => JSON.stringify(value) + "\n";
const toolStart = event({
  type: "tool.execution_start",
  data: {
    toolCallId: "<CALL>",
    toolName: "packet-read_packet_file",
    arguments: { path: "sentinel.txt", page: 1 },
    turnId: "0",
    model: "mock-luna",
    toolTitle: "read_packet_file",
    mcpServerName: "packet",
  },
  id: "<ID>",
  timestamp: "2026-11-21T17:43:42.813Z",
  parentId: "<ID>",
});
const complete = (content: string, detailed: string, telemetry: unknown) =>
  event({
    type: "tool.execution_complete",
    data: {
      toolCallId: "<CALL>",
      model: "mock-luna",
      interactionId: "<ID>",
      turnId: "0",
      rte: false,
      success: true,
      result: {
        content,
        detailedContent: detailed,
        contents: [{ type: "text", text: detailed }],
      },
      toolTelemetry: telemetry,
    },
    id: "<ID>",
    timestamp: "2026-11-21T17:43:42.817Z",
    parentId: "<ID>",
  });
const surrounding = (body: string) =>
  event({
    type: "session.start",
    data: { sessionId: "<SESSION>", copilotVersion: "1.0.109" },
  }) +
  event({ type: "session.skills_loaded", data: { skills: ["<SKILLS>"] } }) +
  toolStart +
  body +
  event({ type: "assistant.message", data: { content: "SPIKE-DONE" } }) +
  event({ type: "result", sessionId: "<SESSION>", exitCode: 0 });

const stream8000 = surrounding(
  complete(page8000, page8000, {
    metrics: {
      mcp_result_content_bytes: 7944,
      large_output_threshold_bytes: 20480,
    },
  }),
);
const stream32000 = surrounding(
  complete(spillPreview, page32000, {
    properties: {
      largeOutputWrittenToFile: "true",
      largeOutputOriginalSizeBytes: "31961",
    },
    metrics: { large_output_threshold_bytes: 20480 },
  }),
);

const start = (pageBytes: number) =>
  event({ ts: "2026-11-21T17:43:41.022Z", tool: "start", files: 1, pageBytes });
const read = (path: string, page: number, pages: number, sha: string) =>
  event({
    ts: "2026-11-21T17:43:42.816Z",
    tool: "read_packet_file",
    path,
    page,
    pages,
    bytes: 7768,
    sha256: sha,
    ok: true,
  });
const log8000 = start(8000) + read("sentinel.txt", 1, 8, sha8000);
const log32000 = start(32000) + read("sentinel.txt", 1, 4, sha32000);

function refused(message: string) {
  return (error: unknown) => {
    assert.ok(error instanceof CoverageError, String(error));
    assert.equal(error.kind, FailureKind.IncompleteRead);
    assert.equal(error.message, message);
    return true;
  };
}

test("headerPrefix is the header up to the byte range", () => {
  const prefix = headerPrefix("sentinel.txt", 1, 8);
  assert.equal(prefix, "[packet-reader] sentinel.txt page 1 of 8,");
  assert.ok(page8000.startsWith(prefix));
  assert.ok(page8000.endsWith(footerPrefix(1, 8)));
});

test("a page with loud incomplete footer and pending-files trailer passes", () => {
  const pageWithWarningAndTrailer =
    `[packet-reader] sentinel.txt page 1 of 8, bytes 1-7500 of 60066, file sha256 ${sha8000}\n` +
    "body\n" +
    `${footer(1, 8, true)}\n` +
    "[packet-reader] pending incomplete files: sentinel.txt (missing 2-8)";
  const stream = event({
    type: "tool.execution_complete",
    data: { success: true, result: { content: pageWithWarningAndTrailer } },
  });
  checkDelivery("copilot", log8000, stream);
});

test("negative: footer prefix 1 of 10 does not satisfy 1 of 1", () => {
  const logOne = start(8000) + read("sentinel.txt", 1, 1, sha8000);
  const wrongPages =
    `[packet-reader] sentinel.txt page 1 of 1, bytes 1-10 of 10, file sha256 ${sha8000}\n` +
    "body\n" +
    "[packet-reader] end of page 1 of 10";
  const stream = event({
    type: "tool.execution_complete",
    data: { success: true, result: { content: wrongPages } },
  });
  assert.throws(
    () => checkDelivery("copilot", logOne, stream),
    refused("copilot was not shown sentinel.txt page 1 of 1 in full"),
  );
});

test("a page delivered whole passes", () => {
  checkDelivery("copilot", log8000, stream8000);
});

test("negative: a spilled page fails even though its detailed content is whole", () => {
  assert.throws(
    () => checkDelivery("copilot", log32000, stream32000),
    refused("copilot was not shown sentinel.txt page 1 of 4 in full"),
  );
});

test("a repeated read of one page passes with one matching event", () => {
  const log = log8000 + read("sentinel.txt", 1, 8, sha8000);
  checkDelivery("copilot", log, stream8000);
});

test("an event with only success and content passes", () => {
  const stream = event({
    type: "tool.execution_complete",
    data: { success: true, result: { content: page8000 } },
  });
  checkDelivery("copilot", log8000, stream);
});

test("negative: the first undelivered page in log order is named", () => {
  const log =
    start(8000) +
    read("sentinel.txt", 1, 8, sha8000) +
    read("sentinel.txt", 3, 8, sha8000) +
    read("bank.md", 2, 2, sha32000);
  assert.throws(
    () => checkDelivery("copilot", log, stream8000),
    refused("copilot was not shown sentinel.txt page 3 of 8 in full"),
  );
});

test("negative: a page whose header or footer belongs to another page fails", () => {
  const otherFooter = page8000.replace(
    "end of page 1 of 8",
    "end of page 2 of 8",
  );
  const stream = event({
    type: "tool.execution_complete",
    data: { success: true, result: { content: otherFooter } },
  });
  assert.throws(
    () => checkDelivery("copilot", log8000, stream),
    refused("copilot was not shown sentinel.txt page 1 of 8 in full"),
  );
  const otherPath = page8000.replace("sentinel.txt page", "sentinel.md page");
  assert.throws(
    () =>
      checkDelivery(
        "copilot",
        log8000,
        event({
          type: "tool.execution_complete",
          data: { result: { content: otherPath } },
        }),
      ),
    refused("copilot was not shown sentinel.txt page 1 of 8 in full"),
  );
});

test("negative: content outside a tool.execution_complete event does not count", () => {
  const stream =
    "not json " +
    page8000 +
    "\n" +
    event({ type: "assistant.message", data: { content: page8000 } }) +
    event({
      type: "tool.execution_complete",
      data: { result: { detailedContent: page8000 } },
    });
  assert.throws(
    () => checkDelivery("copilot", log8000, stream),
    refused("copilot was not shown sentinel.txt page 1 of 8 in full"),
  );
});

test("a log with no served page needs no event, and failed reads are ignored", () => {
  const failed = event({
    ts: "2026-11-21T17:43:42.816Z",
    tool: "read_packet_file",
    requested: "sentinel.txt",
    page: 9,
    ok: false,
    error: "no page 9 of 8",
  });
  checkDelivery("copilot", start(8000) + failed, "");
});
