// Local maintainer entry for fixture capture. Only a verified Go result can reach stdout.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

interface Result {
  status: number | null;
  signal?: NodeJS.Signals | null;
  error?: Error;
  stdout: string;
  stderr: string;
}

const failure = { error: "check the Go toolchain and guard replay" };
type Capture = { json: string } | { error: string };

// Never forward arbitrary test output, even when the child labels it an error.
const guidance = [
  "provide one capture request up to 1 MiB",
  "provide one unambiguous JSON capture request",
  "provide exactly one payload or log object",
  "specify a supported provider, tool and dialect",
  "specify all three guard decisions and a known reason for each denial",
  "match the reported guard and category to an expected denial",
  "provide a matching block-mode detection log",
  "supply a synthetic command for the detection log",
  "match the native provider call, tool and initial dialect",
  "supply a supported synthetic shell selector",
  "supply a supported synthetic command and operands",
  "check synthetic case fields",
  "check the guard regression configuration",
  "reproduce the reported denial on the originating provider",
  "check the synthetic command and all three guard decisions",
];

function decode(result: Result): Capture {
  if (result.error || result.signal || result.status === null) return failure;
  if (result.status !== 0) {
    const reason = guidance.find(
      (text) => result.stderr === "AGX_CAPTURE_ERROR\t" + text + "\n",
    );
    return reason ? { error: reason } : failure;
  }
  const json = /^AGX_CAPTURE_OK\t([^\r\n]+)\nPASS\n$/.exec(result.stdout)?.[1];
  if (!json || result.stderr !== "") return failure;
  // Go computes the case ID over the canonical record with its ID still empty.
  // Verify the exact frame without implementing a second command policy here.
  const tc = JSON.parse(json);
  if (
    !tc ||
    tc.provenance !== "redacted" ||
    !tc.command ||
    !tc.expected ||
    JSON.stringify(tc) !== json
  )
    return failure;
  const hash = createHash("sha256")
    .update(JSON.stringify({ ...tc, id: "" }))
    .digest("hex");
  return tc.id === "capture-" + hash.slice(0, 24) ? { json } : failure;
}

type Run = (file: string, args: string[], input?: Buffer) => Result;

/** Build and replay in owned scratch. A cleanup failure also withholds the case. */
export function capture(input: Buffer, run: Run, temp: string): Capture {
  try {
    const scratch = fs.mkdtempSync(path.join(temp, "fixture-capture-"));
    try {
      const binary = path.join(
        scratch,
        process.platform === "win32" ? "hook.test.exe" : "hook.test",
      );
      const build = run("go", ["test", "-c", "-o", binary, "."]);
      if (
        build.error ||
        build.signal ||
        build.status !== 0 ||
        build.stdout !== "" ||
        build.stderr !== ""
      )
        return failure;
      return decode(
        run(
          binary,
          ["-test.run=^TestCaptureFixture$", "--", "capture-fixture"],
          input,
        ),
      );
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
    }
  } catch {
    return failure;
  }
}

async function main(): Promise<Capture> {
  try {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 1 << 20)
        return { error: "provide one capture request up to 1 MiB" };
      chunks.push(chunk);
    }
    const cwd = path.resolve(
      import.meta.dirname,
      "../../../../hooks/go/cmd/hook",
    );
    const run: Run = (file, args, input) => {
      // Own even the test binary's temporary home and logs if it exits before cleanup.
      const scratch = path.dirname(file);
      const env =
        input === undefined
          ? process.env
          : { ...process.env, TMPDIR: scratch, TEMP: scratch, TMP: scratch };
      return spawnSync(file, args, {
        cwd,
        env,
        input,
        encoding: "utf8",
        windowsHide: true,
      });
    };
    return capture(Buffer.concat(chunks), run, os.tmpdir());
  } catch {
    return failure;
  }
}

if (import.meta.main) {
  const result = await main();
  if ("json" in result) process.stdout.write(result.json + "\n");
  else {
    console.error(result.error);
    process.exitCode = 1;
  }
}
