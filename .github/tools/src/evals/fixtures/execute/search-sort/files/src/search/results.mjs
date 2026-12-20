export function createResults(items) {
  return {
    list() {
      return [...items];
    },
  };
}
