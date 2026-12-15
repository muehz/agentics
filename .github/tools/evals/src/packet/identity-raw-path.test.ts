import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  fixtureTempDir as tmpdir,
  probeRawNames,
} from "../platform/testing/fs-fixtures.ts";
import path from "node:path";
import { test } from "node:test";
import { configurationRoot } from "./identity.ts";
import { buildConfiguration } from "./configuration.ts";
import { artifactPrompt } from "./artifact-prompt.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { FilesystemError, isNotExist } from "../platform/fs-error.ts";

type Role = "" | "repo" | "output" | "snapshot";
interface Result {
  Name: string;
  Path: Buffer;
  Role: Role;
  Error: Buffer | null;
  Op: string;
  ErrorPath: Buffer | null;
  Detail: string;
  Missing: boolean;
}

function inventory(directory: Buffer): Record<string, string> {
  const entries: [string, string][] = [];
  const walk = (current: Buffer, relative = Buffer.alloc(0)) => {
    for (const entry of fs.readdirSync(current, {
      encoding: "buffer",
      withFileTypes: true,
    })) {
      const full = Buffer.concat([current, Buffer.from("/"), entry.name]);
      const rel = Buffer.concat([relative, entry.name]);
      entries.push([
        rel.toString("hex"),
        entry.isSymbolicLink()
          ? `link:${fs.readlinkSync(full, { encoding: "buffer" }).toString("hex")}`
          : entry.isDirectory()
            ? "directory"
            : `file:${fs.readFileSync(full).toString("base64")}`,
      ]);
      if (entry.isDirectory())
        walk(full, Buffer.concat([rel, Buffer.from("/")]));
    }
  };
  walk(directory);
  return Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b)));
}

