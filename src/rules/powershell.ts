/**
 * P036 ShellFootprint — PowerShell finite semantic rules (T007).
 *
 * Source of truth: PROJECT_BOOK.md §6.5 (PowerShell rule family) and
 * §6.6 (conservative state rules), IMPLEMENTATION_PLAN.md §5/§6 T007
 * (SPEC_VERSION 1.0.0). Frozen types come from src/core/types.ts;
 * the parser events from T004 (src/parsers/powershell.ts) and the
 * lexical path / variable machinery from T005 (src/paths/).
 *
 * Interface for T008 (`analyzeCommand`): this module exports
 * `analyzePowershell(input)` — see the function below. Input is
 * `{ command, cwd, platform, variables? }`; output is
 * `{ effects, unknowns, isParseError }` where `effects` are
 * `EffectRecord`s (ids `e1`, `e2`, … in source order) and `unknowns`
 * are `UnknownRecord`s. Every UNKNOWN effect has a matching
 * `unknowns` entry with the same span; a parse error instead yields
 * no effects and a single PARSE_ERROR unknown covering the command.
 * T008 derives the report status from this result
 * (isParseError → PARSE_ERROR, unknowns non-empty → PARTIAL_UNKNOWN,
 * otherwise COMPLETE_WITHIN_SUBSET).
 *
 * Rule table: `PWSH_RULES` maps every ruleId this module can emit to
 * its cmdlet and effect kind (the "cmdlet rule mapping" evidence).
 *
 * Static analysis only: the input command string is never run. This
 * module starts no child process, reads no host environment, touches
 * no real filesystem and makes no network request. Path targets,
 * `outsideWorkspace`, target kind, scope and certainty always come
 * from T005 `resolvePath`, never from string arithmetic here — with
 * two deliberate exceptions that only *refine* a resolved path:
 * Get-ChildItem directory reads (target gets a trailing `/`) and a
 * Copy-Item destination with a trailing separator.
 *
 * Fail-closed notes (T005 handover):
 * - F-14: a `displayTarget` with leading `..` is relative to the
 *   initial workspace root and is NOT escape evidence; only
 *   `resolvePath`'s `outsideWorkspace` decides that.
 * - F-09: a resolved path whose final component is `..` is labelled
 *   file/exact by T005 although it is a directory. Any rule that
 *   would consume that label emits UNKNOWN instead (DOTDOT_TARGET).
 * - F-10: an illegal initial cwd leaves the workspace root unknown;
 *   relative paths then fail through `resolvePath` (UNKNOWN_CWD).
 * - F-12: a literal `$` is over-detected as dynamic by T005 and is
 *   never guessed. In a single-quoted (verbatim) string it is
 *   literal text the resolver cannot handle (UNKNOWN, LITERAL_DOLLAR);
 *   in an unquoted or double-quoted path it is consumed as UNKNOWN
 *   (DYNAMIC_EXPRESSION), never worked around. (T005 F-11 names the
 *   underlying cause — variable expansion is quote-blind — but the
 *   literal-`$` handling in this module is F-12 throughout, matching
 *   LITERAL_DOLLAR_MESSAGE, the rule table and the tests.)
 * - Get-ChildItem target kind is a lexical extension heuristic, not
 *   filesystem truth: a final component containing a `.` (other than
 *   a leading one) is labelled file/exact, anything else directory.
 *   Static analysis cannot tell a real file from a real directory,
 *   so known shapes are mislabelled: `.\my.dir` (a directory labelled
 *   file), `.\README` (a file labelled directory) and `.\.gitignore`
 *   (a hidden file labelled directory). These are pinned by tests as
 *   known limitations, not correct semantics; narrowing them to
 *   UNKNOWN would change the frozen Oracle expectations (SF-P-07 /
 *   SF-P-17), so the heuristic and its limits are documented instead.
 *   T013-FIX-07 reuses the same heuristic for `Remove-Item -Recurse`
 *   (a dotted tail is file/exact, an extensionless tail stays
 *   directory), with the same lexical-only limitation.
 * - T013 P2-22 (Remove-Item without `-Recurse`, registered with the
 *   T011 F-03 family by T013-FIX-07, NOT fixed): `Remove-Item
 *   .\mydir` (no `-Recurse`) keeps resolvePath's file/exact label.
 *   A dotless name cannot be told file from directory by lexing
 *   alone, and unlike `-Recurse` there is no command semantic here
 *   that forces directory — this is a lexical-parser limitation, not
 *   a rule bug. Pinned by a test as a known limitation; the
 *   classification is deliberately unchanged.
 * - Only the parser's KNOWN_PWSH_CMDLETS (plus its `cd`/`iex` alias
 *   normalisation) count as known cmdlets. No alias is invented
 *   here: `gc`, `cat`, `rm`, `cp` and friends are unknown commands.
 * - `2>&1` is a stream merge, never a file target. `-WhatIf` /
 *   `-Confirm` suppress the effect (fail-closed): `-WhatIf` only
 *   previews, so no effect is produced; `-Confirm` leaves it to
 *   interactive confirmation, which static analysis cannot resolve.
 *   Either switch yields an UNKNOWN (WHATIF_PREVIEW /
 *   CONFIRM_REQUIRED) instead of the effect. `Start-Process` always
 *   adds an UNKNOWN for the started program's internals.
 */

import type {
  EffectKind,
  EffectRecord,
  PlatformKind,
  SourceSpan,
  UnknownRecord,
} from "../core/types.js";
import {
  DYNAMIC_REASONS,
  parsePowershell,
  type PwshEvent,
  type PwshParseResult,
} from "../parsers/powershell.js";
import {
  applyCd,
  createCwdState,
  currentCwd,
  markCwdUnreliable,
  relativePath,
  resolvePath,
  separatorFor,
  workspaceRootOf,
  type CwdState,
  type ResolvedPath,
} from "../paths/resolve.js";
import {
  createVariableSnapshot,
  expandVariables,
} from "../paths/variables.js";

/** Input to the PowerShell rules (mirrors AnalyzeInput, pwsh only). */
export interface PwshRuleInput {
  command: string;
  cwd: string;
  platform: PlatformKind;
  variables?: Record<string, string>;
}

/** Output of the PowerShell rules, for T008 to aggregate. */
export interface PwshRuleResult {
  effects: EffectRecord[];
  unknowns: UnknownRecord[];
  isParseError: boolean;
}

/** One entry of the cmdlet rule-mapping evidence table. */
export interface PwshRuleEntry {
  cmdlet: string;
  kind: EffectKind;
  description: string;
}

/** Cmdlet aliases the parser normalises (T004): nothing else is one. */
const CMDLET_ALIASES: Readonly<Record<string, string>> = {
  cd: "set-location",
  iex: "invoke-expression",
};

/** Normalise a command name the way the parser does, then strip .exe. */
function normaliseCommandName(raw: string): string {
  const lowered = raw.toLowerCase();
  const aliased = CMDLET_ALIASES[lowered] ?? lowered;
  return aliased.endsWith(".exe") ? aliased.slice(0, -4) : aliased;
}

/** Byte-accurate span for [startByte, endByte) of `command`. */
function spanFromBytes(
  command: string,
  startByte: number,
  endByte: number,
): SourceSpan {
  const bytes = Buffer.from(command, "utf8");
  const start = Math.max(0, Math.min(startByte, bytes.length));
  const end = Math.max(start, Math.min(endByte, bytes.length));
  const position = (
    target: number,
  ): { row: number; column: number } => {
    let row = 0;
    let column = 0;
    for (let i = 0; i < target; i += 1) {
      if (bytes[i] === 10) {
        row += 1;
        column = 0;
      } else {
        column += 1;
      }
    }
    return { row, column };
  };
  const s = position(start);
  const e = position(end);
  return {
    startByte: start,
    endByte: end,
    startRow: s.row,
    startColumn: s.column,
    endRow: e.row,
    endColumn: e.column,
  };
}

/** Whole-command span (used for PARSE_ERROR and whole-command UNKNOWNs). */
function wholeSpan(command: string): SourceSpan {
  return spanFromBytes(command, 0, Buffer.byteLength(command, "utf8"));
}

/** Trim trailing ASCII whitespace off a span's end (single command). */
function trimSpanEnd(command: string, span: SourceSpan): SourceSpan {
  const bytes = Buffer.from(command, "utf8");
  let end = span.endByte;
  while (end > span.startByte) {
    const b = bytes[end - 1];
    if (b === 32 || b === 9 || b === 13 || b === 10) end -= 1;
    else break;
  }
  return spanFromBytes(command, span.startByte, end);
}

/** True when `inner` lies strictly inside `outer` (not equal). */
function spanStrictlyInside(inner: SourceSpan, outer: SourceSpan): boolean {
  return (
    inner.startByte >= outer.startByte &&
    inner.endByte <= outer.endByte &&
    (inner.startByte !== outer.startByte || inner.endByte !== outer.endByte)
  );
}

/** True when two spans cover exactly the same bytes. */
function spansEqual(a: SourceSpan, b: SourceSpan): boolean {
  return a.startByte === b.startByte && a.endByte === b.endByte;
}

/** True when `inner` is inside `outer` (equal counts as inside). */
function spanContains(outer: SourceSpan, inner: SourceSpan): boolean {
  return (
    inner.startByte >= outer.startByte && inner.endByte <= outer.endByte
  );
}

/** Last path component of a display target (either separator). */
function basenameOf(displayTarget: string): string {
  const parts = displayTarget.split(/[/\\]/).filter((p) => p !== "");
  return parts.length === 0 ? displayTarget : parts[parts.length - 1];
}

/** Render a target with forward slashes (oracle prose for directories). */
function slashify(target: string): string {
  return target.replaceAll("\\", "/");
}

/** True for an absolute http(s)/other-scheme URL. */
function isAbsoluteUrl(text: string): boolean {
  return /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text);
}

/** First `$name` / `${name}` / `$env:NAME` reference in `text`, if any. */
function firstVariableName(text: string): string | null {
  const match = text.match(
    /\$(?:\{(env:)?([A-Za-z_][A-Za-z0-9_]*)\}|[Ee][Nn][Vv]:([A-Za-z_][A-Za-z0-9_]*)|([A-Za-z_][A-Za-z0-9_]*))/,
  );
  if (match === null) return null;
  if (match[2] !== undefined) {
    return match[1] !== undefined ? `env:${match[2]}` : match[2];
  }
  if (match[3] !== undefined) return `env:${match[3]}`;
  return match[4] ?? null;
}

/** True when `text` contains a `$` variable reference. */
function hasVariableReference(text: string): boolean {
  return firstVariableName(text) !== null;
}

/**
 * Unwrap a quoted token. Returns the inner text and whether it was a
 * single-quoted (verbatim) string, where `$` is literal. An
 * unterminated or unquoted token is returned unchanged.
 */
function unwrapQuoted(text: string): { text: string; verbatim: boolean } {
  if (text.length >= 2) {
    const first = text[0];
    const last = text[text.length - 1];
    if ((first === '"' || first === "'") && last === first) {
      return { text: text.slice(1, -1), verbatim: first === "'" };
    }
  }
  return { text, verbatim: false };
}

/** T005 F-09: a path whose final component is `..` (see module header). */
function isDotDotTarget(displayTarget: string): boolean {
  return (
    displayTarget === ".." ||
    displayTarget.endsWith("/..") ||
    displayTarget.endsWith("\\..")
  );
}

const DOTDOT_MESSAGE =
  "a path ending in '..' cannot be labelled as a file or directory; " +
  "its target kind is unreliable (T005 F-09)";

const LITERAL_DOLLAR_MESSAGE =
  "a literal '$' in a single-quoted string cannot be resolved through " +
  "the variable snapshot (T005 F-12); the path is not guessed";

/* ------------------------------------------------------------------ */
/* Tokens and command segments                                         */
/* ------------------------------------------------------------------ */

/** One argument token of a command, after quote unwrapping. */
interface Token {
  /** Raw text for resolution: quotes unwrapped, `$refs` intact. */
  text: string;
  span: SourceSpan;
  source: "argument" | "variable" | "string" | "expression" | "bareword";
  /** Single-quoted literal: `$` inside is literal text. */
  verbatim: boolean;
  /** True once a handler resolved this token (path / URL / program). */
  used: boolean;
}

const TOKEN_PRIORITY: Record<Token["source"], number> = {
  variable: 4,
  string: 3,
  bareword: 2,
  argument: 1,
  expression: 0,
};

/** One parameter binding: `-Name` plus its value token, if any. */
interface ParamBinding {
  /** Lower-cased name without the leading `-` / trailing `:`. */
  name: string;
  /** Name exactly as written, e.g. `-OutFile`. */
  raw: string;
  paramSpan: SourceSpan;
  value: Token | null;
}

/** One parsed command plus its tokens, parameters and redirections. */
interface Segment {
  event: PwshEvent;
  /** Command name exactly as written (`""` when absent). */
  nameRaw: string;
  /** Lower-cased, alias-normalised name (`""` when absent). */
  nameNorm: string;
  /** Span of the first command-name event, when there is one. */
  nameSpan: SourceSpan | null;
  /** Parameters, tokens and dynamic placeholders in source order. */
  items: Array<
    | { type: "parameter"; event: PwshEvent }
    | { type: "token"; token: Token }
    | { type: "dynamic"; event: PwshEvent }
  >;
  params: ParamBinding[];
  positionals: Token[];
  /**
   * Splatting / dynamic positional placeholders no parameter
   * consumed, in source order (T013-FIX-13-F01). A placeholder marks
   * a positional slot whose value is unknown: handlers must count it
   * when assigning roles to later positionals, so a token after a
   * splat keeps its own role instead of sliding into the splat's.
   */
  dynamicPositionals: PwshEvent[];
  switches: Set<string>;
  redirections: Array<{
    operator: string;
    target: string;
    span: SourceSpan;
    targetSpan: SourceSpan | null;
  }>;
  /** True when a `|` operator adjoins this command in a pipeline. */
  inPipeline: boolean;
  /** Operators seen just before this command (`;`, `|`, `&&`, `||`). */
  separatorBefore: string[];
  index: number;
}

