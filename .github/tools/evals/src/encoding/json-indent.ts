/**
 * Re-indents compact JSON text with two spaces per level and one space after
 * each colon. Every element sits on its own line, while empty containers stay
 * on one line. The input must be compact (no whitespace outside strings), as
 * `marshal` from json-write.ts produces; no trailing newline is added.
 */
export function indentJson(compact: string): string {
  let output = "";
  let depth = 0;
  let inString = false;
  const newline = () => `\n${"  ".repeat(depth)}`;
  for (let i = 0; i < compact.length; i++) {
    const c = compact[i]!;
    if (inString) {
      output += c;
      if (c === "\\") output += compact[++i]!;
      else if (c === '"') inString = false;
      continue;
    }
    switch (c) {
      case '"':
        inString = true;
        output += c;
        break;
      case "{":
      case "[": {
        const next = compact[i + 1];
        if (next === "}" || next === "]") {
          output += c + next;
          i++;
        } else {
          depth++;
          output += c + newline();
        }
        break;
      }
      case "}":
      case "]":
        depth--;
        output += newline() + c;
        break;
      case ",":
        output += c + newline();
        break;
      case ":":
        output += ": ";
        break;
      default:
        output += c;
    }
  }
  return output;
}
