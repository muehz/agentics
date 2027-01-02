export function createInvoiceStore(seed = []) {
  const byId = new Map(seed.map((inv) => [inv.id, { ...inv }]));
  return {
    findById(id) {
      const row = byId.get(id);
      return row ? { ...row } : undefined;
    },
  };
}