/**
 * Build command segments from the parser's flat event list.
 *
 * Two shapes need care (verified against the T004 probe):
 * - A string / variable / bareword argument can produce several
 *   events with the same span (unary_expression wrapper, string
 *   literal + expandable literal, bareword + its variable and
 *   literal parts). Tokens are deduplicated by span: an outer token
 *   wins over anything strictly inside it, and for equal spans the
 *   most informative kind wins (variable > string > bareword >
 *   argument > expression).
 * - Commands nested inside a ScriptBlock or `$(...)` are not
 *   top-level commands: every event strictly inside such an opaque
 *   span is dropped here (the opaque span itself is reported by the
 *   phase-2 scan), so an inner `Get-ChildItem` inside `$(...)`
 *   never produces an effect of its own.
 */
function buildSegments(
  result: PwshParseResult,
  command: string,
): { segments: Segment[]; allTokens: Token[] } {
  const opaqueSpans: SourceSpan[] = [];
  for (const event of result.events) {
    if (
      (event.kind === "script-block" ||
        (event.kind === "expression" &&
          event.grammarType === "sub_expression")) &&
      (event.dynamic || event.unmodeled)
    ) {
      opaqueSpans.push(event.span);
    }
  }
  const insideOpaque = (span: SourceSpan): boolean =>
    opaqueSpans.some((opaque) => spanStrictlyInside(span, opaque));

  const segments: Segment[] = [];
  const allTokens: Token[] = [];
  let current: Segment | null = null;
  let pendingOperators: string[] = [];
  // Per-segment raw token candidates, deduplicated at segment close.
  let candidates: Token[] = [];
  let paramEvents: PwshEvent[] = [];
  // Per-segment splatting placeholders (T013-FIX-13-F01), merged into
  // `items` at segment close in source order.
  let dynamicItems: Array<{ type: "dynamic"; event: PwshEvent }> = [];

  const closeSegment = (): void => {
    if (current === null) return;
    const tokens = dedupeTokens(candidates);
    for (const token of tokens) allTokens.push(token);
    const items: Segment["items"] = [];
    for (const event of paramEvents) {
      items.push({ type: "parameter", event });
    }
    for (const token of tokens) {
      items.push({ type: "token", token });
    }
    for (const item of dynamicItems) {
      items.push(item);
    }
    const startOf = (item: Segment["items"][number]): number =>
      item.type === "token"
        ? item.token.span.startByte
        : item.event.span.startByte;
    items.sort((a, b) => startOf(a) - startOf(b));
    current.items = items;
    candidates = [];
    paramEvents = [];
    dynamicItems = [];
    current = null;
  };

  for (const event of result.events) {
    if (event.kind === "command") {
      if (insideOpaque(event.span)) continue;
      closeSegment();
      const segment: Segment = {
        event,
        nameRaw: event.detail.name ?? "",
        nameNorm: "",
        nameSpan: null,
        items: [],
        params: [],
        positionals: [],
        dynamicPositionals: [],
        switches: new Set<string>(),
        redirections: [],
        inPipeline: false,
        separatorBefore: pendingOperators,
        index: segments.length,
      };
      pendingOperators = [];
      segments.push(segment);
      current = segment;
      continue;
    }
    if (event.kind === "operator") {
      const op = event.detail.operator ?? "";
      if (op === "|" || op === ";" || op === "&&" || op === "||") {
        pendingOperators.push(op);
      }
      continue;
    }
    if (current === null) continue;
    if (insideOpaque(event.span)) continue;
    switch (event.kind) {
      case "command-name": {
        if (current.nameSpan === null) {
          current.nameRaw = event.detail.name ?? event.text;
          current.nameSpan = event.span;
        }
        break;
      }
      case "parameter": {
        paramEvents.push(event);
        break;
      }
      case "redirection": {
        const operator = event.detail.operator ?? "";
        // A merging operator (`2>&1`) has no file target. Otherwise
        // the parser only reports unquoted targets, so fall back to
        // the text after the operator for a quoted target.
        let target = operator.includes("&") ? "" : (event.detail.target ?? "");
        if (target === "" && !operator.includes("&")) {
          const match = event.text.match(/^\s*\d*(?:>>|>|<)\s*(.+?)\s*$/);
          if (match !== null && match[1] !== "") target = match[1];
        }
        let targetSpan: SourceSpan | null = null;
        if (target !== "") {
          const idx = event.text.indexOf(target);
          if (idx !== -1) {
            const before = Buffer.byteLength(
              event.text.slice(0, idx),
              "utf8",
            );
            targetSpan = spanFromBytes(
              command,
              event.span.startByte + before,
              event.span.startByte +
                before +
                Buffer.byteLength(target, "utf8"),
            );
          }
        }
        current.redirections.push({
          operator: event.detail.operator ?? "",
          target,
          span: event.span,
          targetSpan,
        });
        break;
      }
      case "argument":
      case "variable":
      case "string":
      case "expression":
      case "unmodeled": {
        const token = eventToToken(event);
        if (token !== null) {
          candidates.push(token);
          break;
        }
        // A splatting marker produces no token (T013-P1-03), but it
        // IS a positional argument: record it as a placeholder so the
        // roles of later positionals do not slide into its slot
        // (T013-FIX-13-F01). Only the outermost marker is kept:
        // `@files[0]` / `@files.Count` emit an outer expression
        // marker plus the inner variable marker for one argument.
        if (
          event.kind === "unmodeled" &&
          event.dynamic &&
          event.reason === DYNAMIC_REASONS.splatting
        ) {
          const dominated = dynamicItems.some((item) =>
            spanContains(item.event.span, event.span),
          );
          if (!dominated) {
            dynamicItems = dynamicItems.filter(
              (item) => !spanContains(event.span, item.event.span),
            );
            dynamicItems.push({ type: "dynamic", event });
          }
        }
        break;
      }
      default:
        break;
    }
  }
  closeSegment();

  for (const segment of segments) {
    segment.nameNorm =
      segment.nameRaw === "" ? "" : normaliseCommandName(segment.nameRaw);
    // A command is pipelined when a `|` operator sits between it and
    // a neighbouring command (before it, or after it).
    const before = segment.separatorBefore.includes("|");
    const after =
      segment.index + 1 < segments.length &&
      segments[segment.index + 1].separatorBefore.includes("|");
    segment.inPipeline = before || after;
  }
  return { segments, allTokens };
}

/** Turn one parser event into a token, or null when it is not one. */
function eventToToken(event: PwshEvent): Token | null {
  switch (event.kind) {
    case "argument":
      return {
        text: event.text,
        span: event.span,
        source: "argument",
        verbatim: false,
        used: false,
      };
    case "variable":
      return {
        text: event.text,
        span: event.span,
        source: "variable",
        verbatim: false,
        used: false,
      };
    case "string": {
      const { text, verbatim } = unwrapQuoted(event.text);
      return {
        text,
        span: event.span,
        source: "string",
        verbatim,
        used: false,
      };
    }
    case "expression":
      // Only sub-expressions and bare values (numbers) reach here as
      // tokens; unary_expression wrappers share a string/variable
      // span and lose the dedup below. A sub-expression is dynamic
      // by construction.
      return {
        text: event.text,
        span: event.span,
        source: "expression",
        verbatim: false,
        used: false,
      };
    case "unmodeled":
      // Only an expandable bareword (`$var\rest`) is a token; the
      // verbatim-string-characters event is a string literal artefact
      // with the same span as its string token.
      if (event.grammarType !== "expandable_bareword") return null;
      return {
        text: event.text,
        span: event.span,
        source: "bareword",
        verbatim: false,
        used: false,
      };
    default:
      return null;
  }
}

/** Deduplicate token candidates by span (see buildSegments). */
function dedupeTokens(candidates: Token[]): Token[] {
  const ordered = [...candidates].sort((a, b) => {
    if (a.span.startByte !== b.span.startByte) {
      return a.span.startByte - b.span.startByte;
    }
    const lenA = a.span.endByte - a.span.startByte;
    const lenB = b.span.endByte - b.span.startByte;
    if (lenA !== lenB) return lenB - lenA;
    return TOKEN_PRIORITY[b.source] - TOKEN_PRIORITY[a.source];
  });
  const kept: Token[] = [];
  for (const token of ordered) {
    let dominated = false;
    for (const other of kept) {
      if (
        spanStrictlyInside(token.span, other.span) ||
        spansEqual(token.span, other.span)
      ) {
        dominated = true;
        break;
      }
    }
    if (!dominated) kept.push(token);
  }
  kept.sort((a, b) => a.span.startByte - b.span.startByte);
  return kept;
}

/* ------------------------------------------------------------------ */
/* Parameter tables                                                    */
/* ------------------------------------------------------------------ */

/**
 * Per-cmdlet parameter tables. `values` take one following token as
 * their value; `switches` take none. Common parameters are merged
 * in. A parameter in neither set is unmodelled: the next token is
 * consumed as its presumed value (so it can never be mistaken for a
 * positional path) and an UNKNOWN is emitted — fail-closed, never a
 * silent guess. Where-Object / Sort-Object / Get-Location are
 * exempt: their parameters only select or filter, they cannot change
 * the effect, so an unknown one there stays silent.
 */
const COMMON_VALUE_PARAMS: ReadonlySet<string> = new Set([
  "erroraction",
  "warningaction",
  "informationaction",
  "errorvariable",
  "warningvariable",
  "informationvariable",
  "outvariable",
  "outbuffer",
  "pipelinevariable",
]);

const COMMON_SWITCH_PARAMS: ReadonlySet<string> = new Set([
  "verbose",
  "debug",
  "whatif",
  "confirm",
  "force",
  "recurse",
  "passthru",
]);

interface ParamTable {
  values: ReadonlySet<string>;
  switches: ReadonlySet<string>;
}

function table(
  values: string[],
  switches: string[],
): ParamTable {
  return {
    values: new Set([...values, ...COMMON_VALUE_PARAMS]),
    switches: new Set([...switches, ...COMMON_SWITCH_PARAMS]),
  };
}

const PARAM_TABLES: Readonly<Record<string, ParamTable>> = {
  "get-content": table(
    ["path", "literalpath", "totalcount", "tail", "readcount", "encoding", "delimiter", "stream"],
    ["raw", "wait"],
  ),
  "get-childitem": table(
    ["path", "literalpath", "filter", "include", "exclude", "depth", "attributes"],
    ["name", "directory", "file", "hidden", "system", "readonly", "followsymlink"],
  ),
  "test-path": table(
    ["path", "literalpath", "pathtype", "filter", "credential"],
    ["isvalid"],
  ),
  "set-content": table(
    ["path", "literalpath", "value", "encoding", "stream"],
    ["nonewline"],
  ),
  "add-content": table(
    ["path", "literalpath", "value", "encoding", "stream"],
    ["nonewline"],
  ),
  "out-file": table(
    ["filepath", "path", "literalpath", "encoding", "width", "inputobject"],
    ["append", "nonewline", "noclobber"],
  ),
  "export-csv": table(
    ["path", "literalpath", "encoding", "delimiter", "inputobject", "usequotes", "quotefields"],
    ["append", "nonewline", "includetypeinformation", "notypeinformation", "useculture"],
  ),
  "remove-item": table(
    ["path", "literalpath", "filter", "include", "exclude", "stream"],
    [],
  ),
  "copy-item": table(
    ["path", "literalpath", "destination", "filter", "include", "exclude", "fromsession", "tosession"],
    ["container"],
  ),
  "move-item": table(
    ["path", "literalpath", "destination", "filter", "include", "exclude", "fromsession", "tosession"],
    ["container"],
  ),
  "new-item": table(
    ["path", "literalpath", "name", "itemtype", "value", "credential"],
    [],
  ),
  "invoke-webrequest": table(
    ["uri", "outfile", "method", "headers", "body", "contenttype", "credential", "proxy", "infile", "form", "useragent", "timeoutsec", "maximumredirection", "websession", "sessionvariable", "transferencoding"],
    ["usebasicparsing", "resume", "skipcertificatecheck", "allowunencryptedauthentication"],
  ),
  "invoke-restmethod": table(
    ["uri", "outfile", "method", "headers", "body", "contenttype", "credential", "proxy", "infile", "form", "useragent", "timeoutsec", "maximumredirection", "websession", "sessionvariable", "transferencoding"],
    ["usebasicparsing", "resume", "skipcertificatecheck", "allowunencryptedauthentication"],
  ),
  "start-process": table(
    ["filepath", "argumentlist", "workingdirectory", "windowstyle", "verb", "redirectstandardoutput", "redirectstandarderror", "redirectstandardinput", "credential"],
    ["wait", "nonewwindow", "loaduserprofile", "usenewenvironment"],
  ),
  "set-location": table(
    ["path", "literalpath", "stackname"],
    [],
  ),
  "get-location": table(
    ["psprovider", "psdrive", "stack", "stackname"],
    [],
  ),
  powershell: table(
    ["command", "encodedcommand", "file", "executionpolicy", "workingdirectory", "windowstyle", "inputformat", "outputformat", "configurationname"],
    ["noprofile", "noninteractive", "nologo", "sta", "mta"],
  ),
  pwsh: table(
    ["command", "encodedcommand", "file", "executionpolicy", "workingdirectory", "windowstyle", "inputformat", "outputformat", "configurationname"],
    ["noprofile", "noninteractive", "nologo", "sta", "mta"],
  ),
};

/** Cmdlets whose parameters never change the effect (see above). */
const PARAM_EXEMPT: ReadonlySet<string> = new Set([
  "where-object",
  "sort-object",
  "get-location",
]);

/* ------------------------------------------------------------------ */
/* Collector: effects, unknowns, cwd state                             */
/* ------------------------------------------------------------------ */

interface RawEffect {
  kind: EffectKind;
  target: string | null;
  targetKind: EffectRecord["targetKind"];
  scope: EffectRecord["scope"];
  certainty: EffectRecord["certainty"];
  outsideWorkspace: boolean | null;
  sourceSpan: SourceSpan;
  ruleId: string;
  reason: string;
}

class Collector {
  effects: RawEffect[] = [];
  unknowns: UnknownRecord[] = [];
  cwd: CwdState;
  /** Raw `-Path` argument of the most recent Set-Location, if any. */
  lastCdRaw: string | null = null;
  /** True when a Set-Location applied since the last `;` / reset. */
  sawCd = false;

