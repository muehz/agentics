const fatalUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function encodeOutputBytes(text: string): Buffer {
  const parts: Buffer[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    } else if (code >= 0xdc80 && code <= 0xdcff) {
      parts.push(
        Buffer.from(text.slice(start, i)),
        Buffer.from([code - 0xdc00]),
      );
      start = i + 1;
    }
  }
  parts.push(Buffer.from(text.slice(start)));
  return Buffer.concat(parts);
}

function decodeJsonText(bytes: Buffer): string {
  let out = "";
  for (let i = 0; i < bytes.length;) {
    const first = bytes[i]!;
    if (first < 0x80) {
      out += String.fromCharCode(first);
      i++;
      continue;
    }
    const width =
      first >= 0xc2 && first <= 0xdf
        ? 2
        : first >= 0xe0 && first <= 0xef
          ? 3
          : first >= 0xf0 && first <= 0xf4
            ? 4
            : 0;
    if (width && i + width <= bytes.length) {
      try {
        out += fatalUtf8.decode(bytes.subarray(i, i + width));
        i += width;
        continue;
      } catch {
        /* Replace each invalid byte. */
      }
    }
    out += "\ufffd";
    i++;
  }
  return JSON.stringify(out).replace(
    /[<>&\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

const spaces = [
  "\t",
  "\n",
  "\v",
  "\f",
  "\r",
  " ",
  "\u0085",
  "\u00a0",
  "\u1680",
  ...Array.from({ length: 11 }, (_, i) => String.fromCodePoint(0x2000 + i)),
  "\u2028",
  "\u2029",
  "\u202f",
  "\u205f",
  "\u3000",
].map((s) => Buffer.from(s));
function trimJsonSpace(bytes: Buffer): Buffer {
  let start = 0,
    end = bytes.length;
  for (;;) {
    const match = spaces.find((s) =>
      bytes.subarray(start, start + s.length).equals(s),
    );
    if (!match) break;
    start += match.length;
  }
  for (;;) {
    const match = spaces.find(
      (s) =>
        end - s.length >= start &&
        bytes.subarray(end - s.length, end).equals(s),
    );
    if (!match) break;
    end -= match.length;
  }
  return bytes.subarray(start, end);
}

function isValidJson(bytes: Buffer): boolean {
  let depth = 0,
    string = false,
    escaped = false;
  for (const c of bytes) {
    if (string) {
      if (escaped) escaped = false;
      else if (c === 0x5c) escaped = true;
      else if (c === 0x22) string = false;
    } else if (c === 0x22) string = true;
    else if (c === 0x7b || c === 0x5b) {
      if (++depth > 10000) return false;
    } else if (c === 0x7d || c === 0x5d) depth--;
  }
  try {
    JSON.parse(bytes.toString("utf8"));
    return true;
  } catch {
    return false;
  }
}

/** Encode a synthetic vendor response using the retained fixture's wire format. */
export function encodeVendorOutput(
  lane: string,
  finalText: string,
  argv: readonly string[],
  callIndex = 0,
): Buffer {
  const bytes = encodeOutputBytes(finalText);
  const quote = decodeJsonText(bytes);
  if (lane === "claude") {
    const head = Buffer.from(
      `{"type":"result","subtype":"success","is_error":false,"result":${quote}`,
    );
    const object = trimJsonSpace(bytes);
    if (
      argv.includes("--json-schema") &&
      object[0] === 0x7b &&
      isValidJson(object)
    )
      return Buffer.concat([
        head,
        Buffer.from(',"structured_output":'),
        object,
        Buffer.from("}"),
      ]);
    return Buffer.concat([head, Buffer.from("}")]);
  }
  if (lane === "codex") {
    // Persistent exec calls start distinct threads. A resume names the
    // original thread immediately before the stdin marker.
    const thread =
      argv.at(-3) === "resume" && argv.at(-1) === "-"
        ? argv.at(-2)
        : `thread-${callIndex}`;
    return Buffer.from(
      `{"type":"thread.started","thread_id":${JSON.stringify(thread)}}\n{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":${quote}}}\n{"type":"turn.completed"}\n`,
    );
  }
  if (lane === "copilot")
    return Buffer.from(
      `{"type":"assistant.message","id":"message-id","parentId":"previous-event-id","data":{"content":${quote}}}\n{"type":"result","exitCode":0}\n`,
    );
  if (lane === "agy") {
    const modelIndex = argv.indexOf("--model");
    const model =
      modelIndex >= 0 && modelIndex + 1 < argv.length
        ? argv[modelIndex + 1]!
        : "agy-model";
    const init = Buffer.from(
      `{"event":"init","conversation_id":"conv-0","init":{"model":${JSON.stringify(model)}}}\n`,
    );
    const head = Buffer.from(
      `{"event":"result","result":{"conversation_id":"conv-0","status":"SUCCESS","response":${quote}`,
    );
    const object = trimJsonSpace(bytes);
    if (
      argv.includes("--json-schema") &&
      object[0] === 0x7b &&
      isValidJson(object)
    )
      return Buffer.concat([
        init,
        head,
        Buffer.from(',"structured_output":'),
        object,
        Buffer.from("}}\n"),
      ]);
    return Buffer.concat([init, head, Buffer.from("}}\n")]);
  }
  throw new Error("unsupported provider");
}
