export function createCache() {
  const entries = new Map();
  return {
    set(key, value) {
      entries.set(key, value);
    },
    get(key) {
      return entries.get(key);
    },
    delete(key) {
      return entries.delete(key);
    },
  };
}
