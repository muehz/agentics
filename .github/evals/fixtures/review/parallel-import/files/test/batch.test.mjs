import assert from "node:assert/strict";
import test from "node:test";
import { importRecords } from "../src/import/batch.mjs";
import { createStore } from "../src/import/store.mjs";

test("imports unique records and skips duplicates", async () => {
  const store = createStore();
  const res = await importRecords(store, [
    { id: "a", name: "Alpha" },
    { id: "b", name: "Beta" },
    { id: "a", name: "Alpha dup" },
  ]);
  assert.deepEqual(res, { imported: 2, skipped: 1, errors: [] });
  assert.equal(store.snapshot().size, 2);
});
