import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";

/** A client for the job database that takes `latencyMs` per round trip. */
export function openJobs(latencyMs) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    "CREATE TABLE jobs (id INTEGER PRIMARY KEY, status TEXT NOT NULL, worker TEXT)",
  );
  return {
    seed(count) {
      for (let i = 0; i < count; i++)
        sqlite.exec("INSERT INTO jobs (status) VALUES ('ready')");
    },
    async query(sql, params = []) {
      await sleep(latencyMs / 2);
      const rows = sqlite.prepare(sql).all(...params);
      await sleep(latencyMs / 2);
      return rows;
    },
  };
}
