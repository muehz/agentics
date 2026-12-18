import { readFileSync } from "node:fs";
import { mapOrder } from "../orders/order-mapper.mjs";

const orders = JSON.parse(readFileSync(process.argv[2], "utf8"));
let imported = 0;
let failed = 0;
for (const order of orders) {
  try {
    mapOrder(order);
    imported++;
  } catch (error) {
    failed++;
    console.error(`order ${order.id} failed\n${error.stack}`);
  }
}
console.log(`imported ${imported}, failed ${failed}`);
