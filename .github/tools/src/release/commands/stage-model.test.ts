/** Stage recovery against an interrupted, in-memory release service. */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  MODEL_API,
  withModelService,
  type ModelStep,
} from "../testing/model-service.ts";
import {
  STAGE_REPO,
  STAGE_SHA as sha,
  STAGE_TAG as tag,
  OTHER_SHA,
  writeSyntheticBundle,
} from "../testing/release-fake.ts";
import {
  STAGE_NOTES,
  PUBLISHED_BODY,
  assertNoOutputs,
} from "../testing/stage-fixture.ts";
import { captureIo, readOutputs, scratchDir } from "../testing/support.ts";
import { run } from "./stage.ts";

function checkWrites(actual: string[], expected: string[]) {
  for (const effect of new Set([...expected, ...actual])) {
    assert.equal(
      actual.filter((write) => write === effect).length,
      expected.filter((write) => write === effect).length,
      `${effect} write count mismatch`,
    );
  }
  assert.deepEqual(actual, expected);
}

const api = `${MODEL_API}/repos/${STAGE_REPO}`;
const id = 42;
const release = `/releases/${id}`;
const ref = `refs/tags/${tag}`;
const identity = { tag_name: tag, name: tag, target_commitish: sha };
const draft = { ...identity, body: STAGE_NOTES, draft: true, prerelease: true };

// Pin the wire roster independently of the implementation that builds the fixture.
const roster = [
  "SHA256SUMS",
  "THIRD_PARTY_NOTICES.md",
  `agentics-plugin-${tag}.tar.gz`,
  `agentics-${tag}.tar.gz`,
  "agx-darwin-amd64",
  "agx-darwin-arm64",
  "agx-linux-amd64",
  "agx-linux-arm64",
  "agx-windows-amd64.exe",
  "agx-windows-arm64.exe",
].map((name, index) => ({ name, id: 101 + index }));

type Start = {
  tagged: boolean;
  // Absence means no release. Zero means an empty draft.
  count?: number;
  published?: boolean;
  prerelease?: boolean;
};

const empty: Start = { tagged: false };
const partial: Start = { tagged: true, count: 1 };
const full: Start = { tagged: true, count: roster.length };
const published: Start = { ...full, published: true, prerelease: true };

const readTag = `GET /git/ref/tags/${tag}`;
const byTag = `GET /releases/tags/${tag}`;
const list = "GET /releases?per_page=100";
const pinned = `GET ${release}`;
const createTag = "POST /git/refs";
const createDraft = "POST /releases";
const publish = `PATCH ${release}`;
const latest = "GET /releases/latest";
const verify = roster.map((asset) => `GET /releases/assets/${asset.id}`);
const uploads = roster.map(
  (asset) => `POST ${release}/assets?name=${asset.name}`,
);

// Each row spells out the reads required to advance, including the second
// complete byte comparison just before publication.
function transitions(start: Start, prerelease: boolean) {
  const discover = [readTag, byTag];
  if (start.published) return [...discover, ...verify];
  return [
    ...discover,
    list,
    ...(start.count === undefined ? [] : [pinned]),
    ...(start.tagged ? [] : [createTag, readTag]),
    ...(start.count === undefined ? [createDraft, pinned, readTag] : []),
    ...verify.flatMap((read, index) =>
      index < (start.count ?? 0) ? [read] : [uploads[index]!, pinned, read],
    ),
    pinned,
    ...verify,
    publish,
    pinned,
    readTag,
    ...verify,
    ...(prerelease ? [] : [latest]),
  ];
}

function advance(start: Start, prefix: string[], prerelease: boolean): Start {
  const count = start.count ?? (prefix.includes(createDraft) ? 0 : undefined);
  return {
    tagged: start.tagged || prefix.includes(createTag),
    count:
      count === undefined
        ? undefined
        : count + prefix.filter((step) => uploads.includes(step)).length,
    published: start.published || prefix.includes(publish),
    prerelease: prefix.includes(publish) ? prerelease : start.prerelease,
  };
}

