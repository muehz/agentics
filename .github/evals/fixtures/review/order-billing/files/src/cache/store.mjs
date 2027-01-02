export function createCache() {
  const entries = new Map();
  return {
    get(key) {
      return entries.get(key);
    },
    set(key, value) {
      entries.set(key, value);
    },
    clear() {
      entries.clear();
    },
  };
}
