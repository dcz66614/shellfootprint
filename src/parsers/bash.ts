/**
 * P036 ShellFootprint — Bash AST parser adapter (T003).
 *
 * Turns a Bash command string into a stable, flat list of typed AST
 * events with exact byte/row/column spans (types.ts `SourceSpan` shape).
 * Static parsing only: the command string is never executed, and this
 * module never spawns a child process, reads the host environment, or
 * touches the network.
 *
 * Loading follows the frozen S0 approach (evidence/s0/PARSER_APPROACH.md):
 * tree-sitter 0.25.1 + tree-sitter-bash 0.25.1, CJS `require()` via
 * `createRequire`. `isMissing` is a boolean property in tree-sitter
 * 0.25.x, not a method.
 *
 * Fail-closed contract (plan §5.5 / book §6.6):
 * - Every unmodelled named node becomes an `unknown` event carrying its
 *   source span; it is never silently dropped. Downstream (T006/T008)
 *   must turn any `unknown` event into PARTIAL_UNKNOWN.
 * - Every `ERROR` / `MISSING` node becomes a `parse_error` event and
 *   sets `hasError`. Downstream must treat `hasError === true` as a
 *   candidate PARSE_ERROR (command boundaries may be unrecoverable);
 *   partially recovered `command` events are still emitted so the
 *   recovered prefix stays visible, but they must never be read as a
 *   successful parse on their own.
 * - Dynamic constructs are explicit `dynamic` events, never ordinary
 *   commands: `$(...)`, backquotes, process substitution `<(...)` /
 *   `>(...)`, interpreter code flags (`python -c`, `node -e`,
 *   `bash -c`, `sh -c`) and `eval`. The inner text of a dynamic
 *   construct is not parsed as an ordinary command.
 *
 * Span convention: `startByte`/`endByte` are UTF-8 byte offsets into the
 * original command string, and `startColumn` / `endColumn` are byte
 * offsets within their line (book §7.2 `SourceSpan` byte-offset
 * contract). tree-sitter 0.25.x's Node binding returns UTF-16 code-unit
 * offsets instead (`startIndex`/`endIndex` and the point `column`s),
 * so every span and every node slice is converted through the
 * per-parse UTF-16→UTF-8 map built in `parseBash` (see
 * `buildUtf16ToByteMap` / `spanOf` / `sliceNodeText`). The two are
 * identical on ASCII input, which is what the frozen oracle pins.
 * Spans are verified against fixtures/expected/*.json.
 */

import { createRequire } from "node:module";
import type { SourceSpan } from "../core/types.js";
import { MAX_COMMAND_BYTES } from "../core/limits.js";

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Parser = require("tree-sitter");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Bash = require("tree-sitter-bash");

/** Minimal structural view of a tree-sitter node (no @types/tree-sitter). */
interface SyntaxNodeLike {
  type: string;
  isNamed: boolean;
  isMissing: boolean;
  hasError: boolean;
  startIndex: number;
  endIndex: number;
  startPosition: { row: number; column: number };
  endPosition: { row: number; column: number };
  childCount: number;
  child(index: number): SyntaxNodeLike | null;
}

/** One word-level argument of a simple command. */
export interface BashArgument {
  kind: "word" | "string" | "variable" | "concatenation" | "dynamic" | "unknown";
  /** Raw source slice (quotes kept for `string`, `$` kept for `variable`). */
  text: string;
  span: SourceSpan;
  /** Variable name for `variable` args (`$VAR`, `${VAR}`, `$?`, …). */
  variableName?: string;
  /**
   * True for a single-quoted (`raw_string`) arg, or a `concatenation`
   * of only single-quoted parts: its text is literal — no `$`
   * expansion, no tilde expansion, no glob. A literal `$` inside is
   * reported as LITERAL_DOLLAR UNKNOWN by the rules layer (aligned
   * with the PowerShell engine), never expanded through the snapshot.
   * Double-quoted `string` args are NOT verbatim: their `$`
   * expansions run, but the quoted content is still literal for
   * glob/tilde purposes (see `argPathInput` in the rules layer).
   */
  verbatim?: boolean;
  /** True for `${VAR:-default}` / `${VAR-default}` style expansions. */
  hasDefault?: boolean;
  /** Parts of a `concatenation` arg (`$VAR/file.txt`). */
  parts?: BashArgument[];
  /**
   * Expansions / substitutions found inside a double-quoted `string`
   * arg (`"a $VAR b"`, `"$(...)"`). Single-quoted strings have none.
   */
  expansions?: BashArgument[];
  /** Dynamic mechanism, for `dynamic` args. */
  dynamicKind?: BashDynamicKind;
}

