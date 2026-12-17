export function rename(store, id, name) {
  store.update(id, { name });
  return store.get(id);
}
