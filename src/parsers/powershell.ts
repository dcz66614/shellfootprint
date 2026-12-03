/**
 * P036 ShellFootprint — PowerShell AST parser adapter (T004).
 *
 * Static parsing only: the input command string is fed to the
 * tree-sitter-pwsh grammar. Nothing is executed, no child process is
 * started, no environment variable is read, no file is accessed.
 *
 * Loading constraint (T001, verified in S0): tree-sitter-pwsh 0.38.1
 * ships an ESM-only Node binding (top-level await), so require() fails
 * on Node 24 with ERR_REQUIRE_ASYNC_MODULE. The grammar is therefore
 * loaded with a dynamic import() and its `.default` export; the
 * tree-sitter runtime itself is still loaded with createRequire.
 * The DEP0151 warning about the package "main" field is a warning
 * only and is not treated as a failure.
 *
 * Output: a flat, deterministic list of AST events. Every event carries
 * a SourceSpan (UTF-8 byte offsets + 0-based row/column, as in
 * src/core/types.ts), the grammar node type it came from, the exact
 * source text it covers, and explicit `dynamic` / `unmodeled` flags.
 * tree-sitter 0.25.x's Node binding reports indices and point columns
 * in UTF-16 code units, so every span and node slice is converted
 * through the per-parse UTF-16→UTF-8 map (see `buildUtf16ToByteMap` /
 * `toSpan` / `sliceText`); the two units agree on ASCII input.
 * T005 (paths) and T007 (PowerShell rules) consume these events; the
 * parser itself never guesses path semantics — a path-looking argument
 * is exposed verbatim as a `generic_token` argument event, exactly as
 * the grammar produces it.
 *
 * Fail-closed rules applied here (plan §5.5 / book §6.6):
 * - ERROR / MISSING nodes are emitted as `error` events, never dropped.
 * - `isParseError` is true when a parse error makes command boundaries
 *   unrecoverable (see parsePowershell); callers must map that to
 *   PARSE_ERROR instead of pretending the parse succeeded.
 * - ScriptBlocks, sub-expressions `$(...)`, Invoke-Expression (and its
 *   `iex` alias), `-EncodedCommand`, dynamic `& $var` invocation and
 *   command names outside the MVP set are flagged dynamic / unmodeled
 *   with a machine-readable reason, never silently treated as ordinary
 *   commands.
 */

import { createRequire } from "node:module";
import type { SourceSpan } from "../core/types.js";
import { MAX_COMMAND_BYTES } from "../core/limits.js";

const require = createRequire(import.meta.url);
// tree-sitter ships no usable ESM entry for this import style; the S0
// smoke test loads it the same way.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Parser = require("tree-sitter");

/** Cmdlets in the PowerShell MVP subset (PROJECT_BOOK.md §4.3 + §6.5). */
export const KNOWN_PWSH_CMDLETS: ReadonlySet<string> = new Set(
  [
    "Set-Location",
    "Get-Location",
    "Get-Content",
    "Get-ChildItem",
    "Test-Path",
    "Set-Content",
    "Add-Content",
    "Out-File",
    "Export-Csv",
    "Remove-Item",
    "Copy-Item",
    "Move-Item",
    "New-Item",
    "Invoke-WebRequest",
    "Invoke-RestMethod",
    "Start-Process",
    "Where-Object",
    "Sort-Object",
    // Native programs handled by the shared native rules (book §6.5).
    "git",
    "npm",
    "pnpm",
    "yarn",
    "pip",
    "python",
    "python3",
    "node",
    "powershell",
    "pwsh",
  ].map((name) => name.toLowerCase()),
);

/**
 * Aliases of the MVP cmdlets that the parser normalises before the
 * known-command check. `iex` is Invoke-Expression, which is dynamic
 * by definition and is flagged as such (see DYNAMIC_REASONS).
 */
const CMDLET_ALIASES: Readonly<Record<string, string>> = {
  cd: "set-location",
  iex: "invoke-expression",
};

