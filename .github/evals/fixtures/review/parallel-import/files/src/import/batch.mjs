export async function importRecords(
  store,
  items,
  { maxTotal = Infinity } = {},
) {
  let imported = 0;
  let skipped = 0;
  const errors = [];
  for (const item of items) {
    if (!item || typeof item.id !== "string" || !item.id) {
      throw new Error("item.id must be a non-empty string");
    }
    if (await store.has(item.id)) {
      skipped++;
      continue;
    }
    if ((await store.count()) >= maxTotal) {
      errors.push({ id: item.id, message: "quota exceeded" });
      continue;
    }
    try {
      await store.put(item);
      imported++;
    } catch (err) {
      errors.push({ id: item.id, message: err.message });
    }
  }
  return { imported, skipped, errors };
}
