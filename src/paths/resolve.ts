/**
 * P036 ShellFootprint — lexical cwd / path resolver (T005).
 *
 * Source of truth: PROJECT_BOOK.md §6.3 / §6.4 and
 * IMPLEMENTATION_PLAN.md §5.4 / §5.5 (SPEC_VERSION 1.0.0).
 *
 * Rules implemented here:
 * - Lexical normalisation only. No filesystem access of any kind:
 *   no existence checks, no symlink resolution, no directory listing,
 *   no glob expansion. Glob text is kept as a pattern.
 * - Bash always uses the POSIX flavour. PowerShell uses the flavour
 *   selected by the caller's explicit `platform`.
 * - Relative paths are resolved against the current static cwd.
 *   A resolved path that lexically escapes the initial workspace root
 *   is marked `outsideWorkspace: true` — a boundary hint only, never
 *   a verdict of malice.
 * - `displayTarget` is the form T006–T008 put into an `EffectRecord`:
 *   for a relative input it is the path relative to the initial
 *   workspace root (so `../outside` stays `../outside`, matching the
 *   frozen oracle); for an absolute input it is the normalised
 *   absolute path. The `absolute` field always holds the normalised
 *   absolute form.
 * - Anything that cannot be resolved statically is UNKNOWN, never a
 *   guess: unresolved variables, dynamic constructs, an unknown cwd,
 *   a drive-relative Windows path, a bare UNC server name, an
 *   unquoted variable expansion that would split into several words,
 *   or an empty path.
 * - Variable values never appear in a message or a reason string here;
 *   only variable names are reported (see variables.ts).
 */

import type { PlatformKind, ShellKind } from "../core/types";
import {
  containsDynamicConstruct,
  createVariableSnapshot,
  expandVariables,
  lookupVariable,
  type VariableSnapshot,
} from "./variables";

/** Path flavour. Bash is always POSIX; PowerShell follows `platform`. */
export type PathFlavor = PlatformKind;

export type PathUnknownReason =
  | "UNRESOLVED_VARIABLE"
  | "DYNAMIC_EXPRESSION"
  | "UNKNOWN_CWD"
  | "INVALID_PATH"
  | "UNRESOLVED_TILDE"
  | "UNQUOTED_WORD_SPLIT"
  | "LITERAL_DOLLAR";

/** Message for a literal `$` in single-quoted text (T005 F-12). Shared with the Bash rules layer, which emits the same UNKNOWN before resolving; mirrors the PowerShell engine's wording. */
export const LITERAL_DOLLAR_MESSAGE =
  "a literal '$' in a single-quoted string cannot be resolved through " +
  "the variable snapshot (T005 F-12); the path is not guessed";

/** A path that was resolved lexically against a known cwd. */
export interface ResolvedPath {
  status: "resolved";
  /** Normalised absolute path in the flavour's separator style. */
  absolute: string;
  /** Target string for an EffectRecord (see module header). */
  displayTarget: string;
  /** Lexically outside the initial workspace root (null if no root). */
  outsideWorkspace: boolean | null;
  /** True when the (expanded) path contains an unescaped glob metachar. */
  isPattern: boolean;
  /** Suggested target kind for an EffectRecord (rules may refine it). */
  targetKind: "file" | "directory" | "pattern";
  /** Suggested scope for an EffectRecord (rules may refine it). */
  scope: "exact" | "directory" | "pattern";
  /** Suggested certainty: `possible` for patterns, else `known`. */
  certainty: "known" | "possible";
  /** True when the (expanded) input path was relative. */
  wasRelative: boolean;
  flavor: PathFlavor;
}

/** A path that could not be resolved statically (fail-closed). */
export interface UnknownPath {
  status: "unknown";
  reasonCode: PathUnknownReason;
  /** Human-readable reason. Contains no variable values. */
  message: string;
  /** Names of the unresolved variables, if that is the reason. */
  unresolvedNames: string[];
}

/** Result of resolving one raw path argument. */
export type PathResolution = ResolvedPath | UnknownPath;

/**
 * Static cwd state. `workspaceRoot` is the initial cwd and never moves:
 * `cd` updates `cwd` only. When the cwd becomes indeterminate the state
 * keeps the workspace root so absolute paths can still be resolved and
 * `outsideWorkspace` can still be computed for them.
 */
export type CwdState =
  | {
      status: "known";
      /** Current static cwd, normalised absolute. */
      cwd: string;
      /** Initial cwd, normalised absolute. The workspace boundary. */
      workspaceRoot: string;
      platform: PlatformKind;
    }
  | {
      status: "unknown";
      /** Initial cwd when it was a valid absolute path, else null. */
      workspaceRoot: string | null;
      platform: PlatformKind;
    };

/** Separator used by a flavour. */
export function separatorFor(flavor: PathFlavor): "/" | "\\" {
  return flavor === "windows" ? "\\" : "/";
}

/**
 * True when the text contains an unescaped glob metacharacter.
 * In the POSIX flavour a backslash escapes the next character; in the
 * Windows flavour the backslash is a separator, so `tmp\*.log` is a
 * glob (`*` is not escaped by the preceding separator).
 */
export function isGlobPattern(text: string, flavor: PathFlavor = "posix"): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (flavor === "posix" && ch === "\\" && i + 1 < text.length) {
      i += 1; // escaped character: not a metacharacter
      continue;
    }
    if (ch === "*" || ch === "?" || ch === "[") return true;
  }
  return false;
}

