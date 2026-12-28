import assert from "node:assert/strict";
import { existsSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { FailureKind } from "../runs/failure.ts";
import {
  cardBody,
  gate,
  kindOf,
  lane,
  largeBank,
  largePrompt,
  live,
  managed,
  plainPrompt,
  realPublisher,
  sourcePacket,
} from "./run-harness.ts";
import { within } from "./run.ts";

const modes = ["unchunked", "serial chunks", "concurrent chunks"] as const;

async function runPair(
  t: test.TestContext,
  provider: "codex" | "agy",
  mode: (typeof modes)[number],
  duplicate: boolean,
) {
  const chunked = mode !== "unchunked";
  const concurrent = mode === "concurrent chunks";
  const count = chunked ? 2 : 1;
  let publications = 0;
  const f = lane(t, provider, {
    subScenarioChunkSize: chunked ? 1 : 0,
    chunkConcurrency: concurrent ? 2 : 1,
    publishGradedCard: (path, card) => {
      publications++;
      return realPublisher(path, card);
    },
  });
  const declared = [
    "%% scenario happy",
    ...(chunked ? [] : ["%% case", "### Sub 1"]),
    ...["amber", "blue"].flatMap((name, i) => [
      ...(chunked ? ["%% case", `### Sub ${i + 1}`] : ["%% independent"]),
      "%% turn",
      `Inspect ${name}.`,
      "%% turn",
      `Revise ${name}.`,
      "%% turn",
      `Finish ${name}.`,
    ]),
  ].join("\n");
  const packet = sourcePacket(
    f.dir,
    largePrompt(count),
    largeBank(count),
    declared,
  );
  const amberStarted = gate();
  const blueResumed = gate();
  const starts: string[] = [];
  const resumes: string[] = [];
  const grades: string[] = [];
  const transport = managed(async (req, spec) => {
    if (!req.conversation) {
      const bank = readFileSync(join(spec.cwd, "_eval/bank.md"), "utf8");
      const ids = bank.match(/S\d-A/g);
      assert.ok(ids);
      assert.equal(ids.length, 1);
      const id = ids[0]!;
      grades.push(id);
      const grade = cardBody(provider, {
        assertions: [{ id, text: id, passed: true, evidence: "ok" }],
      });
      writeSync(req.stdout.fd, encodeVendorOutput(provider, grade, spec.args));
      return;
    }

    // Antigravity encodes the staged prompt as stream JSON on stdin.
    const prompt = readFileSync(req.promptFile, "utf8");
    const turn = /(Inspect|Revise|Finish) (amber|blue)\.$/.exec(prompt);
    assert.ok(turn);
    const [, action, name] = turn;
    const flag = provider === "codex" ? "resume" : "--conversation";
    const index = spec.args.indexOf(flag);
    if (req.conversation.kind === "start") {
      assert.equal(action, "Inspect");
      assert.equal(index, -1);
      starts.push(name!);
      // Both workers must be in flight. Let the later chunk claim the id
      // first so ownership cannot be inferred from bank order.
      if (concurrent && name === "amber") {
        amberStarted.open();
        await blueResumed.ready;
      } else if (concurrent) await amberStarted.ready;
    } else {
      assert.equal(req.conversation.kind, "resume");
      assert.ok(index >= 0);
      resumes.push(`${action} ${name} via ${spec.args[index + 1]}`);
      if (name === "blue") blueResumed.open();
    }
    const handle = duplicate ? "shared" : `session-${name}`;
    const raw = encodeVendorOutput(provider, "Done.", spec.args).toString();
    writeSync(
      req.stdout.fd,
      raw.replaceAll(provider === "codex" ? "thread-0" : "conv-0", handle),
    );
  });
  const { err } = await within(
    live(),
    f.selection,
    packet,
    plainPrompt,
    0n,
    transport.deps,
  );
  const published = existsSync(f.selection.scorecard!);
  assert.equal(
    transport.requests.filter((req) => !req.conversation).length,
    grades.length,
  );
  return { err, starts, resumes, grades, publications, published };
}

for (const provider of ["codex", "agy"] as const) {
  for (const mode of modes) {
    test(
      `${provider} rejects a session id already owned by another conversation before resuming it (${mode})`,
      { timeout: 30_000 },
      async (t) => {
        const result = await runPair(t, provider, mode, true);
        const { err, starts, resumes, grades, publications, published } =
          result;
        assert.match(
          err?.message ?? "",
          /session id already owned by another (case|conversation)/i,
          JSON.stringify({
            error: err?.message,
            starts,
            resumes,
            grades,
            publications,
            published,
          }),
        );
        assert.equal(kindOf(err), FailureKind.Transport);
        assert.deepEqual(starts.sort(), ["amber", "blue"]);
        const owner = mode === "concurrent chunks" ? "blue" : "amber";
        // Cancellation can interrupt the owner's last turn.
        const allowed = [
          `Revise ${owner} via shared`,
          `Finish ${owner} via shared`,
        ];
        assert.ok(resumes.length >= (mode === "concurrent chunks" ? 1 : 2));
        assert.deepEqual(resumes, allowed.slice(0, resumes.length));
        assert.deepEqual(grades, []);
        assert.equal(publications, 0);
        assert.equal(published, false);
      },
    );

    test(
      `${provider} resumes each distinct session through its last turn (${mode})`,
      { timeout: 30_000 },
      async (t) => {
        const { err, starts, resumes, grades, publications, published } =
          await runPair(t, provider, mode, false);
        assert.equal(err, null, err?.message);
        assert.deepEqual(starts.sort(), ["amber", "blue"]);
        assert.deepEqual(resumes.sort(), [
          "Finish amber via session-amber",
          "Finish blue via session-blue",
          "Revise amber via session-amber",
          "Revise blue via session-blue",
        ]);
        assert.deepEqual(
          grades.sort(),
          mode === "unchunked" ? ["S1-A"] : ["S1-A", "S2-A"],
        );
        assert.equal(publications, 1);
        assert.equal(published, true);
      },
    );
  }
}
