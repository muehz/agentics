import { trimSpace } from "../encoding/text.ts";

/** Tracks Markdown fence markers and fenced content across lines. */
export class FenceState {
  private char = "";
  private length = 0;

  open(): boolean {
    return this.length > 0;
  }

  step(line: string): boolean {
    let indent = 0;
    while (line[indent] === " ") indent++;
    const trimmed = trimSpace(line);
    if (
      indent <= 3 &&
      trimmed.length >= 3 &&
      (trimmed[0] === "`" || trimmed[0] === "~")
    ) {
      const char = trimmed[0];
      let length = 0;
      while (trimmed[length] === char) length++;
      if (length >= 3) {
        const info = trimSpace(trimmed.slice(length));
        if (this.length === 0 && !(char === "`" && info.includes("`"))) {
          this.char = char;
          this.length = length;
          return true;
        }
        if (
          this.length > 0 &&
          char === this.char &&
          length >= this.length &&
          info === ""
        ) {
          this.length = 0;
          return true;
        }
      }
    }
    return this.open();
  }
}