/** A `NAME=value` prefix assignment on a simple command. */
export interface BashAssignment {
  name: string;
  /** Value word, or null when the value node is missing/unparseable. */
  value: BashArgument | null;
  span: SourceSpan;
}

/** A simple command: name + arguments + prefix assignments. */
export interface BashCommandEvent {
  kind: "command";
  /** Command name, or null for a bare assignment / empty command. */
  name: string | null;
  nameSpan: SourceSpan | null;
  args: BashArgument[];
  assignments: BashAssignment[];
  span: SourceSpan;
  /** Raw source slice of the whole command. */
  text: string;
}

/** A command separator / connector: `;`, `&&`, `||`, `|`, `&`, `!`. */
export interface BashOperatorEvent {
  kind: "operator";
  /**
   * Only `;`, `&&`, `||` and `|` are in the MVP supported subset
   * (book §4.3). `&` (background) and `!` (negation) are exposed so
   * they are visible, but downstream must treat them as unmodelled
   * (PARTIAL_UNKNOWN), not as supported operators.
   */
  operator: ";" | "&&" | "||" | "|" | "&" | "!";
  span: SourceSpan;
}

/** A file redirection attached to a command (`>`, `>>`, `<`, `2>`, …). */
export interface BashRedirectEvent {
  kind: "redirect";
  /** Raw operator token as written (`>`, `>>`, `<`, `>&`, `<&`, `<<`). */
  operator: string;
  /** Leading file descriptor (`2` in `2>`), or null when absent. */
  fd: number | null;
  /** Redirect target word, or null when the target is missing. For
   *  fd-duplication targets (`2>&1`) this is the word arg `"1"`;
   *  check `targetIsFd` to tell it apart from a file target. */
  target: BashArgument | null;
  /** True for fd-duplication targets (`2>&1`): target is a fd, not a file. */
  targetIsFd: boolean;
  /** The duplicated-to fd number for `2>&1`, otherwise null. */
  fdTarget: number | null;
  span: SourceSpan;
  operatorSpan: SourceSpan;
  targetSpan: SourceSpan | null;
  /** Raw source slice of the whole redirection. */
  text: string;
}

export type BashDynamicKind =
  | "command_substitution"
  | "process_substitution"
  | "interpreter_code"
  | "eval";

/** An explicitly dynamic construct: never an ordinary command. */
export interface BashDynamicEvent {
  kind: "dynamic";
  dynamicKind: BashDynamicKind;
  /** `dollar-paren` for `$(...)`, `backquote` for `` `...` ``. */
  syntax?: "dollar-paren" | "backquote";
  /** Interpreter name for `interpreter_code` (`python3`, `node`, …). */
  interpreter?: string;
  /** Code flag for `interpreter_code` (`-c` / `-e`). */
  flag?: string;
  span: SourceSpan;
  /** Raw source slice of the dynamic construct. */
  text: string;
  /** Short human-readable note (no variable values). */
  detail: string;
}

/** An unmodelled tree-sitter node, exposed fail-closed with its span. */
export interface BashUnknownEvent {
  kind: "unknown";
  nodeType: string;
  span: SourceSpan;
  /** Raw source slice of the unmodelled node. */
  text: string;
}

/** A tree-sitter `ERROR` node or a `MISSING` node. */
export interface BashParseErrorEvent {
  kind: "parse_error";
  /** Node type: `"ERROR"`, or the expected type of a `MISSING` node. */
  nodeType: string;
  /** True for `MISSING` nodes (expected node absent from the input). */
  missing: boolean;
  span: SourceSpan;
  /** Raw source slice covered by the error node (may be empty). */
  text: string;
}

export type BashEvent =
  | BashCommandEvent
  | BashOperatorEvent
  | BashRedirectEvent
  | BashDynamicEvent
  | BashUnknownEvent
  | BashParseErrorEvent;

export interface BashParseResult {
  /** All events in source order (commands, operators, redirects, …). */
  events: BashEvent[];
  commands: BashCommandEvent[];
  operators: BashOperatorEvent[];
  redirects: BashRedirectEvent[];
  dynamics: BashDynamicEvent[];
  unknowns: BashUnknownEvent[];
  parseErrors: BashParseErrorEvent[];
  /**
   * True when the tree contains any ERROR / MISSING node. Downstream
   * must not report a successful parse when this is true.
   */
  hasError: boolean;
  /** Span of the whole `program` root node. */
  rootSpan: SourceSpan;
}