/** Dynamic / unmodelled reasons. Stable strings; T007 matches on them. */
export const DYNAMIC_REASONS = {
  invokeExpression: "invoke-expression",
  encodedCommand: "encoded-command",
  dynamicInvocation: "dynamic-invocation",
  scriptBlock: "script-block-not-modelled",
  subExpression: "sub-expression-not-modelled",
  unknownCommand: "unknown-command-or-alias",
  assignment: "assignment-not-modelled",
  /** `@name` splatting expands `$name` into arguments (T013-P1-03). */
  splatting: "splatting",
} as const;

/** Kinds of AST event this adapter emits. */
export type PwshEventKind =
  | "program"
  | "statement"
  | "pipeline"
  | "command"
  | "command-name"
  | "argument"
  | "parameter"
  | "variable"
  | "redirection"
  | "operator"
  | "script-block"
  | "expression"
  | "assignment"
  | "string"
  | "error"
  | "unmodeled";

/** One stable AST event: a grammar node, its span and its modelling. */
export interface PwshEvent {
  /** Stable event kind for T005/T007 dispatch. */
  kind: PwshEventKind;
  /** Raw tree-sitter grammar node type (e.g. "command", "variable"). */
  grammarType: string;
  /** Exact source text covered by this event (byte-sliced). */
  text: string;
  /** Byte offsets + 0-based row/column into the original command. */
  span: SourceSpan;
  /**
   * True when the node is dynamic code whose effect cannot be known
   * statically (Invoke-Expression, -EncodedCommand, `& $var`,
   * ScriptBlock, `$(...)`). T007/T008 must map this to UNKNOWN.
   */
  dynamic: boolean;
  /**
   * True when the node is outside the modelled MVP subset (unknown
   * command/alias, ScriptBlock, assignment, parse error, any grammar
   * node type this adapter does not model). Never silently false.
   */
  unmodeled: boolean;
  /** Machine-readable reason when dynamic or unmodeled, else null. */
  reason: string | null;
  /**
   * Extra structured detail. For `variable`: `{ name, variableKind }`.
   * For `redirection`: `{ operator, target }`. For `command-name`:
   * `{ normalizedName }`. For `operator`: `{ operator }`. Else {}.
   */
  detail: Record<string, string>;
}

/** One parse error node (ERROR / MISSING) found in the tree. */
export interface PwshParseError {
  /** Grammar node type: "ERROR" or the missing node's type. */
  grammarType: string;
  /** True for a MISSING node (expected but absent), false for ERROR. */
  missing: boolean;
  text: string;
  span: SourceSpan;
}

/** Result of parsing one PowerShell command string. */
export interface PwshParseResult {
  shell: "pwsh";
  /** The exact input string that was parsed (kept for span slicing). */
  source: string;
  /** Root grammar node type; always "program" for a successful parse. */
  rootType: string;
  /** tree-sitter root.hasError. */
  hasError: boolean;
  /**
   * True when command boundaries cannot be recovered from the parse
   * (an ERROR/MISSING node at statement level, or an ERROR node
   * covering the whole input). Callers map this to PARSE_ERROR.
   * hasError without isParseError means errors exist but the command
   * list was still recovered; the error events still force UNKNOWN.
   */
  isParseError: boolean;
  /** Flat event list in source order (deterministic). */
  events: PwshEvent[];
  /** Every ERROR / MISSING node in the tree, in source order. */
  errors: PwshParseError[];
}

