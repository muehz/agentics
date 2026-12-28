/** Isolation checks for release command simulations. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect, Socket } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { GithubClient } from "../github.ts";
import {
  MODEL_API,
  MODEL_DOWNLOAD,
  withModelService,
  type ModelStep,
} from "../testing/model-service.ts";
import {
  STAGE_REPO,
  STAGE_SHA,
  STAGE_TAG,
  writeSyntheticBundle,
} from "../testing/release-fake.ts";
import { assertOutputs, STAGE_NOTES } from "../testing/stage-fixture.ts";
import { captureIo, scratchDir } from "../testing/support.ts";
import { run } from "./stage.ts";

for (const control of [
  {
    name: "unknown request",
    id: 43,
    ambient: false,
    error: /unexpected model request/,
  },
  {
    name: "ambient credential",
    id: 42,
    ambient: true,
    error: /unexpected model credential/,
  },
]) {
  test(`rejects ${control.name} before dispatch`, async () => {
    let dispatched = false;
    const step = {
      method: "GET",
      url: `${MODEL_API}/repos/example/project/releases/42`,
      respond() {
        dispatched = true;
        return Response.json({ id: 42 });
      },
    };
    await assert.rejects(
      withModelService([step], async (env) => {
        const client = GithubClient.fromEnv({
          ...env,
          GH_TOKEN: control.ambient ? process.env.GH_TOKEN : env.GH_TOKEN,
        });
        await client.getRelease("example", "project", control.id);
      }),
      control.error,
      control.name,
    );
    assert.equal(dispatched, false);
  });
}

test("blocks outbound connections independently of fetch and restores the doubles", async (t) => {
  // Even removing the model's trap must never reach an OS transport.
  const dispatch = t.mock.method(Socket.prototype, "connect", () => {
    throw new Error("reached transport dispatch");
  });
  const originalFetch = globalThis.fetch;
  const ambient = process.env;
  await assert.rejects(
    withModelService([], async () => {
      connect(443, "outside.invalid");
    }),
    /model socket blocked/,
  );
  assert.equal(dispatch.mock.callCount(), 0);
  assert.equal(Socket.prototype.connect, dispatch);
  assert.equal(globalThis.fetch, originalFetch);
  assert.ok(process.env === ambient, "ambient environment was not restored");
});

test("stage verifies published assets across credential-free redirects in memory", async () => {
  const root = scratchDir("agentics-model-");
  const dir = join(root, "assets");
  const notes = join(root, "notes.md");
  const output = join(root, "output");
  writeSyntheticBundle(dir, STAGE_TAG);
  writeFileSync(notes, STAGE_NOTES);
  const assets = readdirSync(dir)
    .sort()
    .map((name, index) => ({ name, id: index + 1 }));
  const api = `${MODEL_API}/repos/${STAGE_REPO}`;
  const trace: ModelStep[] = [
    {
      method: "GET",
      url: `${api}/git/ref/tags/${STAGE_TAG}`,
      respond: () =>
        Response.json({ object: { type: "commit", sha: STAGE_SHA } }),
    },
    {
      method: "GET",
      url: `${api}/releases/tags/${STAGE_TAG}`,
      respond: () =>
        Response.json({
          id: 42,
          tag_name: STAGE_TAG,
          name: STAGE_TAG,
          target_commitish: STAGE_SHA,
          draft: false,
          prerelease: false,
          assets,
        }),
    },
  ];
  for (const { id, name } of assets) {
    const url = `${MODEL_DOWNLOAD}/${id}`;
    trace.push(
      {
        method: "GET",
        url: `${api}/releases/assets/${id}`,
        respond: () => Response.redirect(url, 302),
      },
      {
        method: "GET",
        url,
        respond: () => new Response(readFileSync(join(dir, name))),
      },
    );
  }

  const captured = captureIo();
  const code = await withModelService(trace, async (env) => {
    assert.ok(process.env.GH_TOKEN && process.env.GH_TOKEN !== env.GH_TOKEN);
    assert.deepEqual(Object.keys(env).sort(), ["GH_TOKEN", "GITHUB_API_URL"]);
    return run(
      [
        "--repo",
        STAGE_REPO,
        "--sha",
        STAGE_SHA,
        "--tag",
        STAGE_TAG,
        "--assets",
        dir,
        "--notes",
        notes,
      ],
      captured.io,
      { ...env, GITHUB_OUTPUT: output },
      { retryDelayMs: 0 },
    );
  });
  assert.equal(code, 0, captured.stderr());
  assertOutputs(output, { release_id: "42", published: "true" });
});

for (const leak of ["download authorization", "cookie", "body"]) {
  test(`rejects ${leak} credentials even when the command catches the error`, async () => {
    const download = leak === "download authorization";
    const url = download
      ? `${MODEL_DOWNLOAD}/1`
      : `${MODEL_API}/repos/example/project/releases`;
    const method = download ? "GET" : "POST";
    let dispatched = false;
    const step = {
      method,
      url,
      respond() {
        dispatched = true;
        return Response.json({});
      },
    };
    await assert.rejects(
      withModelService([step], async (env) => {
        const headers = new Headers({
          Authorization: `Bearer ${env.GH_TOKEN}`,
        });
        if (leak === "cookie") headers.set("Cookie", "session=synthetic");
        const body = leak === "body" ? process.env.GITHUB_TOKEN : undefined;
        // Simulate a command converting a transport error to an exit code.
        await fetch(url, { method, headers, body }).catch(() => undefined);
      }),
      /unexpected model credential/,
      leak,
    );
    assert.equal(dispatched, false);
  });
}

test("a single expected upload cannot authorize two concurrent writes", async () => {
  const uploads: string[] = [];
  const step = {
    method: "POST",
    url: `${MODEL_API}/repos/example/project/releases/42/assets?name=notes`,
    async respond(request: Request) {
      uploads.push(await request.text());
      return Response.json({ id: 1, name: "notes" });
    },
  };
  await assert.rejects(
    withModelService([step], async (env) => {
      const client = GithubClient.fromEnv(env);
      await Promise.allSettled(
        ["first", "duplicate"].map((text) =>
          client.uploadReleaseAsset(
            "example",
            "project",
            42,
            "notes",
            Buffer.from(text),
          ),
        ),
      );
    }),
    /unexpected model request at step 2/,
  );
  assert.deepEqual(uploads, ["first"]);
});

test("an empty trace accepts no requests and a required read cannot be skipped", async () => {
  await withModelService([], async () => {});
  const step = {
    method: "GET",
    url: `${MODEL_API}/repos/example/project/releases/42`,
    respond: () => Response.json({ id: 42 }),
  };
  await assert.rejects(
    withModelService([step], async () => {}),
    /incomplete model trace: 0 of 1 requests/,
  );
});

test("a scripted URL cannot authorize a different origin", async () => {
  let dispatched = false;
  const step = {
    method: "GET",
    url: "https://outside.invalid/repos/example/project/releases/42",
    respond() {
      dispatched = true;
      return Response.json({ id: 42 });
    },
  };
  await assert.rejects(
    withModelService([step], async (env) => {
      const client = GithubClient.fromEnv({
        ...env,
        GITHUB_API_URL: "https://outside.invalid",
      });
      await client.getRelease("example", "project", 42);
    }),
    /unexpected model request at step 1/,
  );
  assert.equal(dispatched, false);
});