/** Interpreters whose `-c` / `-e` code argument is dynamic (book §6.5). */
const INTERPRETER_FLAGS: Readonly<Record<string, readonly string[]>> = {
  python: ["-c"],
  python3: ["-c"],
  node: ["-e"],
  bash: ["-c"],
  sh: ["-c"],
};

/** Basename of a command word (`/usr/bin/python3` -> `python3`). */
function baseName(word: string): string {
  const slash = word.lastIndexOf("/");
  return slash >= 0 ? word.slice(slash + 1) : word;
}

/**
 * UTF-16 code-unit index -> UTF-8 byte offset map for one source string.
 *
 * tree-sitter 0.25.x's Node binding reports `startIndex`/`endIndex`
 * and point `column`s in UTF-16 code units, but `SourceSpan` is a
 * UTF-8 byte contract (book §7.2). `utf16ToByte[i]` is the byte offset
 * of the i-th UTF-16 code unit; `utf16ToByte[source.length]` is the
 * total byte length. A low surrogate maps to the same byte offset as
 * its high surrogate (the pair's first byte): tree-sitter never splits
 * a node boundary inside a surrogate pair, so the shared value is
 * never read as a span edge. Lone surrogates count 3 bytes, matching
 * `Buffer.from(source, "utf8")` (U+FFFD replacement). Line starts are
 * recorded in UTF-16 indices so a point column converts as
 * `utf16ToByte[lineStartUtf16 + column] - utf16ToByte[lineStartUtf16]`.
 *
 * The PowerShell parser (`src/parsers/powershell.ts`) has its own
 * identical copy of this helper; the two parsers already duplicate
 * `spanOf`/`sliceText`, so the conversion is duplicated with them
 * rather than shared. Keep the two copies in sync.
 */
function buildUtf16ToByteMap(source: string): {
  utf16ToByte: number[];
  lineStartsUtf16: number[];
} {
  const utf16ToByte: number[] = new Array<number>(source.length + 1);
  let byte = 0;
  for (let i = 0; i < source.length; i++) {
    utf16ToByte[i] = byte;
    const code = source.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < source.length) {
      const next = source.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        utf16ToByte[i + 1] = byte;
        byte += 4;
        i++;
        continue;
      }
    }
    byte += code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
  }
  utf16ToByte[source.length] = byte;
  const lineStartsUtf16: number[] = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) lineStartsUtf16.push(i + 1);
  }
  return { utf16ToByte, lineStartsUtf16 };
}

function spanOf(node: SyntaxNodeLike, state: WalkState): SourceSpan {
  const map = state.utf16ToByte;
  const lineStart =
    state.lineStartsUtf16[node.startPosition.row] ?? 0;
  const endLineStart = state.lineStartsUtf16[node.endPosition.row] ?? 0;
  return {
    startByte: map[node.startIndex] ?? 0,
    endByte: map[node.endIndex] ?? 0,
    startRow: node.startPosition.row,
    startColumn:
      (map[lineStart + node.startPosition.column] ?? 0) - (map[lineStart] ?? 0),
    endRow: node.endPosition.row,
    endColumn:
      (map[endLineStart + node.endPosition.column] ?? 0) -
      (map[endLineStart] ?? 0),
  };
}

interface WalkState {
  source: string;
  sourceBytes: Buffer;
  /** UTF-16 code-unit index -> UTF-8 byte offset (see buildUtf16ToByteMap). */
  utf16ToByte: number[];
  /** UTF-16 index of each line start (line 0 starts at 0). */
  lineStartsUtf16: number[];
  events: BashEvent[];
}

/** Byte-exact slice of the original command text. */
function sliceText(state: WalkState, startByte: number, endByte: number): string {
  return state.sourceBytes.subarray(startByte, endByte).toString("utf8");
}

/**
 * Slice the source text covered by a tree-sitter node. The node's
 * indices are UTF-16 code units, so they are converted to UTF-8 byte
 * offsets before slicing. Callers that already hold byte offsets from
 * a converted span must use `sliceText` directly, never this helper.
 */
function sliceNodeText(state: WalkState, node: SyntaxNodeLike): string {
  return sliceText(
    state,
    state.utf16ToByte[node.startIndex] ?? 0,
    state.utf16ToByte[node.endIndex] ?? 0,
  );
}