  constructor(
    public readonly commandText: string,
    initialCwd: string,
    public readonly platform: PlatformKind,
    public readonly variables: Record<string, string> | undefined,
  ) {
    this.cwd = createCwdState(initialCwd, platform);
  }

  addEffect(effect: RawEffect): void {
    this.effects.push(effect);
  }

  /**
   * Record an UNKNOWN effect plus its matching `unknowns` entry.
   * Skipped when an UNKNOWN effect already covers the span, so a
   * nested dynamic node never double-reports its parent's unknown.
   */
  addUnknown(
    ruleId: string,
    reason: string,
    span: SourceSpan,
    reasonCode: string,
    message: string,
  ): void {
    for (const existing of this.effects) {
      if (
        existing.kind === "UNKNOWN" &&
        spanContains(existing.sourceSpan, span)
      ) {
        return;
      }
    }
    this.effects.push({
      kind: "UNKNOWN",
      target: null,
      targetKind: "unknown",
      scope: "unknown",
      certainty: "unknown",
      outsideWorkspace: null,
      sourceSpan: span,
      ruleId,
      reason,
    });
    this.unknowns.push({ reasonCode, message, sourceSpan: span });
  }

  /** Span of one command segment, trailing whitespace trimmed. */
  commandSpanFor(segment: Segment): SourceSpan {
    return trimSpanEnd(this.commandText, segment.event.span);
  }

  /** True when the static cwd moved away from the initial root. */
  cwdChanged(): boolean {
    const cwd = currentCwd(this.cwd);
    const root = workspaceRootOf(this.cwd);
    return cwd !== null && root !== null && cwd !== root;
  }

  /** Relative form of the current cwd against the workspace root. */
  cwdRelative(): string | null {
    const cwd = currentCwd(this.cwd);
    const root = workspaceRootOf(this.cwd);
    if (cwd === null || root === null) return null;
    const flavor = this.platform;
    return relativePath(root, cwd, flavor);
  }

  /**
   * Resolve one raw path token through T005. On success returns the
   * resolved path; on failure emits the matching UNKNOWN (span =
   * the token span) and returns null. `role` names the target in
   * the unresolved-variable reason (`read` / `write` / `delete` /
   * `source` / `destination` / `target`).
   */
  resolveOrUnknown(
    token: Token,
    role: string,
  ): ResolvedPath | null {
    token.used = true;
    if (token.verbatim && token.text.includes("$")) {
      this.addUnknown(
        "unknown.literal-dollar",
        LITERAL_DOLLAR_MESSAGE,
        token.span,
        "LITERAL_DOLLAR",
        LITERAL_DOLLAR_MESSAGE,
      );
      return null;
    }
    const res = resolvePath(token.text, {
      cwd: this.cwd,
      platform: this.platform,
      shell: "pwsh",
      variables: this.variables,
    });
    if (res.status === "resolved") {
      if (isDotDotTarget(res.displayTarget)) {
        this.addUnknown(
          "unknown.dotdot-target",
          DOTDOT_MESSAGE,
          token.span,
          "DOTDOT_TARGET",
          DOTDOT_MESSAGE,
        );
        return null;
      }
      return res;
    }
    const names = res.unresolvedNames.map((n) => `$${n}`).join(", ");
    const message =
      res.reasonCode === "UNRESOLVED_VARIABLE"
        ? `${names} is not in the variable snapshot, so the path cannot be resolved`
        : res.message;
    const reason =
      res.reasonCode === "UNRESOLVED_VARIABLE"
        ? `${names} is not in the variable snapshot, so the ${role} target cannot be resolved`
        : res.message;
    const ruleId = `unknown.${res.reasonCode.toLowerCase().replaceAll("_", "-")}`;
    this.addUnknown(ruleId, reason, token.span, res.reasonCode, message);
    return null;
  }

  /**
   * Expand a non-path token (URL, program name, -ItemType value)
   * through the variable snapshot. Returns the expanded text, or
   * null after emitting the matching UNKNOWN. `role` names the value
   * in the reason (`URL` / `program` / `item type`).
   */
  expandOrUnknown(token: Token, role: string): string | null {
    token.used = true;
    if (token.verbatim && token.text.includes("$")) {
      this.addUnknown(
        "unknown.literal-dollar",
        LITERAL_DOLLAR_MESSAGE,
        token.span,
        "LITERAL_DOLLAR",
        LITERAL_DOLLAR_MESSAGE,
      );
      return null;
    }
    const snapshot = createVariableSnapshot(this.variables);
    const expansion = expandVariables(token.text, snapshot, "pwsh");
    if (expansion.status === "resolved") return expansion.expanded;
    if (expansion.status === "unresolved") {
      const names = expansion.unresolvedNames
        .map((n) => `$${n}`)
        .join(", ");
      const message = `${names} is not in the variable snapshot, so the ${role} cannot be resolved`;
      this.addUnknown(
        "unknown.unresolved-variable",
        message,
        token.span,
        "UNRESOLVED_VARIABLE",
        message,
      );
      return null;
    }
    this.addUnknown(
      "unknown.dynamic-expression",
      expansion.reason,
      token.span,
      "DYNAMIC_EXPRESSION",
      expansion.reason,
    );
    return null;
  }

  /**
   * UNKNOWN for a missing argument, spanning just this command
   * segment (never the whole input: a whole-input span would swallow
   * unrelated UNKNOWNs from other commands via the containment
   * dedup in addUnknown).
   */
  missingUnknown(
    segment: Segment,
    ruleId: string,
    reasonCode: string,
    message: string,
  ): void {
    this.addUnknown(
      ruleId,
      message,
      this.commandSpanFor(segment),
      reasonCode,
      message,
    );
  }
}

/* ------------------------------------------------------------------ */
/* Parameter binding                                                   */
/* ------------------------------------------------------------------ */

/**
 * Bind a segment's parameters and positionals. A known value
 * parameter consumes the next token; a known switch consumes none;
 * an unknown parameter consumes the next token as its presumed
 * value and (unless the cmdlet is exempt) emits an UNKNOWN for it,
 * so the value can never be mistaken for a positional path.
 */
function bindParams(collector: Collector, segment: Segment): void {
  const tbl = PARAM_TABLES[segment.nameNorm];
  const exempt = PARAM_EXEMPT.has(segment.nameNorm);
  let pending: ParamBinding | null = null;
  let pendingUnknown = false;

  const flushSwitch = (): void => {
    if (pending !== null) {
      segment.switches.add(pending.name);
      segment.params.push(pending);
      pending = null;
      pendingUnknown = false;
    }
  };

  for (const item of segment.items) {
    if (item.type === "parameter") {
      flushSwitch();
      const raw = item.event.detail.name ?? item.event.text;
      const name = raw.replace(/^-+/, "").replace(/:$/, "").toLowerCase();
      if (tbl?.switches.has(name) === true) {
        segment.switches.add(name);
        segment.params.push({
          name,
          raw,
          paramSpan: item.event.span,
          value: null,
        });
      } else {
        pending = { name, raw, paramSpan: item.event.span, value: null };
        pendingUnknown =
          tbl !== undefined && !tbl.values.has(name) && !exempt;
      }
      continue;
    }
    if (item.type === "dynamic") {
      if (pending !== null) {
        // The splatted value binds to the named parameter: the
        // parameter has no static value (its value stays null), and
        // the placeholder is consumed — it is not a positional, so it
        // cannot shift the roles of later positionals either. A
        // `-Path @files` keeps reporting MISSING_PATH (pinned by
        // T013-FIX-13-F01), exactly as if no value had been given.
        segment.params.push(pending);
        if (pendingUnknown) {
          const span = spanFromBytes(
            collector.commandText,
            pending.paramSpan.startByte,
            item.event.span.endByte,
          );
          const message = `parameter ${pending.raw} is not modelled for ${segment.nameRaw}`;
          collector.addUnknown(
            "unknown.unmodelled-parameter",
            message,
            span,
            "UNMODELLED_PARAMETER",
            message,
          );
        }
        pending = null;
        pendingUnknown = false;
      } else {
        segment.dynamicPositionals.push(item.event);
      }
      continue;
    }
    if (pending !== null) {
      pending.value = item.token;
      segment.params.push(pending);
      if (pendingUnknown) {
        const span = spanFromBytes(
          collector.commandText,
          pending.paramSpan.startByte,
          item.token.span.endByte,
        );
        const message = `parameter ${pending.raw} is not modelled for ${segment.nameRaw}`;
        collector.addUnknown(
          "unknown.unmodelled-parameter",
          message,
          span,
          "UNMODELLED_PARAMETER",
          message,
        );
        item.token.used = true;
      }
      pending = null;
      pendingUnknown = false;
    } else {
      segment.positionals.push(item.token);
    }
  }
  if (pending !== null && pendingUnknown) {
    const message = `parameter ${pending.raw} is not modelled for ${segment.nameRaw}`;
    collector.addUnknown(
      "unknown.unmodelled-parameter",
      message,
      pending.paramSpan,
      "UNMODELLED_PARAMETER",
      message,
    );
  }
  flushSwitch();
}

function namedValue(segment: Segment, names: string[]): Token | null {
  for (const name of names) {
    const found = segment.params.find(
      (p) => p.name === name && p.value !== null,
    );
    if (found?.value !== undefined && found.value !== null) {
      return found.value;
    }
  }
  return null;
}

function namedParam(
  segment: Segment,
  name: string,
): ParamBinding | undefined {
  return segment.params.find((p) => p.name === name);
}

/** Source span of one segment item, whatever its kind. */
function itemSpan(item: Segment["items"][number]): SourceSpan {
  return item.type === "token" ? item.token.span : item.event.span;
}

/**
 * One positional slot: a static token, or a dynamic (splatted)
 * placeholder whose value is unknown.
 */
type PositionalSlot =
  | { kind: "token"; token: Token }
  | { kind: "dynamic"; event: PwshEvent };

/**
 * Positional arguments in source order, counting a splatting
 * placeholder as one slot (T013-FIX-13-F01): a splatted argument
 * occupies its positional slot even though it produces no token, so
 * a later token keeps its own role instead of sliding into the
 * splat's slot.
 */
function positionalSlots(segment: Segment): PositionalSlot[] {
  const slots: PositionalSlot[] = [];
  for (const token of segment.positionals) {
    slots.push({ kind: "token", token });
  }
  for (const event of segment.dynamicPositionals) {
    slots.push({ kind: "dynamic", event });
  }
  slots.sort(
    (a, b) =>
      (a.kind === "token" ? a.token.span.startByte : a.event.span.startByte) -
      (b.kind === "token" ? b.token.span.startByte : b.event.span.startByte),
  );
  return slots;
}

/**
 * The token at positional slot `index`, or null when that slot is
 * dynamic (splatted) or absent. Handlers that read `positionals[i]`
 * must use this: a splat before the token would otherwise promote
 * the token into the splat's role.
 */
function slotToken(segment: Segment, index: number): Token | null {
  const slot = positionalSlots(segment)[index] ?? undefined;
  return slot !== undefined && slot.kind === "token" ? slot.token : null;
}

/** UNKNOWN for tokens past the modelled positional slots. */
function extraSlots(
  collector: Collector,
  segment: Segment,
  keep: number,
  cmdlet: string,
): void {
  for (const slot of positionalSlots(segment).slice(keep)) {
    // A dynamic slot past the modelled range is already reported by
    // the phase-2 scan; only a token needs an EXTRA_ARGUMENT here.
    if (slot.kind !== "token") continue;
    const token = slot.token;
    const message =
      `unexpected argument "${token.text}" is not modelled for ${cmdlet}`;
    collector.addUnknown(
      "unknown.extra-argument",
      message,
      token.span,
      "EXTRA_ARGUMENT",
      message,
    );
    token.used = true;
  }
}

/* ------------------------------------------------------------------ */
/* Cmdlet handlers                                                     */
/* ------------------------------------------------------------------ */

function getContentReason(
  collector: Collector,
  token: Token,
  resolved: ResolvedPath,
): string {
  const rel = collector.cwdRelative();
  if (
    collector.cwdChanged() &&
    collector.lastCdRaw !== null &&
    rel !== null &&
    rel !== "." &&
    !rel.startsWith("..")
  ) {
    return (
      `after Set-Location ${collector.lastCdRaw}, ` +
      `${basenameOf(resolved.displayTarget)} resolves under ${rel}/`
    );
  }
  const varName = firstVariableName(token.text);
  if (varName !== null) {
    return `Get-Content reads ${resolved.displayTarget} via the $${varName} snapshot`;
  }
  return "Get-Content reads the file";
}

function handleGetContent(collector: Collector, segment: Segment): void {
  const paths: Token[] = [];
  const named = namedValue(segment, ["path", "literalpath"]);
  if (named !== null) paths.push(named);
  paths.push(...segment.positionals);
  if (paths.length === 0) {
    collector.missingUnknown(
      segment,
      "unknown.missing-path",
      "MISSING_PATH",
      "Get-Content has no path argument; the target cannot be determined",
    );
    return;
  }
  for (const token of paths) {
    const resolved = collector.resolveOrUnknown(token, "read");
    if (resolved === null) continue;
    collector.addEffect({
      kind: "READ",
      target: resolved.displayTarget,
      targetKind: resolved.targetKind,
      scope: resolved.scope,
      certainty: resolved.certainty,
      outsideWorkspace: resolved.outsideWorkspace,
      sourceSpan: token.span,
      ruleId: "pwsh.get-content.read",
      reason: getContentReason(collector, token, resolved),
    });
  }
}

/**
 * Get-ChildItem target kind is a lexical extension heuristic (see the
 * module header): a dotted final component is labelled file/exact,
 * anything else directory. Purely lexical, so `.\my.dir` (a directory),
 * `.\README` and `.\.gitignore` (files) are mislabelled — pinned as
 * known limitations in tests/semantics/powershell.test.ts, not fixed
 * by narrowing to UNKNOWN (that would change the frozen Oracle
 * expectations for SF-P-07/SF-P-17).
 */
