/** Sanitized categories for the fixture control channel. */
export type ContainmentFrameErrorCode =
  | "INVALID_UTF8"
  | "INVALID_JSON"
  | "FRAME_TOO_LARGE"
  | "TRUNCATED_FRAME"
  | "CHANNEL_CLOSED"
  | "UNEXPECTED_ENVELOPE"
  | "QUEUE_OVERFLOW"
  | "CAPABILITY_UNAVAILABLE";

/** A control-channel failure that never includes input bytes. */
export class ContainmentFrameError extends Error {
  readonly code: ContainmentFrameErrorCode;
  constructor(code: ContainmentFrameErrorCode) {
    super(`Windows containment protocol: ${code}`);
    this.name = "ContainmentFrameError";
    this.code = code;
  }
}

type Frame = { kind: "ready" } | { kind: "data"; payload: unknown };
type IngressEvent =
  | { status: "accepted" }
  | { status: "rejected"; code: ContainmentFrameErrorCode };

/** Incrementally validate bounded newline-framed control messages. */
export class ContainmentFrames {
  private current: number[] = [];
  private readonly pending: Frame[] = [];
  private ready = false;
  private ended = false;
  private failed: ContainmentFrameError | undefined;

  private readonly validateFrame: ((text: string) => void) | undefined;
  private readonly onIngress: ((event: IngressEvent) => void) | undefined;
  private readonly validatePayload: ((payload: unknown) => void) | undefined;
  constructor(
    validateFrame?: (text: string) => void,
    onIngress?: (event: IngressEvent) => void,
    validatePayload?: (payload: unknown) => void,
  ) {
    this.validateFrame = validateFrame;
    this.onIngress = onIngress;
    this.validatePayload = validatePayload;
  }

  private notify(event: IngressEvent) {
    try {
      this.onIngress?.(event);
    } catch {
      // A passive test checkpoint must not change protocol decisions.
    }
  }

  private fail(code: ContainmentFrameErrorCode, ingress = true): never {
    if (!this.failed && ingress && this.ready)
      this.notify({ status: "rejected", code });
    this.failed = new ContainmentFrameError(code);
    throw this.failed;
  }

  push(input: Uint8Array): void {
    if (this.failed) throw this.failed;
    if (this.ended) this.fail("CHANNEL_CLOSED");
    for (const byte of input) {
      if (byte !== 10) {
        if (this.current.length === 65_536) this.fail("FRAME_TOO_LARGE");
        this.current.push(byte);
        continue;
      }
      let text: string;
      try {
        text = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(Uint8Array.from(this.current));
      } catch {
        this.fail("INVALID_UTF8");
      }
      this.current = [];
      try {
        this.validateFrame?.(text);
      } catch {
        this.fail("INVALID_JSON");
      }
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        this.fail("INVALID_JSON");
      }
      if (!value || typeof value !== "object" || Array.isArray(value))
        this.fail("UNEXPECTED_ENVELOPE");
      const object = value as Record<string, unknown>;
      const kind = Object.getOwnPropertyDescriptor(object, "kind")?.value;
      const version = Object.getOwnPropertyDescriptor(object, "version")?.value;
      let frame: Frame;
      if (
        !this.ready &&
        kind === "ready" &&
        version === 1 &&
        Object.keys(object).length === 2
      ) {
        this.ready = true;
        frame = { kind: "ready" };
      } else if (
        this.ready &&
        kind === "data" &&
        Object.hasOwn(object, "payload") &&
        Object.keys(object).length === 2
      ) {
        frame = {
          kind: "data",
          payload: Object.getOwnPropertyDescriptor(object, "payload")!.value,
        };
      } else {
        this.fail("UNEXPECTED_ENVELOPE");
      }
      if (frame.kind === "data") {
        try {
          this.validatePayload?.(frame.payload);
        } catch (cause) {
          const code =
            cause instanceof Error
              ? Object.getOwnPropertyDescriptor(cause, "code")?.value
              : undefined;
          this.fail(
            code === "CAPABILITY_UNAVAILABLE" || code === "FRAME_TOO_LARGE"
              ? code
              : "INVALID_JSON",
          );
        }
      }
      if (this.pending.length === 32) this.fail("QUEUE_OVERFLOW");
      this.pending.push(frame);
      if (frame.kind === "data") this.notify({ status: "accepted" });
    }
  }

  end(): void {
    if (this.failed) throw this.failed;
    this.ended = true;
    if (this.current.length) this.fail("TRUNCATED_FRAME");
  }

  take(): Frame | undefined {
    if (this.failed) throw this.failed;
    const frame = this.pending.shift();
    if (!frame && this.ended) this.fail("CHANNEL_CLOSED", false);
    return frame;
  }
}
