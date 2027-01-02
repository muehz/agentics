import { setTimeout as sleep } from "node:timers/promises";

export function createStore({ latencyMs = 0, failIds = new Set() } = {}) {
  const rows = new Map();
  const writes = [];
  const wait = () => (latencyMs > 0 ? sleep(latencyMs) : Promise.resolve());
  return {
    async has(id) {
      await wait();
      return rows.has(id);
    },
    async count() {
      await wait();
      return rows.size;
    },
    async put(record) {
      await wait();
      if (failIds.has(record.id))
        throw new Error(`write failed for ${record.id}`);
      rows.set(record.id, { ...record });
      writes.push(record.id);
    },
    snapshot() {
      return { size: rows.size, writes: [...writes] };
    },
  };
}
