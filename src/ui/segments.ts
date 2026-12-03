/**
 * P036 ShellFootprint — presentation-only splitting of the input command
 * text into segments (T011, left column "命令序列").
 *
 * This is display segmentation of the text the user typed, NOT a second
 * parser and NOT analysis: every effect, status and UNKNOWN in the UI
 * comes from the API report. Splitting only lets the UI show the
 * `&&` / `||` / `;` / pipe relations and the byte range of each part
 * next to the effects the report anchors inside it (via
 * `EffectRecord.sourceSpan`). When the segmentation is unsure it
 * degrades to a single segment covering the whole input rather than
 * inventing structure.
 *
 * Byte offsets are UTF-8 byte offsets, matching `SourceSpan` in
 * `src/core/types.ts`. Quotes (single/double) and backslash escapes
 * are respected so an operator inside a quoted string does not split.
 * Command substitution `$(...)`, parameter expansion `${...}` and
 * backquotes nest: operators inside them never split, so no phantom
 * segment (e.g. `2. b)` from `echo $(a | b)`) is ever invented. An
 * unclosed quote, `$(...)`, `${...}` or backquote degrades the whole
 * input to a single segment rather than guessing structure. A lone
 * top-level `&` splits (background); `&` in a redirection (`2>&1`,
 * `>&2`, `&>file`) does not; `|&` splits once, as a pipe.
 */

export type SegmentOperator = "&&" | "||" | ";" | "|" | "&";

export interface CommandSegment {
  /** Segment text, trimmed. */
  text: string;
  /** UTF-8 byte offset of the first byte of the segment in the input. */
  startByte: number;
  /** UTF-8 byte offset just past the last byte of the segment. */
  endByte: number;
  /** Operator that joins this segment to the previous one, if any. */
  operatorBefore: SegmentOperator | null;
  /** Plain-language meaning of `operatorBefore` (null for the first). */
  operatorMeaning: string | null;
}

const OPERATOR_MEANINGS: Record<SegmentOperator, string> = {
  "&&": "与：仅当上一段成功时执行",
  "||": "或：仅当上一段失败时执行",
  ";": "顺序：依次执行",
  "|": "管道：上一段输出传给下一段",
  "&": "后台：上一段在后台运行，不等待其完成",
};

/** UTF-8 byte length of `text`. */
function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Split `command` at top-level `&&`, `||`, `;`, `|` and lone `&`
 * operators. Returns at least one segment; an empty/blank input
 * returns one empty segment so callers never have to handle a
 * missing list. An unclosed quote / `$(...)` / `${...}` / backquote
 * degrades the whole input to a single segment.
 */
