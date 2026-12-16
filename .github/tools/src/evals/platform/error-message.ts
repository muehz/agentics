/** Uses the message for an Error and the string representation for any other value. */
export const message = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);