function namedChildren(node: SyntaxNodeLike): SyntaxNodeLike[] {
  const out: SyntaxNodeLike[] = [];
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (child !== null && child.isNamed) out.push(child);
  }
  return out;
}

/**
 * Convert one argument-position node to a `BashArgument`. Dynamic and
 * unmodelled nodes also append a `dynamic` / `unknown` event to
 * `pendingDynamics` / `pendingUnknowns` (flushed by the caller in source
 * order after the enclosing command event). Returns null for MISSING
 * nodes, which the caller drops.
 */
function convertArgument(
  node: SyntaxNodeLike,
  state: WalkState,
  pendingDynamics: BashDynamicEvent[],
  pendingUnknowns: BashUnknownEvent[],
): BashArgument | null {
  if (node.isMissing) return null;
  const span = spanOf(node, state);
  const text = sliceNodeText(state, node);
  switch (node.type) {
    case "word":
    case "number":
      return { kind: "word", text, span };
    case "string":
    case "raw_string": {
      const arg: BashArgument = {
        kind: "string",
        text,
        span,
        ...(node.type === "raw_string" ? { verbatim: true } : {}),
      };
      if (node.type === "string") {
        const expansions: BashArgument[] = [];
        for (const child of namedChildren(node)) {
          if (child.type === "simple_expansion" || child.type === "expansion") {
            const inner = convertArgument(child, state, pendingDynamics, pendingUnknowns);
            if (inner !== null) expansions.push(inner);
          } else if (child.type === "command_substitution") {
            const inner = convertArgument(child, state, pendingDynamics, pendingUnknowns);
            if (inner !== null) expansions.push(inner);
          }
          // `string_content` carries no structure; anything else inside
          // a string is left as part of the raw slice.
        }
        if (expansions.length > 0) arg.expansions = expansions;
      }
      return arg;
    }
    case "simple_expansion": {
      const name = variableNameOfState(node, state);
      return {
        kind: "variable",
        text,
        span,
        ...(name !== null ? { variableName: name } : {}),
      };
    }
    case "expansion": {
      const name = variableNameOfState(node, state);
      return {
        kind: "variable",
        text,
        span,
        ...(name !== null ? { variableName: name } : {}),
        // `${VAR}` has exactly 3 children (${, name, }); anything more
        // is an operator/default (`:-`, `-`, `:+`, …).
        hasDefault: node.childCount > 3,
      };
    }
    case "concatenation": {
      const parts: BashArgument[] = [];
      for (const child of namedChildren(node)) {
        const part = convertArgument(child, state, pendingDynamics, pendingUnknowns);
        if (part !== null) parts.push(part);
      }
      return {
        kind: "concatenation",
        text,
        span,
        parts,
        // Verbatim only when every part is single-quoted: the whole
        // text is then literal (T013-FIX-01). A mixed concatenation
        // (e.g. `'$D'/x`) is handled part-wise by the rules layer.
        ...(parts.length > 0 && parts.every((p) => p.verbatim === true)
          ? { verbatim: true }
          : {}),
      };
    }
    case "command_substitution": {
      const syntax = text.startsWith("`") ? "backquote" : "dollar-paren";
      pendingDynamics.push({
        kind: "dynamic",
        dynamicKind: "command_substitution",
        syntax,
        span,
        text,
        detail:
          syntax === "backquote"
            ? "backtick command substitution cannot be evaluated statically"
            : "command substitution $(...) cannot be evaluated statically",
      });
      return { kind: "dynamic", text, span, dynamicKind: "command_substitution" };
    }
    case "process_substitution": {
      pendingDynamics.push({
        kind: "dynamic",
        dynamicKind: "process_substitution",
        span,
        text,
        detail: "process substitution <(...) / >(...) cannot be evaluated statically",
      });
      return { kind: "dynamic", text, span, dynamicKind: "process_substitution" };
    }
    default: {
      // Includes `arithmetic_expansion` and any future grammar node in
      // argument position: visible as unknown, never silently a word.
      pendingUnknowns.push({ kind: "unknown", nodeType: node.type, span, text });
      return { kind: "unknown", text, span };
    }
  }
}

function variableNameOfState(node: SyntaxNodeLike, state: WalkState): string | null {
  for (const child of namedChildren(node)) {
    if (child.type === "variable_name" || child.type === "special_variable_name") {
      return sliceNodeText(state, child);
    }
  }
  return null;
}

