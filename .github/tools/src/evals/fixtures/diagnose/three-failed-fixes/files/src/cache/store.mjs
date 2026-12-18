// In-process cache in front of the profile table.
export function createStore(db) {
  const cache = new Map();
  return {
    get(id) {
      if (!cache.has(id)) cache.set(id, db.read(id));
      return cache.get(id);
    },
    update(id, patch) {
      db.write(id, { ...db.read(id), ...patch });
    },
    warm(ids) {
      for (const id of ids) cache.set(id, db.read(id));
      return cache.size;
    },
  };
}
