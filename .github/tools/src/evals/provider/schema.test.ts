import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, parse, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { encodeByteString } from "../encoding/byte-string.ts";
import { applyRunSchema, batchShim } from "./schema.ts";

type Vector = {
  ID: string;
  Lane: string;
  Executable: string;
  SchemaHex: string;
  JSONSchema: string;
  OutputSchema: string;
  NoStdout: boolean;
  Existing: boolean;
  MissingParent: boolean;
  Relative: boolean;
  DirectoryCollision: boolean;
  PathMode: string;
  Result: {
    InlineHex: string;
    Output: string;
    Error: string;
    FileHex: string;
    Exists: boolean;
    Mode: number;
    OriginalInline: string;
    OriginalOutput: string;
  };
};

const checkout = fileURLToPath(new URL("../../../../..", import.meta.url));

const volume = (path: string) => parse(path).root.toLowerCase();

// Relative-path cases need their fixtures on the checkout's volume: hosted Windows
// runners can keep their temp directory on C: and the checkout on D:.
function fixtureBase(): string {
  if (volume(tmpdir()) === volume(checkout)) return tmpdir();
  const base = join(checkout, "node_modules", ".cache");
  mkdirSync(base, { recursive: true });
  return base;
}

// oracle: TestApplyGeneratedSchema
// oracle: TestApplyRunSchemaPreservesBytesAndMode
// oracle: TestApplyRunSchemaSkipConditions
// oracle: TestApplyRunSchemaErrors
test(
  "negative: recorded Go schema oracle, byte strings and file effects",
  { timeout: 180_000 },
  async (t) => {
    const root = mkdtempSync(join(fixtureBase(), "agentics-schema-oracle-"));
    try {
      const platform = process.platform === "win32" ? "win32" : "posix";
      const oracle = JSON.parse(
        readFileSync(
          new URL(
            `./fixtures/recorded-cases/schema.${platform}.json`,
            import.meta.url,
          ),
          "utf8",
        ),
      ) as {
        Cases: Vector[];
        Batches: { Executable: string; Result: boolean }[];
      };
      assert.equal(oracle.Cases.length, process.platform === "win32" ? 20 : 18);
      for (const vector of oracle.Cases) {
        await t.test(`actual Go ${vector.ID}`, async () => {
          const dir = join(root, "ts-fixtures", vector.ID);
          mkdirSync(dir, { recursive: true });
          const output = join(dir, "codex.schema.json");
          let stdoutPath = join(dir, "stdout");
          writeFileSync(stdoutPath, "");
          if (
            vector.Relative ||
            vector.PathMode === "drive-relative" ||
            vector.PathMode === "rooted"
          )
            assert.ok(
              !isAbsolute(relative(process.cwd(), stdoutPath)),
              "relative stdout case needs its fixture on the working directory's volume",
            );
          if (vector.Relative) stdoutPath = relative(process.cwd(), stdoutPath);
          if (vector.PathMode === "rooted") stdoutPath = stdoutPath.slice(2);
          if (vector.PathMode === "drive-relative")
            stdoutPath =
              parse(stdoutPath).root.slice(0, 2) +
              relative(process.cwd(), stdoutPath);
          if (vector.Existing) {
            writeFileSync(output, "previous", { mode: 0o600 });
            chmodSync(output, 0o600);
          }
          if (vector.MissingParent) rmSync(dir, { recursive: true });
          if (vector.DirectoryCollision) mkdirSync(output);
          const request = {
            lane: vector.Lane,
            executable: vector.Executable,
            stdout: vector.NoStdout ? undefined : { path: stdoutPath, fd: -1 },
            jsonSchema: vector.JSONSchema,
            outputSchemaPath: vector.OutputSchema,
            sentinel: { preserved: true },
          };
          const before = structuredClone(request);
          Object.freeze(request.stdout);
          Object.freeze(request);
          const normalize = (value: string) => {
            let normalized = value.split(dir).join("<CASE>");
            if (vector.Relative)
              normalized = normalized
                .split(relative(process.cwd(), dir))
                .join("<CASE>");
            return normalized;
          };
          let actual = request;
          let failure: unknown;
          try {
            actual = (await applyRunSchema(
              request as Parameters<typeof applyRunSchema>[0],
              Buffer.from(vector.SchemaHex, "hex"),
              process.platform,
            )) as typeof request;
          } catch (error) {
            failure = error;
          }
          assert.deepEqual(
            request,
            before,
            "Go request value must remain unchanged",
          );
          assert.equal(request.jsonSchema, vector.Result.OriginalInline);
          assert.equal(request.outputSchemaPath, vector.Result.OriginalOutput);
          if (vector.Result.Error) {
            assert.ok(failure instanceof Error, "Go rejected this schema");
            assert.equal(normalize(failure.message), vector.Result.Error);
            assert.ok(failure.cause, "wrapped Go error must retain its cause");
          } else {
            if (failure) throw failure;
            assert.equal(
              Buffer.from(encodeByteString(actual.jsonSchema ?? "")).toString(
                "hex",
              ),
              vector.Result.InlineHex,
            );
            assert.equal(
              normalize(actual.outputSchemaPath ?? ""),
              vector.Result.Output,
            );
          }
          assert.equal(
            existsSync(output) && !statSync(output).isDirectory(),
            vector.Result.Exists,
          );
          if (vector.Result.Exists) {
            assert.equal(
              readFileSync(output).toString("hex"),
              vector.Result.FileHex,
            );
            if (process.platform !== "win32")
              assert.equal(statSync(output).mode & 0o777, vector.Result.Mode);
          }
        });
      }
      for (const vector of oracle.Batches) {
        await t.test(
          `actual Go batch extension ${JSON.stringify(vector.Executable)}`,
          () => {
            assert.equal(
              batchShim(vector.Executable, process.platform),
              vector.Result,
            );
          },
        );
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

// oracle: TestBatchShim
test("negative: Windows batch name uses Go extension semantics", () => {
  for (const name of [".cmd", ".BAT", "claude.CmD", "x\\.cmd", "x/y.BAT"])
    assert.equal(batchShim(name, "win32"), true, name);
  for (const name of ["cmd", "claude.cmd.txt", "x.cmd/y", "claude.exe", ""])
    assert.equal(batchShim(name, "win32"), false, name);
  assert.equal(batchShim(".cmd", "linux"), false);
});