/**
 * True when the source bytes between `endByte` and `startByte` are
 * exactly a backslash + line feed: the line-continuation the shell
 * deletes before word splitting (T013-P1-01). Byte offsets are
 * UTF-8 (spans), so the gap is 2 bytes for ASCII `\\\n`; a
 * backslash + CRLF (3 bytes) is not a match and is left alone.
 */
function isLineContinuationGap(state: WalkState, endByte: number, startByte: number): boolean {
  return (
    startByte - endByte === 2 && sliceText(state, endByte, startByte) === "\\\n"
  );
}

/**
 * Merge two adjacent word args split only by `\\\n` into one
 * logical word: texts concatenated (the continuation itself is
 * deleted, as the shell does), span covering both halves.
 */
function mergeContinuedWord(first: BashArgument, second: BashArgument): BashArgument {
  return {
    kind: "word",
    text: first.text + second.text,
    span: {
      startByte: first.span.startByte,
      endByte: second.span.endByte,
      startRow: first.span.startRow,
      startColumn: first.span.startColumn,
      endRow: second.span.endRow,
      endColumn: second.span.endColumn,
    },
  };
}

/**
 * In place, fold every run of adjacent `word` args separated only by
 * `\\\n` into single logical words (T013-P1-01). Only plain words
 * merge: a split against a string / variable / concatenation
 * (`foo\<LF>"bar"`, `foo\<LF>$V`) keeps the old separate-args shape.
 * That is a registered known limitation, not silently glued — see
 * evidence/tests/t013-fix11-fix1.log, Known limitations (F-02).
 */
function mergeContinuedWords(args: BashArgument[], state: WalkState): void {
  for (let i = 1; i < args.length; i++) {
    const prev = args[i - 1] as BashArgument;
    const cur = args[i] as BashArgument;
    if (
      prev.kind === "word" &&
      cur.kind === "word" &&
      isLineContinuationGap(state, prev.span.endByte, cur.span.startByte)
    ) {
      args[i - 1] = mergeContinuedWord(prev, cur);
      args.splice(i, 1);
      i -= 1;
    }
  }
}