/** Grammar node types the adapter models (everything else: unmodeled). */
const MODELED_NODE_TYPES: ReadonlySet<string> = new Set([
  "program",
  "statement_list",
  "pipeline",
  "pipeline_chain",
  "pipeline_chain_tail",
  "command",
  "command_name",
  "command_name_expr",
  "path_command_name",
  "command_elements",
  "command_parameter",
  "generic_token",
  "variable",
  "member_access",
  "member_name",
  "simple_name",
  "unary_expression",
  "string_literal",
  "expandable_string_literal",
  "verbatim_string_literal",
  "redirection",
  "file_redirection_operator",
  "merging_redirection_operator",
  "redirected_file_name",
  "command_invocation_operator",
  "comparison_expression",
  "comparison_operator",
  "integer_literal",
  "decimal_integer_literal",
  "assignment_expression",
  "left_assignment_expression",
  "assignment_operator",
  "assignment_value",
  "script_block_expression",
  "script_block",
  "script_block_body",
  "sub_expression",
]);

/** Grammar node types that are pure whitespace / separators: skipped. */
const SKIPPED_NODE_TYPES: ReadonlySet<string> = new Set([
  "command_argument_sep",
]);

let cachedParser: unknown = null;
let cachedParserPromise: Promise<unknown> | null = null;

/** Load (once) the tree-sitter parser bound to the pwsh grammar. */
async function loadParser(): Promise<any> {
  if (cachedParser !== null) return cachedParser;
  if (cachedParserPromise !== null) return cachedParserPromise;
  cachedParserPromise = (async () => {
    const Pwsh = (await import("tree-sitter-pwsh")).default;
    const parser = new Parser();
    parser.setLanguage(Pwsh);
    cachedParser = parser;
    return parser;
  })();
  return cachedParserPromise;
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
 * The Bash parser (`src/parsers/bash.ts`) has its own identical copy
 * of this helper; the two parsers already duplicate `toSpan` /
 * `sliceText`, so the conversion is duplicated with them rather than
 * shared. Keep the two copies in sync.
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

function toSpan(node: any, ctx: WalkContext): SourceSpan {
  const map = ctx.utf16ToByte;
  const lineStart =
    ctx.lineStartsUtf16[node.startPosition.row as number] ?? 0;
  const endLineStart =
    ctx.lineStartsUtf16[node.endPosition.row as number] ?? 0;
  return {
    startByte: map[node.startIndex as number] ?? 0,
    endByte: map[node.endIndex as number] ?? 0,
    startRow: node.startPosition.row as number,
    startColumn:
      (map[lineStart + (node.startPosition.column as number)] ?? 0) -
      (map[lineStart] ?? 0),
    endRow: node.endPosition.row as number,
    endColumn:
      (map[endLineStart + (node.endPosition.column as number)] ?? 0) -
      (map[endLineStart] ?? 0),
  };
}

/**
 * Slice the source text covered by a tree-sitter node. The node's
 * indices are UTF-16 code units, so they are converted to UTF-8 byte
 * offsets before slicing the byte buffer.
 */
function sliceText(ctx: WalkContext, node: any): string {
  return ctx.sourceBytes
    .subarray(
      ctx.utf16ToByte[node.startIndex as number] ?? 0,
      ctx.utf16ToByte[node.endIndex as number] ?? 0,
    )
    .toString("utf8");
}

/**
 * Classify a `$...` / `@...` variable node: plain / env / automatic
 * (`$_`) / splatting (`@name`).
 *
 * `@name` is splatting (book §4.3): it expands the array / hashtable
 * in `$name` into arguments, so the values it contributes are
 * dynamic — never a literal word. The `name` strips the `@`, matching
 * the `$` handling (the underlying variable is `$name`).
 */
function classifyVariable(text: string): {
  name: string;
  variableKind: "plain" | "env" | "automatic" | "splatting";
} {
  if (text.startsWith("@")) {
    return { name: text.slice(1), variableKind: "splatting" };
  }
  const name = text.startsWith("$") ? text.slice(1) : text;
  if (name.startsWith("env:")) return { name, variableKind: "env" };
  if (name === "_" || name === "?" || name === "LASTEXITCODE") {
    return { name, variableKind: "automatic" };
  }
  return { name, variableKind: "plain" };
}

interface WalkContext {
  source: string;
  sourceBytes: Buffer;
  /** UTF-16 code-unit index -> UTF-8 byte offset (see buildUtf16ToByteMap). */
  utf16ToByte: number[];
  /** UTF-16 index of each line start (line 0 starts at 0). */
  lineStartsUtf16: number[];
  events: PwshEvent[];
  errors: PwshParseError[];
  /** Command name (lower-cased, alias-normalised) of the enclosing command. */
  enclosingCommandName: string | null;
}

/** Emit one event for a node, with explicit dynamic/unmodeled flags. */
function emitEvent(
  ctx: WalkContext,
  node: any,
  kind: PwshEventKind,
  opts: {
    dynamic?: boolean;
    unmodeled?: boolean;
    reason?: string | null;
    detail?: Record<string, string>;
  } = {},
): void {
  ctx.events.push({
    kind,
    grammarType: node.type as string,
    text: sliceText(ctx, node),
    span: toSpan(node, ctx),
    dynamic: opts.dynamic ?? false,
    unmodeled: opts.unmodeled ?? false,
    reason: opts.reason ?? null,
    detail: opts.detail ?? {},
  });
}

/**
 * The operator text of a redirection node, e.g. ">", ">>", "2>", "2>&1".
 * The grammar nests it under file_redirection_operator /
 * merging_redirection_operator; fall back to the node text prefix.
 * This slices the JS source string with the raw tree-sitter indices
 * on purpose: JS strings are indexed in UTF-16 code units, exactly
 * the unit tree-sitter reports, so no byte conversion applies here
 * (unlike `sliceText`, which slices the UTF-8 byte buffer).
 */
function redirectionOperator(ctx: WalkContext, node: any): string {
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (
      child.type === "file_redirection_operator" ||
      child.type === "merging_redirection_operator"
    ) {
      return ctx.source.slice(
        child.startIndex as number,
        child.endIndex as number,
      );
    }
  }
  const text = sliceText(ctx, node);
  const match = /^(?:\d+)?(?:>>|>|<|>&\d+|2>&1)/.exec(text.trim());
  return match ? match[0] : text.trim();
}

