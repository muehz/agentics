import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { Artifact, ArtifactDeclaration } from "../evidence/bindings.ts";
import { maxArtifactTotalBytes } from "../evidence/artifacts.ts";
import { digest } from "../evidence/validate.ts";
import { readConfigurationInputBounded } from "../packet/controlled-input.ts";
import type { EnvSecret } from "../provider/environment.ts";
import { readFileBounded } from "../storage/read.ts";
import { openRoot } from "../storage/root.ts";
import { memoryRoot, type Tree } from "../storage/testing.ts";
import {
  captureArtifacts,
  createRootedArtifactCapture,
  verifyInputs,
  type ArtifactStage,
} from "./artifacts.ts";

const key = "sk-test-artifact-0123456789";
const secrets: EnvSecret[] = [{ name: "OPENAI_API_KEY", value: key }];
const stageName = "codex.turn-001";
const declaration: ArtifactDeclaration = {
  turn: 1,
  source: "fixtures/original.txt",
  path: "outputs/baseline.txt",
  assertion_id: "A1",
};

function bytes(text: string): Buffer {
  return Buffer.from(text);
}

function stage(
  declarations: ArtifactDeclaration[],
  counter = { value: 0 },
  captureProof?: ArtifactStage["captureProof"],
): ArtifactStage {
  return { declarations, records: [], totalBytes: counter, captureProof };
}