/** Build a `command` event; dynamic/unknown side effects are collected. */
function buildCommand(
  node: SyntaxNodeLike,
  state: WalkState,
): { event: BashCommandEvent; dynamics: BashDynamicEvent[]; unknowns: BashUnknownEvent[] } {
  const span = spanOf(node, state);
  const text = sliceNodeText(state, node);
  const dynamics: BashDynamicEvent[] = [];
  const unknowns: BashUnknownEvent[] = [];
  let name: string | null = null;
  let nameSpan: SourceSpan | null = null;
  const args: BashArgument[] = [];
  const assignments: BashAssignment[] = [];

  for (const child of namedChildren(node)) {
    if (child.isMissing) continue;
    if (child.type === "command_name") {
      if (child.startIndex !== child.endIndex) {
        // A bare substitution as the command name (`$(...)` /
        // `` `...` `` / `<(...)`): a dynamic construct, not a
        // command name (T013-P2-05). The name stays null and the
        // dynamic event carries the UNKNOWN, so the reason code is
        // COMMAND_SUBSTITUTION instead of the misleading
        // UNKNOWN_COMMAND the raw `$(...)` text used to produce.
        // A mixed name (`$(x)y`, substitution + word) keeps the old
        // behaviour: raw text as the name, UNKNOWN_COMMAND downstream.
        const inner = namedChildren(child).find(
          (c) => c.type === "command_substitution" || c.type === "process_substitution",
        );
        if (inner !== undefined && namedChildren(child).length === 1) {
          convertArgument(inner, state, dynamics, unknowns);
        } else {
          name = sliceNodeText(state, child);
          nameSpan = spanOf(child, state);
        }
      }
      continue;
    }
    if (child.type === "variable_assignment") {
      const nameNode = namedChildren(child).find((c) => c.type === "variable_name");
      const valueNode = namedChildren(child).find((c) => c.type !== "variable_name");
      const value =
        valueNode === undefined
          ? null
          : convertArgument(valueNode, state, dynamics, unknowns);
      assignments.push({
        name: nameNode === undefined ? "" : sliceNodeText(state, nameNode),
        value,
        span: spanOf(child, state),
      });
      continue;
    }
    const arg = convertArgument(child, state, dynamics, unknowns);
    if (arg !== null) args.push(arg);
  }

  // T013-P1-01: re-join words split only by a line continuation.
  // tree-sitter-bash keeps `foo\<LF>bar.txt` as two `word` nodes,
  // but the shell deletes the `\<LF>` before word splitting, so it
  // is one logical word `foobar.txt` (span covers both halves).
  // Repeated continuations fold pairwise (`foo\<LF>ba\<LF>r.txt`).
  mergeContinuedWords(args, state);

  // The same split can cut the command name itself (`ca\<LF>t ./x`:
  // command_name `ca` + word arg `t`). Fold a leading word arg
  // separated from the name only by `\<LF>` back into the name.
  if (name !== null && nameSpan !== null && args.length > 0) {
    const first = args[0] as BashArgument;
    if (
      first.kind === "word" &&
      isLineContinuationGap(state, nameSpan.endByte, first.span.startByte)
    ) {
      name = name + first.text;
      nameSpan = {
        startByte: nameSpan.startByte,
        endByte: first.span.endByte,
        startRow: nameSpan.startRow,
        startColumn: nameSpan.startColumn,
        endRow: first.span.endRow,
        endColumn: first.span.endColumn,
      };
      args.shift();
    }
  }

  const event: BashCommandEvent = {
    kind: "command",
    name,
    nameSpan,
    args,
    assignments,
    span,
    text,
  };

  // Dynamic-construct detection on the finished command (book §6.5).
  // `eval`: the code is every argument after the name; oracle span
  // convention is args-only (SF-U-03: 5–19, not including `eval`).
  if (name !== null && baseName(name) === "eval") {
    if (args.length > 0) {
      const first = args[0].span;
      const last = args[args.length - 1].span;
      dynamics.push({
        kind: "dynamic",
        dynamicKind: "eval",
        span: {
          startByte: first.startByte,
          endByte: last.endByte,
          startRow: first.startRow,
          startColumn: first.startColumn,
          endRow: last.endRow,
          endColumn: last.endColumn,
        },
        text: sliceText(state, first.startByte, last.endByte),
        detail: "eval runs a dynamically built command whose side effects are unknown",
      });
    } else {
      dynamics.push({
        kind: "dynamic",
        dynamicKind: "eval",
        span: nameSpan ?? span,
        text: name,
        detail: "eval with no arguments is dynamic by construction",
      });
    }
  }

  // Interpreter `-c` / `-e`: oracle span convention is flag + code
  // argument (P2-2: SF-B-06 8–42, SF-U-04 5–24, SF-U-05 5–21).
  if (name !== null) {
    const flags = INTERPRETER_FLAGS[baseName(name)];
    if (flags !== undefined) {
      for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg.kind === "word" && flags.includes(arg.text)) {
          const code = args[i + 1];
          if (code !== undefined) {
            dynamics.push({
              kind: "dynamic",
              dynamicKind: "interpreter_code",
              interpreter: baseName(name),
              flag: arg.text,
              span: {
                startByte: arg.span.startByte,
                endByte: code.span.endByte,
                startRow: arg.span.startRow,
                startColumn: arg.span.startColumn,
                endRow: code.span.endRow,
                endColumn: code.span.endColumn,
              },
              text: sliceText(state, arg.span.startByte, code.span.endByte),
              detail: `${baseName(name)} ${arg.text} runs inline code whose side effects cannot be determined statically`,
            });
          } else {
            dynamics.push({
              kind: "dynamic",
              dynamicKind: "interpreter_code",
              interpreter: baseName(name),
              flag: arg.text,
              span: arg.span,
              text: arg.text,
              detail: `${baseName(name)} ${arg.text} with no code argument is dynamic by construction`,
            });
          }
          break;
        }
      }
    }
  }

  // Source order within the command: dynamics sorted by start byte
  // (e.g. SF-U-15: interpreter_code 8–28 before substitution 12–27).
  dynamics.sort((a, b) => a.span.startByte - b.span.startByte);
  unknowns.sort((a, b) => a.span.startByte - b.span.startByte);
  return { event, dynamics, unknowns };
}

