/** Tax in cents at a flat 20 percent, rounded down. */
export function tax(cents) {
  return Math.floor((cents * 20) / 100);
}