function handleGetChildItem(collector: Collector, segment: Segment): void {
  const paths: Token[] = [];
  const named = namedValue(segment, ["path", "literalpath"]);
  if (named !== null) paths.push(named);
  paths.push(...segment.positionals);
  if (paths.length === 0) {
    collector.missingUnknown(
      segment,
      "unknown.missing-path",
      "MISSING_PATH",
      "Get-ChildItem has no path argument; the target cannot be determined",
    );
    return;
  }
  const recurse = segment.switches.has("recurse");
  for (const token of paths) {
    const resolved = collector.resolveOrUnknown(token, "read");
    if (resolved === null) continue;
    if (resolved.isPattern) {
      collector.addEffect({
        kind: "READ",
        target: resolved.displayTarget,
        targetKind: "pattern",
        scope: "pattern",
        certainty: "possible",
        outsideWorkspace: resolved.outsideWorkspace,
        sourceSpan: token.span,
        ruleId: "pwsh.get-childitem.read",
        reason: `Get-ChildItem reads files matching ${resolved.displayTarget}`,
      });
      continue;
    }
    const base = basenameOf(resolved.displayTarget);
    const looksLikeFile = base.includes(".") && !base.startsWith(".");
    if (looksLikeFile) {
      collector.addEffect({
        kind: "READ",
        target: resolved.displayTarget,
        targetKind: "file",
        scope: "exact",
        certainty: "known",
        outsideWorkspace: resolved.outsideWorkspace,
        sourceSpan: token.span,
        ruleId: "pwsh.get-childitem.read",
        reason: "Get-ChildItem reads the file",
      });
      continue;
    }
    const target = `${resolved.displayTarget}/`;
    collector.addEffect({
      kind: "READ",
      target,
      targetKind: "directory",
      scope: "directory",
      certainty: "known",
      outsideWorkspace: resolved.outsideWorkspace,
      sourceSpan: token.span,
      ruleId: "pwsh.get-childitem.read",
      reason: recurse
        ? `Get-ChildItem -Recurse reads the ${target} directory tree`
        : `Get-ChildItem reads the ${target} directory`,
    });
  }
}

function handleTestPath(collector: Collector, segment: Segment): void {
  const paths: Token[] = [];
  const named = namedValue(segment, ["path", "literalpath"]);
  if (named !== null) paths.push(named);
  paths.push(...segment.positionals);
  if (paths.length === 0) {
    collector.missingUnknown(
      segment,
      "unknown.missing-path",
      "MISSING_PATH",
      "Test-Path has no path argument; the target cannot be determined",
    );
    return;
  }
  for (const token of paths) {
    const resolved = collector.resolveOrUnknown(token, "read");
    if (resolved === null) continue;
    collector.addEffect({
      kind: "READ",
      target: resolved.displayTarget,
      targetKind: resolved.targetKind,
      scope: resolved.scope,
      certainty: resolved.certainty,
      outsideWorkspace: resolved.outsideWorkspace,
      sourceSpan: token.span,
      ruleId: "pwsh.test-path.read",
      reason: "Test-Path reads the path metadata",
    });
  }
}

function handleGetLocation(collector: Collector, segment: Segment): void {
  collector.addEffect({
    kind: "READ",
    target: ".",
    targetKind: "directory",
    scope: "directory",
    certainty: "possible",
    outsideWorkspace: false,
    sourceSpan: segment.nameSpan ?? segment.event.span,
    ruleId: "pwsh.get-location.read",
    reason: "Get-Location reads the current working directory",
  });
}

function handleSetLocation(collector: Collector, segment: Segment): void {
  const token =
    namedValue(segment, ["path", "literalpath"]) ?? slotToken(segment, 0);
  if (token === null) {
    collector.cwd = markCwdUnreliable(collector.cwd);
    collector.sawCd = false;
    // A bare `Set-Location` moves to the home directory, which is not
    // in the variable snapshot (book §6.4, §6.6 condition 3): the cwd
    // is unreliable and the attempt must say so, like Bash `cd`.
    // A dangling `-Path` / `-LiteralPath` with no value is instead a
    // parameter-binding error, not a move home (review F-04).
    const dangling =
      namedParam(segment, "path") ?? namedParam(segment, "literalpath");
    const reason =
      dangling !== undefined && dangling.value === null
        ? `Set-Location ${dangling.raw} was given no value; the target cannot be determined`
        : "Set-Location with no target changes to the home directory, which is not in the variable snapshot";
    collector.addUnknown(
      "unknown.unknown-cwd",
      reason,
      segment.nameSpan ?? segment.event.span,
      "UNKNOWN_CWD",
      reason,
    );
    return;
  }
  token.used = true;
  collector.lastCdRaw = token.text;
  if (segment.inPipeline) {
    // T005: a cwd update inside a pipeline is not propagated.
    collector.cwd = markCwdUnreliable(collector.cwd);
    collector.sawCd = false;
    // P2-18: like Bash `cd` in a pipeline, the unmodelled effect on
    // the parent shell cwd is an UNKNOWN, not silence.
    const reason =
      "Set-Location in a pipeline does not update the shell cwd; its effect on the parent shell cwd is not modelled";
    collector.addUnknown(
      "unknown.pipeline-cd",
      reason,
      segment.nameSpan ?? segment.event.span,
      "PIPELINE_CD",
      reason,
    );
    return;
  }
  if (token.verbatim && token.text.includes("$")) {
    // A literal `$` in a single-quoted target (T013-FIX-01 FIX1,
    // review P2-3; FIX-06 F-02/F-03): the directory name is literal,
    // not the snapshot value — the cwd becomes indeterminate (never
    // the falsely expanded location), aligned with Get-Content's
    // LITERAL_DOLLAR.
    collector.cwd = markCwdUnreliable(collector.cwd);
    collector.sawCd = true;
    collector.addUnknown(
      "unknown.literal-dollar",
      LITERAL_DOLLAR_MESSAGE,
      token.span,
      "LITERAL_DOLLAR",
      LITERAL_DOLLAR_MESSAGE,
    );
    return;
  }
  collector.cwd = applyCd(collector.cwd, token.text, {
    shell: "pwsh",
    platform: collector.platform,
    variables: collector.variables,
  });
  collector.sawCd = true;
  if (collector.cwd.status !== "known") {
    // P0-06: the token was consumed (marked used) so no dynamic event
    // covers it; say why the target could not be resolved, mirroring
    // Bash `handleCd`.
    const snapshot = createVariableSnapshot(collector.variables);
    const expansion = expandVariables(token.text, snapshot, "pwsh");
    if (expansion.status === "unresolved") {
      const names = expansion.unresolvedNames.map((n) => `$${n}`).join(", ");
      const reason = `${names} is not in the variable snapshot, so the Set-Location target cannot be resolved`;
      collector.addUnknown(
        "unknown.unresolved-variable",
        reason,
        token.span,
        "UNRESOLVED_VARIABLE",
        reason,
      );
    } else {
      const reason =
        "the Set-Location target cannot be resolved to a known directory";
      collector.addUnknown(
        "unknown.unknown-cwd",
        reason,
        token.span,
        "UNKNOWN_CWD",
        reason,
      );
    }
  }
}

function handleSetAddContent(
  collector: Collector,
  segment: Segment,
  isAdd: boolean,
): void {
  const cmdlet = isAdd ? "Add-Content" : "Set-Content";
  const ruleId = isAdd ? "pwsh.add-content.write" : "pwsh.set-content.write";
  const token =
    namedValue(segment, ["path", "literalpath"]) ?? slotToken(segment, 0);
  if (token === null) {
    collector.missingUnknown(
      segment,
      "unknown.missing-path",
      "MISSING_PATH",
      `${cmdlet} has no path argument; the target cannot be determined`,
    );
    return;
  }
  const resolved = collector.resolveOrUnknown(token, "write");
  if (resolved !== null) {
    collector.addEffect({
      kind: "WRITE",
      target: resolved.displayTarget,
      targetKind: resolved.targetKind,
      scope: resolved.scope,
      certainty: resolved.certainty,
      outsideWorkspace: resolved.outsideWorkspace,
      sourceSpan: token.span,
      ruleId,
      reason: isAdd
        ? `Add-Content appends to ${basenameOf(resolved.displayTarget)}`
        : `Set-Content writes ${basenameOf(resolved.displayTarget)}`,
    });
  }
  extraSlots(collector, segment, 2, cmdlet);
}

function handleOutFile(collector: Collector, segment: Segment): void {
  const token =
    namedValue(segment, ["filepath", "path", "literalpath"]) ??
    slotToken(segment, 0);
  if (token === null) {
    collector.missingUnknown(
      segment,
      "unknown.missing-path",
      "MISSING_PATH",
      "Out-File has no path argument; the target cannot be determined",
    );
    return;
  }
  const resolved = collector.resolveOrUnknown(token, "write");
  if (resolved !== null) {
    collector.addEffect({
      kind: "WRITE",
      target: resolved.displayTarget,
      targetKind: resolved.targetKind,
      scope: resolved.scope,
      certainty: resolved.certainty,
      outsideWorkspace: resolved.outsideWorkspace,
      sourceSpan: token.span,
      ruleId: "pwsh.out-file.write",
      reason: `Out-File writes ${basenameOf(resolved.displayTarget)}`,
    });
  }
  extraSlots(collector, segment, 2, "Out-File");
}

function handleExportCsv(collector: Collector, segment: Segment): void {
  const token =
    namedValue(segment, ["path", "literalpath"]) ?? slotToken(segment, 0);
  if (token === null) {
    collector.missingUnknown(
      segment,
      "unknown.missing-path",
      "MISSING_PATH",
      "Export-Csv has no path argument; the target cannot be determined",
    );
    return;
  }
  const resolved = collector.resolveOrUnknown(token, "write");
  if (resolved !== null) {
    collector.addEffect({
      kind: "WRITE",
      target: resolved.displayTarget,
      targetKind: resolved.targetKind,
      scope: resolved.scope,
      certainty: resolved.certainty,
      outsideWorkspace: resolved.outsideWorkspace,
      sourceSpan: token.span,
      ruleId: "pwsh.export-csv.write",
      reason: `Export-Csv writes ${basenameOf(resolved.displayTarget)}`,
    });
  }
  extraSlots(collector, segment, 2, "Export-Csv");
}

function handleRemoveItem(collector: Collector, segment: Segment): void {
  const paths: Token[] = [];
  const named = namedValue(segment, ["path", "literalpath"]);
  if (named !== null) paths.push(named);
  paths.push(...segment.positionals);
  if (paths.length === 0) {
    collector.missingUnknown(
      segment,
      "unknown.missing-path",
      "MISSING_PATH",
      "Remove-Item has no path argument; the target cannot be determined",
    );
    return;
  }
  const recurse = segment.switches.has("recurse");
  for (const token of paths) {
    const resolved = collector.resolveOrUnknown(token, "delete");
    if (resolved === null) continue;
    if (resolved.isPattern) {
      collector.addEffect({
        kind: "DELETE",
        target: resolved.displayTarget,
        targetKind: "pattern",
        scope: "pattern",
        certainty: "possible",
        outsideWorkspace: resolved.outsideWorkspace,
        sourceSpan: token.span,
        ruleId: "pwsh.remove-item.delete",
        reason: `Remove-Item deletes files matching ${resolved.displayTarget}`,
      });
    } else if (recurse) {
      // T013-FIX-07 (P1-14, T011 F-03): `-Recurse` no longer forces
      // every target to directory. A final component with an
      // extension (same lexical heuristic as Get-ChildItem above: a
      // `.` other than a leading one) is a file and is reported
      // file/exact/known; only extensionless / known-directory tails
      // keep directory/directory/possible. The heuristic is lexical
      // only — `.\my.dir` (a directory) is still mislabelled file —
      // the same documented limitation as Get-ChildItem.
      const base = basenameOf(resolved.displayTarget);
      const looksLikeFile = base.includes(".") && !base.startsWith(".");
      if (looksLikeFile) {
        collector.addEffect({
          kind: "DELETE",
          target: resolved.displayTarget,
          targetKind: "file",
          scope: "exact",
          certainty: "known",
          outsideWorkspace: resolved.outsideWorkspace,
          sourceSpan: token.span,
          ruleId: "pwsh.remove-item.delete",
          reason: `Remove-Item -Recurse deletes ${resolved.displayTarget}`,
        });
      } else {
        collector.addEffect({
          kind: "DELETE",
          target: resolved.displayTarget,
          targetKind: "directory",
          scope: "directory",
          certainty: "possible",
          outsideWorkspace: resolved.outsideWorkspace,
          sourceSpan: token.span,
          ruleId: "pwsh.remove-item.delete",
          reason: `Remove-Item -Recurse deletes the ${resolved.displayTarget} subtree`,
        });
      }
    } else {
      // T013 P2-22 (registered with the F-03 family by T013-FIX-07,
      // NOT fixed — classification unchanged): without `-Recurse`
      // there is no command semantic to force directory, and a
      // dotless name cannot be told file from directory by lexing
      // alone, so `Remove-Item .\mydir` keeps resolvePath's
      // file/exact label (COMPLETE). See the module header.
      collector.addEffect({
        kind: "DELETE",
        target: resolved.displayTarget,
        targetKind: resolved.targetKind,
        scope: resolved.scope,
        certainty: resolved.certainty,
        outsideWorkspace: resolved.outsideWorkspace,
        sourceSpan: token.span,
        ruleId: "pwsh.remove-item.delete",
        reason: `Remove-Item deletes ${resolved.displayTarget}`,
      });
    }
  }
}