function buildRedirect(
  node: SyntaxNodeLike,
  state: WalkState,
): { event: BashRedirectEvent; dynamics: BashDynamicEvent[]; unknowns: BashUnknownEvent[] } {
  const span = spanOf(node, state);
  const text = sliceNodeText(state, node);
  let fd: number | null = null;
  let operator = "";
  let operatorSpan: SourceSpan = span;
  let targetNode: SyntaxNodeLike | null = null;
  let targetIsFd = false;
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (child === null || child.isMissing) continue;
    if (child.isNamed) {
      if (child.type === "file_descriptor") {
        fd = Number.parseInt(sliceNodeText(state, child), 10);
      } else if (targetNode === null) {
        targetNode = child;
      }
    } else if (operator === "") {
      operator = sliceNodeText(state, child);
      operatorSpan = spanOf(child, state);
    }
  }
  const dynamics: BashDynamicEvent[] = [];
  const unknowns: BashUnknownEvent[] = [];
  let target: BashArgument | null = null;
  if (targetNode !== null) {
    targetIsFd = targetNode.type === "number";
    target = convertArgument(targetNode, state, dynamics, unknowns);
  }
  // A redirect target can itself be dynamic (`> $(...)`); surface it.
  // The caller appends these right after the redirect event.
  return {
    event: {
      kind: "redirect",
      operator,
      fd,
      target,
      targetIsFd,
      fdTarget:
        targetIsFd && target !== null ? Number.parseInt(target.text, 10) : null,
      span,
      operatorSpan,
      targetSpan: target === null ? null : target.span,
      text,
    },
    dynamics,
    unknowns,
  };
}

/** Structural walk: emits events in source order. */
function visit(node: SyntaxNodeLike, state: WalkState): void {
  if (node.type === "ERROR" || node.isMissing) return; // recorded by the error scan
  switch (node.type) {
    case "program": {
      for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child === null) continue;
        if (!child.isNamed && (child.type === ";" || child.type === "&")) {
          state.events.push({
            kind: "operator",
            operator: child.type as ";" | "&",
            span: spanOf(child, state),
          });
        } else {
          visit(child, state);
        }
      }
      return;
    }
    case "list": {
      for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child === null) continue;
        if (!child.isNamed && (child.type === "&&" || child.type === "||")) {
          state.events.push({
            kind: "operator",
            operator: child.type as "&&" | "||",
            span: spanOf(child, state),
          });
        } else {
          visit(child, state);
        }
      }
      return;
    }
    case "pipeline": {
      for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child === null) continue;
        if (!child.isNamed && child.type === "|") {
          state.events.push({ kind: "operator", operator: "|", span: spanOf(child, state) });
        } else if (!child.isNamed && child.type === "!") {
          state.events.push({ kind: "operator", operator: "!", span: spanOf(child, state) });
        } else {
          visit(child, state);
        }
      }
      return;
    }
    case "negated_command": {
      // `! cmd` (T013-P1-04 / P2-08): the `!` itself is an operator
      // event (outside the MVP subset, so downstream still reports
      // PARTIAL_UNKNOWN with UNSUPPORTED_OPERATOR over just the `!`),
      // but the inner command runs in this shell — `!` only negates
      // its exit status — so it is visited normally. A negated `cd`
      // is judged exactly like the same `cd` without `!`
      // (T013-FIX-11-FIX1, F-01): an unconditional `! cd` moves the
      // cwd, but `&& ! cd` / `|| ! cd` are CONDITIONAL_CD and
      // `| ! cd` is PIPELINE_CD, because `!` is transparent to
      // operator state on both downstream layers (processOperator in
      // src/rules/bash.ts, deriveBashFinalCwd in
      // src/core/analyze.ts). The old claim that a negated cd
      // "never" is CONDITIONAL_CD was wrong: it only held when the
      // `! cd` itself stood in unconditional position. The negation
      // does not leak to siblings: in `! cat a | wc`, the `!` applies
      // to `cat` only; `wc` is visited plainly.
      // No `negated` flag is set on the command event (T013-FIX-11-
      // FIX1, F-04): the `!` operator event already records the
      // negation with its span, and no consumer in src/ read the
      // flag — it only duplicated the operator event.
      // Known limitation (registered, not fixed — see the Known
      // limitations section of evidence/tests/t013-fix11-fix1.log,
      // F-03): nested negation `! ! cat` loses the inner command
      // (UNKNOWN_COMMAND over the second `!`, zero READ/EXEC);
      // fail-closed, rare, left as-is.
      for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child === null || child.type === "ERROR" || child.isMissing) continue;
        if (!child.isNamed && child.type === "!") {
          state.events.push({ kind: "operator", operator: "!", span: spanOf(child, state) });
        } else {
          visit(child, state);
        }
      }
      return;
    }
    case "redirected_statement": {
      for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child === null || child.type === "ERROR" || child.isMissing) continue;
        if (child.type === "file_redirect") {
          const { event, dynamics, unknowns } = buildRedirect(child, state);
          state.events.push(event);
          for (const d of dynamics) state.events.push(d);
          for (const u of unknowns) state.events.push(u);
        } else {
          visit(child, state);
        }
      }
      return;
    }
    case "command": {
      const { event, dynamics, unknowns } = buildCommand(node, state);
      state.events.push(event);
      for (const d of dynamics) state.events.push(d);
      for (const u of unknowns) state.events.push(u);
      return;
    }
    case "file_redirect": {
      const { event, dynamics, unknowns } = buildRedirect(node, state);
      state.events.push(event);
      for (const d of dynamics) state.events.push(d);
      for (const u of unknowns) state.events.push(u);
      return;
    }
    case "command_substitution":
    case "process_substitution": {
      // Reached only outside a command argument (e.g. a bare
      // substitution as a statement): still an explicit dynamic event.
      const text = sliceNodeText(state, node);
      const syntax =
        node.type === "command_substitution"
          ? text.startsWith("`")
            ? ("backquote" as const)
            : ("dollar-paren" as const)
          : undefined;
      state.events.push({
        kind: "dynamic",
        dynamicKind:
          node.type === "command_substitution"
            ? "command_substitution"
            : "process_substitution",
        ...(syntax !== undefined ? { syntax } : {}),
        span: spanOf(node, state),
        text,
        detail:
          node.type === "command_substitution"
            ? "command substitution cannot be evaluated statically"
            : "process substitution cannot be evaluated statically",
      });
      return;
    }
    default: {
      // Any other named node (`if_statement`, `for_statement`,
      // `subshell`, `function_definition`, `case_statement`, …) is
      // unmodelled: one unknown event for its whole span, no recursion
      // into it, so inner commands are never mistaken for top-level
      // modelled commands.
      if (node.isNamed) {
        state.events.push({
          kind: "unknown",
          nodeType: node.type,
          span: spanOf(node, state),
          text: sliceNodeText(state, node),
        });
      }
      return;
    }
  }
}

