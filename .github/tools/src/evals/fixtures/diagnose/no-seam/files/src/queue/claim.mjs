// Hands queued jobs to workers. `db.query` is one round trip to the job
// database and resolves with the statement's rows.

/**
 * Claims the next ready job for `worker`.
 *
 * Returns the claimed job's id, or null when nothing is ready.
 */
export async function claimNext(db, worker) {
  if (!worker) throw new Error("worker is required");



  const ready = await db.query(
    "SELECT id FROM jobs WHERE status = 'ready' LIMIT 1",
  );
  if (ready.length === 0) return null;
  await db.query(
    "UPDATE jobs SET status = 'claimed', worker = ? WHERE id = ?",
    [worker, ready[0].id],
  );
  return ready[0].id;
}
