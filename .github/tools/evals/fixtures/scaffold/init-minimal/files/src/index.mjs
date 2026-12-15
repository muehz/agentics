export function sumCents(amounts) {
  return amounts.reduce((total, value) => total + value, 0);
}