/** Target text of a redirection node (file name after the operator). */
function redirectionTarget(ctx: WalkContext, node: any): string {
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (child.type === "redirected_file_name") {
      // The last named descendant of redirected_file_name is the target.
      let target = "";
      const walk = (n: any): void => {
        for (let j = 0; j < n.childCount; j++) {
          const c = n.child(j);
          if (c.type === "generic_token" || c.type === "variable") {
            target = sliceText(ctx, c);
          }
          walk(c);
        }
      };
      walk(child);
      return target;
    }
  }
  return "";
}

/**
 * Decide the dynamic/unmodeled flags for a `command` node from its
 * name and parameters. A command is dynamic when it is
 * Invoke-Expression, carries -EncodedCommand, or is invoked through
 * `&` with a variable name; unmodeled when its name is outside the
 * MVP set (unknown function / alias).
 */
function classifyCommand(
  ctx: WalkContext,
  node: any,
): { dynamic: boolean; unmodeled: boolean; reason: string | null } {
  let name = "";
  let hasInvocationOperator = false;
  let nameIsVariable = false;
  let hasEncodedCommand = false;
  // Only the command's own direct children are inspected: name,
  // invocation operator, and the top-level elements (parameters).
  // A parameter buried inside a nested ScriptBlock must not flag
  // the outer command.
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (child.type === "command_name") {
      name = sliceText(ctx, child).trim();
    } else if (child.type === "command_name_expr") {
      name = sliceText(ctx, child).trim();
      for (let j = 0; j < child.childCount; j++) {
        const c = child.child(j);
        if (c.type === "variable" || c.type === "path_command_name") {
          // path_command_name wraps a variable when the name is $var.
          if (c.type === "variable") nameIsVariable = true;
          if (c.type === "path_command_name") {
            for (let k = 0; k < c.childCount; k++) {
              if (c.child(k).type === "variable") nameIsVariable = true;
            }
          }
        }
      }
    } else if (child.type === "command_invocation_operator") {
      hasInvocationOperator = true;
    } else if (child.type === "command_elements") {
      for (let j = 0; j < child.childCount; j++) {
        const el = child.child(j);
        if (
          el.type === "command_parameter" &&
          sliceText(ctx, el).trim().toLowerCase() ===
            "-encodedcommand"
        ) {
          hasEncodedCommand = true;
        }
      }
    }
  }

  const normalised = CMDLET_ALIASES[name.toLowerCase()] ?? name.toLowerCase();
  if (normalised === "invoke-expression") {
    return {
      dynamic: true,
      unmodeled: false,
      reason: DYNAMIC_REASONS.invokeExpression,
    };
  }
  if (hasEncodedCommand) {
    return {
      dynamic: true,
      unmodeled: false,
      reason: DYNAMIC_REASONS.encodedCommand,
    };
  }
  if (hasInvocationOperator && nameIsVariable) {
    return {
      dynamic: true,
      unmodeled: true,
      reason: DYNAMIC_REASONS.dynamicInvocation,
    };
  }
  if (name !== "" && !KNOWN_PWSH_CMDLETS.has(normalised)) {
    return {
      dynamic: false,
      unmodeled: true,
      reason: DYNAMIC_REASONS.unknownCommand,
    };
  }
  return { dynamic: false, unmodeled: false, reason: null };
}