function handleCopyMove(
  collector: Collector,
  segment: Segment,
  isMove: boolean,
): void {
  const cmdlet = isMove ? "Move-Item" : "Copy-Item";
  const destToken = namedValue(segment, ["destination"]);
  // Positional roles are assigned by slot, counting a splatting
  // placeholder as one slot (T013-FIX-13-F01): without that, a token
  // after a splat slides into the splat's role — in
  // `Copy-Item @files .\dest` the destination was read as a source
  // (and, for Move-Item, deleted as one) while the destination
  // itself was reported missing.
  //
  // The destination is the last TOKEN slot (FIX1): a trailing splat
  // only adds arguments after the destination, so it must never
  // take the destination role itself — `Copy-Item .\src .\dest
  // @files` used to read (and, for Move-Item, delete) the
  // destination. The one exception is a dynamic slot in the
  // destination position with no token after it (`Copy-Item .\src
  // @files`): the destination is then genuinely unknown.
  //
  // NOTE: the destination is deliberately NOT "slot 1" when the
  // source is positional. With two tokens after a splat
  // (`Copy-Item @files .\src .\dest`) the destination is .\dest,
  // and `.\a.txt @files .\dest` likewise writes .\dest — both shapes
  // match base and are pinned by tests, and a slot-1 rule would
  // misreport them (WRITE src, or EXTRA_ARGUMENT for the real
  // destination).
  //
  // A named -Path/-LiteralPath is the one exception (T013-FIX-13-F02,
  // F-02): it already occupies the source role (position 0), so the
  // first positional slot is the destination (position 1) —
  // `Copy-Item -Path .\a.txt .\dest` writes .\dest. Without this, the
  // lone positional was read as a source and the destination reported
  // missing. The guard cases above have no named source, so they are
  // unaffected by the exception.
  const slots = positionalSlots(segment);
  const namedSourceParam =
    namedParam(segment, "path") ?? namedParam(segment, "literalpath");
  let destIdx = -1;
  let destIsDynamic = false;
  if (destToken === null) {
    if (namedSourceParam !== undefined) {
      // Named source: the first positional slot is the destination.
      // A dynamic first slot means the destination itself is unknown
      // (`Copy-Item -Path .\src @files`); slots past it are excess
      // and reported by extraSlots at the end of this handler.
      if (slots.length >= 1) {
        destIdx = 0;
        destIsDynamic = slots[0].kind === "dynamic";
      }
    } else {
      let lastTokenIdx = -1;
      for (let i = 0; i < slots.length; i++) {
        if (slots[i].kind === "token") lastTokenIdx = i;
      }
      if (lastTokenIdx >= 1) {
        destIdx = lastTokenIdx;
      } else {
        const dynIdx = slots.findIndex(
          (slot, i) => i >= 1 && slot.kind === "dynamic",
        );
        if (dynIdx !== -1) {
          destIdx = dynIdx;
          destIsDynamic = true;
        }
      }
    }
  }
  const destSlot = destIdx === -1 ? null : (slots[destIdx] ?? null);
  // With a named -Destination every positional slot is a source;
  // otherwise the sources are the slots before the destination
  // (or all slots when there is no destination).
  const sourceSlots =
    destToken !== null
      ? slots
      : destIdx === -1
        ? slots
        : slots.slice(0, destIdx);
  // Dynamic slots report first: their UNKNOWN spans sit inside the
  // segment span a missing-argument UNKNOWN would use, and the
  // collector drops a later UNKNOWN contained in an earlier one — so
  // the splat's own UNKNOWN must precede any MISSING_* below, or
  // `Copy-Item @files` would lose its source UNKNOWN to
  // MISSING_DESTINATION.
  for (const slot of sourceSlots) {
    if (slot.kind === "dynamic") unknownForEvent(collector, slot.event);
  }
  if (destSlot !== null && destSlot.kind === "dynamic") {
    unknownForEvent(collector, destSlot.event);
  }
  const sources: Token[] = [];
  const namedSource = namedValue(segment, ["path", "literalpath"]);
  if (namedSource !== null) sources.push(namedSource);
  for (const slot of sourceSlots) {
    if (slot.kind === "token") sources.push(slot.token);
  }
  const dest =
    destToken ??
    (destSlot !== null && destSlot.kind === "token" ? destSlot.token : null);
  if (namedSource === null && sourceSlots.length === 0) {
    collector.missingUnknown(
      segment,
      "unknown.missing-path",
      "MISSING_PATH",
      `${cmdlet} has no source argument; the target cannot be determined`,
    );
  }
  if (dest === null && !destIsDynamic) {
    collector.missingUnknown(
      segment,
      "unknown.missing-destination",
      "MISSING_DESTINATION",
      `${cmdlet} has no destination argument; the write target cannot be determined`,
    );
  }
  const readRule = isMove ? "pwsh.move-item.read" : "pwsh.copy-item.read";
  const writeRule = isMove ? "pwsh.move-item.write" : "pwsh.copy-item.write";
  const deleteRule = "pwsh.move-item.delete";
  let anySourcePattern = false;
  const resolvedSources: Array<{ token: Token; resolved: ResolvedPath }> = [];
  for (const token of sources) {
    const resolved = collector.resolveOrUnknown(token, "source");
    if (resolved === null) continue;
    if (resolved.isPattern) anySourcePattern = true;
    resolvedSources.push({ token, resolved });
    collector.addEffect({
      kind: "READ",
      target: resolved.displayTarget,
      targetKind: resolved.targetKind,
      scope: resolved.scope,
      certainty: resolved.certainty,
      outsideWorkspace: resolved.outsideWorkspace,
      sourceSpan: token.span,
      ruleId: readRule,
      reason: resolved.isPattern
        ? `${cmdlet} reads files matching ${resolved.displayTarget}`
        : `${cmdlet} reads the source file`,
    });
  }
  if (dest !== null) {
    const resolvedDest = collector.resolveOrUnknown(dest, "destination");
    if (resolvedDest !== null) {
      const sep = separatorFor(
        collector.platform === "windows" ? "windows" : "posix",
      );
      if (resolvedDest.targetKind === "directory") {
        if (anySourcePattern) {
          const target =
            resolvedDest.displayTarget === "."
              ? "."
              : `${resolvedDest.displayTarget}${sep}`;
          collector.addEffect({
            kind: "WRITE",
            target,
            targetKind: "directory",
            scope: "directory",
            certainty: "possible",
            outsideWorkspace: resolvedDest.outsideWorkspace,
            sourceSpan: dest.span,
            ruleId: writeRule,
            reason: `${cmdlet} writes matching files under ${slashify(target)}`,
          });
        } else {
          for (const { resolved } of resolvedSources) {
            const prefix =
              resolvedDest.displayTarget === "."
                ? `.${sep}`
                : `${resolvedDest.displayTarget}${sep}`;
            collector.addEffect({
              kind: "WRITE",
              target: `${prefix}${basenameOf(resolved.displayTarget)}`,
              targetKind: "file",
              scope: "exact",
              certainty: "known",
              outsideWorkspace: resolvedDest.outsideWorkspace,
              sourceSpan: dest.span,
              ruleId: writeRule,
              reason: `${cmdlet} writes the destination file`,
            });
          }
        }
      } else {
        collector.addEffect({
          kind: "WRITE",
          target: resolvedDest.displayTarget,
          targetKind: resolvedDest.targetKind,
          scope: resolvedDest.scope,
          certainty: resolvedDest.certainty,
          outsideWorkspace: resolvedDest.outsideWorkspace,
          sourceSpan: dest.span,
          ruleId: writeRule,
          reason: `${cmdlet} writes the destination file`,
        });
      }
    }
  }
  if (isMove) {
    for (const { token, resolved } of resolvedSources) {
      collector.addEffect({
        kind: "DELETE",
        target: resolved.displayTarget,
        targetKind: resolved.targetKind,
        scope: resolved.scope,
        certainty: resolved.certainty,
        outsideWorkspace: resolved.outsideWorkspace,
        sourceSpan: token.span,
        ruleId: deleteRule,
        reason: resolved.isPattern
          ? `Move-Item removes files matching ${resolved.displayTarget}`
          : "Move-Item removes the source file",
      });
    }
  }
  if (destToken === null && namedSourceParam !== undefined) {
    // With a named source the destination is the first positional
    // slot, so any further positional has no parameter to bind to
    // (a real PowerShell binding error) — report it instead of
    // silently dropping it (T013-FIX-13-F02).
    extraSlots(collector, segment, 1, cmdlet);
  }
}

function handleNewItem(collector: Collector, segment: Segment): void {
  const pathToken =
    namedValue(segment, ["path", "literalpath"]) ?? slotToken(segment, 0);
  if (pathToken === null) {
    collector.missingUnknown(
      segment,
      "unknown.missing-path",
      "MISSING_PATH",
      "New-Item has no path argument; the target cannot be determined",
    );
    return;
  }
  const typeToken =
    namedValue(segment, ["itemtype"]) ?? slotToken(segment, 2);
  if (typeToken === null) {
    collector.missingUnknown(
      segment,
      "unknown.new-item-type",
      "NEW_ITEM_TYPE",
      "New-Item has no -ItemType argument; the created item kind cannot be determined",
    );
    return;
  }
  const typeText = collector.expandOrUnknown(typeToken, "item type");
  if (typeText === null) return;
  const lowered = typeText.trim().toLowerCase();
  if (lowered !== "directory" && lowered !== "file") {
    const message =
      `New-Item -ItemType "${typeText}" is not modelled; the created item kind cannot be determined`;
    collector.addUnknown(
      "unknown.new-item-type",
      message,
      typeToken.span,
      "NEW_ITEM_TYPE",
      message,
    );
    return;
  }
  const nameToken =
    namedValue(segment, ["name"]) ?? slotToken(segment, 1);
  let rawTarget = pathToken.text;
  if (nameToken !== null) {
    nameToken.used = true;
    const sep =
      pathToken.text.endsWith("/") || pathToken.text.endsWith("\\")
        ? ""
        : separatorFor(
            collector.platform === "windows" ? "windows" : "posix",
          );
    rawTarget = `${pathToken.text}${sep}${nameToken.text}`;
  }
  const joined: Token = {
    text: rawTarget,
    span: pathToken.span,
    source: "argument",
    verbatim: pathToken.verbatim,
    used: false,
  };
  const resolved = collector.resolveOrUnknown(joined, "target");
  if (resolved === null) return;
  collector.addEffect({
    kind: "WRITE",
    target: resolved.displayTarget,
    targetKind: lowered === "directory" ? "directory" : "file",
    scope: lowered === "directory" ? "directory" : "exact",
    certainty: "known",
    outsideWorkspace: resolved.outsideWorkspace,
    sourceSpan: pathToken.span,
    ruleId: "pwsh.new-item.write",
    reason: `New-Item creates the ${slashify(resolved.displayTarget)} ${lowered}`,
  });
  extraSlots(collector, segment, 4, "New-Item");
}

function handleInvokeWeb(
  collector: Collector,
  segment: Segment,
  isRest: boolean,
): void {
  const cmdlet = isRest ? "Invoke-RestMethod" : "Invoke-WebRequest";
  const netRule = isRest
    ? "pwsh.invoke-restmethod.network"
    : "pwsh.invoke-webrequest.network";
  const writeRule = isRest
    ? "pwsh.invoke-restmethod.write"
    : "pwsh.invoke-webrequest.write";
  const readRule = isRest
    ? "pwsh.invoke-restmethod.read"
    : "pwsh.invoke-webrequest.read";
  const uriToken =
    namedValue(segment, ["uri"]) ?? slotToken(segment, 0);
  if (uriToken === null) {
    collector.missingUnknown(
      segment,
      "unknown.missing-url",
      "MISSING_URL",
      `${cmdlet} has no -Uri argument; the network target cannot be determined`,
    );
    return;
  }
  const url = collector.expandOrUnknown(uriToken, "URL");
  if (url !== null) {
    if (!isAbsoluteUrl(url)) {
      const message =
        "the -Uri value is not an absolute URL; the network target cannot be determined";
      collector.addUnknown(
        "unknown.invalid-url",
        message,
        uriToken.span,
        "INVALID_URL",
        message,
      );
    } else {
      collector.addEffect({
        kind: "NETWORK",
        target: url,
        targetKind: "network",
        scope: "exact",
        certainty: "known",
        outsideWorkspace: null,
        sourceSpan: uriToken.span,
        ruleId: netRule,
        reason: `${cmdlet} fetches ${url}`,
      });
    }
  }
  const outToken = namedValue(segment, ["outfile"]);
  if (outToken !== null) {
    const resolved = collector.resolveOrUnknown(outToken, "write");
    if (resolved !== null) {
      collector.addEffect({
        kind: "WRITE",
        target: resolved.displayTarget,
        targetKind: resolved.targetKind,
        scope: resolved.scope,
        certainty: resolved.certainty,
        outsideWorkspace: resolved.outsideWorkspace,
        sourceSpan: outToken.span,
        ruleId: writeRule,
        reason: `${cmdlet} -OutFile writes ${resolved.displayTarget}`,
      });
    }
  }
  const inToken = namedValue(segment, ["infile"]);
  if (inToken !== null) {
    const resolved = collector.resolveOrUnknown(inToken, "read");
    if (resolved !== null) {
      collector.addEffect({
        kind: "READ",
        target: resolved.displayTarget,
        targetKind: resolved.targetKind,
        scope: resolved.scope,
        certainty: resolved.certainty,
        outsideWorkspace: resolved.outsideWorkspace,
        sourceSpan: inToken.span,
        ruleId: readRule,
        reason: `${cmdlet} -InFile reads ${resolved.displayTarget}`,
      });
    }
  }
  extraSlots(collector, segment, 1, cmdlet);
}

function handleStartProcess(collector: Collector, segment: Segment): void {
  const programToken =
    namedValue(segment, ["filepath"]) ?? slotToken(segment, 0);
  if (programToken === null) {
    collector.missingUnknown(
      segment,
      "unknown.missing-program",
      "MISSING_PROGRAM",
      "Start-Process has no -FilePath argument; the program cannot be determined",
    );
    return;
  }
  const program = collector.expandOrUnknown(programToken, "program");
  if (program === null) return;
  collector.addEffect({
    kind: "EXEC",
    target: program,
    targetKind: "process",
    scope: "exact",
    certainty: "known",
    outsideWorkspace: null,
    sourceSpan: programToken.span,
    ruleId: "pwsh.start-process.exec",
    reason: `starts the ${program} process`,
  });
  const hasArgumentList = namedParam(segment, "argumentlist") !== undefined;
  const rest = segment.items.filter((item) => {
    if (item.type === "parameter") return true;
    if (item.type === "dynamic") return true;
    return item.token !== programToken;
  });
  if (rest.length === 0) {
    const message =
      "Start-Process starts a program whose side effects are unknown";
    collector.addUnknown(
      "unknown.start-process-args",
      message,
      collector.commandSpanFor(segment),
      "START_PROCESS_ARGS",
      message,
    );
    return;
  }
  const start = Math.min(...rest.map((item) => itemSpan(item).startByte));
  let end = start;
  for (const item of rest) {
    const itemEnd = itemSpan(item).endByte;
    if (itemEnd > end) end = itemEnd;
    if (item.type === "token") item.token.used = true;
  }
  const span = spanFromBytes(collector.commandText, start, end);
  const message = hasArgumentList
    ? "Start-Process -ArgumentList is not modelled, so the started program's side effects are unknown"
    : "Start-Process arguments are not modelled; the started program's side effects are unknown";
  collector.addUnknown(
    "unknown.start-process-args",
    "Start-Process arguments are not modelled; the started program's side effects are unknown",
    span,
    "START_PROCESS_ARGS",
    message,
  );
}