/**
 * Private-use sentinels for POSIX backslash escapes in unquoted Bash
 * text (T013-FIX-01, P2-02). A backslash in an unquoted word quotes
 * the next character: `\*` is a literal `*` (not a glob), `\$` is a
 * literal `$` (not a variable reference), `\ ` is a literal space.
 * Encoding each escaped character as a single private-use code point
 * BEFORE variable expansion keeps the two provenances apart: escapes
 * from the raw text are decoded back at the end, while backslashes
 * inside snapshot values (substituted verbatim, never re-processed)
 * are left untouched. The glob/tilde checks then see sentinels (not
 * metacharacters) for escaped characters and the real characters for
 * expansion results — the shell's rule: unquoted expansion results DO
 * glob, quoted/escaped characters do NOT.
 *
 * A raw private-use character in the input would be decoded as the
 * corresponding literal (a negligible collision: PUA code points do
 * not occur in real commands or snapshot values).
 */
const ESCAPED_STAR = "\uE001";
const ESCAPED_QUESTION = "\uE002";
const ESCAPED_BRACKET = "\uE003";
const ESCAPED_SPACE = "\uE004";
const ESCAPED_BACKSLASH = "\uE005";
const ESCAPED_DOLLAR = "\uE006";
const ESCAPED_TILDE = "\uE007";
const ESCAPED_SQUOTE = "\uE008";
const ESCAPED_DQUOTE = "\uE009";
const ESCAPED_BACKTICK = "\uE00A";

const ESCAPE_SENTINELS: Readonly<Record<string, string>> = {
  "*": ESCAPED_STAR,
  "?": ESCAPED_QUESTION,
  "[": ESCAPED_BRACKET,
  " ": ESCAPED_SPACE,
  "\\": ESCAPED_BACKSLASH,
  $: ESCAPED_DOLLAR,
  "~": ESCAPED_TILDE,
  "'": ESCAPED_SQUOTE,
  '"': ESCAPED_DQUOTE,
};

const SENTINEL_LITERALS: Readonly<Record<string, string>> = {
  [ESCAPED_STAR]: "*",
  [ESCAPED_QUESTION]: "?",
  [ESCAPED_BRACKET]: "[",
  [ESCAPED_SPACE]: " ",
  [ESCAPED_BACKSLASH]: "\\",
  [ESCAPED_DOLLAR]: "$",
  [ESCAPED_TILDE]: "~",
  [ESCAPED_SQUOTE]: "'",
  [ESCAPED_DQUOTE]: '"',
  [ESCAPED_BACKTICK]: "`",
};

/**
 * Double-quote escape table for {@link encodeDoubleQuotedEscapes}
 * (T013-FIX-01 FIX1, review P1-2). Inside double quotes only `$`,
 * `` ` ``, `"`, `\` and a newline are special after a backslash; any
 * other `\X` keeps the backslash (POSIX: `"\q"` is the two characters
 * `\q`, not `q`). Each special escape is sentinel-encoded so
 * `expandVariables` never sees the `$` / backtick as a live reference
 * or substitution, and decoded back at the end.
 */
const DOUBLE_QUOTE_SENTINELS: Readonly<Record<string, string>> = {
  $: ESCAPED_DOLLAR,
  "`": ESCAPED_BACKTICK,
  '"': ESCAPED_DQUOTE,
  "\\": ESCAPED_BACKSLASH,
};

/**
 * Encode POSIX backslash escapes in `text` as sentinels (single
 * left-to-right pass, so `\\` consumes as one escaped backslash). A
 * backslash before any other character drops the backslash and keeps
 * the character (correct for `/`, `.` and ordinary letters, which
 * the resolver interprets the same way with or without it). A
 * trailing lone `\` is left as-is. Exported for the Bash rules
 * layer, whose cd failure diagnosis must expand the same encoded
 * text `applyCd` expands (an escaped `\$` is not a variable
 * reference there either).
 */