function eventKindFor(node: any): PwshEventKind | null {
  switch (node.type as string) {
    case "program":
      return "program";
    case "statement_list":
    case "pipeline":
      return "statement";
    case "pipeline_chain":
      return "pipeline";
    case "command":
      return "command";
    case "command_name":
    case "command_name_expr":
    case "path_command_name":
      return "command-name";
    case "generic_token":
      return "argument";
    case "command_parameter":
      return "parameter";
    case "variable":
      return "variable";
    case "redirection":
      return "redirection";
    case "command_invocation_operator":
    case "pipeline_chain_tail":
    case "comparison_operator":
      return "operator";
    case "script_block_expression":
    case "script_block":
    case "script_block_body":
      return "script-block";
    case "assignment_expression":
    case "left_assignment_expression":
    case "assignment_value":
      return "assignment";
    case "string_literal":
    case "expandable_string_literal":
    case "verbatim_string_literal":
      return "string";
    case "comparison_expression":
    case "unary_expression":
    case "member_access":
    case "sub_expression":
      return "expression";
    default:
      return null;
  }
}

/**
 * True when the subtree rooted at `node` contains a `variable` node
 * whose text starts with `@` (splatting, T013-P1-03). Used to keep a
 * splatting-rooted wrapper expression (unary_expression,
 * member_access) from re-exposing the same text as an `expression`
 * token: the rules layer would resolve that token as a literal path.
 */
function containsSplattingVariable(ctx: WalkContext, node: any): boolean {
  if ((node.type as string) === "variable") {
    return sliceText(ctx, node).startsWith("@");
  }
  for (let i = 0; i < node.childCount; i++) {
    if (containsSplattingVariable(ctx, node.child(i))) return true;
  }
  return false;
}

/**
 * Walk only the splatting-variable subtrees of a splatting-rooted
 * expression (T013-P1-03). The other descendants of such an
 * expression (the index in `@files[0]`, `$i` in `@files[$i]`,
 * `"x.txt"` in `@files["x.txt"]`) are parts of a value that is
 * dynamic as a whole: emitting them as normal events would let the
 * rules layer turn them into literal path tokens (e.g. READ "0"
 * for `@files[0]`). The outer splatting event already marks the
 * whole span dynamic / unmodelled, so nothing is silently dropped.
 */
