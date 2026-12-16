/** The persisted category of a failed attempt; the values are the wire strings. */
export const FailureKind = {
  /** Launch preparation failures and nonzero provider exits. */
  Process: "process",
  /** Expiration of the provider's own deadline. */
  Timeout: "timeout",
  /** Missing or incomplete provider transport output. */
  Transport: "transport",
  /** A parsed card whose evidence contradicts its claims. */
  Grader: "grader",
  /** Card parsing, validation, or identity failures. */
  Scorecard: "scorecard",
  /** Failure to write a card or failure record. */
  IO: "io",
  /** Cancellation by the parent context. */
  Cancelled: "cancelled",
  /** A provider output cut before the model saw it. */
  Truncated: "truncated",
  /** A reader lane that did not read every page of a required or opened file. */
  IncompleteRead: "incomplete_read",
} as const;
export type FailureKind = (typeof FailureKind)[keyof typeof FailureKind];
