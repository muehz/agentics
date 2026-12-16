import { spawn } from "node:child_process";
import { readFileSync, writeSync } from "node:fs";
import { loadWindowsKoffi } from "../platform/windows-koffi.ts";
import { windowsApplicationErrors } from "./windows-native-errno.ts";

function writeAll(fd: number, data: Uint8Array): void {
  let offset = 0;
  while (offset < data.byteLength) {
    const written = writeSync(fd, data, offset, data.byteLength - offset);
    if (written <= 0) throw new Error("short write on native I/O pipe");
    offset += written;
  }
}

function errorText(
  code: number,
  formatMessage: (code: number) => string,
): string {
  if (code === 0) return "";
  if (code === 0xfffffffd) return "console handles are not supported";
  if (code === 0xffffffff) return "unexpected EOF";
  if (code === 0xfffffffe) return formatMessage(1);
  if (
    code >= 0x20000000 &&
    code - 0x20000000 < windowsApplicationErrors.length
  ) {
    return windowsApplicationErrors[code - 0x20000000]!;
  }
  return formatMessage(code);
}

function encodeField(code: number, text: string): Buffer {
  const utf8 = Buffer.from(text, "utf8");
  const header = Buffer.allocUnsafe(8);
  header.writeUInt32LE(code >>> 0, 0);
  header.writeUInt32LE(utf8.byteLength, 4);
  return Buffer.concat([header, utf8]);
}

function main(): void {
  const root = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!root) throw new Error("SystemRoot is required");
  const native = loadWindowsKoffi(root);
  native.assignSelfToKillOnCloseJob();

  if (process.env.AGENTICS_IO_TEST_PRE_ACK_CHILD === "1") {
    const probe = spawn(
      process.execPath,
      ["-e", "setTimeout(() => {}, 30000)"],
      {
        stdio: "ignore",
        windowsHide: true,
      },
    );
    if (probe.pid !== undefined) {
      writeAll(2, Buffer.from(`AGENTICS_TEST_PID=${probe.pid}\n`, "utf8"));
    }
    setTimeout(() => process.exit(1), 30_000);
    return;
  }

  writeAll(1, Buffer.from([0x7a]));

  const input = readFileSync(0);
  let pos = 0;
  const need = (n: number): void => {
    if (pos + n > input.byteLength) throw new Error("truncated request");
  };
  need(5);
  const op = input[pos]!;
  pos += 1;
  const unitCount = input.readInt32LE(pos);
  pos += 4;
  if (unitCount < 0 || unitCount > 1048576)
    throw new Error("invalid path length");
  need(unitCount * 2 + 32);
  const units = new Array<number>(unitCount);
  for (let i = 0; i < unitCount; i++) {
    units[i] = input.readUInt16LE(pos);
    pos += 2;
  }
  const byteLength = input.readInt32LE(pos);
  pos += 4;
  const absolute = input[pos]! !== 0;
  pos += 1;
  const payloadSizeBig = input.readBigInt64LE(pos);
  pos += 8;
  if (payloadSizeBig < 0n || payloadSizeBig > 0x7fffffffn) {
    throw new Error("invalid payload size");
  }
  const payloadSize = Number(payloadSizeBig);
  const writeLimit = input.readUInt32LE(pos);
  pos += 4;
  const readFault = input.readUInt32LE(pos);
  pos += 4;
  const writeFault = input.readUInt32LE(pos);
  pos += 4;
  const closeFault = input.readUInt32LE(pos);
  pos += 4;
  const zeroWrite = input[pos]! !== 0;
  pos += 1;
  const transportAfterOpen = input[pos]! !== 0;
  pos += 1;
  const forceConsole = input[pos]! !== 0;
  pos += 1;
  need(payloadSize);
  const payload = op === 0 ? undefined : input.subarray(pos, pos + payloadSize);

  const result = native.providerIoDirect(
    units,
    byteLength,
    absolute,
    payload,
    16777216,
    {
      writeLimit: writeLimit || undefined,
      read: readFault || undefined,
      write: writeFault || undefined,
      close: closeFault || undefined,
      zeroWrite,
      transportAfterOpen,
      console: forceConsole,
    },
  );

  const sizeBuf = Buffer.allocUnsafe(4);
  sizeBuf.writeUInt32LE(result.data.byteLength, 0);
  writeAll(
    1,
    Buffer.concat([
      encodeField(
        result.openCode,
        errorText(result.openCode, native.formatMessage),
      ),
      encodeField(
        result.ioCode,
        errorText(result.ioCode, native.formatMessage),
      ),
      encodeField(
        result.closeCode,
        errorText(result.closeCode, native.formatMessage),
      ),
      sizeBuf,
      result.data,
    ]),
  );
}

main();