test(
  "negative: POSIX raw path configuration roots retain metadata and early role refusal",
  { skip: process.platform === "win32" ? "POSIX byte filenames" : false },
  async (t) => {
    const scratch = fs.mkdtempSync(path.join(tmpdir(), "agentics-raw-root-"));
    t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
    const full = (prefix: string, bytes: Buffer) =>
      Buffer.concat([Buffer.from(scratch + "/" + prefix), bytes]);
    const cases: Result[] = [];
    const unsafe: {
      name: string;
      pathname: Buffer;
      kind: "unsafe" | "enotdir" | "absent";
    }[] = [];
    const capability = await probeRawNames(scratch, [
      Buffer.from([0xfe]),
      Buffer.from([0xff]),
      Buffer.from([0xe2, 0x82]),
    ]);
    for (const [name, bytes] of [
      ["FE file", Buffer.from([0xfe])],
      ["FF file", Buffer.from([0xff])],
      ["truncated UTF8 file", Buffer.from([0xe2, 0x82])],
    ] as const) {
      const pathname = full("file-", bytes);
      const supported =
        capability.find((row) => row.name === bytes.toString("base64"))!
          .file === "preserved";
      if (supported)
        fs.writeFileSync(pathname, Buffer.from([0, 254, 255, 13, 10]));
      else
        await t.test(
          `physical identity ${name}`,
          {
            skip: "volume rejects this physical filename with EILSEQ; invalid-path role refusals and portable file guards run",
          },
          () => {},
        );
      const decoy = Buffer.from(decodeByteString(pathname));
      fs.mkdirSync(decoy, { recursive: true });
      unsafe.push({
        name: supported ? name : `${name} invalid-path refusal`,
        pathname,
        kind: supported ? "unsafe" : "absent",
      });
    }
    const portableFile = full("portable-file-", Buffer.from("£"));
    fs.writeFileSync(portableFile, Buffer.from([0, 254, 255, 13, 10]));
    unsafe.push({
      name: "portable UTF8 file",
      pathname: portableFile,
      kind: "unsafe",
    });
    unsafe.push({
      name: "portable file ancestor preserves ENOTDIR",
      pathname: Buffer.concat([portableFile, Buffer.from("/child")]),
      kind: "enotdir",
    });
    const rawLink = full("link-", Buffer.from([0xfe]));
    fs.mkdirSync(path.join(scratch, "actual", "child"), { recursive: true });
    const rawLinkSupported = capability[0]!.symlink === "preserved";
    if (rawLinkSupported) fs.symlinkSync("actual", rawLink);
    else
      await t.test(
        "physical FE symlink ancestor",
        {
          skip: "volume rejects FE directory entries with EILSEQ; portable link ancestor and invalid-path role refusals run",
        },
        () => {},
      );
    fs.symlinkSync("actual", path.join(scratch, "portable-link-£"));
    unsafe.push({
      name: "portable symlink ancestor",
      pathname: Buffer.from(path.join(scratch, "portable-link-£", "child")),
      kind: "unsafe",
    });
    fs.mkdirSync(
      Buffer.concat([
        Buffer.from(decodeByteString(rawLink)),
        Buffer.from("/child"),
      ]),
      { recursive: true },
    );
    unsafe.push({
      name: rawLinkSupported
        ? "FE symlink ancestor"
        : "FE absent link path refusal",
      pathname: Buffer.concat([rawLink, Buffer.from("/child")]),
      kind: rawLinkSupported ? "unsafe" : "absent",
    });
    const rawFileSupported = capability[0]!.file === "preserved";
    unsafe.push({
      name: rawFileSupported
        ? "FE file ancestor preserves ENOTDIR"
        : "FE absent file ancestor refusal",
      pathname: Buffer.concat([unsafe[0]!.pathname, Buffer.from("/child")]),
      kind: rawFileSupported ? "enotdir" : "absent",
    });
    for (const item of unsafe) {
      for (const role of ["", "repo", "output", "snapshot"] as const) {
        let error: Buffer | null = null,
          op = "",
          errorPath: Buffer | null = null,
          detail = "",
          missing = false;
        if (item.kind === "unsafe") {
          error = Buffer.concat([
            Buffer.from("unsafe configuration root "),
            item.pathname,
          ]);
        } else if (item.kind === "enotdir") {
          op = "lstat";
          errorPath = item.pathname;
          detail = "not a directory";
          error = Buffer.concat([
            Buffer.from("lstat "),
            item.pathname,
            Buffer.from(": not a directory"),
          ]);
        } else if (role === "repo" || role === "snapshot") {
          op = "open";
          errorPath = item.pathname;
          detail = "no such file or directory";
          missing = true;
          error = Buffer.concat([
            Buffer.from("open "),
            item.pathname,
            Buffer.from(": no such file or directory"),
          ]);
        } else if (role === "output") {
          op = "openat";
          errorPath = Buffer.from("skills");
          detail = "no such file or directory";
          missing = true;
          error = Buffer.from("openat skills: no such file or directory");
        }
        cases.push({
          Name: `${item.name} ${role || "direct"}`,
          Path: item.pathname,
          Role: role,
          Error: error,
          Op: op,
          ErrorPath: errorPath,
          Detail: detail,
          Missing: missing,
        });
      }
    }
    const ordinary = path.join(scratch, "ordinary");
    const rawDirectory = full("directory-", Buffer.from([0xff]));
    fs.mkdirSync(ordinary);
    if (capability[1]!.directory === "preserved") fs.mkdirSync(rawDirectory);
    else
      await t.test(
        "physical raw identity directory",
        {
          skip: "volume rejects FF directory entries with EILSEQ; ordinary and UFFFD directory controls run",
        },
        () => {},
      );
    for (const [name, pathname] of [
      ["ordinary directory", Buffer.from(ordinary)],
      [
        capability[1]!.directory === "preserved"
          ? "raw directory"
          : "raw directory path refusal",
        rawDirectory,
      ],
      ["genuine UFFFD decoy directory", full("file-", Buffer.from("\ufffd"))],
      ["missing raw directory", full("missing-", Buffer.from([0xfe]))],
    ] as const)
      cases.push({
        Name: name,
        Path: pathname,
        Role: "",
        Error: null,
        Op: "",
        ErrorPath: null,
        Detail: "",
        Missing: false,
      });
    const repo = path.join(scratch, "repo");
    const snapshot = path.join(scratch, "snapshot");
    fs.mkdirSync(repo);
    fs.mkdirSync(snapshot);
    const output = path.join(scratch, "output");
    const before = inventory(Buffer.from(scratch));
    for (const row of cases)
      await t.test(row.Name, async () => {
        const pathname = decodeByteString(row.Path);
        let failure: unknown;
        try {
          if (row.Role === "") configurationRoot(pathname);
          else
            await buildConfiguration(
              {
                repoRoot: row.Role === "repo" ? pathname : repo,
                outputDir: row.Role === "output" ? pathname : output,
                snapshotRoot: row.Role === "snapshot" ? pathname : snapshot,
                configuration:
                  row.Role === "snapshot" ? "old_skill" : "with_skill",
                skill: "docs",
                scenario: "happy",
                depth: 2,
                artifactPrompt,
              },
              capability.every(
                (item) =>
                  item.file === "preserved" && item.directory === "preserved",
              ) || row.Name.startsWith("portable")
                ? {
                    catalog: async () => {
                      throw new Error("raw root guard was bypassed");
                    },
                  }
                : {},
            );
        } catch (error) {
          failure = error;
        } finally {
          assert.deepEqual(inventory(Buffer.from(scratch)), before);
        }
        if (row.Error === null) assert.equal(failure, undefined);
        else {
          assert.ok(failure instanceof Error, "expected raw root refusal");
          assert.deepEqual(
            Buffer.from(encodeByteString(failure.message)),
            row.Error,
          );
          assert.equal(isNotExist(failure), row.Missing);
          if (row.Op !== "") {
            assert.ok(failure instanceof FilesystemError);
            assert.equal(failure.op, row.Op);
            assert.deepEqual(
              Buffer.from(encodeByteString(failure.path)),
              row.ErrorPath!,
            );
            assert.equal(failure.detail, row.Detail);
          }
        }
      });
  },
);