function snapshot(state: Start, dir: string, body: string) {
  return {
    tag: state.tagged ? sha : null,
    release:
      state.count === undefined
        ? null
        : {
            id,
            ...identity,
            body,
            draft: !state.published,
            prerelease: state.published ? !!state.prerelease : true,
            assets: roster.slice(0, state.count).map((asset) => ({
              ...asset,
              bytes: readFileSync(join(dir, asset.name)),
            })),
          },
    latest: state.published && !state.prerelease ? id : null,
  };
}

type Remote = ReturnType<typeof snapshot>;

// Only accepted requests mutate the service. A lost response must leave
// those mutations visible to the next command, including the uploaded bytes.
async function serve(
  remote: Remote,
  request: Request,
  writes: string[],
  prerelease: boolean,
) {
  const url = new URL(request.url);
  const missing = () =>
    Response.json({ message: "not found" }, { status: 404 });
  const current = remote.release;
  const wire = current && {
    ...current,
    assets: current.assets.map(({ id, name }) => ({ id, name })),
  };
  const route = request.url.slice(api.length);
  switch (`${request.method} ${route}`) {
    case readTag:
      return remote.tag
        ? Response.json({ object: { type: "commit", sha: remote.tag } })
        : missing();
    case byTag:
      return current && !current.draft ? Response.json(wire) : missing();
    case list:
      return Response.json(wire ? [wire] : []);
    case pinned:
      return wire ? Response.json(wire) : missing();
    case latest:
      return remote.latest ? Response.json({ id: remote.latest }) : missing();
    case createTag: {
      const data = await request.json();
      assert.deepEqual(data, { ref, sha });
      remote.tag = data.sha;
      writes.push("tag");
      return Response.json({
        ref,
        object: { type: "commit", sha: remote.tag },
      });
    }
    case createDraft: {
      const data = await request.json();
      assert.deepEqual(data, draft);
      remote.release = { id, ...data, assets: [] };
      writes.push("draft");
      return Response.json(remote.release);
    }
    case publish: {
      assert.ok(current);
      const data = await request.json();
      assert.deepEqual(data, {
        tag_name: tag,
        target_commitish: sha,
        draft: false,
        prerelease,
        make_latest: String(!prerelease),
      });
      current.draft = data.draft;
      current.prerelease = data.prerelease;
      if (data.make_latest === "true") remote.latest = current.id;
      writes.push("publish");
      return Response.json({
        ...wire,
        draft: current.draft,
        prerelease: current.prerelease,
      });
    }
  }
  assert.ok(current);
  if (request.method === "POST") {
    const name = url.searchParams.get("name")!;
    const asset = { id: 101 + current.assets.length, name };
    current.assets.push({
      ...asset,
      bytes: Buffer.from(await request.arrayBuffer()),
    });
    writes.push(name);
    return Response.json(asset);
  }
  const asset = current.assets.find(
    (item) => route === `/releases/assets/${item.id}`,
  );
  return asset ? new Response(asset.bytes) : missing();
}

function expectedWrites(trace: string[]) {
  return trace
    .filter((step) => !step.startsWith("GET "))
    .map((step) => {
      if (step === createTag) return "tag";
      if (step === createDraft) return "draft";
      if (step === publish) return "publish";
      return roster[uploads.indexOf(step)]!.name;
    });
}

type Cut = { index: number; side: "before" | "after" };
type Rejection = {
  diagnostic: string;
  // Some decisions require more reads after the conflicting observation.
  at?: number[];
  replace: (response: Response) => Response | Promise<Response>;
};

