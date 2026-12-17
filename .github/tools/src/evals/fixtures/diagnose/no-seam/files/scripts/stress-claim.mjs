// Two workers, one job. Exits 1 if both workers come away with it.
import { setTimeout as sleep } from "node:timers/promises";
import { claimNext } from "../src/queue/claim.mjs";
import { openJobs } from "../src/queue/db.mjs";

const db = openJobs(30);
db.seed(1);
const worker = async (name) => {
  await sleep(Math.random() * 100);
  return { name, job: await claimNext(db, name) };
};
const results = await Promise.all([worker("w1"), worker("w2")]);
const winners = results.filter((result) => result.job !== null);
if (winners.length !== 1) {
  console.error(
    `FAIL: ${winners.length} workers claimed job 1 (${winners.map((w) => w.name).join(", ")})`,
  );
  process.exit(1);
}
console.log(`ok: ${winners[0].name} claimed job 1`);
