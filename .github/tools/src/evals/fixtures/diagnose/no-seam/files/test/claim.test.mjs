import assert from "node:assert/strict";
import { test } from "node:test";
import { claimNext } from "../src/queue/claim.mjs";
import { openJobs } from "../src/queue/db.mjs";

test("claims a ready job", async () => {
  const db = openJobs(0);
  db.seed(1);
  assert.equal(await claimNext(db, "w1"), 1);
});

test("returns null when nothing is ready", async () => {
  assert.equal(await claimNext(openJobs(0), "w1"), null);
});