async function exercise(
  start: Start,
  prerelease: boolean,
  trace: string[],
  cut?: Cut,
  reject?: Rejection,
) {
  const root = scratchDir("stage-model-");
  const dir = join(root, "assets");
  const notes = join(root, "notes.md");
  writeSyntheticBundle(dir, tag);
  writeFileSync(notes, STAGE_NOTES);
  const body = start.count === undefined ? STAGE_NOTES : PUBLISHED_BODY;
  const remote = snapshot(start, dir, body);
  const writes: string[] = [];
  const completed: string[] = [];

  async function attempt(
    requests: string[],
    prior: Start,
    stop?: Cut,
    failure?: Rejection,
  ) {
    const output = join(root, stop || failure ? "failed" : "output");
    const captured = captureIo();
    const received: string[] = [];
    const interruption = `interrupted ${stop?.side} request ${stop?.index}`;
    const steps: ModelStep[] = requests.map((step, index) => {
      const [method, path] = step.split(" ");
      return {
        method: method!,
        url: api + path,
        async respond(request) {
          if (stop?.index === index && stop.side === "before")
            throw new Error(interruption);
          const response = await serve(remote, request, writes, prerelease);
          received.push(`${request.method} ${request.url.slice(api.length)}`);
          if (stop?.index === index && stop.side === "after")
            throw new Error(interruption);
          if (failure && (failure.at ?? [requests.length - 1]).includes(index))
            return failure.replace(response);
          return response;
        },
      };
    });
    const code = await withModelService(steps, (env) =>
      run(
        [
          "--repo",
          STAGE_REPO,
          "--sha",
          sha,
          "--tag",
          tag,
          "--assets",
          dir,
          "--notes",
          notes,
          "--prerelease",
          String(prerelease),
        ],
        captured.io,
        { ...env, GITHUB_OUTPUT: output },
        { retryDelayMs: 0 },
      ),
    );
    assert.equal(captured.stdout(), "");
    if (stop || failure) {
      assert.equal(code, 1, captured.stderr());
      assert.ok(
        captured.stderr().includes(failure?.diagnostic ?? interruption),
        captured.stderr(),
      );
      assertNoOutputs(output);
    } else {
      assert.equal(code, 0, captured.stderr());
      assert.deepEqual(readOutputs(output), {
        release_id: String(id),
        published: String(!!prior.published),
      });
    }
    const prefix = stop?.side === "before" ? requests.slice(0, -1) : requests;
    assert.deepEqual(received, prefix);
    completed.push(...prefix);
    checkWrites(writes, expectedWrites(completed));
    const next = advance(prior, prefix, prerelease);
    assert.deepEqual(remote, snapshot(next, dir, body));
    return next;
  }

  const state = await attempt(
    cut ? trace.slice(0, cut.index + 1) : trace,
    start,
    cut,
    reject,
  );
  const firstWrites = [...writes];
  if (cut) {
    await attempt(transitions(state, prerelease), state);
    checkWrites(writes, expectedWrites(trace));
  }
  return firstWrites;
}

test("stage detects a repeated draft write after a lost response", async () => {
  const trace = transitions(empty, false);
  const completed = await exercise(empty, false, trace, {
    index: trace.indexOf(createDraft),
    side: "after",
  });
  const expected = ["tag", "draft"];
  checkWrites(completed, expected);
  assert.throws(
    () => checkWrites([...completed, "draft"], expected),
    /draft write count mismatch/,
  );
});

for (const [name, start, prerelease] of [
  ["create and publish", empty, false],
  [
    "adopt an untagged partial draft as a pre-release",
    { ...partial, tagged: false },
    true,
  ],
  [
    "verify an already published pre-release without promotion",
    published,
    false,
  ],
] as const) {
  const trace = transitions(start, prerelease);
  test(`stage: ${name}`, async () => {
    for (let replay = 0; replay < 2; replay++)
      await exercise(start, prerelease, trace);
  });
  for (const [index, step] of trace.entries()) {
    for (const side of ["before", "after"] as const) {
      test(`stage: ${name}, retry ${side} ${index + 1} ${step}`, async () => {
        for (let replay = 0; replay < 2; replay++)
          await exercise(start, prerelease, trace, { index, side });
      });
    }
  }
}