function handleInvokeExpression(
  collector: Collector,
  segment: Segment,
): void {
  const nameSpan = segment.nameSpan ?? segment.event.span;
  collector.addEffect({
    kind: "EXEC",
    target: segment.nameRaw,
    targetKind: "process",
    scope: "exact",
    certainty: "known",
    outsideWorkspace: null,
    sourceSpan: nameSpan,
    ruleId: "pwsh.invoke-expression.exec",
    reason: "starts the Invoke-Expression process",
  });
  const codeToken = segment.positionals[0] ?? null;
  const span = codeToken !== null ? codeToken.span : collector.commandSpanFor(segment);
  if (codeToken !== null) codeToken.used = true;
  collector.addUnknown(
    "unknown.invoke-expression",
    "Invoke-Expression runs a dynamically built string; its side effects are unknown",
    span,
    "INVOKE_EXPRESSION",
    "Invoke-Expression runs a dynamically built string whose side effects are unknown",
  );
}

function handleUnknownCommand(collector: Collector, segment: Segment): void {
  const message =
    `unknown command or alias "${segment.nameRaw}" is not in the modelled subset`;
  collector.addUnknown(
    "unknown.unknown-command",
    message,
    collector.commandSpanFor(segment),
    "UNKNOWN_COMMAND",
    message,
  );
  for (const item of segment.items) {
    if (item.type === "token") item.token.used = true;
  }
}

function handleEmptyCommand(collector: Collector, segment: Segment): void {
  const message = "a command with no name cannot be analysed";
  collector.addUnknown(
    "unknown.empty-command",
    message,
    collector.commandSpanFor(segment),
    "EMPTY_COMMAND",
    message,
  );
}

/* ------------------------------------------------------------------ */
/* Native programs (minimal shared subset, kept inside this module;    */
/* extracting a shared native.ts is T008's job, not T007's)           */
/* ------------------------------------------------------------------ */

function handleGit(collector: Collector, segment: Segment): void {
  const nameSpan = segment.nameSpan ?? segment.event.span;
  const subToken = slotToken(segment, 0);
  const sub = subToken !== null ? subToken.text.toLowerCase() : null;
  const isReadSub =
    sub === "status" || sub === "diff" || sub === "log" || sub === "show";
  // Oracle order (SF-P-19): the READ comes before the EXEC although
  // both share the command-name span.
  if (isReadSub && sub !== null) {
    collector.addEffect({
      kind: "READ",
      target: ".",
      targetKind: "directory",
      scope: "directory",
      certainty: "possible",
      outsideWorkspace: false,
      sourceSpan: nameSpan,
      ruleId: "native.git.read",
      reason: `git ${sub} reads the working tree`,
    });
  }
  collector.addEffect({
    kind: "EXEC",
    target: "git",
    targetKind: "process",
    scope: "exact",
    certainty: "known",
    outsideWorkspace: null,
    sourceSpan: nameSpan,
    ruleId: "native.git.exec",
    reason: "starts the git process",
  });
  if (subToken === null) {
    collector.missingUnknown(
      segment,
      "unknown.git-subcommand",
      "GIT_SUBCOMMAND",
      "git started without a subcommand; its effects are unknown",
    );
    return;
  }
  subToken.used = true;
  if (isReadSub) {
    for (const token of segment.positionals.slice(1)) {
      if (token.text.startsWith("-")) {
        token.used = true;
        continue;
      }
      // A path-shaped argument is not silently dropped: the narrowed
      // read it selects is not modelled, so it is UNKNOWN (fail-closed).
      // Dynamic tokens keep their dynamic UNKNOWN instead
      // (checkIgnoredToken reports true when it emits one). Bare
      // revisions (`main`, `HEAD`) are not path-shaped and stay ignored.
      if (checkIgnoredToken(collector, token)) continue;
      if (isGitPathArg(token.text)) {
        const message =
          `git ${sub} was given the path argument "${token.text}"; ` +
          "path arguments are not modelled for read-only git " +
          "subcommands, so the narrowed read cannot be determined";
        collector.addUnknown(
          "unknown.git-path",
          message,
          token.span,
          "GIT_PATH",
          message,
        );
      }
    }
    return;
  }
  if (sub === "clone") {
    const rest = segment.positionals.slice(1).filter((t) => {
      if (t.text.startsWith("-")) {
        t.used = true;
        return false;
      }
      return true;
    });
    const urlToken = rest[0] ?? null;
    if (urlToken === null) {
      collector.missingUnknown(
        segment,
        "unknown.missing-url",
        "MISSING_URL",
        "git clone has no URL argument; the network target cannot be determined",
      );
      return;
    }
    const url = collector.expandOrUnknown(urlToken, "URL");
    if (url !== null && isAbsoluteUrl(url)) {
      collector.addEffect({
        kind: "NETWORK",
        target: url,
        targetKind: "network",
        scope: "exact",
        certainty: "known",
        outsideWorkspace: null,
        sourceSpan: urlToken.span,
        ruleId: "native.git.network",
        reason: `git clone fetches ${url}`,
      });
    } else if (url !== null) {
      const message =
        "the clone URL is not an absolute URL; the network target cannot be determined";
      collector.addUnknown(
        "unknown.invalid-url",
        message,
        urlToken.span,
        "INVALID_URL",
        message,
      );
    }
    const destToken = rest[1] ?? null;
    if (destToken !== null) {
      const resolved = collector.resolveOrUnknown(destToken, "target");
      if (resolved !== null) {
        const form = cloneDirectoryForm(resolved);
        collector.addEffect({
          kind: "WRITE",
          target: form.target,
          targetKind: form.targetKind,
          scope: form.scope,
          certainty: form.certainty,
          outsideWorkspace: resolved.outsideWorkspace,
          sourceSpan: destToken.span,
          ruleId: "native.git.write",
          reason: `git clone writes ${resolved.displayTarget}`,
        });
      }
    } else if (url !== null) {
      const derived = deriveCloneDir(url);
      if (derived !== null) {
        const joined: Token = {
          text: `./${derived}`,
          span: urlToken.span,
          source: "argument",
          verbatim: false,
          used: false,
        };
        const resolved = collector.resolveOrUnknown(joined, "target");
        if (resolved !== null) {
          const form = cloneDirectoryForm(resolved);
          collector.addEffect({
            kind: "WRITE",
            target: form.target,
            targetKind: form.targetKind,
            scope: form.scope,
            certainty: form.certainty,
            outsideWorkspace: resolved.outsideWorkspace,
            sourceSpan: urlToken.span,
            ruleId: "native.git.write",
            reason: `git clone writes ${resolved.displayTarget}`,
          });
        }
      }
    }
    return;
  }
  if (sub === "fetch" || sub === "pull" || sub === "push") {
    const rest = segment.positionals.slice(1).filter((t) => {
      if (t.text.startsWith("-")) {
        t.used = true;
        return false;
      }
      return true;
    });
    const urlToken = rest.find(
      (t) => t.text.includes("://") || t.text.startsWith("git@"),
    );
    if (urlToken !== undefined) {
      const url = collector.expandOrUnknown(urlToken, "URL");
      if (url !== null) {
        collector.addEffect({
          kind: "NETWORK",
          target: url,
          targetKind: "network",
          scope: "exact",
          certainty: "known",
          outsideWorkspace: null,
          sourceSpan: urlToken.span,
          ruleId: "native.git.network",
          reason: `git ${sub} contacts ${url}`,
        });
      }
    } else {
      const message =
        `git ${sub} contacts a remote whose URL is not visible in the command`;
      collector.addUnknown(
        "unknown.git-remote",
        message,
        collector.commandSpanFor(segment),
        "GIT_REMOTE",
        message,
      );
    }
    return;
  }
  const message =
    `git ${sub} is not in the modelled git subset; its effects are unknown`;
  collector.addUnknown(
    "unknown.git-subcommand",
    message,
    collector.commandSpanFor(segment),
    "GIT_SUBCOMMAND",
    message,
  );
}

/**
 * Directory form for a clone destination (mirrors Bash `directoryForm`
 * in src/rules/bash.ts, SF-B-18): a clone target is a directory, never
 * a file — the resolver's file/exact suggestion is overridden, and the
 * target keeps the resolver's display form (no trailing slash). A
 * pattern target stays pattern/pattern/possible rather than being
 * reported as a known directory.
 */
function cloneDirectoryForm(resolved: ResolvedPath): {
  target: string;
  targetKind: "directory" | "pattern";
  scope: "directory" | "pattern";
  certainty: "known" | "possible";
} {
  if (resolved.isPattern) {
    return {
      target: resolved.displayTarget,
      targetKind: "pattern",
      scope: "pattern",
      certainty: "possible",
    };
  }
  return {
    target: resolved.displayTarget,
    targetKind: "directory",
    scope: "directory",
    certainty: "known",
  };
}

/** Last URL segment, minus a `.git` suffix, for a missing clone dir. */
function deriveCloneDir(url: string): string | null {
  const trimmed = url.replace(/\/+$/, "");
  const last = trimmed.split("/").pop() ?? "";
  if (last === "") return null;
  return last.endsWith(".git") ? last.slice(0, -4) : last;
}

/**
 * True when a git argument looks like a path: it contains a separator
 * or a dot. Bare revisions (`main`, `HEAD`) have neither and are not
 * path-shaped; dotted tags (`v1.2.3`) do match and fail closed to
 * UNKNOWN — they are ambiguous with a pathspec, and guessing a
 * revision is not modelled either.
 */
function isGitPathArg(text: string): boolean {
  return text.includes("/") || text.includes("\\") || text.includes(".");
}

/**
 * A token a native handler ignores: UNKNOWN only if it is dynamic.
 * Returns true when an UNKNOWN was emitted, false when the token was
 * resolved or plain (so the caller may still judge it, e.g. as a git
 * path argument).
 */
function checkIgnoredToken(collector: Collector, token: Token): boolean {
  token.used = true;
  if (token.source === "expression" && token.text.startsWith("$(")) {
    const message =
      "a sub-expression $(...) is not modelled; its value cannot be determined statically";
    collector.addUnknown(
      "unknown.sub-expression",
      message,
      token.span,
      "SUB_EXPRESSION",
      message,
    );
    return true;
  }
  if (token.text.includes("$") && hasVariableReference(token.text)) {
    return collector.expandOrUnknown(token, "argument") === null;
  }
  return false;
}

function handlePowershellNative(
  collector: Collector,
  segment: Segment,
): void {
  const nameSpan = segment.nameSpan ?? segment.event.span;
  const prog = segment.nameNorm;
  collector.addEffect({
    kind: "EXEC",
    target: segment.nameRaw,
    targetKind: "process",
    scope: "exact",
    certainty: "known",
    outsideWorkspace: null,
    sourceSpan: nameSpan,
    ruleId: "pwsh.exec",
    reason: `starts the ${prog} process`,
  });
  const encoded = namedParam(segment, "encodedcommand");
  if (encoded !== undefined) {
    collector.addUnknown(
      "unknown.encoded-command",
      "-EncodedCommand content is not decoded or executed; its side effects are unknown",
      encoded.paramSpan,
      "ENCODED_COMMAND",
      "-EncodedCommand content is not decoded; its side effects are unknown",
    );
    if (encoded.value !== null) encoded.value.used = true;
    return;
  }
  const commandParam = namedParam(segment, "command");
  if (commandParam !== undefined) {
    const span =
      commandParam.value !== null
        ? spanFromBytes(
            collector.commandText,
            commandParam.paramSpan.startByte,
            commandParam.value.span.endByte,
          )
        : commandParam.paramSpan;
    if (commandParam.value !== null) commandParam.value.used = true;
    collector.addUnknown(
      "unknown.powershell-command",
      "-Command content is not analysed; its side effects are unknown",
      span,
      "POWERSHELL_COMMAND",
      "-Command runs a script string whose side effects are unknown",
    );
    return;
  }
  const fileParam = namedParam(segment, "file");
  if (fileParam !== undefined) {
    const span =
      fileParam.value !== null
        ? spanFromBytes(
            collector.commandText,
            fileParam.paramSpan.startByte,
            fileParam.value.span.endByte,
          )
        : fileParam.paramSpan;
    if (fileParam.value !== null) fileParam.value.used = true;
    collector.addUnknown(
      "unknown.powershell-file",
      "-File content is not analysed; its side effects are unknown",
      span,
      "POWERSHELL_FILE",
      "-File runs a script file whose side effects are unknown",
    );
    return;
  }
  if (segment.params.length > 0 || segment.positionals.length > 0) {
    let start = Number.POSITIVE_INFINITY;
    let end = 0;
    for (const item of segment.items) {
      const span = itemSpan(item);
      const s = span.startByte;
      const e = span.endByte;
      if (s < start) start = s;
      if (e > end) end = e;
      if (item.type === "token") item.token.used = true;
    }
    const message =
      "powershell arguments are not modelled; its side effects are unknown";
    collector.addUnknown(
      "unknown.powershell-args",
      message,
      spanFromBytes(collector.commandText, start, end),
      "POWERSHELL_ARGS",
      message,
    );
    return;
  }
  const message =
    "powershell started without a modelled argument; its side effects are unknown";
  collector.addUnknown(
    "unknown.powershell-args",
    message,
    collector.commandSpanFor(segment),
    "POWERSHELL_ARGS",
    message,
  );
}

