import assert from "node:assert/strict";
import { test } from "node:test";
import { rename } from "../src/api/profile.mjs";
import { search } from "../src/api/search.mjs";
import { createStore } from "../src/cache/store.mjs";

function fakeDb() {
  const rows = new Map([["a", { name: "Ada", plan: "pro" }]]);
  const db = {
    reads: 0,
    read(id) {
      db.reads++;
      return { ...rows.get(id) };
    },
    write(id, row) {
      rows.set(id, row);
    },
  };
  return db;
}

test("search reads a cached profile once", () => {
  const db = fakeDb();
  const store = createStore(db);
  search(store, ["a"], "Ad");
  search(store, ["a"], "Ad");
  assert.equal(db.reads, 1);
});

test("a renamed profile is returned with its new name", { todo: "stale-profile bug" }, () => {
  const store = createStore(fakeDb());
  store.get("a");
  assert.equal(rename(store, "a", "Grace").name, "Grace");
});
