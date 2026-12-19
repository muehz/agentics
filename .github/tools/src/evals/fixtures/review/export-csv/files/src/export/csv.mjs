import { escapeCsv } from "./util.mjs";

export function csvCell(value) {
  return escapeCsv(String(value));
}