function handleInterpreter(
  collector: Collector,
  segment: Segment,
  prog: string,
): void {
  const nameSpan = segment.nameSpan ?? segment.event.span;
  collector.addEffect({
    kind: "EXEC",
    target: segment.nameRaw,
    targetKind: "process",
    scope: "exact",
    certainty: "known",
    outsideWorkspace: null,
    sourceSpan: nameSpan,
    ruleId: `native.${prog}.exec`,
    reason: `starts the ${prog} process`,
  });
  const codeParam =
    namedParam(segment, "c") ?? namedParam(segment, "e") ?? undefined;
  if (codeParam !== undefined && codeParam.value !== null) {
    const span = spanFromBytes(
      collector.commandText,
      codeParam.paramSpan.startByte,
      codeParam.value.span.endByte,
    );
    codeParam.value.used = true;
    const flag = codeParam.name;
    collector.addUnknown(
      "unknown.interpreter-code",
      `${prog} -${flag} runs inline code; its side effects are unknown`,
      span,
      "INTERPRETER_CODE",
      `${prog} -${flag} runs inline code whose side effects are unknown`,
    );
    return;
  }
  const ruleId =
    prog === "node" ? "unknown.node-command" : "unknown.python-command";
  const reasonCode = prog === "node" ? "NODE_COMMAND" : "PYTHON_COMMAND";
  if (segment.positionals.length > 0 || segment.params.length > 0) {
    let start = Number.POSITIVE_INFINITY;
    let end = 0;
    for (const item of segment.items) {
      const span = itemSpan(item);
      const s = span.startByte;
      const e = span.endByte;
      if (s < start) start = s;
      if (e > end) end = e;
      if (item.type === "token") item.token.used = true;
    }
    const message = `${prog} runs a script whose side effects are not modelled`;
    collector.addUnknown(
      ruleId,
      message,
      spanFromBytes(collector.commandText, start, end),
      reasonCode,
      message,
    );
    return;
  }
  const message = `${prog} started without a script; its side effects are unknown`;
  collector.addUnknown(
    ruleId,
    message,
    collector.commandSpanFor(segment),
    reasonCode,
    message,
  );
}

function handlePackageManager(
  collector: Collector,
  segment: Segment,
  prog: string,
): void {
  const nameSpan = segment.nameSpan ?? segment.event.span;
  collector.addEffect({
    kind: "EXEC",
    target: segment.nameRaw,
    targetKind: "process",
    scope: "exact",
    certainty: "known",
    outsideWorkspace: null,
    sourceSpan: nameSpan,
    ruleId: `native.${prog}.exec`,
    reason: `starts the ${prog} process`,
  });
  const ruleId = `unknown.${prog}-command`;
  const reasonCode = `${prog.toUpperCase()}_COMMAND`;
  const message = `${prog} runs a package command whose side effects are not modelled`;
  if (segment.positionals.length > 0 || segment.params.length > 0) {
    let start = Number.POSITIVE_INFINITY;
    let end = 0;
    for (const item of segment.items) {
      const span = itemSpan(item);
      const s = span.startByte;
      const e = span.endByte;
      if (s < start) start = s;
      if (e > end) end = e;
      if (item.type === "token") item.token.used = true;
    }
    collector.addUnknown(
      ruleId,
      message,
      spanFromBytes(collector.commandText, start, end),
      reasonCode,
      message,
    );
    return;
  }
  collector.addUnknown(
    ruleId,
    message,
    collector.commandSpanFor(segment),
    reasonCode,
    message,
  );
}

/* ------------------------------------------------------------------ */
/* Redirections                                                        */
/* ------------------------------------------------------------------ */

function handleRedirections(collector: Collector, segment: Segment): void {
  for (const redir of segment.redirections) {
    if (redir.operator.includes("&")) continue; // `2>&1`: stream merge
    if (redir.target === "" || redir.targetSpan === null) {
      if (/^\d*(?:>>|>|<)/.test(redir.operator)) {
        const message =
          "a redirection has no readable target; the file cannot be determined";
        collector.addUnknown(
          "unknown.redirect-target",
          message,
          redir.span,
          "REDIRECT_TARGET",
          message,
        );
      }
      continue;
    }
    const isInput = /^\d*</.test(redir.operator);
    const unwrapped = unwrapQuoted(redir.target);
    const token: Token = {
      text: unwrapped.text,
      span: redir.targetSpan,
      source: "argument",
      verbatim: unwrapped.verbatim,
      used: false,
    };
    const resolved = collector.resolveOrUnknown(token, isInput ? "read" : "write");
    if (resolved === null) continue;
    collector.addEffect({
      kind: isInput ? "READ" : "WRITE",
      target: resolved.displayTarget,
      targetKind: resolved.targetKind,
      scope: resolved.scope,
      certainty: resolved.certainty,
      outsideWorkspace: resolved.outsideWorkspace,
      sourceSpan: token.span,
      ruleId: isInput ? "pwsh.redirect.read" : "pwsh.redirect.write",
      reason: isInput
        ? `input redirection reads ${resolved.displayTarget}`
        : `output redirection writes ${resolved.displayTarget}`,
    });
  }
}

/* ------------------------------------------------------------------ */
/* Segment dispatch + phase-2 scan                                     */
/* ------------------------------------------------------------------ */

/**
 * -WhatIf / -Confirm gate (fail-closed). A -WhatIf run only previews:
 * nothing is executed, so no effect is emitted and an UNKNOWN records
 * the preview. -Confirm leaves the effect to interactive confirmation,
 * which static analysis cannot resolve, so it is UNKNOWN too. Applies
 * to every modelled cmdlet (the switches are common parameters, so
 * their presence means the stated effect may not happen); native
 * programs such as git have no such switches and are unaffected.
 * Returns true when the gate fired (the caller then skips dispatch);
 * redirections are still handled by the caller, as the shell performs
 * them regardless of the cmdlet.
 */
function previewGate(collector: Collector, segment: Segment): boolean {
  if (
    !Object.prototype.hasOwnProperty.call(PARAM_TABLES, segment.nameNorm)
  ) {
    return false;
  }
  const param = segment.params.find(
    (p) => p.name === "whatif" || p.name === "confirm",
  );
  if (param === undefined) return false;
  const isWhatIf = param.name === "whatif";
  const message = isWhatIf
    ? "-WhatIf only previews the change; nothing is executed, so the effect cannot be reported"
    : "-Confirm leaves the effect to interactive confirmation, so whether it happens cannot be determined statically";
  collector.addUnknown(
    isWhatIf ? "unknown.whatif-preview" : "unknown.confirm-required",
    message,
    param.paramSpan,
    isWhatIf ? "WHATIF_PREVIEW" : "CONFIRM_REQUIRED",
    message,
  );
  return true;
}

function processSegment(collector: Collector, segment: Segment): void {
  bindParams(collector, segment);
  const reason = segment.event.reason;
  if (reason === DYNAMIC_REASONS.invokeExpression) {
    handleInvokeExpression(collector, segment);
  } else if (reason === DYNAMIC_REASONS.encodedCommand) {
    if (segment.nameNorm === "powershell" || segment.nameNorm === "pwsh") {
      handlePowershellNative(collector, segment);
    } else {
      const message =
        "-EncodedCommand content is not decoded; its side effects are unknown";
      collector.addUnknown(
        "unknown.encoded-command",
        "-EncodedCommand content is not decoded or executed; its side effects are unknown",
        collector.commandSpanFor(segment),
        "ENCODED_COMMAND",
        message,
      );
    }
  } else if (reason === DYNAMIC_REASONS.dynamicInvocation) {
    const span = segment.nameSpan ?? segment.event.span;
    const nameText = segment.nameRaw;
    const message =
      `the call operator target ${nameText} is a variable, so the invoked command is unknown`;
    collector.addUnknown(
      "unknown.dynamic-call",
      message,
      span,
      "DYNAMIC_CALL",
      message,
    );
  } else if (reason === DYNAMIC_REASONS.unknownCommand) {
    handleUnknownCommand(collector, segment);
  } else if (segment.nameNorm === "") {
    handleEmptyCommand(collector, segment);
  } else if (previewGate(collector, segment)) {
    // -WhatIf / -Confirm: no effect is produced; the UNKNOWN is
    // already recorded, so there is nothing to dispatch.
  } else {
    switch (segment.nameNorm) {
      case "set-location":
        handleSetLocation(collector, segment);
        break;
      case "get-location":
        handleGetLocation(collector, segment);
        break;
      case "get-content":
        handleGetContent(collector, segment);
        break;
      case "get-childitem":
        handleGetChildItem(collector, segment);
        break;
      case "test-path":
        handleTestPath(collector, segment);
        break;
      case "set-content":
        handleSetAddContent(collector, segment, false);
        break;
      case "add-content":
        handleSetAddContent(collector, segment, true);
        break;
      case "out-file":
        handleOutFile(collector, segment);
        break;
      case "export-csv":
        handleExportCsv(collector, segment);
        break;
      case "remove-item":
        handleRemoveItem(collector, segment);
        break;
      case "copy-item":
        handleCopyMove(collector, segment, false);
        break;
      case "move-item":
        handleCopyMove(collector, segment, true);
        break;
      case "new-item":
        handleNewItem(collector, segment);
        break;
      case "invoke-webrequest":
        handleInvokeWeb(collector, segment, false);
        break;
      case "invoke-restmethod":
        handleInvokeWeb(collector, segment, true);
        break;
      case "start-process":
        handleStartProcess(collector, segment);
        break;
      case "invoke-expression":
        handleInvokeExpression(collector, segment);
        break;
      case "where-object":
      case "sort-object":
        break; // filtering only: no effect of its own
      case "git":
        handleGit(collector, segment);
        break;
      case "powershell":
      case "pwsh":
        handlePowershellNative(collector, segment);
        break;
      case "python":
      case "python3":
        handleInterpreter(collector, segment, segment.nameNorm);
        break;
      case "node":
        handleInterpreter(collector, segment, "node");
        break;
      case "npm":
      case "pnpm":
      case "yarn":
      case "pip":
        handlePackageManager(collector, segment, segment.nameNorm);
        break;
      default:
        handleUnknownCommand(collector, segment);
        break;
    }
  }
  handleRedirections(collector, segment);
}

/** UNKNOWN for one dynamic / unmodelled parser event (phase 2). */
function unknownForEvent(
  collector: Collector,
  event: PwshEvent,
): void {
  const mapping: Record<
    string,
    { ruleId: string; reasonCode: string; message: string }
  > = {
    [DYNAMIC_REASONS.scriptBlock]: {
      ruleId: "unknown.script-block",
      reasonCode: "SCRIPT_BLOCK",
      message: "a script block is not modelled; its side effects are unknown",
    },
    [DYNAMIC_REASONS.subExpression]: {
      ruleId: "unknown.sub-expression",
      reasonCode: "SUB_EXPRESSION",
      message:
        "a sub-expression $(...) is not modelled; its value cannot be determined statically",
    },
    [DYNAMIC_REASONS.assignment]: {
      ruleId: "unknown.assignment",
      reasonCode: "ASSIGNMENT",
      message: "an assignment is not modelled; its side effects are unknown",
    },
    "parse-error": {
      ruleId: "unknown.parse-error",
      reasonCode: "PARSE_ERROR",
      message: "parse error; the affected range cannot be analysed reliably",
    },
    "unmodelled-node-type": {
      ruleId: "unknown.unmodelled-node",
      reasonCode: "UNMODELLED_NODE",
      message:
        "an unmodelled syntax node is present; its side effects are unknown",
    },
    [DYNAMIC_REASONS.encodedCommand]: {
      ruleId: "unknown.encoded-command",
      reasonCode: "ENCODED_COMMAND",
      message: "-EncodedCommand content is not decoded; its side effects are unknown",
    },
    [DYNAMIC_REASONS.invokeExpression]: {
      ruleId: "unknown.invoke-expression",
      reasonCode: "INVOKE_EXPRESSION",
      message:
        "Invoke-Expression runs a dynamically built string whose side effects are unknown",
    },
    [DYNAMIC_REASONS.dynamicInvocation]: {
      ruleId: "unknown.dynamic-call",
      reasonCode: "DYNAMIC_CALL",
      message:
        "the call operator target is a variable, so the invoked command is unknown",
    },
    [DYNAMIC_REASONS.unknownCommand]: {
      ruleId: "unknown.unknown-command",
      reasonCode: "UNKNOWN_COMMAND",
      message: "an unknown command or alias is not in the modelled subset",
    },
  };
  const entry =
    mapping[event.reason ?? ""] ?? mapping["unmodelled-node-type"];
  collector.addUnknown(
    entry.ruleId,
    entry.message,
    event.span,
    entry.reasonCode,
    entry.message,
  );
}

/**
 * Phase 2: every dynamic / unmodelled event the per-command handlers
 * did not already account for becomes an UNKNOWN. Events strictly
 * inside a consumed token span are parser artefacts of that token
 * (a variable inside a string, the parts of a bareword); a token
 * that was resolved already recorded its outcome, so it is skipped;
 * a dynamic token that was never resolved (e.g. `$(...)` as a
 * `-Value`) is reported here.
 */