export function encodePosixEscapes(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (ch === "\\" && i + 1 < text.length) {
      const next = text[i + 1] as string;
      const sentinel = ESCAPE_SENTINELS[next];
      out += sentinel !== undefined ? sentinel : next;
      i += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

/** Decode the sentinels produced by {@link encodePosixEscapes} (and {@link encodeDoubleQuotedEscapes}) back to literal characters. */
function decodePosixEscapes(text: string): string {
  let out = "";
  for (const ch of text) {
    out += SENTINEL_LITERALS[ch] ?? ch;
  }
  return out;
}

/**
 * Encode double-quoted backslash escapes in `text` as sentinels
 * (T013-FIX-01 FIX1, review P1-2): `\$` is a literal `$` (not a
 * variable reference), `` \` `` a literal backtick (not command
 * substitution), `\"` a literal `"`, `\\` a literal `\`, and a
 * backslash-newline (line continuation) drops both characters. Any
 * other `\X` keeps the backslash — inside double quotes only the
 * four characters above (plus newline) are special. A trailing lone
 * `\` is left as-is.
 */
export function encodeDoubleQuotedEscapes(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (ch === "\\" && i + 1 < text.length) {
      const next = text[i + 1] as string;
      if (next === "\n") {
        i += 1; // line continuation: both characters vanish
        continue;
      }
      const sentinel = DOUBLE_QUOTE_SENTINELS[next];
      if (sentinel !== undefined) {
        out += sentinel;
        i += 1;
      } else {
        out += ch;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

/** True when the raw text ends in a flavour separator (or `/.` / `/.`). */
export function hasTrailingSeparator(raw: string, flavor: PathFlavor): boolean {
  if (raw.length === 0) return false;
  const last = raw[raw.length - 1];
  if (flavor === "windows") return last === "\\" || last === "/";
  return last === "/";
}

/**
 * True when the text is a tilde form: `~`, `~/...`, `~\...`,
 * `~user/...`, `~+...` or `~-...`. A leading `~` always starts a
 * tilde expansion — the shell would look up a home directory that is
 * not in the variable snapshot, so the path is indeterminate. Only a
 * leading `~` counts; `foo/~bar` is a literal relative component.
 */
export function isTildePath(text: string): boolean {
  return text.startsWith("~");
}

function splitComponents(path: string, flavor: PathFlavor): string[] {
  const sep = separatorFor(flavor);
  return path.split(sep).filter((part) => part !== "");
}

/**
 * Lexically normalise a component list, resolving `.` and `..`.
 * `allowEscape` keeps leading `..` segments (relative paths);
 * otherwise `..` at the root is dropped (absolute paths clamp).
 */
function normaliseComponents(
  parts: string[],
  allowEscape: boolean,
): string[] {
  const out: string[] = [];
  for (const part of parts) {
    if (part === ".") continue;
    if (part === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") {
        out.pop();
      } else if (allowEscape) {
        out.push("..");
      }
      continue;
    }
    out.push(part);
  }
  return out;
}

interface ParsedWindows {
  kind: "unc" | "drive-absolute" | "rooted" | "drive-relative" | "relative";
  /** `\\server\share` for UNC, `C:` for drive forms, null otherwise. */
  root: string | null;
  /** Path body after the root, still in backslash form. */
  body: string;
}

function parseWindows(raw: string): ParsedWindows {
  const text = raw.replaceAll("/", "\\");
  if (text.startsWith("\\\\")) {
    const rest = text.slice(2);
    const parts = rest.split("\\").filter((p) => p !== "");
    if (parts.length < 2) {
      // `\\server` or `\\server\` alone is not a usable absolute path.
      return { kind: "relative", root: null, body: text };
    }
    const root = `\\\\${parts[0]}\\${parts[1]}`;
    const body = parts.slice(2).join("\\");
    return { kind: "unc", root, body };
  }
  const drive = /^([A-Za-z]):/.exec(text);
  if (drive !== null) {
    // Only `C:\...` is a drive-absolute path. A bare `C:` (no slash)
    // is drive-relative in Windows: relative to that drive's own cwd,
    // which the analyser does not track.
    if (text.length > 2 && text[2] === "\\") {
      return {
        kind: "drive-absolute",
        root: `${drive[1].toUpperCase()}:`,
        body: text.slice(3),
      };
    }
    return { kind: "drive-relative", root: `${drive[1].toUpperCase()}:`, body: text.slice(2) };
  }
  if (text.startsWith("\\")) {
    return { kind: "rooted", root: null, body: text.slice(1) };
  }
  return { kind: "relative", root: null, body: text };
}

function isWindowsAbsolute(raw: string): boolean {
  const parsed = parseWindows(raw);
  return parsed.kind === "unc" || parsed.kind === "drive-absolute";
}

/**
 * True when the text is a bare UNC server name: it starts with two or
 * more slashes (backslash or forward slash — Windows accepts both)
 * but does not carry the two non-empty components (`server` +
 * `share`) a usable UNC path needs (T013-FIX-12, P1-02).
 * `parseWindows` classifies such text as relative, so without this
 * guard the relative branch would silently join it to the cwd and
 * report a file called `server`. A rooted `\foo` (one backslash) is
 * NOT bare UNC: it is drive-rooted and stays resolvable. A valid UNC
 * path (`\\server\share\...`) is not bare either.
 */
export function isBareUncPath(raw: string): boolean {
  const text = raw.replaceAll("/", "\\");
  if (!text.startsWith("\\\\")) return false;
  return parseWindows(raw).kind !== "unc";
}

/**
 * Split text on default-IFS whitespace (space, tab, newline), the
 * way an unquoted shell expansion result is field-split. Runs of
 * separators collapse and leading/trailing separators drop out, so
 * `"a "` yields one field (`"a"`) and `"a b"` yields two.
 */
function splitShellFields(text: string): string[] {
  return text.split(/[ \t\n]+/).filter((field) => field.length > 0);
}

type WordSplitOutcome =
  | { status: "single"; text: string }
  | { status: "split"; names: string[] };

/**
 * Unquoted word splitting for one expanded path argument
 * (T013-FIX-12, P1-06; ruling in docs/ADR-005-word-splitting.md).
 * The real shell field-splits the result of an UNQUOTED variable
 * expansion, so `cat $V` with V=`"a b"` reads two files (`a` and
 * `b`), not one file called `"a b"`. This resolver can only ever
 * produce one resolution per argument, so a split into two or more
 * words is UNKNOWN (`UNQUOTED_WORD_SPLIT`, fail-closed) rather than
 * a guessed single target; splitting into several effects is deferred
 * to a future rules-layer change (see the ADR). A single remaining
 * word is the path — leading/trailing IFS whitespace in the value
 * splits off, so V=`"a "` resolves to `a`, not to a file called
 * `"a "`. The check applies only when a variable actually resolved
 * (a literal argument keeps its text verbatim), only to Bash
 * (PowerShell does no word splitting: `Get-Content $V` with
 * V=`"a b"` genuinely reads one file), and never to verbatim
 * (single-quoted) or quoted (double-quoted) text — the FIX-01
 * quoting flags are what make the distinction possible. Escaped
 * spaces never reach this check as whitespace: they are
 * sentinel-encoded before expansion.
 *
 * When the expansion splits, the returned names are only the
 * variables whose own snapshot value carries IFS whitespace
 * (T013-FIX-12 FIX1, review P2-1): a co-expanded variable with a
 * whitespace-free value did not contribute to the split and must not
 * be blamed for it (`cat $V$W` with V=`"a b"`, W=`"c"` names only
 * `$V`). Names are deduplicated. When no variable value carries
 * whitespace the split came from literal text in the argument, and
 * the caller reports it without naming any variable.
 */
function applyUnquotedWordSplit(
  expanded: string,
  resolved: readonly { name: string; value: string }[],
  shell: ShellKind,
  verbatim: boolean,
  quoted: boolean,
): WordSplitOutcome {
  if (shell !== "bash" || verbatim || quoted || resolved.length === 0) {
    return { status: "single", text: expanded };
  }
  const fields = splitShellFields(expanded);
  if (fields.length >= 2) {
    const names: string[] = [];
    for (const { name, value } of resolved) {
      if (/[ \t\n]/.test(value) && !names.includes(name)) {
        names.push(name);
      }
    }
    return { status: "split", names };
  }
  if (fields.length === 1) {
    return { status: "single", text: fields[0] as string };
  }
  // No fields left (the value was only whitespace): keep the text so
  // the caller's existing empty-path check reports INVALID_PATH.
  return { status: "single", text: expanded };
}

/** True when the raw text is an absolute path in the given flavour. */
export function isAbsolutePath(raw: string, flavor: PathFlavor): boolean {
  if (flavor === "windows") return isWindowsAbsolute(raw);
  return raw.startsWith("/");
}

/**
 * Lexically normalise one path without joining it to any cwd and
 * without expanding variables. Returns null for an empty path, a
 * drive-relative Windows path (`C:foo`), or a bare UNC server name.
 * `.` segments are dropped, `..` segments are resolved lexically
 * (clamped at an absolute root, kept as leading `..` for relatives).
 * A trailing separator is stripped; directory-ness is the caller's
 * job (`hasTrailingSeparator` / a `.` final segment).
 */
export function normalizeLexicalPath(
  raw: string,
  flavor: PathFlavor,
): string | null {
  if (raw.length === 0) return null;
  const sep = separatorFor(flavor);
  if (flavor === "posix") {
    const absolute = raw.startsWith("/");
    const parts = normaliseComponents(splitComponents(raw, flavor), !absolute);
    if (!absolute && parts.length === 0) return ".";
    return (absolute ? sep : "") + parts.join(sep);
  }
  const parsed = parseWindows(raw);
  if (parsed.kind === "drive-relative") return null;
  if (parsed.kind === "relative" && raw.startsWith("\\\\")) return null;
  const parts = normaliseComponents(splitComponents(parsed.body, flavor), parsed.kind === "relative");
  if (parsed.kind === "unc") {
    return parts.length === 0 ? parsed.root : `${parsed.root}${sep}${parts.join(sep)}`;
  }
  if (parsed.kind === "drive-absolute") {
    return parts.length === 0 ? `${parsed.root}${sep}` : `${parsed.root}${sep}${parts.join(sep)}`;
  }
  if (parsed.kind === "rooted") {
    return parts.length === 0 ? sep : `${sep}${parts.join(sep)}`;
  }
  if (parts.length === 0) return ".";
  return parts.join(sep);
}

/** Split a normalised absolute path into root + components. */
function splitAbsolute(
  absolute: string,
  flavor: PathFlavor,
): { root: string; parts: string[] } {
  if (flavor === "posix") {
    return { root: "/", parts: splitComponents(absolute, flavor) };
  }
  const parsed = parseWindows(absolute);
  const root = parsed.root ?? "\\";
  return { root, parts: splitComponents(parsed.body, flavor) };
}

/**
 * Lexical relative path from one normalised absolute path to another,
 * or null when no relative form exists (different Windows drive, or
 * one side is a UNC path and the other is not the same share).
 */
export function relativePath(
  fromAbsolute: string,
  toAbsolute: string,
  flavor: PathFlavor,
): string | null {
  const from = splitAbsolute(fromAbsolute, flavor);
  const to = splitAbsolute(toAbsolute, flavor);
  const sameRoot =
    flavor === "posix"
      ? from.root === to.root
      : from.root.toLowerCase() === to.root.toLowerCase();
  if (!sameRoot) return null;
  let common = 0;
  while (
    common < from.parts.length &&
    common < to.parts.length &&
    (flavor === "posix"
      ? from.parts[common] === to.parts[common]
      : from.parts[common].toLowerCase() === to.parts[common].toLowerCase())
  ) {
    common += 1;
  }
  const ups = from.parts.length - common;
  const downs = to.parts.slice(common);
  const sep = separatorFor(flavor);
  const rel = [...Array<string>(ups).fill(".."), ...downs].join(sep);
  return rel === "" ? "." : rel;
}

/** True when `absolute` is lexically inside (or equal to) `root`. */
export function isInsideWorkspace(
  absolute: string,
  workspaceRoot: string,
  flavor: PathFlavor,
): boolean {
  const rel = relativePath(workspaceRoot, absolute, flavor);
  if (rel === null) return false;
  return rel === "." || !rel.startsWith(`..${separatorFor(flavor)}`) && rel !== "..";
}

/** Normalise an initial cwd; returns null unless it is absolute. */
export function normalizeAbsoluteCwd(
  cwd: string,
  platform: PlatformKind,
): string | null {
  if (!isAbsolutePath(cwd, platform)) return null;
  return normalizeLexicalPath(cwd, platform);
}

/** Build the initial cwd state from the caller's explicit cwd. */
export function createCwdState(
  initialCwd: string,
  platform: PlatformKind,
): CwdState {
  const normalised = normalizeAbsoluteCwd(initialCwd, platform);
  if (normalised === null) {
    return { status: "unknown", workspaceRoot: null, platform };
  }
  return {
    status: "known",
    cwd: normalised,
    workspaceRoot: normalised,
    platform,
  };
}

/** Current cwd, or null when the cwd is indeterminate. */
export function currentCwd(state: CwdState): string | null {
  return state.status === "known" ? state.cwd : null;
}

/** Workspace root, or null when even the initial cwd was not absolute. */
export function workspaceRootOf(state: CwdState): string | null {
  return state.workspaceRoot;
}

/**
 * Mark the cwd indeterminate (pipeline, subshell, function, loop,
 * conditional branch, or any other construct whose effect on the
 * parent shell cannot be determined statically). The workspace root
 * is preserved so absolute paths stay resolvable.
 */
export function markCwdUnreliable(state: CwdState): CwdState {
  return { status: "unknown", workspaceRoot: state.workspaceRoot, platform: state.platform };
}

/** Join a normalised absolute cwd with a relative body, lexically. */
function joinAbsolute(
  cwdAbsolute: string,
  relativeBody: string,
  flavor: PathFlavor,
): string | null {
  const sep = separatorFor(flavor);
  if (flavor === "posix") {
    const base = cwdAbsolute === "/" ? "" : cwdAbsolute;
    return normalizeLexicalPath(`${base}${sep}${relativeBody}`, flavor);
  }
  if (isBareUncPath(relativeBody)) {
    // Defence in depth for the P1-02 guard in resolvePath (and for
    // applyCd, whose relative branch funnels through here): a bare
    // UNC server name must never be joined onto the cwd as a
    // relative path, where it would surface as a file called
    // `server`. Returning null makes the caller fail closed.
    return null;
  }
  const parsed = parseWindows(cwdAbsolute);
  const root = parsed.root ?? "";
  const relativeText = relativeBody.replaceAll("/", "\\");
  const bodyParts = normaliseComponents(
    [...splitComponents(parsed.body, flavor), ...splitComponents(relativeText, flavor)],
    false,
  );
  if (parsed.kind === "unc") {
    return bodyParts.length === 0 ? root : `${root}${sep}${bodyParts.join(sep)}`;
  }
  return bodyParts.length === 0 ? `${root}${sep}` : `${root}${sep}${bodyParts.join(sep)}`;
}

function unknownPath(
  reasonCode: PathUnknownReason,
  message: string,
  unresolvedNames: string[] = [],
): UnknownPath {
  return { status: "unknown", reasonCode, message, unresolvedNames };
}

export interface ResolveOptions {
  cwd: CwdState;
  platform: PlatformKind;
  shell: ShellKind;
  /** Caller-supplied snapshot; omit (or pass undefined) for empty. */
  variables?: Record<string, string>;
  /**
   * The input text is single-quoted literal text (T013-FIX-01): no
   * `$` expansion, no tilde expansion, no glob. A literal `$` inside
   * yields LITERAL_DOLLAR UNKNOWN instead (aligned with the
   * PowerShell engine).
   */
  verbatim?: boolean;
  /**
   * The input text came from double quotes (T013-FIX-01): `$`
   * expands, but the quoted content is literal for tilde/glob
   * purposes (an expansion result inside quotes never globs).
   */
  quoted?: boolean;
  /**
   * The input text is raw Bash shell-word text (T013-FIX-01, P2-02):
   * honour POSIX backslash escapes in it (`\$` does not expand,
   * `\*` does not glob, `\ ` is a literal space). Only the rules /
   * core layers pass this — they are the only callers whose input
   * comes from a shell word. Direct callers pass a literal path
   * string, in which a backslash is an ordinary POSIX filename
   * character (T005 F-07: `a\b` is one component), so the default is
   * false and escapes are NOT processed.
   */
  shellEscapes?: boolean;
}

/**
 * Resolve one raw path argument against the current static cwd.
 * Never guesses: any unresolved variable, dynamic construct, unknown
 * cwd (for a relative path), or malformed path yields UNKNOWN.
 */
export function resolvePath(raw: string, options: ResolveOptions): PathResolution {
  const { cwd, platform, shell, verbatim = false, quoted = false } = options;
  // Bash always uses the POSIX flavour; only PowerShell follows the
  // caller's explicit `platform` (plan §5.4).
  const flavor: PathFlavor = shell === "bash" ? "posix" : platform;
  if (raw.trim().length === 0) {
    return unknownPath("INVALID_PATH", "empty path cannot be resolved");
  }
  if (verbatim && raw.includes("$")) {
    // A literal `$` in single-quoted text: aligned with the
    // PowerShell engine (LITERAL_DOLLAR UNKNOWN, never guessed).
    // Rules-layer callers normally intercept this first; this is the
    // defence-in-depth for direct callers.
    return unknownPath("LITERAL_DOLLAR", LITERAL_DOLLAR_MESSAGE);
  }
  if (!verbatim && !quoted && isTildePath(raw)) {
    return unknownPath(
      "UNRESOLVED_TILDE",
      "tilde expansion refers to a home directory that is not in the variable snapshot",
    );
  }
  const snapshot: VariableSnapshot = createVariableSnapshot(options.variables);
  // For Bash shell-word input, encode backslash escapes before
  // expansion (T013-FIX-01, P2-02): `\$` must not expand and `\*`
  // must not glob, while snapshot values stay verbatim. Unquoted text
  // uses the POSIX table; double-quoted text uses the double-quote
  // table (only $, `, ", \ and newline are special there — FIX1,
  // review P1-2). Verbatim (single-quoted) input keeps its
  // backslashes literally. Direct callers (no `shellEscapes`) pass a
  // literal path string: no encoding (T005 F-07).
  const encodedInput = options.shellEscapes === true && shell === "bash" && !verbatim;
  const encoded = !encodedInput
    ? raw
    : quoted
      ? encodeDoubleQuotedEscapes(raw)
      : encodePosixEscapes(raw);
  const expansion = verbatim
    ? { status: "resolved" as const, expanded: encoded, resolvedNames: [] as string[] }
    : expandVariables(encoded, snapshot, shell);
  if (expansion.status === "unresolved") {
    return unknownPath(
      "UNRESOLVED_VARIABLE",
      `${expansion.unresolvedNames.join(", ")} is not in the variable snapshot, so the path cannot be resolved`,
      expansion.unresolvedNames,
    );
  }
  if (expansion.status === "dynamic") {
    return unknownPath(
      "DYNAMIC_EXPRESSION",
      "the path contains a dynamic construct that cannot be evaluated statically",
    );
  }
  const expanded = expansion.expanded;
  // (T013-FIX-12, P1-06; ADR-005) An unquoted expansion that splits
  // into several words is not one path: UNKNOWN, never a guessed
  // single file called `"a b"`. A single remaining word (e.g. V=`"a "`
  // -> `a`) is resolved below.
  const wordSplit = applyUnquotedWordSplit(
    expanded,
    // The split message names only the variables whose own value
    // carries IFS whitespace (T013-FIX-12 FIX1, review P2-1), so the
    // resolved names are passed here together with their snapshot
    // values; values are used for the whitespace test only and are
    // never copied into the message.
    expansion.resolvedNames.map((name) => ({
      name,
      value: lookupVariable(snapshot, name, shell) ?? "",
    })),
    shell,
    verbatim,
    quoted,
  );
  if (wordSplit.status === "split") {
    const names = wordSplit.names.map((n) => `$${n}`).join(", ");
    return unknownPath(
      "UNQUOTED_WORD_SPLIT",
      names.length > 0
        ? `the unquoted expansion of ${names} contains whitespace, so the shell would split it into multiple words and this single path cannot be resolved`
        : "the unquoted expansion contains whitespace, so the shell would split it into multiple words and this single path cannot be resolved",
    );
  }
  const splitExpanded = wordSplit.text;
  if (splitExpanded.trim().length === 0) {
    return unknownPath("INVALID_PATH", "empty path cannot be resolved");
  }
  if (!verbatim && !quoted && isTildePath(splitExpanded)) {
    // A snapshot value can smuggle a leading `~` in only after
    // expansion (e.g. `V="~/x"`, `$V`): re-check the expanded text.
    // (Quoted/verbatim text never takes this branch: its `~` is literal.)
    return unknownPath(
      "UNRESOLVED_TILDE",
      "tilde expansion refers to a home directory that is not in the variable snapshot",
    );
  }
  if (flavor === "windows" && parseWindows(splitExpanded).kind === "drive-relative") {
    // `C:foo` is relative to that drive's own cwd, which the analyser
    // does not track: indeterminate, never silently joined to this cwd.
    return unknownPath(
      "INVALID_PATH",
      "a drive-relative Windows path cannot be resolved without that drive's working directory",
    );
  }
  if (flavor === "windows" && isBareUncPath(splitExpanded)) {
    // `\\server` (or `\\\server`, `//server`) has no share, so it is
    // not a usable absolute path — and it must never fall through to
    // the relative branch, where the leading backslashes would be
    // stripped and a file called `server` reported (T013-FIX-12,
    // P1-02). `normalizeLexicalPath` already rejects this shape;
    // this is the same guard at the resolve entry point, with a
    // clear reason instead of the generic join failure.
    return unknownPath(
      "INVALID_PATH",
      "a bare UNC server name without a share cannot be resolved to a path",
    );
  }
  const absoluteInput = isAbsolutePath(splitExpanded, flavor);
  const rootedWindows =
    flavor === "windows" && parseWindows(splitExpanded).kind === "rooted";
  let absolute: string | null;
  if (absoluteInput) {
    absolute = normalizeLexicalPath(splitExpanded, flavor);
  } else if (rootedWindows) {
    // `\foo` is rooted on the current drive: take the drive from the cwd.
    if (cwd.status !== "known") {
      return unknownPath(
        "UNKNOWN_CWD",
        "the current working directory is unknown, so the drive-rooted path cannot be resolved",
      );
    }
    const drive = parseWindows(cwd.cwd).root;
    if (drive === null) {
      return unknownPath("INVALID_PATH", "drive-rooted path has no drive to resolve against");
    }
    absolute = normalizeLexicalPath(`${drive}${separatorFor(flavor)}${parseWindows(splitExpanded).body}`, flavor);
  } else {
    if (cwd.status !== "known") {
      return unknownPath(
        "UNKNOWN_CWD",
        "the current working directory is unknown, so the relative path cannot be resolved",
      );
    }
    absolute = joinAbsolute(cwd.cwd, splitExpanded, flavor);
  }
  if (absolute === null) {
    return unknownPath(
      "INVALID_PATH",
      "the path is not a usable absolute or relative path in this flavour",
    );
  }
  // Decode POSIX escapes in the resolved absolute path: the sentinels
  // were only ever placeholders for literal characters. Decoding here
  // (before the workspace/directory/display computations) keeps those
  // comparisons on the real path text.
  const decodedAbsolute = encodedInput ? decodePosixEscapes(absolute) : absolute;
  const workspaceRoot = cwd.workspaceRoot;
  const outsideWorkspace =
    workspaceRoot === null ? null : !isInsideWorkspace(decodedAbsolute, workspaceRoot, flavor);
  // Quoted/verbatim content never globs: the `*` came from inside
  // quotes (or from a quoted expansion result), so it is a literal
  // filename character. Unquoted text keeps the existing rule, with
  // escaped metacharacters already sentinel-encoded (not glob).
  // The checks run on the word-split-adjusted text (P1-06): a value
  // like `"a "` contributes the single word `a`, not `"a "`.
  const pattern = verbatim || quoted ? false : isGlobPattern(splitExpanded, flavor);
  const directoryHint =
    hasTrailingSeparator(splitExpanded, flavor) ||
    splitExpanded === "." ||
    splitExpanded.endsWith(`${separatorFor(flavor)}.`) ||
    (flavor === "windows" && splitExpanded.endsWith("/.")) ||
    decodedAbsolute === (cwd.status === "known" ? cwd.cwd : "");
  const displayTarget =
    !absoluteInput && !rootedWindows && workspaceRoot !== null
      ? (relativePath(workspaceRoot, decodedAbsolute, flavor) ?? decodedAbsolute)
      : decodedAbsolute;
  return {
    status: "resolved",
    absolute: decodedAbsolute,
    displayTarget,
    outsideWorkspace,
    isPattern: pattern,
    targetKind: pattern ? "pattern" : directoryHint ? "directory" : "file",
    scope: pattern ? "pattern" : directoryHint ? "directory" : "exact",
    certainty: pattern ? "possible" : "known",
    wasRelative: !absoluteInput && !rootedWindows,
    flavor,
  };
}

export interface CdOptions {
  shell: ShellKind;
  platform: PlatformKind;
  variables?: Record<string, string>;
  /**
   * The target is single-quoted literal text (T013-FIX-01): no `$`
   * expansion, no tilde, no glob. A literal `$` inside makes the cwd
   * indeterminate (the rules layer reports LITERAL_DOLLAR).
   */
  verbatim?: boolean;
  /**
   * The target came from double quotes (T013-FIX-01): `$` expands,
   * but the quoted content is literal for tilde/glob purposes.
   */
  quoted?: boolean;
  /**
   * The target is raw Bash shell-word text (T013-FIX-01, P2-02):
   * honour POSIX backslash escapes in it. Only the rules / core
   * layers pass this; direct callers pass a literal path string
   * (T005 F-07). See {@link ResolveOptions.shellEscapes}.
   */
  shellEscapes?: boolean;
}

/**
 * Apply one static `cd` / `Set-Location` argument to the cwd state.
 * Only a static literal argument updates the cwd. Anything else —
 * no argument, `cd -`, `cd --`, an unresolved variable, a dynamic
 * construct, an expansion to an empty string or a tilde, a glob, a
 * tilde, a literal `$` in single quotes, or a drive-relative Windows
 * path — makes the cwd indeterminate until a later determinable
 * absolute path resets it. A relative literal resolves against the
 * current cwd; an absolute literal resets the cwd even when the
 * previous cwd was unknown.
 */
export function applyCd(
  state: CwdState,
  targetRaw: string,
  options: CdOptions,
): CwdState {
  const { shell, platform, verbatim = false, quoted = false } = options;
  // Bash always uses the POSIX flavour; only PowerShell follows the
  // caller's explicit `platform` (plan §5.4).
  const flavor: PathFlavor = shell === "bash" ? "posix" : platform;
  const target = targetRaw.trim();
  const indeterminate: CwdState = {
    status: "unknown",
    workspaceRoot: state.workspaceRoot,
    platform,
  };
  // `--` ends the options: equivalent to a bare `cd` (home, not in
  // the snapshot), so the cwd becomes indeterminate.
  if (target.length === 0 || target === "-" || target === "--") {
    return indeterminate;
  }
  if (verbatim && target.includes("$")) {
    // A literal `$` in single-quoted text cannot be resolved through
    // the snapshot (T005 F-12): the cwd becomes indeterminate, never
    // the falsely expanded location. The rules layer reports
    // LITERAL_DOLLAR for this.
    return indeterminate;
  }
  if (!verbatim && !quoted && isTildePath(target)) {
    return indeterminate;
  }
  const snapshot = createVariableSnapshot(options.variables);
  // Same escape encoding as resolvePath (T013-FIX-01, P2-02): Bash
  // shell-word escapes are sentinel-encoded before expansion so `\$`
  // does not expand and `\*` does not glob; unquoted text uses the
  // POSIX table, double-quoted text the double-quote table (FIX1,
  // review P1-2). Verbatim (single-quoted) text keeps its backslashes
  // literally. Direct callers (no `shellEscapes`) pass a literal path
  // string: no encoding (F-07).
  const encodedInput = options.shellEscapes === true && shell === "bash" && !verbatim;
  const encoded = !encodedInput
    ? target
    : quoted
      ? encodeDoubleQuotedEscapes(target)
      : encodePosixEscapes(target);
  if (!verbatim && containsDynamicConstruct(encoded)) {
    // The check runs on the ENCODED text (FIX1, P1-2): an escaped
    // `\$(...)` or `` \` `` is literal text, not a substitution —
    // the sentinels hide the `$` / backtick from the check. A real
    // (unescaped) `$(...)` / backtick stays visible, so the check
    // still catches it. A `$(...)` inside single quotes is literal
    // text, not a substitution; double-quoted `$(...)` really is dynamic.
    return indeterminate;
  }
  const expansion = verbatim
    ? { status: "resolved" as const, expanded: encoded, resolvedNames: [] as string[] }
    : expandVariables(encoded, snapshot, shell);
  if (expansion.status !== "resolved") {
    return indeterminate;
  }
  const expanded = expansion.expanded;
  // (T013-FIX-12, P1-06; ADR-005) An unquoted expansion that splits
  // into several words is not one cd target: `cd $V` with V=`"a b"`
  // is a two-argument `cd`, which errors — the cwd becomes
  // indeterminate instead of moving to a bogus `a b` directory.
  // A single remaining word (e.g. V=`"a "` -> `a`) is the target.
  const wordSplit = applyUnquotedWordSplit(
    expanded,
    // Same name/value pairs as resolvePath (T013-FIX-12 FIX1): only
    // `status` is used here (a split makes the cwd indeterminate),
    // but the signature takes the pairs so the message attribution
    // stays consistent across callers.
    expansion.resolvedNames.map((name) => ({
      name,
      value: lookupVariable(snapshot, name, shell) ?? "",
    })),
    shell,
    verbatim,
    quoted,
  );
  if (wordSplit.status === "split") return indeterminate;
  const splitExpanded = wordSplit.text;
  if (splitExpanded.trim().length === 0) {
    // `cd $EMPTY` with an empty snapshot value: the target vanishes,
    // so the cwd becomes indeterminate instead of silently staying.
    return indeterminate;
  }
  if (!verbatim && !quoted && isTildePath(splitExpanded)) {
    // A snapshot value can smuggle a leading `~` in only after
    // expansion (e.g. `V="~/x"`, `cd $V`): re-check the expanded text.
    return indeterminate;
  }
  if (flavor === "windows" && parseWindows(splitExpanded).kind === "drive-relative") {
    return indeterminate;
  }
  if (flavor === "windows" && isBareUncPath(splitExpanded)) {
    // A bare UNC server name (`\\server`) is not a usable cd target:
    // the cwd becomes indeterminate instead of moving to a bogus
    // `server` directory under the old cwd (T013-FIX-12, P1-02).
    return indeterminate;
  }
  if (!verbatim && !quoted && isGlobPattern(splitExpanded, flavor)) {
    return indeterminate;
  }
  if (isAbsolutePath(splitExpanded, flavor)) {
    const absoluteRaw = normalizeLexicalPath(splitExpanded, flavor);
    if (absoluteRaw === null) return indeterminate;
    const absolute = encodedInput ? decodePosixEscapes(absoluteRaw) : absoluteRaw;
    return { status: "known", cwd: absolute, workspaceRoot: state.workspaceRoot ?? absolute, platform };
  }
  if (flavor === "windows" && parseWindows(splitExpanded).kind === "rooted") {
    if (state.status !== "known") return indeterminate;
    const drive = parseWindows(state.cwd).root;
    if (drive === null) return indeterminate;
    const absolute = normalizeLexicalPath(
      `${drive}${separatorFor(flavor)}${parseWindows(splitExpanded).body}`,
      flavor,
    );
    if (absolute === null) return indeterminate;
    return { status: "known", cwd: absolute, workspaceRoot: state.workspaceRoot ?? absolute, platform };
  }
  if (state.status !== "known") {
    return indeterminate;
  }
  const joinedRaw = joinAbsolute(state.cwd, splitExpanded, flavor);
  if (joinedRaw === null) return indeterminate;
  const joined = encodedInput ? decodePosixEscapes(joinedRaw) : joinedRaw;
  return { status: "known", cwd: joined, workspaceRoot: state.workspaceRoot, platform };
}