/** Full-tree scan for ERROR / MISSING nodes (never skipped). */
function collectParseErrors(node: SyntaxNodeLike, state: WalkState, out: BashParseErrorEvent[]): void {
  if (node.type === "ERROR" || node.isMissing) {
    out.push({
      kind: "parse_error",
      nodeType: node.type,
      missing: node.isMissing,
      span: spanOf(node, state),
      text: sliceNodeText(state, node),
    });
  }
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (child !== null) collectParseErrors(child, state, out);
  }
}

/**
 * Parse a Bash command string into stable AST events.
 *
 * @throws {RangeError} when the UTF-8 byte length exceeds
 *   `MAX_COMMAND_BYTES` (64 KiB, plan §5.3 / limits.ts).
 * @throws {TypeError} when `command` is not a string.
 */
export function parseBash(command: string): BashParseResult {
  if (typeof command !== "string") {
    throw new TypeError("parseBash expects a string command");
  }
  const byteLength = Buffer.byteLength(command, "utf8");
  if (byteLength > MAX_COMMAND_BYTES) {
    throw new RangeError(
      `Bash command exceeds ${MAX_COMMAND_BYTES} bytes (${byteLength})`,
    );
  }
  const parser = new Parser();
  parser.setLanguage(Bash);
  const tree = parser.parse(command);
  const root = tree.rootNode as unknown as SyntaxNodeLike;
  const { utf16ToByte, lineStartsUtf16 } = buildUtf16ToByteMap(command);
  const state: WalkState = {
    source: command,
    sourceBytes: Buffer.from(command, "utf8"),
    utf16ToByte,
    lineStartsUtf16,
    events: [],
  };
  const parseErrors: BashParseErrorEvent[] = [];
  collectParseErrors(root, state, parseErrors);
  visit(root, state);

  // Parse-error events are part of the event stream too, in source
  // order, so a consumer reading only `events` still sees them.
  const events: BashEvent[] = [...state.events, ...parseErrors].sort(
    (a, b) => a.span.startByte - b.span.startByte,
  );
  return {
    events,
    commands: events.filter((e): e is BashCommandEvent => e.kind === "command"),
    operators: events.filter((e): e is BashOperatorEvent => e.kind === "operator"),
    redirects: events.filter((e): e is BashRedirectEvent => e.kind === "redirect"),
    dynamics: events.filter((e): e is BashDynamicEvent => e.kind === "dynamic"),
    unknowns: events.filter((e): e is BashUnknownEvent => e.kind === "unknown"),
    parseErrors,
    hasError: root.hasError,
    rootSpan: spanOf(root, state),
  };
}
