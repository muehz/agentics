// Search results reuse the cached record so one request reads each profile once.
export function search(store, ids, term) {
  return ids.filter((id) => store.get(id).name.includes(term));
}
