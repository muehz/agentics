export function reportRows(sales) {
  return sales.map(({ region, total }) => ({ region, total }));
}
