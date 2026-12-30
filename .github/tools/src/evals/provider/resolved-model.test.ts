import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { test } from "node:test";
import { resolvedModel, vendorReport } from "./resolved-model.ts";

// SYNTHETIC DOCUMENTATION-DERIVED fixture, not a captured model response.
// Source supplied and verified by Root on 2026-11-09:
// https://code.claude.com/docs/en/agent-sdk/typescript#sdkresultmessage
// Only the selected shape is represented: a result envelope with modelUsage
// mapping model names to usage objects. Usage metrics are irrelevant here.
// These keys can include main, subagent and internal calls: display only,
// never attribution or proof of the requested model pin.
const model = "claude-haiku-5-5";
const otherModel = "synthetic-internal-model";
const sample = JSON.stringify({
  type: "result",
  subtype: "success",
  modelUsage: { [model]: {} },
});

const positiveCases = [
  {
    name: "Claude success returns the documented modelUsage key",
    raw: sample,
    expected: model,
  },
  {
    name: "Claude selects the first of two modelUsage keys",
    raw: JSON.stringify({
      type: "result",
      subtype: "success",
      modelUsage: { [model]: {}, [otherModel]: {} },
    }),
    expected: model,
  },
  {
    name: "Claude follows reversed modelUsage key order",
    raw: JSON.stringify({
      type: "result",
      subtype: "success",
      modelUsage: { [otherModel]: {}, [model]: {} },
    }),
    expected: otherModel,
  },
  {
    name: "Claude error result can report modelUsage",
    raw: JSON.stringify({
      type: "result",
      subtype: "error_during_execution",
      modelUsage: { [model]: {} },
    }),
    expected: model,
  },
  {
    name: "Claude accepts JSON surrounding whitespace",
    raw: ` \t\r\n${sample}\n`,
    expected: model,
  },
];

for (const { name, raw, expected } of positiveCases) {
  test(name, () => {
    assert.equal(resolvedModel("claude", Buffer.from(raw)), expected);
  });
}

test("Claude reads only the retained Uint8Array view", () => {
  const backing = Buffer.from(`prefix${sample}suffix`);
  const raw = new Uint8Array(
    backing.buffer,
    backing.byteOffset + 6,
    Buffer.byteLength(sample),
  );
  assert.equal(resolvedModel("claude", raw), model);
});

const negativeCases: { name: string; raw: string | Uint8Array }[] = [
  { name: "missing modelUsage", raw: '{"type":"result","subtype":"success"}' },
  { name: "empty modelUsage", raw: '{"type":"result","modelUsage":{}}' },
  ...[null, [], "model", 7, true].map((modelUsage) => ({
    name: `wrong map type ${JSON.stringify(modelUsage)}`,
    raw: JSON.stringify({ type: "result", modelUsage }),
  })),
  ...[null, [], "usage", 7, true].map((usage) => ({
    name: `wrong usage object type ${JSON.stringify(usage)}`,
    raw: JSON.stringify({ type: "result", modelUsage: { [model]: usage } }),
  })),
  {
    name: "missing result envelope type",
    raw: JSON.stringify({ modelUsage: { [model]: {} } }),
  },
  {
    name: "assistant envelope is not a result",
    raw: JSON.stringify({ type: "assistant", modelUsage: { [model]: {} } }),
  },
  {
    name: "nested modelUsage is not the result field",
    raw: JSON.stringify({
      type: "result",
      data: { modelUsage: { [model]: {} } },
    }),
  },
  {
    name: "array of result envelopes is not a result envelope",
    raw: `[${sample}]`,
  },
  {
    name: "requested model is not vendor evidence",
    raw: JSON.stringify({ type: "result", model, requestedModel: model }),
  },
  {
    name: "model in result text is not vendor evidence",
    raw: JSON.stringify({ type: "result", result: sample }),
  },
  {
    name: "model in scorecard is not vendor evidence",
    raw: JSON.stringify({ type: "result", scorecard: { model } }),
  },
  { name: "plain model text", raw: model },
  {
    name: "fenced JSON text",
    raw: `\x60\x60\x60json\n${sample}\n\x60\x60\x60`,
  },
  { name: "empty raw bytes", raw: "" },
  { name: "whitespace only", raw: " \t\r\n" },
  { name: "malformed JSON", raw: '{"type":"result","modelUsage":' },
  { name: "null JSON", raw: "null" },
  { name: "scalar JSON", raw: "42" },
  { name: "JSON string", raw: JSON.stringify(sample) },
  { name: "trailing non JSON input", raw: `${sample}junk` },
  { name: "second JSON document", raw: `${sample}\n{}` },
  {
    name: "UTF8 BOM is not JSON whitespace",
    raw: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(sample)]),
  },
  {
    name: "invalid UTF8 outside a JSON string",
    raw: Buffer.concat([Buffer.from([0xff]), Buffer.from(sample)]),
  },
  {
    name: "invalid UTF8 inside a model name",
    raw: Buffer.concat([
      Buffer.from('{"type":"result","modelUsage":{"claude-'),
      Buffer.from([0xff]),
      Buffer.from('":{}}}'),
    ]),
  },
];

