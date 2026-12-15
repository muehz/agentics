import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { fixtureTempDir as tmpdir } from "../platform/testing/fs-fixtures.ts";
import path from "node:path";
import { test } from "node:test";
import { publishFile, PublishedCloseError } from "./publication.ts";

type Row = {
  Case: string;
  Error: string;
  Published: boolean;
  CloseCause: boolean;
  PrimaryCause: boolean;
  Closes: number;
  Final: string;
  Candidate: string;
};

const EXPECTED_ROWS: readonly Row[] = [
  {
    Case: "default",
    Error: "",
    Published: false,
    CloseCause: false,
    PrimaryCause: false,
    Closes: 0,
    Final: "new",
    Candidate: "ABSENT",
  },
  {
    Case: "success",
    Error: "",
    Published: false,
    CloseCause: false,
    PrimaryCause: false,
    Closes: 1,
    Final: "new",
    Candidate: "ABSENT",
  },
  {
    Case: "landed-close",
    Error:
      "publish final: publication succeeded; close output root: root close failed",
    Published: true,
    CloseCause: true,
    PrimaryCause: false,
    Closes: 1,
    Final: "new",
    Candidate: "ABSENT",
  },
  {
    Case: "candidate-close",
    Error: "primary failed\nclose output root: root close failed",
    Published: false,
    CloseCause: true,
    PrimaryCause: true,
    Closes: 1,
    Final: "old",
    Candidate: "ABSENT",
  },
  {
    Case: "write-close",
    Error:
      "publication failed: primary failed\nclose output root: root close failed",
    Published: false,
    CloseCause: true,
    PrimaryCause: true,
    Closes: 1,
    Final: "old",
    Candidate: "ABSENT",
  },
];

function contains(
  error: unknown,
  predicate: (error: unknown) => boolean,
): boolean {
  if (predicate(error)) return true;
  if (
    error instanceof AggregateError &&
    error.errors.some((e) => contains(e, predicate))
  )
    return true;
  return (
    error instanceof Error &&
    error.cause !== undefined &&
    contains(error.cause, predicate)
  );
}

test(
  "negative: Windows publication closes its root and preserves close failures",
  {
    skip: process.platform !== "win32" && "native Windows close-root contract",
    timeout: 90_000,
  },
  async (t) => {
    const base = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-publication-close-"),
    );
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    for (const row of EXPECTED_ROWS)
      await t.test(row.Case, async () => {
        const dir = path.join(base, `ts-${row.Case}`);
        await fs.mkdir(dir);
        await fs.writeFile(path.join(dir, "final"), "old");
        const rootError = new Error("root close failed"),
          primary = new Error("primary failed");
        let closes = 0,
          error: unknown;
        try {
          await publishFile(dir, "final", Buffer.from("new"), 0o600, {
            candidate() {
              if (row.Case === "candidate-close") throw primary;
              return "candidate";
            },
            ...(row.Case === "write-close"
              ? {
                  write() {
                    return { bytesWritten: 0, error: primary };
                  },
                }
              : {}),
            ...(row.Case === "default"
              ? {}
              : {
                  async closeRoot(root) {
                    closes++;
                    await root.close();
                    if (row.Case.endsWith("close")) throw rootError;
                  },
                }),
          });
        } catch (cause) {
          error = cause;
        }
        const candidate = await fs
          .readFile(path.join(dir, "candidate"), "utf8")
          .catch((e: NodeJS.ErrnoException) => {
            if (e.code === "ENOENT") return "ABSENT";
            throw e;
          });
        assert.deepEqual(
          {
            Case: row.Case,
            Error:
              error instanceof Error
                ? error.message.replaceAll(dir, "<dir>")
                : "",
            Published: contains(error, (e) => e instanceof PublishedCloseError),
            CloseCause: contains(error, (e) => e === rootError),
            PrimaryCause: contains(error, (e) => e === primary),
            Closes: closes,
            Final: await fs.readFile(path.join(dir, "final"), "utf8"),
            Candidate: candidate,
          },
          row,
        );
      });
  },
);
