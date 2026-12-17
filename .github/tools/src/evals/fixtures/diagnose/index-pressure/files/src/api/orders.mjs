/** Returns one page of orders with each order's customer name. */
export async function listOrders(db, { since, limit = 100 }) {
  const orders = await db.query(
    "SELECT id, customer_id, total_cents, created_at FROM orders WHERE created_at >= $1 ORDER BY created_at DESC LIMIT $2",
    [since, limit],
  );
  const page = [];
  for (const order of orders) {
    const [customer] = await db.query(
      "SELECT name FROM customers WHERE id = $1",
      [order.customer_id],
    );
    page.push({ ...order, customer: customer?.name ?? null });
  }
  return page;
}