function walkSplattingSubtree(ctx: WalkContext, node: any): void {
  if ((node.type as string) === "variable") {
    // The `variable` branch emits the splatting marker.
    walk(ctx, node);
    return;
  }
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (containsSplattingVariable(ctx, child)) {
      walkSplattingSubtree(ctx, child);
    }
  }
}

/**
 * Walk the tree depth-first, in source order, emitting one event per
 * modelled node. Anonymous separator tokens are skipped (whitespace
 * carries no semantics); every other node type either gets an event
 * or an explicit `unmodeled` event so nothing is silently dropped.
 */
function walk(ctx: WalkContext, node: any): void {
  const type = node.type as string;
  const isMissing = node.isMissing === true;

  if (type === "ERROR" || isMissing) {
    const error: PwshParseError = {
      grammarType: type,
      missing: isMissing,
      text: sliceText(ctx, node),
      span: toSpan(node, ctx),
    };
    ctx.errors.push(error);
    emitEvent(ctx, node, "error", {
      unmodeled: true,
      reason: "parse-error",
    });
    // Still descend: an ERROR node may wrap recoverable commands
    // (e.g. SF-U-12) and their events are useful evidence.
    for (let i = 0; i < node.childCount; i++) walk(ctx, node.child(i));
    return;
  }

  if (SKIPPED_NODE_TYPES.has(type)) return;

  // Anonymous pipe token: the grammar puts "|" as an unnamed child
  // of pipeline_chain. It is a modelled operator, not noise.
  if (type === "|") {
    emitEvent(ctx, node, "operator", { detail: { operator: "|" } });
    return;
  }

  // Statement separator ";" (empty_statement node wrapping it).
  if (type === "empty_statement") {
    emitEvent(ctx, node, "operator", { detail: { operator: ";" } });
    return;
  }

  // Structural wrappers that carry no event of their own.
  const structural = new Set([
    "command_elements",
    "command_argument_sep",
    "redirected_file_name",
    "member_name",
    "simple_name",
    "integer_literal",
    "decimal_integer_literal",
    "assignment_operator",
  ]);
  if (type === "command") {
    const cls = classifyCommand(ctx, node);
    const previous = ctx.enclosingCommandName;
    // Recompute the (normalised) name for children to inherit.
    let rawName = "";
    for (let i = 0; i < node.childCount; i++) {
      const c = node.child(i);
      if (c.type === "command_name") rawName = sliceText(ctx, c);
    }
    ctx.enclosingCommandName =
      CMDLET_ALIASES[rawName.toLowerCase()] ?? rawName.toLowerCase();
    emitEvent(ctx, node, "command", {
      dynamic: cls.dynamic,
      unmodeled: cls.unmodeled,
      reason: cls.reason,
      detail: rawName !== "" ? { name: rawName } : {},
    });
    for (let i = 0; i < node.childCount; i++) walk(ctx, node.child(i));
    ctx.enclosingCommandName = previous;
    return;
  }

  if (type === "command_parameter") {
    const text = sliceText(ctx, node).trim();
    const isEncoded =
      text.toLowerCase() === "-encodedcommand" &&
      (ctx.enclosingCommandName === "powershell" ||
        ctx.enclosingCommandName === "pwsh" ||
        ctx.enclosingCommandName === "");
    emitEvent(ctx, node, "parameter", {
      dynamic: isEncoded,
      unmodeled: false,
      reason: isEncoded ? DYNAMIC_REASONS.encodedCommand : null,
      detail: { name: text },
    });
    return;
  }

  if (type === "variable") {
    const text = sliceText(ctx, node);
    const { name, variableKind } = classifyVariable(text);
    if (variableKind === "splatting") {
      // `@name` expands `$name` into arguments, so its values are
      // dynamic and cannot be enumerated statically (T013-P1-03).
      // This must NOT be a `variable` event: the rules layer turns
      // every `variable` event into a path token and would resolve
      // the literal text "@name" as a known file. Emit an explicit
      // dynamic / unmodelled marker instead, so phase 2 reports it
      // as UNKNOWN and no literal token is ever produced for it.
      emitEvent(ctx, node, "unmodeled", {
        dynamic: true,
        unmodeled: true,
        reason: DYNAMIC_REASONS.splatting,
        detail: { name, variableKind },
      });
      // Do not descend: the variable's leaf token ($_, $x) adds nothing.
      return;
    }
    emitEvent(ctx, node, "variable", { detail: { name, variableKind } });
    // Do not descend: the variable's leaf token ($_, $x) adds nothing.
    return;
  }

  if (type === "redirection") {
    const operator = redirectionOperator(ctx, node);
    const target = redirectionTarget(ctx, node);
    emitEvent(ctx, node, "redirection", {
      detail: { operator, target },
    });
    // Do not descend into the operator / file-name children: the
    // operator and target are already captured in `detail`.
    return;
  }

  if (type === "script_block_expression" || type === "script_block") {
    emitEvent(ctx, node, "script-block", {
      dynamic: true,
      unmodeled: true,
      reason: DYNAMIC_REASONS.scriptBlock,
    });
    // Descend so variables inside the block (e.g. $_) are still
    // exposed as variable events; the block itself stays flagged.
    for (let i = 0; i < node.childCount; i++) walk(ctx, node.child(i));
    return;
  }

  if (type === "sub_expression") {
    emitEvent(ctx, node, "expression", {
      dynamic: true,
      unmodeled: true,
      reason: DYNAMIC_REASONS.subExpression,
      detail: { expressionKind: "sub-expression" },
    });
    for (let i = 0; i < node.childCount; i++) walk(ctx, node.child(i));
    return;
  }

  if (type === "assignment_expression") {
    emitEvent(ctx, node, "assignment", {
      unmodeled: true,
      reason: DYNAMIC_REASONS.assignment,
    });
    for (let i = 0; i < node.childCount; i++) walk(ctx, node.child(i));
    return;
  }

  if (type === "pipeline_chain_tail") {
    const text = sliceText(ctx, node).trim();
    emitEvent(ctx, node, "operator", { detail: { operator: text } });
    return;
  }

  if (type === "command_invocation_operator") {
    emitEvent(ctx, node, "operator", { detail: { operator: "&" } });
    return;
  }

  if (structural.has(type)) {
    for (let i = 0; i < node.childCount; i++) walk(ctx, node.child(i));
    return;
  }

  const kind = eventKindFor(node);
  if (kind !== null) {
    // A splatting-rooted expression (`@files`, `@files.Count`,
    // `@files[0]`) is dynamic: its value comes from expanding
    // `$name`, which cannot be enumerated statically. Emit an
    // explicit dynamic / unmodelled marker instead of an
    // `expression` event — otherwise the rules layer turns the
    // expression text into a literal path token (T013-P1-03).
    // `@(...)` (array) and `@{...}` (hashtable) do not contain a
    // splatting `variable` node, so they are unaffected here.
    if (
      kind === "expression" &&
      sliceText(ctx, node).startsWith("@") &&
      containsSplattingVariable(ctx, node)
    ) {
      emitEvent(ctx, node, "unmodeled", {
        dynamic: true,
        unmodeled: true,
        reason: DYNAMIC_REASONS.splatting,
      });
      // Only the splatting-variable subtrees are walked: the other
      // descendants are parts of the dynamic value, not tokens.
      walkSplattingSubtree(ctx, node);
      return;
    }
    const modelled = MODELED_NODE_TYPES.has(type);
    const detail: Record<string, string> =
      kind === "command-name"
        ? { name: sliceText(ctx, node).trim() }
        : kind === "operator"
          ? { operator: sliceText(ctx, node).trim() }
          : {};
    emitEvent(ctx, node, kind, {
      unmodeled: !modelled,
      reason: modelled ? null : "unmodelled-node-type",
      detail,
    });
    for (let i = 0; i < node.childCount; i++) walk(ctx, node.child(i));
    return;
  }

  // Any other named node type: emit an explicit `unmodeled` event so
  // it can never be silently swallowed, then descend.
  if (node.isNamed as boolean) {
    emitEvent(ctx, node, "unmodeled", {
      unmodeled: true,
      reason: "unmodelled-node-type",
    });
  }
  for (let i = 0; i < node.childCount; i++) walk(ctx, node.child(i));
}