async function withOutput(body: (output: string) => Promise<void>) {
  const output = await mkdtemp(path.join(tmpdir(), "agentics-artifacts-"));
  try {
    await body(output);
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}

const slowStorage =
  process.platform !== "win32" || Boolean(process.env.AGENTICS_EVALS_SLOW);
const oversize = Buffer.alloc((1 << 20) + 1, 0x61);

const files = new Map([["fixtures/original.txt", bytes("original\n")]]);
function workTree(extra: Tree = {}): Tree {
  return { "fixtures/original.txt": bytes("original\n"), ...extra };
}

test("verifyInputs accepts staged inputs that still hold their bytes", async () => {
  await verifyInputs(memoryRoot(workTree()), files, readFileBounded);
});

test("negative: a staged input changed after staging is refused", async () => {
  const root = memoryRoot({ "fixtures/original.txt": bytes("edited\n") });
  await assert.rejects(verifyInputs(root, files, readFileBounded), {
    message: "observation artifact staged input changed: fixtures/original.txt",
  });
});

test("negative: an unreadable staged input is refused", async () => {
  // An empty original would compare equal to the empty bytes of a failed
  // read, so only the read error itself can refuse it.
  const empty = new Map([["fixtures/empty.txt", Buffer.alloc(0)]]);
  await assert.rejects(verifyInputs(memoryRoot({}), empty, readFileBounded), {
    message: "observation artifact staged input changed: fixtures/empty.txt",
  });
});

test("captureArtifacts verifies the staged inputs before reading outputs", async () => {
  await withOutput(async (output) => {
    const root = memoryRoot({
      "fixtures/original.txt": bytes("edited\n"),
      "outputs/baseline.txt": bytes("original\n"),
    });
    const request = stage([declaration]);
    await assert.rejects(
      captureArtifacts(
        root,
        files,
        output,
        stageName,
        request,
        [],
        readFileBounded,
      ),
      {
        message:
          "observation artifact staged input changed: fixtures/original.txt",
      },
    );
    assert.deepEqual(request.records, []);
    assert.deepEqual(await readdir(output), []);
  });
});

test("an absent output is recorded as not present and publishes nothing", async () => {
  await withOutput(async (output) => {
    const proofs: [ArtifactDeclaration, Artifact, string][] = [];
    const counter = { value: 7 };
    const request = stage([declaration], counter, (d, r, raw) =>
      proofs.push([d, r, raw]),
    );
    await captureArtifacts(
      memoryRoot(workTree()),
      files,
      output,
      stageName,
      request,
      secrets,
      readFileBounded,
    );
    const record: Artifact = {
      file: "codex.turn-001.artifact-001.bin",
      source: "fixtures/original.txt",
      path: "outputs/baseline.txt",
      assertion_id: "A1",
      present: false,
      bytes: 0,
      sha256: "",
      matches: false,
    };
    assert.deepEqual(request.records, [record]);
    assert.deepEqual(proofs, [[declaration, record, ""]]);
    assert.equal(counter.value, 7);
    assert.deepEqual(await readdir(output), []);
  });
});

test("an output identical to its source matches and is published under the stage name", async () => {
  await withOutput(async (output) => {
    const counter = { value: 0 };
    const request = stage([declaration], counter);
    await captureArtifacts(
      memoryRoot(workTree({ "outputs/baseline.txt": bytes("original\n") })),
      files,
      output,
      stageName,
      request,
      [],
      readFileBounded,
    );
    assert.deepEqual(request.records, [
      {
        file: "codex.turn-001.artifact-001.bin",
        source: "fixtures/original.txt",
        path: "outputs/baseline.txt",
        assertion_id: "A1",
        present: true,
        bytes: 9,
        sha256: digest(bytes("original\n")),
        matches: true,
      },
    ]);
    assert.equal(counter.value, 9);
    assert.equal(
      await readFile(
        path.join(output, "codex.turn-001.artifact-001.bin"),
        "utf8",
      ),
      "original\n",
    );
  });
});

test("an empty output with a source outside the staged files matches", async () => {
  await withOutput(async (output) => {
    const request = stage([{ ...declaration, source: "unknown.txt" }]);
    await captureArtifacts(
      memoryRoot(workTree({ "outputs/baseline.txt": bytes("") })),
      files,
      output,
      stageName,
      request,
      [],
      readFileBounded,
    );
    assert.equal(request.records[0]?.present, true);
    assert.equal(request.records[0]?.matches, true);
    assert.equal(request.records[0]?.bytes, 0);
  });
});

// oracle: TestArtifactCaptureRedactsForwardedCredential
test("negative: a forwarded credential is not published", async () => {
  await withOutput(async (output) => {
    const request = stage([declaration]);
    await captureArtifacts(
      memoryRoot(workTree({ "outputs/baseline.txt": bytes(`token=${key}\n`) })),
      files,
      output,
      stageName,
      request,
      secrets,
      readFileBounded,
    );
    const record = request.records[0]!;
    const want = "token=[REDACTED:OPENAI_API_KEY]\n";
    assert.equal(await readFile(path.join(output, record.file), "utf8"), want);
    assert.equal(record.bytes, want.length);
    assert.equal(record.sha256, digest(bytes(want)));
    assert.equal(record.matches, false);
  });
});

test("redaction does not change the raw comparison", async () => {
  await withOutput(async (output) => {
    const source = bytes(`token=${key}\n`);
    const request = stage([declaration]);
    await captureArtifacts(
      memoryRoot({
        "fixtures/original.txt": source,
        "outputs/baseline.txt": source,
      }),
      new Map([["fixtures/original.txt", source]]),
      output,
      stageName,
      request,
      secrets,
      readFileBounded,
    );
    const record = request.records[0]!;
    assert.equal(record.matches, true);
    assert.equal(
      await readFile(path.join(output, record.file), "utf8"),
      "token=[REDACTED:OPENAI_API_KEY]\n",
    );
  });
});

test("the capture proof sees the raw digest and the final record", async () => {
  await withOutput(async (output) => {
    const raw = bytes(`token=${key}\n`);
    const proofs: [ArtifactDeclaration, Artifact, string][] = [];
    const request = stage([declaration], { value: 0 }, (d, r, digestRaw) =>
      proofs.push([d, r, digestRaw]),
    );
    await captureArtifacts(
      memoryRoot(workTree({ "outputs/baseline.txt": raw })),
      files,
      output,
      stageName,
      request,
      secrets,
      readFileBounded,
    );
    assert.equal(proofs.length, 1);
    const [seen, record, rawDigest] = proofs[0]!;
    assert.deepEqual(seen, declaration);
    assert.deepEqual(record, request.records[0]);
    assert.equal(rawDigest, digest(raw));
    assert.notEqual(rawDigest, record.sha256);
  });
});

test("negative: an oversize output aborts the capture", async () => {
  await withOutput(async (output) => {
    const request = stage([declaration]);
    const failure = await captureArtifacts(
      memoryRoot(workTree({ "outputs/baseline.txt": oversize })),
      files,
      output,
      stageName,
      request,
      [],
      readFileBounded,
    ).then(
      () => assert.fail("an oversize output must abort the capture"),
      (error: unknown) => error as Error,
    );
    assert.equal(
      failure.message,
      "observation artifact capture outputs/baseline.txt: read outputs/baseline.txt: input exceeds 1048576-byte limit",
    );
    assert.ok(failure.cause instanceof Error);
    assert.deepEqual(request.records, []);
    assert.deepEqual(await readdir(output), []);
  });
});

test(
  "the configuration reader surfaces an oversize output through a real root",
  {
    skip:
      !slowStorage &&
      "storage roots take seconds on Windows (AGENTICS_EVALS_SLOW=1)",
  },
  async () => {
    const work = await mkdtemp(path.join(tmpdir(), "agentics-artifacts-work-"));
    try {
      await mkdir(path.join(work, "fixtures"));
      await mkdir(path.join(work, "outputs"));
      await writeFile(
        path.join(work, "fixtures", "original.txt"),
        "original\n",
      );
      await writeFile(path.join(work, "outputs", "baseline.txt"), oversize);
      const root = await openRoot(work);
      try {
        await withOutput(async (output) => {
          const request = stage([declaration]);
          await assert.rejects(
            captureArtifacts(
              root,
              files,
              output,
              stageName,
              request,
              [],
              readConfigurationInputBounded,
            ),
            {
              message:
                "observation artifact capture outputs/baseline.txt: outputs/baseline.txt: input exceeds 1048576-byte limit",
            },
          );
          assert.deepEqual(request.records, []);
        });
      } finally {
        await root.close();
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  },
);

test("a capture landing exactly on the total limit passes", async () => {
  await withOutput(async (output) => {
    const counter = { value: maxArtifactTotalBytes - 9 };
    const request = stage([declaration], counter);
    await captureArtifacts(
      memoryRoot(workTree({ "outputs/baseline.txt": bytes("original\n") })),
      files,
      output,
      stageName,
      request,
      [],
      readFileBounded,
    );
    assert.equal(counter.value, maxArtifactTotalBytes);
    assert.equal(request.records.length, 1);
  });
});

// oracle: TestArtifactCaptureGuards (total limit)
test("negative: captures over the shared total are refused", async () => {
  await withOutput(async (output) => {
    const counter = { value: maxArtifactTotalBytes - 12 };
    const root = memoryRoot(
      workTree({ "outputs/baseline.txt": bytes("original\n") }),
    );
    const first = stage([declaration], counter);
    await captureArtifacts(
      root,
      files,
      output,
      "codex.turn-001",
      first,
      [],
      readFileBounded,
    );
    const proofs: string[] = [];
    const second = stage(
      [{ ...declaration, turn: 2 }],
      counter,
      (_d, _r, raw) => proofs.push(raw),
    );
    await assert.rejects(
      captureArtifacts(
        root,
        files,
        output,
        "codex.turn-002",
        second,
        [],
        readFileBounded,
      ),
      { message: "observation artifact captures exceed total limit" },
    );
    assert.equal(counter.value, maxArtifactTotalBytes + 6);
    assert.equal(first.records.length, 1);
    assert.deepEqual(second.records, []);
    assert.deepEqual(proofs, []);
    assert.deepEqual(await readdir(output), [
      "codex.turn-001.artifact-001.bin",
    ]);
  });
});

test("records of earlier declarations stay when a later one exceeds the total", async () => {
  await withOutput(async (output) => {
    const counter = { value: maxArtifactTotalBytes - 9 };
    const request = stage(
      [declaration, { ...declaration, path: "outputs/second.txt" }],
      counter,
    );
    await assert.rejects(
      captureArtifacts(
        memoryRoot(
          workTree({
            "outputs/baseline.txt": bytes("original\n"),
            "outputs/second.txt": bytes("x"),
          }),
        ),
        files,
        output,
        stageName,
        request,
        [],
        readFileBounded,
      ),
      { message: "observation artifact captures exceed total limit" },
    );
    assert.equal(request.records.length, 1);
    assert.equal(request.records[0]?.path, "outputs/baseline.txt");
  });
});

// oracle: TestArtifactCaptureGuards (publish failure)
test("a failed publication rejects and records nothing for that declaration", async () => {
  await withOutput(async (directory) => {
    const notADirectory = path.join(directory, "file");
    await writeFile(notADirectory, "");
    const proofs: string[] = [];
    const request = stage([declaration], { value: 0 }, (_d, _r, raw) =>
      proofs.push(raw),
    );
    await assert.rejects(
      captureArtifacts(
        memoryRoot(workTree({ "outputs/baseline.txt": bytes("captured") })),
        files,
        notADirectory,
        stageName,
        request,
        [],
        readFileBounded,
      ),
    );
    assert.deepEqual(request.records, []);
    assert.deepEqual(proofs, []);
  });
});

test("createRootedArtifactCapture samples credentials once before launch, shares totalBytes, and joins close failures", async () => {
  await withOutput(async (output) => {
    const secret = "S".repeat(24);
    const mutableEnv: Record<string, string | undefined> = {
      OPENAI_API_KEY: secret,
    };
    const sharedTotal = { value: 0 };
    const stage1 = stage([declaration], sharedTotal);
    let closed = 0;
    const hook = createRootedArtifactCapture({
      provider: "codex",
      env: mutableEnv,
      files,
      output,
      stageName: "turn-1",
      stage: stage1,
      readInput: readFileBounded,
      openDir: async () => {
        const root = memoryRoot(
          workTree({ "outputs/baseline.txt": bytes(secret) }),
        );
        return {
          ...root,
          async close() {
            closed++;
            await root.close();
          },
        };
      },
    });
    // Mutating env after hook creation must not bypass redaction.
    delete mutableEnv.OPENAI_API_KEY;
    await hook("ws");
    assert.equal(closed, 1);
    assert.equal(stage1.records.length, 1);
    const stored = await readFile(
      path.join(output, stage1.records[0]!.file),
      "utf8",
    );
    assert.equal(stored, "[REDACTED:OPENAI_API_KEY]");
    assert.equal(sharedTotal.value, Buffer.byteLength(stored));

    // A close failure is joined after a capture error.
    const failingStage = stage([declaration], sharedTotal);
    const failingHook = createRootedArtifactCapture({
      provider: "codex",
      env: {},
      files,
      output,
      stageName: "turn-2",
      stage: failingStage,
      readInput: readFileBounded,
      openDir: async () => {
        const root = memoryRoot(
          workTree({ "fixtures/original.txt": bytes("tampered") }),
        );
        return {
          ...root,
          async close() {
            throw new Error("root close sentinel");
          },
        };
      },
    });
    await assert.rejects(
      failingHook("ws"),
      (err: unknown) =>
        err instanceof AggregateError &&
        /staged input changed/.test(err.message) &&
        /root close sentinel/.test(err.message),
    );
  });
});
