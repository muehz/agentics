import assert from "node:assert/strict";
import { test } from "node:test";
import {
  withAgenticsPrompt,
  withPaging,
  withPagingBase64,
  withPagingText,
} from "./recorded-prompt.ts";

const anchor =
  "For example, references/pr-mode.md in skills/triage/SKILL.md is skills/triage/references/pr-mode.md.\n";
const block =
  "\n" +
  "Keep the output of each command under 30,000 bytes. Some providers silently cut the middle out of a longer output. Read\n" +
  "any file over 30,000 bytes in line ranges, one range per command, and never print several files in one command. A file\n" +
  "you have read only in part has not been read in full.\n" +
  "\n";
const before = "packet root.\n" + anchor + "The packet holds the target.\n";
const after =
  "packet root.\n" + anchor + block + "The packet holds the target.\n";
const b64 = (value: string | Buffer) => Buffer.from(value).toString("base64");

test("recorded prompt gains the paging block right after the anchor line", () => {
  assert.deepEqual(withPaging(Buffer.from(before)), Buffer.from(after));
});

test("recorded prompt keeps every byte around the anchor, invalid UTF-8 included", () => {
  const raw = (text: string) =>
    Buffer.concat([
      Buffer.from([0xfe, 0xff]),
      Buffer.from(text),
      Buffer.from([0x80]),
    ]);
  assert.deepEqual(withPaging(raw(before)), raw(after));
});

test("negative: a recorded prompt without the anchor line is refused", () => {
  assert.throws(() => withPaging(Buffer.from("packet root.\n")), {
    message: /recorded Go prompt holds the paging anchor 0 times, not once/,
  });
});

test("negative: a recorded prompt with the anchor line twice is refused", () => {
  assert.throws(() => withPaging(Buffer.from(before + anchor)), {
    message: /recorded Go prompt holds the paging anchor 2 times, not once/,
  });
});

test("negative: an anchor that does not end its line is refused", () => {
  assert.throws(() => withPaging(Buffer.from(anchor.trimEnd() + " more\n")), {
    message: /paging anchor does not end its line/,
  });
});

test("negative: a recorded prompt that already pages is refused", () => {
  assert.throws(() => withPaging(Buffer.from(after)), {
    message: /recorded Go prompt already holds the paging block/,
  });
});

test("base64 Go-string bytes keep a non-UTF-8 byte", () => {
  const raw = (text: string) =>
    Buffer.concat([
      Buffer.from("### "),
      Buffer.from([0xe2, 0x82]),
      Buffer.from("\n" + text),
    ]);
  assert.equal(withPagingBase64(b64(raw(before))), b64(raw(after)));
});

test("JSON string prompts gain the block", () => {
  assert.equal(withPagingText("é " + before), "é " + after);
});

test("recorded Agentics evaluator framing updates to Agentics while preserving all other bytes", () => {
  const readOnly = Buffer.from(
    "You are a READ-ONLY evaluator for the Agentics `docs` skill.\n" + before,
  );
  const expectedReadOnly = Buffer.from(
    "You are a READ-ONLY evaluator for the Agentics `docs` skill.\n" + after,
  );
  assert.deepEqual(withPaging(readOnly), expectedReadOnly);
  assert.deepEqual(
    withAgenticsPrompt(
      Buffer.from("You are an evaluator for the Agentics `git` skill.\n"),
    ),
    Buffer.from("You are an evaluator for the Agentics `git` skill.\n"),
  );
});