export function splitCommandSegments(command: string): CommandSegment[] {
  const encoder = new TextEncoder();
  // Byte offset of each UTF-16 code-unit index, for span mapping.
  const byteOffsetOf: number[] = new Array<number>(command.length + 1);
  let bytes = 0;
  for (let i = 0; i < command.length; i += 1) {
    byteOffsetOf[i] = bytes;
    bytes += encoder.encode(command[i] as string).length;
  }
  byteOffsetOf[command.length] = bytes;

  const segments: CommandSegment[] = [];
  let segmentStart = 0;
  let operatorBefore: SegmentOperator | null = null;
  let quote: "'" | '"' | null = null;
  let escaped = false;
  // Nesting stack for constructs whose inner operators must not
  // split. "paren" covers `$(...)` (and `$((...))`, whose extra
  // `(` just raises the depth); "brace" covers `${...}`; "backtick"
  // covers `` `...` ``. Quotes are not tracked inside a backtick:
  // the backtick frame already suppresses splitting, and a quote
  // opened there must not leak out past the closing backtick.
  type NestFrame = { kind: "paren" | "brace" | "backtick"; depth: number };
  const nestStack: NestFrame[] = [];

  const pushSegment = (endIndex: number): void => {
    const raw = command.slice(segmentStart, endIndex);
    const leading = raw.length - raw.trimStart().length;
    const trimmed = raw.trim();
    segments.push({
      text: trimmed,
      startByte: byteOffsetOf[segmentStart + leading] as number,
      endByte: byteOffsetOf[segmentStart + leading + trimmed.length] as number,
      operatorBefore,
      operatorMeaning:
        operatorBefore === null ? null : OPERATOR_MEANINGS[operatorBefore],
    });
  };

  let i = 0;
  while (i < command.length) {
    const ch = command[i] as string;
    if (escaped) {
      escaped = false;
      i += 1;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true;
      i += 1;
      continue;
    }
    const top = nestStack[nestStack.length - 1];
    if (top?.kind === "backtick") {
      // Inside backquotes only the closing backquote and a nested
      // `$(...)` matter; quotes and operators are literal here.
      if (ch === "`") {
        nestStack.pop();
      } else if (ch === "$" && command[i + 1] === "(") {
        nestStack.push({ kind: "paren", depth: 1 });
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      i += 1;
      continue;
    }
    if (top !== undefined) {
      // Inside `$(...)` / `${...}`: track the matching closer.
      // Quotes were handled above, so a `)` / `}` inside quotes
      // never closes the frame.
      if (top.kind === "paren") {
        if (ch === "(") top.depth += 1;
        else if (ch === ")") {
          top.depth -= 1;
          if (top.depth === 0) nestStack.pop();
        }
      } else if (top.kind === "brace") {
        if (ch === "{") top.depth += 1;
        else if (ch === "}") {
          top.depth -= 1;
          if (top.depth === 0) nestStack.pop();
        }
      }
      // A nested `$(...)` / `${...}` / backquote opens a new frame.
      if (ch === "$" && command[i + 1] === "(") {
        nestStack.push({ kind: "paren", depth: 1 });
        i += 2;
        continue;
      }
      if (ch === "$" && command[i + 1] === "{") {
        nestStack.push({ kind: "brace", depth: 1 });
        i += 2;
        continue;
      }
      if (ch === "`") {
        nestStack.push({ kind: "backtick", depth: 0 });
        i += 1;
        continue;
      }
      i += 1;
      continue;
    }
    // Top level: open a nested construct, or split on an operator.
    if (ch === "$" && command[i + 1] === "(") {
      nestStack.push({ kind: "paren", depth: 1 });
      i += 2;
      continue;
    }
    if (ch === "$" && command[i + 1] === "{") {
      nestStack.push({ kind: "brace", depth: 1 });
      i += 2;
      continue;
    }
    if (ch === "`") {
      nestStack.push({ kind: "backtick", depth: 0 });
      i += 1;
      continue;
    }
    if (ch === "&" && command[i + 1] === "&") {
      pushSegment(i);
      operatorBefore = "&&";
      i += 2;
      segmentStart = i;
      continue;
    }
    if (ch === "|" && command[i + 1] === "|") {
      pushSegment(i);
      operatorBefore = "||";
      i += 2;
      segmentStart = i;
      continue;
    }
    if (ch === "|" && command[i + 1] === "&") {
      // `|&` is one operator (pipe stdout+stderr), not `|` plus
      // a background `&`.
      pushSegment(i);
      operatorBefore = "|";
      i += 2;
      segmentStart = i;
      continue;
    }
    if (ch === "|") {
      pushSegment(i);
      operatorBefore = "|";
      i += 1;
      segmentStart = i;
      continue;
    }
    if (ch === ";") {
      pushSegment(i);
      operatorBefore = ";";
      i += 1;
      segmentStart = i;
      continue;
    }
    if (ch === "&") {
      // Lone `&` is the background operator — except in a
      // redirection: `2>&1` / `>&2` (`&` after `>`) and `&>file`
      // (`&` before `>`) are not splits. (`|&` is consumed
      // earlier, as a pipe; the `prev === "|"` guard is defence.)
      const prev = i > 0 ? (command[i - 1] as string) : "";
      const next = command[i + 1] ?? "";
      if (prev !== ">" && prev !== "|" && next !== ">") {
        pushSegment(i);
        operatorBefore = "&";
        i += 1;
        segmentStart = i;
        continue;
      }
    }
    i += 1;
  }
  if (quote !== null || nestStack.length > 0) {
    // Uncertain structure: degrade to one segment covering the
    // whole input rather than inventing a split.
    const trimmed = command.trim();
    const leading = command.length - command.trimStart().length;
    return [
      {
        text: trimmed,
        startByte: byteOffsetOf[leading] as number,
        endByte: byteOffsetOf[leading + trimmed.length] as number,
        operatorBefore: null,
        operatorMeaning: null,
      },
    ];
  }
  pushSegment(command.length);
  return segments;
}

/**
 * Index of the segment an effect span belongs to, by
 * `sourceSpan.startByte`. A span inside a segment belongs to it; a
 * span starting on (or just after) an operator — e.g. the
 * piped-interpreter UNKNOWN whose span starts on the `|` — belongs
 * to the segment that follows the operator; a span past the end
 * belongs to the last segment. Nothing is ever dropped.
 */
export function segmentIndexForByte(
  segments: readonly CommandSegment[],
  byteOffset: number,
): number {
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i] as CommandSegment;
    if (byteOffset < seg.endByte) return i;
  }
  return segments.length - 1;
}