/**
 * Parse one PowerShell command string into stable AST events.
 *
 * Pure and deterministic: the same input always yields the same
 * events (no timestamps, no randomness, no I/O). Never executes the
 * input. Throws TypeError for a non-string input. An input larger
 * than MAX_COMMAND_BYTES is returned as a parse error, not parsed.
 */
export async function parsePowershell(
  command: string,
): Promise<PwshParseResult> {
  if (typeof command !== "string") {
    throw new TypeError("parsePowershell expects a string command");
  }
  const sourceBytes = Buffer.from(command, "utf8");
  if (sourceBytes.length > MAX_COMMAND_BYTES) {
    const span: SourceSpan = {
      startByte: 0,
      endByte: sourceBytes.length,
      startRow: 0,
      startColumn: 0,
      endRow: command.split("\n").length - 1,
      endColumn: 0,
    };
    return {
      shell: "pwsh",
      source: command,
      rootType: "program",
      hasError: true,
      isParseError: true,
      events: [
        {
          kind: "error",
          grammarType: "ERROR",
          text: command,
          span,
          dynamic: false,
          unmodeled: true,
          reason: "command-too-large",
          detail: { limitBytes: String(MAX_COMMAND_BYTES) },
        },
      ],
      errors: [
        {
          grammarType: "ERROR",
          missing: false,
          text: command,
          span,
        },
      ],
    };
  }

  const parser = await loadParser();
  const tree = parser.parse(command);
  const root = tree.rootNode;

  const ctx: WalkContext = {
    source: command,
    sourceBytes,
    ...buildUtf16ToByteMap(command),
    events: [],
    errors: [],
    enclosingCommandName: null,
  };
  walk(ctx, root);

  // PARSE_ERROR iff an ERROR/MISSING node sits at statement level
  // (direct child of program / statement_list, so the statement list
  // itself could not be recovered) or an ERROR node covers the whole
  // input (e.g. unclosed quote / unclosed script block, SF-U-12).
  let isParseError = false;
  const hasTopLevelError = (n: any): boolean => {
    for (let i = 0; i < n.childCount; i++) {
      const c = n.child(i);
      if (c.type === "ERROR" || c.isMissing === true) return true;
      if (c.type === "statement_list" && hasTopLevelError(c)) return true;
    }
    return false;
  };
  if (root.hasError === true) {
    if (hasTopLevelError(root)) isParseError = true;
    for (const err of ctx.errors) {
      if (
        err.span.startByte === 0 &&
        err.span.endByte === sourceBytes.length
      ) {
        isParseError = true;
      }
    }
  }

  return {
    shell: "pwsh",
    source: command,
    rootType: root.type as string,
    hasError: root.hasError === true,
    isParseError,
    events: ctx.events,
    errors: ctx.errors,
  };
}

/** All events of a given kind, in source order. */
export function findEvents(
  result: PwshParseResult,
  kind: PwshEventKind,
): PwshEvent[] {
  return result.events.filter((event) => event.kind === kind);
}

/** Command names (in order) as written in the source. */
export function commandNames(result: PwshParseResult): string[] {
  return findEvents(result, "command").map(
    (event) => event.detail.name ?? event.text.split(/\s+/)[0] ?? "",
  );
}

/** True when the parse carries any dynamic or unmodeled event. */
export function hasDynamicOrUnmodeled(result: PwshParseResult): boolean {
  return result.events.some(
    (event) => event.dynamic || event.unmodeled,
  );
}