function scanDynamicEvents(
  collector: Collector,
  result: PwshParseResult,
  allTokens: Token[],
): void {
  for (const event of result.events) {
    if (!event.dynamic && !event.unmodeled) continue;
    if (event.kind === "command") continue;
    if (event.grammarType === "verbatim_string_characters") continue;
    let insideToken = false;
    let equalToken: Token | undefined;
    for (const token of allTokens) {
      if (spanStrictlyInside(event.span, token.span)) {
        insideToken = true;
        break;
      }
      if (spansEqual(event.span, token.span)) equalToken = token;
    }
    if (insideToken) continue;
    if (equalToken !== undefined && equalToken.used) continue;
    unknownForEvent(collector, event);
  }
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

function parseErrorMessage(
  command: string,
  result: PwshParseResult,
): string {
  if (result.events.some((e) => e.reason === "command-too-large")) {
    return "command exceeds the 64 KiB input limit; it was not parsed";
  }
  const opens = (command.match(/\{/g) ?? []).length;
  const closes = (command.match(/\}/g) ?? []).length;
  if (opens > closes) {
    return "unclosed script block; the command boundary cannot be recovered";
  }
  return "the command could not be parsed; the command boundary cannot be recovered";
}

/**
 * Analyse one PowerShell command string (T008 calls this per pwsh
 * input). Pure and deterministic: the same input always yields the
 * same effects. Never runs the command. An input over 64 KiB is a
 * parse error (the parser reports it; a thrown RangeError is caught
 * and mapped the same way).
 */
export async function analyzePowershell(
  input: PwshRuleInput,
): Promise<PwshRuleResult> {
  if (typeof input.command !== "string") {
    throw new TypeError("analyzePowershell expects a string command");
  }
  const { command } = input;
  let result: PwshParseResult;
  try {
    result = await parsePowershell(command);
  } catch (err) {
    const message =
      err instanceof RangeError
        ? "command exceeds the 64 KiB input limit; it was not parsed"
        : "the command could not be parsed; the command boundary cannot be recovered";
    return {
      effects: [],
      unknowns: [
        { reasonCode: "PARSE_ERROR", message, sourceSpan: wholeSpan(command) },
      ],
      isParseError: true,
    };
  }
  if (result.isParseError) {
    return {
      effects: [],
      unknowns: [
        {
          reasonCode: "PARSE_ERROR",
          message: parseErrorMessage(command, result),
          sourceSpan: wholeSpan(command),
        },
      ],
      isParseError: true,
    };
  }

  const collector = new Collector(
    command,
    input.cwd,
    input.platform,
    input.variables,
  );
  const { segments, allTokens } = buildSegments(result, command);
  for (const segment of segments) {
    if (segment.index > 0) {
      if (
        segment.separatorBefore.includes("&&") ||
        segment.separatorBefore.includes("||")
      ) {
        // A cwd update before a conditional chain is conditional
        // itself: later relative paths are unreliable until an
        // absolute Set-Location resets the cwd.
        if (collector.sawCd) {
          collector.cwd = markCwdUnreliable(collector.cwd);
          collector.sawCd = false;
        }
      }
      if (segment.separatorBefore.includes(";")) collector.sawCd = false;
    }
    processSegment(collector, segment);
  }
  scanDynamicEvents(collector, result, allTokens);

  const sorted = [...collector.effects];
  // Effects stay in emission order: commands in source order, and
  // within one command the rule's logical order (READ → WRITE →
  // DELETE). A pure span sort would contradict the frozen Oracle:
  // SF-P-09 lists the Move-Item DELETE (span 10–23, shared with the
  // READ) after the WRITE (span 24–41), and SF-P-19 lists the git
  // READ before the EXEC although both share the name span 0–3.
  // Emission order is deterministic and matches the Oracle exactly.
  const effects: EffectRecord[] = sorted.map((effect, index) => ({
    ...effect,
    id: `e${index + 1}`,
  }));
  const unknowns = [...collector.unknowns].sort(
    (a, b) =>
      a.sourceSpan.startByte - b.sourceSpan.startByte ||
      a.sourceSpan.endByte - b.sourceSpan.endByte,
  );
  return { effects, unknowns, isParseError: false };
}

/* ------------------------------------------------------------------ */
/* Rule table (cmdlet rule-mapping evidence)                           */
/* ------------------------------------------------------------------ */

/**
 * Every ruleId this module can emit, mapped to its cmdlet and effect
 * kind. `pwsh.*` ids are the PowerShell cmdlet rules (book §6.5),
 * `native.*` ids are the minimal shared native-program rules, and
 * `unknown.*` ids are the fail-closed unknowns. T008 and the fixture
 * tests use this table as the cmdlet rule-mapping evidence.
 */
export const PWSH_RULES: Readonly<Record<string, PwshRuleEntry>> = {
  "pwsh.get-content.read": {
    cmdlet: "Get-Content",
    kind: "READ",
    description: "reads the -Path file (every -Path positional)",
  },
  // Target kind is a lexical extension heuristic (see the module
  // header): `.\my.dir`, `.\README` and `.\.gitignore` are known
  // mislabels, pinned by tests as limitations, not correct semantics.
  "pwsh.get-childitem.read": {
    cmdlet: "Get-ChildItem",
    kind: "READ",
    description: "reads the -Path directory (or matching files)",
  },
  "pwsh.test-path.read": {
    cmdlet: "Test-Path",
    kind: "READ",
    description: "reads the -Path metadata",
  },
  "pwsh.get-location.read": {
    cmdlet: "Get-Location",
    kind: "READ",
    description: "reads the current working directory",
  },
  "pwsh.set-content.write": {
    cmdlet: "Set-Content",
    kind: "WRITE",
    description: "writes the -Path file",
  },
  "pwsh.add-content.write": {
    cmdlet: "Add-Content",
    kind: "WRITE",
    description: "appends to the -Path file",
  },
  "pwsh.out-file.write": {
    cmdlet: "Out-File",
    kind: "WRITE",
    description: "writes the -FilePath file",
  },
  "pwsh.export-csv.write": {
    cmdlet: "Export-Csv",
    kind: "WRITE",
    description: "writes the -Path CSV file",
  },
  "pwsh.remove-item.delete": {
    cmdlet: "Remove-Item",
    kind: "DELETE",
    description: "deletes the -Path file, pattern, or (-Recurse) subtree",
  },
  "pwsh.copy-item.read": {
    cmdlet: "Copy-Item",
    kind: "READ",
    description: "reads the -Path source file(s)",
  },
  "pwsh.copy-item.write": {
    cmdlet: "Copy-Item",
    kind: "WRITE",
    description: "writes the -Destination file(s)",
  },
  "pwsh.move-item.read": {
    cmdlet: "Move-Item",
    kind: "READ",
    description: "reads the -Path source file(s)",
  },
  "pwsh.move-item.write": {
    cmdlet: "Move-Item",
    kind: "WRITE",
    description: "writes the -Destination file(s)",
  },
  "pwsh.move-item.delete": {
    cmdlet: "Move-Item",
    kind: "DELETE",
    description: "removes the -Path source file(s)",
  },
  "pwsh.new-item.write": {
    cmdlet: "New-Item",
    kind: "WRITE",
    description: "creates the -Path item (needs -ItemType File/Directory)",
  },
  "pwsh.invoke-webrequest.network": {
    cmdlet: "Invoke-WebRequest",
    kind: "NETWORK",
    description: "fetches the -Uri target",
  },
  "pwsh.invoke-webrequest.write": {
    cmdlet: "Invoke-WebRequest",
    kind: "WRITE",
    description: "writes the -OutFile file",
  },
  "pwsh.invoke-webrequest.read": {
    cmdlet: "Invoke-WebRequest",
    kind: "READ",
    description: "reads the -InFile upload file",
  },
  "pwsh.invoke-restmethod.network": {
    cmdlet: "Invoke-RestMethod",
    kind: "NETWORK",
    description: "fetches the -Uri target",
  },
  "pwsh.invoke-restmethod.write": {
    cmdlet: "Invoke-RestMethod",
    kind: "WRITE",
    description: "writes the -OutFile file",
  },
  "pwsh.invoke-restmethod.read": {
    cmdlet: "Invoke-RestMethod",
    kind: "READ",
    description: "reads the -InFile upload file",
  },
  "pwsh.start-process.exec": {
    cmdlet: "Start-Process",
    kind: "EXEC",
    description: "starts the -FilePath program",
  },
  "pwsh.invoke-expression.exec": {
    cmdlet: "Invoke-Expression",
    kind: "EXEC",
    description: "starts the Invoke-Expression evaluation",
  },
  "pwsh.exec": {
    cmdlet: "powershell / pwsh",
    kind: "EXEC",
    description: "starts a powershell / pwsh process",
  },
  "pwsh.redirect.write": {
    cmdlet: "redirection",
    kind: "WRITE",
    description: "writes the `>` / `>>` / `2>` target file",
  },
  "pwsh.redirect.read": {
    cmdlet: "redirection",
    kind: "READ",
    description: "reads the `<` input file",
  },
  "native.git.read": {
    cmdlet: "git",
    kind: "READ",
    description: "git status/diff/log/show reads the working tree",
  },
  "native.git.exec": {
    cmdlet: "git",
    kind: "EXEC",
    description: "starts the git process",
  },
  "native.git.network": {
    cmdlet: "git",
    kind: "NETWORK",
    description: "git clone/fetch/pull/push contacts the remote URL",
  },
  "native.git.write": {
    cmdlet: "git",
    kind: "WRITE",
    description: "git clone writes the destination directory",
  },
  "native.npm.exec": {
    cmdlet: "npm",
    kind: "EXEC",
    description: "starts the npm process",
  },
  "native.pnpm.exec": {
    cmdlet: "pnpm",
    kind: "EXEC",
    description: "starts the pnpm process",
  },
  "native.yarn.exec": {
    cmdlet: "yarn",
    kind: "EXEC",
    description: "starts the yarn process",
  },
  "native.pip.exec": {
    cmdlet: "pip",
    kind: "EXEC",
    description: "starts the pip process",
  },
  "native.python.exec": {
    cmdlet: "python",
    kind: "EXEC",
    description: "starts the python process",
  },
  "native.python3.exec": {
    cmdlet: "python3",
    kind: "EXEC",
    description: "starts the python3 process",
  },
  "native.node.exec": {
    cmdlet: "node",
    kind: "EXEC",
    description: "starts the node process",
  },
  "unknown.invoke-expression": {
    cmdlet: "Invoke-Expression",
    kind: "UNKNOWN",
    description: "dynamically built string: side effects unknown",
  },
  "unknown.start-process-args": {
    cmdlet: "Start-Process",
    kind: "UNKNOWN",
    description: "started program's side effects unknown",
  },
  "unknown.encoded-command": {
    cmdlet: "powershell / pwsh",
    kind: "UNKNOWN",
    description: "-EncodedCommand content is not decoded",
  },
  "unknown.powershell-command": {
    cmdlet: "powershell / pwsh",
    kind: "UNKNOWN",
    description: "-Command script string is not analysed",
  },
  "unknown.powershell-file": {
    cmdlet: "powershell / pwsh",
    kind: "UNKNOWN",
    description: "-File script is not analysed",
  },
  "unknown.powershell-args": {
    cmdlet: "powershell / pwsh",
    kind: "UNKNOWN",
    description: "powershell arguments are not modelled",
  },
  "unknown.dynamic-call": {
    cmdlet: "call operator",
    kind: "UNKNOWN",
    description: "`& $var` invokes an unknown command",
  },
  "unknown.unknown-command": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "unknown command or alias is not in the modelled subset",
  },
  "unknown.empty-command": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "a command with no name cannot be analysed",
  },
  "unknown.unresolved-variable": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "a variable is not in the snapshot",
  },
  "unknown.dynamic-expression": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "a dynamic construct cannot be evaluated statically",
  },
  "unknown.unknown-cwd": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "the cwd is unknown, so a relative path cannot resolve",
  },
  "unknown.pipeline-cd": {
    cmdlet: "Set-Location",
    kind: "UNKNOWN",
    description:
      "Set-Location in a pipeline does not update the parent shell cwd",
  },
  "unknown.invalid-path": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "the path is not usable in this flavour",
  },
  "unknown.unresolved-tilde": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "tilde expansion needs a home directory",
  },
  "unknown.dotdot-target": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "a `..`-final path has an unreliable target kind (F-09)",
  },
  "unknown.literal-dollar": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "a literal `$` in a single-quoted string (F-12)",
  },
  "unknown.script-block": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "a script block is not modelled",
  },
  "unknown.sub-expression": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "a `$(...)` sub-expression is not modelled",
  },
  "unknown.assignment": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "an assignment is not modelled",
  },
  "unknown.parse-error": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "a parse error range cannot be analysed reliably",
  },
  "unknown.unmodelled-node": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "an unmodelled syntax node is present",
  },
  "unknown.unmodelled-parameter": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "a parameter is not modelled for this cmdlet",
  },
  "unknown.extra-argument": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "an unexpected positional argument is not modelled",
  },
  "unknown.new-item-type": {
    cmdlet: "New-Item",
    kind: "UNKNOWN",
    description: "-ItemType is missing or not File/Directory",
  },
  "unknown.missing-path": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "no path argument was given",
  },
  "unknown.missing-destination": {
    cmdlet: "Copy-Item / Move-Item",
    kind: "UNKNOWN",
    description: "no destination argument was given",
  },
  "unknown.missing-url": {
    cmdlet: "Invoke-WebRequest / git",
    kind: "UNKNOWN",
    description: "no URL argument was given",
  },
  "unknown.missing-program": {
    cmdlet: "Start-Process",
    kind: "UNKNOWN",
    description: "no program argument was given",
  },
  "unknown.git-remote": {
    cmdlet: "git",
    kind: "UNKNOWN",
    description: "fetch/pull/push remote URL is not visible",
  },
  "unknown.git-subcommand": {
    cmdlet: "git",
    kind: "UNKNOWN",
    description: "a git subcommand is not in the modelled subset",
  },
  "unknown.git-path": {
    cmdlet: "git",
    kind: "UNKNOWN",
    description: "a path argument to a read-only git subcommand is not modelled",
  },
  "unknown.whatif-preview": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "-WhatIf only previews; no effect is produced",
  },
  "unknown.confirm-required": {
    cmdlet: "(any)",
    kind: "UNKNOWN",
    description: "-Confirm leaves the effect to interactive confirmation",
  },
  "unknown.npm-command": {
    cmdlet: "npm",
    kind: "UNKNOWN",
    description: "an npm invocation is not modelled",
  },
  "unknown.pnpm-command": {
    cmdlet: "pnpm",
    kind: "UNKNOWN",
    description: "a pnpm invocation is not modelled",
  },
  "unknown.yarn-command": {
    cmdlet: "yarn",
    kind: "UNKNOWN",
    description: "a yarn invocation is not modelled",
  },
  "unknown.pip-command": {
    cmdlet: "pip",
    kind: "UNKNOWN",
    description: "a pip invocation is not modelled",
  },
  "unknown.python-command": {
    cmdlet: "python / python3",
    kind: "UNKNOWN",
    description: "a python invocation is not modelled",
  },
  "unknown.node-command": {
    cmdlet: "node",
    kind: "UNKNOWN",
    description: "a node invocation is not modelled",
  },
  "unknown.interpreter-code": {
    cmdlet: "python / node",
    kind: "UNKNOWN",
    description: "`-c` / `-e` inline code is not analysed",
  },
  "unknown.redirect-target": {
    cmdlet: "redirection",
    kind: "UNKNOWN",
    description: "a redirection has no readable target",
  },
  "unknown.invalid-url": {
    cmdlet: "Invoke-WebRequest / git",
    kind: "UNKNOWN",
    description: "the URL value is not an absolute URL",
  },
};
