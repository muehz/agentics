import { strict as assert } from "node:assert";
import { test } from "node:test";
import { fromNodeError, isNotExist } from "./fs-error.ts";

// Replay the code/message retained from a native Darwin invalid-byte open.
// Selecting Darwin policy here does not qualify native filesystem behavior.
const capturedMessage =
  "EILSEQ: illegal byte sequence, open '/var/folders/h5/t85nd63d71x27_8gl5gw3l_w0000gn/T/agentics-oracle-fixture-l5G6Sl/fixture/�'";

function capturedError(): NodeJS.ErrnoException {
  return Object.assign(new Error(capturedMessage), { code: "EILSEQ" });
}

for (const op of ["open", "mkdir", "readdir"]) {
  test(`Darwin EILSEQ policy uses Go detail and preserves the caller's ${op} label`, () => {
    const source = capturedError();
    const path = "raw-\udcfe";
    const error = fromNodeError(op, path, source, "darwin");

    assert.equal(error.op, op);
    assert.equal(error.path, path);
    assert.equal(error.kind, "other");
    assert.equal(isNotExist(error), false);
    assert.equal(error.cause, source);
    // Go 1.27.3 syscall/zerrors_darwin_arm64.go: EILSEQ = 0x5c, errno 92.
    assert.equal(error.detail, "illegal byte sequence");
    assert.equal(error.message, `${op} ${path}: illegal byte sequence`);
  });
}

for (const platform of ["linux", "win32"] as const) {
  test(`${platform} EILSEQ policy retains the original diagnostic`, () => {
    const source = capturedError();
    const path = "raw-\udcfe";
    const error = fromNodeError("open", path, source, platform);

    assert.equal(error.op, "open");
    assert.equal(error.path, path);
    assert.equal(error.kind, "other");
    assert.equal(isNotExist(error), false);
    assert.equal(error.cause, source);
    assert.equal(error.detail, capturedMessage);
    assert.equal(error.message, `open ${path}: ${capturedMessage}`);
  });
}

for (const code of ["UNKNOWN", undefined]) {
  test(`Darwin preserves an EILSEQ-like message with ${code ?? "no"} code`, () => {
    const source: NodeJS.ErrnoException = new Error(capturedMessage);
    if (code !== undefined) source.code = code;
    const path = "caller/path: label";
    const error = fromNodeError("readdir", path, source, "darwin");

    assert.equal(error.op, "readdir");
    assert.equal(error.path, path);
    assert.equal(error.kind, "other");
    assert.equal(isNotExist(error), false);
    assert.equal(error.cause, source);
    assert.equal(error.detail, capturedMessage);
    assert.equal(error.message, `readdir ${path}: ${capturedMessage}`);
  });
}