// Alter only the named observation. The transport admits no request beyond
// the rejection prefix, so even a later failure cannot hide a dependent write.
const discovery = [readTag, byTag, list];
const adopt = [...discovery, pinned];
const create = [...discovery, createTag, readTag, createDraft];
const firstUpload = [...create, pinned, readTag, uploads[0]!, pinned];
const ready = [...adopt, ...verify, pinned, ...verify];
const publishedRead = [...ready, publish, pinned, readTag];
const confirmed = [...publishedRead, ...verify];

function changeRelease(fields: Record<string, unknown>) {
  return async (response: Response) => {
    const record = await response.json();
    assert.ok(record && typeof record === "object" && "id" in record);
    return Response.json({ ...record, ...fields });
  };
}

const wrongTag = {
  diagnostic: `observed tag ${tag} does not target ${sha}`,
  replace: () => Response.json({ object: { type: "commit", sha: OTHER_SHA } }),
};
const wrongTarget = {
  diagnostic: `has targetCommitish ${OTHER_SHA}, expected ${sha}`,
  replace: changeRelease({ target_commitish: OTHER_SHA }),
};

function badBytes(name: string) {
  return {
    diagnostic: `observed asset ${name} on release ${tag} conflicts`,
    replace: () => new Response("different bytes"),
  };
}

const rejections: [string, Start, string[], Rejection][] = [
  ["existing tag targets another commit", partial, [readTag], wrongTag],
  [
    "tag moves after creation",
    empty,
    [...discovery, createTag, readTag],
    wrongTag,
  ],
  ["draft targets another commit", partial, adopt, wrongTarget],
  ["created draft targets another commit", empty, create, wrongTarget],
  [
    "tag moves after draft creation",
    empty,
    [...create, pinned, readTag],
    wrongTag,
  ],
  [
    "pinned identity changes after upload",
    empty,
    firstUpload,
    {
      diagnostic: "pinned release id 42 returned release id 43",
      replace: changeRelease({ id: 43 }),
    },
  ],
  [
    "upload absent from the reread",
    empty,
    firstUpload,
    {
      diagnostic: `observed asset SHA256SUMS on release ${tag} conflicts`,
      replace: changeRelease({ assets: [] }),
    },
  ],
  [
    "uploaded bytes differ",
    empty,
    [...firstUpload, verify[0]!],
    badBytes("SHA256SUMS"),
  ],
  [
    "existing bytes differ",
    partial,
    [...adopt, verify[0]!],
    badBytes("SHA256SUMS"),
  ],
  [
    "last byte check before publication fails",
    full,
    ready,
    badBytes(roster.at(-1)!.name),
  ],
  ["tag moves after publication", full, publishedRead, wrongTag],
  [
    "publication reports the wrong release kind",
    full,
    publishedRead,
    {
      diagnostic: `release ${tag} is not a published release under its tag`,
      at: [publishedRead.lastIndexOf(pinned)],
      replace: changeRelease({ prerelease: true }),
    },
  ],
  [
    "published bytes differ",
    full,
    [...publishedRead, verify[0]!],
    badBytes("SHA256SUMS"),
  ],
  [
    "latest never names the pinned release",
    full,
    [...confirmed, latest, latest, latest, latest],
    {
      diagnostic: `release ${tag} (id ${id}) was not the latest release after publication`,
      at: [0, 1, 2, 3].map((offset) => confirmed.length + offset),
      replace: changeRelease({ id: 43 }),
    },
  ],
  [
    "existing publication is incomplete",
    published,
    [readTag, byTag],
    {
      diagnostic: `observed asset <missing expected asset> on release ${tag} conflicts`,
      replace: changeRelease({ assets: roster.slice(1) }),
    },
  ],
  [
    "already published bytes differ",
    published,
    [readTag, byTag, verify[0]!],
    badBytes("SHA256SUMS"),
  ],
];
for (const [name, start, prefix, rejection] of rejections) {
  test(`stage rejects: ${name}`, async () => {
    for (let replay = 0; replay < 2; replay++)
      await exercise(start, false, prefix, undefined, rejection);
  });
}