for (const { name, raw } of negativeCases) {
  test(`Claude returns undefined without throwing: ${name}`, () => {
    assert.equal(
      resolvedModel("claude", typeof raw === "string" ? Buffer.from(raw) : raw),
      undefined,
    );
  });
}

// No confirmed vendor field sample exists for these lanes. These inputs are
// deliberate decoys, not claims about actual Codex or Copilot output.
for (const lane of ["codex", "copilot", "unknown", "", "Claude"]) {
  test(`${JSON.stringify(lane)} lane does not infer a model from arbitrary fields`, () => {
    for (const raw of [
      sample,
      JSON.stringify({
        type: "assistant.message",
        model,
        data: { model, content: sample },
      }),
      JSON.stringify({
        type: "item.completed",
        item: { type: "agent_message", model, text: sample },
      }),
      "not json",
    ]) {
      assert.equal(resolvedModel(lane, Buffer.from(raw)), undefined);
    }
  });
}

for (const lane of ["claude", "codex", "copilot", "unknown"]) {
  test(`${lane} preserves retained raw bytes and surrounding backing bytes`, () => {
    for (const input of [
      Buffer.from(sample),
      Buffer.from('{"type":'),
      Buffer.from([0xff, 0x00, 0xef, 0xbb, 0xbf]),
    ]) {
      const backing = Buffer.concat([
        Buffer.from([0xaa]),
        input,
        Buffer.from([0xbb]),
      ]);
      const before = Buffer.from(backing);
      const raw = new Uint8Array(
        backing.buffer,
        backing.byteOffset + 1,
        input.byteLength,
      );
      resolvedModel(lane, raw);
      assert.deepEqual(backing, before);
      const bufferRaw = Buffer.from(input);
      resolvedModel(lane, bufferRaw);
      assert.deepEqual(bufferRaw, input);
    }
  });
}

const vendor = (lane: string, ...events: unknown[]) =>
  vendorReport(
    lane,
    Buffer.from(events.map((event) => JSON.stringify(event)).join("\n")),
  );

test("a vendor report keeps every model key and version while the display value stays the first", () => {
  const result = {
    type: "result",
    modelUsage: { [otherModel]: {}, [model]: {} },
  };
  assert.deepEqual(vendor("claude", result), {
    models: [otherModel, model],
    versions: [],
  });
  assert.equal(
    resolvedModel("claude", Buffer.from(JSON.stringify(result))),
    otherModel,
  );
  assert.deepEqual(
    vendor(
      "claude",
      { type: "system", subtype: "init", claude_code_version: "2.1.0" },
      { type: "assistant", modelUsage: { decoy: {} } },
      result,
      { type: "result", modelUsage: { third: {}, [model]: {} } },
    ),
    { models: [otherModel, model, "third"], versions: ["2.1.0"] },
  );
  assert.deepEqual(
    vendor(
      "agy",
      { event: "init", init: { model: "first" } },
      { event: "init", init: { model: "second" } },
    ),
    { models: ["first", "second"], versions: [] },
  );
  assert.deepEqual(
    vendor("copilot", {
      type: "session.start",
      data: { copilotVersion: "1.0.4", selectedModel: "requested" },
    }),
    { models: [], versions: ["1.0.4"] },
  );
  assert.deepEqual(
    vendor(
      "copilot",
      { type: "tool.execution_start", data: { model: "caller" } },
      { type: "tool.execution_complete", data: { model: "caller" } },
      { type: "assistant.message", data: { model: "author", content: "x" } },
      { type: "assistant.message", data: { model: " ", content: "x" } },
      { type: "session.model_change", data: { newModel: "requested" } },
      { type: "session.other", data: { model: "planned" } },
    ),
    { models: ["caller", "author"], versions: [] },
  );
});

test("negative: a vendor report infers nothing from requests, answers or malformed output", () => {
  const nothing = { models: [], versions: [] };
  for (const lane of ["claude", "codex", "copilot", "agy", "unknown"]) {
    assert.deepEqual(vendor(lane), nothing);
    assert.deepEqual(
      vendor(lane, { type: "result", model, result: sample }),
      nothing,
    );
    assert.deepEqual(vendorReport(lane, Buffer.from("not json")), nothing);
    assert.deepEqual(vendorReport(lane, Buffer.from([0xff, 0x00])), nothing);
  }
  assert.deepEqual(
    vendor(
      "claude",
      { type: "system", subtype: "init", claude_code_version: "two words" },
      { type: "system", subtype: "init", claude_code_version: 2 },
      { type: "assistant", claude_code_version: "2.1.0" },
      { type: "result", modelUsage: { [model]: null } },
    ),
    nothing,
  );
});
