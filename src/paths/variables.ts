/**
 * P036 ShellFootprint — explicit variable snapshot (T005).
 *
 * Source of truth: PROJECT_BOOK.md §6.4 / §12.1 and
 * IMPLEMENTATION_PLAN.md §5.4 (SPEC_VERSION 1.0.0).
 *
 * Rules implemented here:
 * - Only the caller-supplied snapshot (`AnalyzeInput.variables`) is ever
 *   consulted. Values that are not in the snapshot are UNKNOWN, even when
 *   a variable of the same name happens to exist on the host. This module
 *   never consults the host environment, the shell profile, or any other
 *   ambient source.
 * - Variable values never appear in a log line, an error message, or a
 *   report. Only the variable name, whether it resolved, and the affected
 *   source range are ever reported (see `describeVariableUsage`).
 * - Expansion is purely textual. Command substitution (`$(...)`),
 *   backquotes, process substitution and other dynamic constructs are
 *   never evaluated; they make the expansion dynamic (UNKNOWN).
 * - Bash references: `$NAME`, `${NAME}`. PowerShell references: `$name`,
 *   `${name}`, `$env:NAME`, `${env:NAME}`. PowerShell names are matched
 *   case-insensitively, including the `env:` prefix (`$ENV:NAME`,
 *   `${Env:NAME}`). Bash names are matched case-sensitively.
 * - Braced forms that are not a plain name — `${VAR:-def}`, `${VAR#pre}`,
 *   `${VAR%..}`, `${VAR/a/b}` and friends — are parameter expansions the
 *   snapshot cannot evaluate. They are dynamic (UNKNOWN), never silently
 *   treated as literal text (see `findUnsupportedBracedExpansion`).
 * - A snapshot value is used verbatim as text. It is never re-expanded:
 *   a value that itself contains `$OTHER` does not trigger a second
 *   lookup, so snapshot values cannot smuggle in further references.
 */

import type { ShellKind, SourceSpan } from "../core/types";

/** A variable reference found inside a raw argument string. */
export interface VariableReference {
  /** Canonical name used for snapshot lookup (`env:NAME` for env vars). */
  name: string;
  /** The exact source text of the reference, e.g. `$HOME`, `${VAR}`. */
  raw: string;
  /** True for PowerShell `$env:NAME` / `${env:NAME}` references. */
  isEnv: boolean;
  /** Byte offset of the reference within the raw string. */
  start: number;
  /** Byte offset just past the reference within the raw string. */
  end: number;
}

/** Result of expanding the variable references in one raw string. */
export type VariableExpansion =
  | {
      status: "resolved";
      /** Fully expanded text. Contains no remaining references. */
      expanded: string;
      /** Names that were looked up and found (in order of appearance). */
      resolvedNames: string[];
    }
  | {
      status: "unresolved";
      /** Names present in the text but absent from the snapshot. */
      unresolvedNames: string[];
      /** Names that did resolve before the first unresolved one. */
      resolvedNames: string[];
    }
  | {
      status: "dynamic";
      /**
       * Why the text cannot be expanded statically: command
       * substitution, backquotes, process substitution, or a special
       * shell variable (`$?`, `$$`, `$@`, …) whose value is runtime state.
       */
      reason: string;
      /** Names that were looked up and found before the dynamic part. */
      resolvedNames: string[];
    };

/**
 * An immutable copy of one caller-supplied snapshot. The copy is taken
 * at construction so later mutation of the caller's object cannot change
 * an analysis in flight, and so no reference to the caller's object is
 * retained. Values are stored only so `expandVariables` can substitute
 * them; they must never be copied into a message, span, or report.
 */
export interface VariableSnapshot {
  /** Exact-name lookup map (Bash semantics, case-sensitive). */
  readonly exact: ReadonlyMap<string, string>;
  /** Lower-cased-name lookup map (PowerShell semantics). */
  readonly folded: ReadonlyMap<string, string>;
  /** Number of entries in the snapshot. */
  readonly size: number;
}

/** Build a snapshot from the caller's record (undefined = empty). */
export function createVariableSnapshot(
  variables?: Record<string, string>,
): VariableSnapshot {
  const exact = new Map<string, string>();
  const folded = new Map<string, string>();
  if (variables !== undefined) {
    for (const [name, value] of Object.entries(variables)) {
      // Later duplicate keys (after folding) keep the first value so the
      // result does not depend on object key order beyond insertion.
      if (!exact.has(name)) exact.set(name, value);
      const key = name.toLowerCase();
      if (!folded.has(key)) folded.set(key, value);
    }
  }
  return { exact, folded, size: exact.size };
}

/** Look one name up in a snapshot. Returns the value, or undefined. */
export function lookupVariable(
  snapshot: VariableSnapshot,
  name: string,
  shell: ShellKind,
): string | undefined {
  if (shell === "pwsh") {
    return snapshot.folded.get(name.toLowerCase());
  }
  return snapshot.exact.get(name);
}

/** True when the name is present in the snapshot (no value is exposed). */
export function hasVariable(
  snapshot: VariableSnapshot,
  name: string,
  shell: ShellKind,
): boolean {
  return lookupVariable(snapshot, name, shell) !== undefined;
}

const BASH_NAME = "[A-Za-z_][A-Za-z0-9_]*";
const PWSH_NAME = "[A-Za-z_][A-Za-z0-9_]*";

/**
 * Find every variable reference in a raw string, with byte offsets.
 * References inside `$(...)`, backquotes, or quotes are still reported
 * here — callers that need to distinguish quoting must do so from the
 * AST; this function is deliberately quote-blind and purely lexical.
 * Special shell variables (`$?`, `$$`, `$1`, …) are reported with the
 * single-character name (`?`, `$`, `1`, …) so callers can reject them.
 */
export function parseVariableReferences(
  raw: string,
  shell: ShellKind,
): VariableReference[] {
  const refs: VariableReference[] = [];
  const pattern =
    shell === "pwsh"
      ? new RegExp(
          `\\$\\{([Ee][Nn][Vv]:)?(${PWSH_NAME})\\}|\\$[Ee][Nn][Vv]:(${PWSH_NAME})|\\$(${PWSH_NAME})|\\$([^A-Za-z_{]|$)`,
          "g",
        )
      : new RegExp(
          `\\$\\{(${BASH_NAME})\\}|\\$(${BASH_NAME})|\\$([^A-Za-z_{]|$)`,
          "g",
        );
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (shell === "pwsh") {
      const bracedEnv = match[1] !== undefined;
      const bracedName = match[2];
      const envName = match[3];
      const plainName = match[4];
      const special = match[5];
      if (bracedName !== undefined) {
        refs.push({
          name: bracedEnv ? `env:${bracedName}` : bracedName,
          raw: match[0],
          isEnv: bracedEnv,
          start,
          end,
        });
      } else if (envName !== undefined) {
        refs.push({
          name: `env:${envName}`,
          raw: match[0],
          isEnv: true,
          start,
          end,
        });
      } else if (plainName !== undefined) {
        refs.push({ name: plainName, raw: match[0], isEnv: false, start, end });
      } else if (special !== undefined && special !== "") {
        // `$` followed by a non-name character: special variable or a
        // lone `$`. A lone trailing `$` is literal text, not a reference.
        refs.push({
          name: special,
          raw: match[0],
          isEnv: false,
          start,
          end,
        });
      }
    } else {
      const bracedName = match[1];
      const plainName = match[2];
      const special = match[3];
      if (bracedName !== undefined) {
        refs.push({
          name: bracedName,
          raw: match[0],
          isEnv: false,
          start,
          end,
        });
      } else if (plainName !== undefined) {
        refs.push({ name: plainName, raw: match[0], isEnv: false, start, end });
      } else if (special !== undefined && special !== "") {
        refs.push({
          name: special,
          raw: match[0],
          isEnv: false,
          start,
          end,
        });
      }
    }
    // Guard against a zero-length match looping forever.
    if (match[0].length === 0) pattern.lastIndex += 1;
  }
  return refs;
}

/** True when the raw text contains a command/backquote substitution. */
export function containsDynamicConstruct(raw: string): boolean {
  return (
    raw.includes("$(") || raw.includes("`") || raw.includes("<(") || raw.includes(">(")
  );
}

/** True when the name is a runtime special variable, never in a snapshot. */
export function isSpecialVariable(name: string): boolean {
  return name.length === 1 && !/[A-Za-z_]/.test(name);
}

const SIMPLE_BRACED_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SIMPLE_BRACED_ENV_NAME = /^([Ee][Nn][Vv]:)?[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Find the first `${...}` form whose content is not a simple variable
 * reference (`${NAME}` in Bash; `${NAME}` / `${env:NAME}` in
 * PowerShell, with the `env:` prefix in any case). Parameter
 * expansions such as `${VAR:-def}`, `${VAR#pre}`, `${VAR%..}` or
 * `${VAR/a/b}` are runtime-evaluated forms the static snapshot cannot
 * expand, so they must never be mistaken for literal text. Returns
 * the offending `${...}` text, or null when every braced form is
 * simple (or there is none). An unterminated `${` is unsupported too.
 */
export function findUnsupportedBracedExpansion(
  raw: string,
  shell: ShellKind,
): string | null {
  const simple = shell === "pwsh" ? SIMPLE_BRACED_ENV_NAME : SIMPLE_BRACED_NAME;
  let from = 0;
  while (true) {
    const open = raw.indexOf("${", from);
    if (open === -1) return null;
    const close = raw.indexOf("}", open + 2);
    if (close === -1) return raw.slice(open);
    if (!simple.test(raw.slice(open + 2, close))) {
      return raw.slice(open, close + 1);
    }
    from = close + 1;
  }
}

/**
 * Expand every variable reference in `raw` from the snapshot.
 * A reference whose name is absent yields `unresolved` (never a guess,
 * never a host lookup). A dynamic construct, a special variable, or an
 * unsupported braced parameter expansion yields `dynamic`. Snapshot
 * values are substituted verbatim and are not re-expanded.
 */
export function expandVariables(
  raw: string,
  snapshot: VariableSnapshot,
  shell: ShellKind,
): VariableExpansion {
  if (containsDynamicConstruct(raw)) {
    return {
      status: "dynamic",
      reason: "command substitution or process substitution cannot be evaluated statically",
      resolvedNames: [],
    };
  }
  const unsupported = findUnsupportedBracedExpansion(raw, shell);
  if (unsupported !== null) {
    return {
      status: "dynamic",
      reason: `unsupported parameter expansion ${unsupported} cannot be evaluated statically`,
      resolvedNames: [],
    };
  }
  const refs = parseVariableReferences(raw, shell);
  const resolvedNames: string[] = [];
  const unresolvedNames: string[] = [];
  let expanded = "";
  let cursor = 0;
  for (const ref of refs) {
    if (isSpecialVariable(ref.name)) {
      return {
        status: "dynamic",
        reason: `special shell variable ${ref.raw} is runtime state, not a snapshot value`,
        resolvedNames,
      };
    }
    const value =
      lookupVariable(snapshot, ref.name, shell) ??
      (ref.isEnv
        ? lookupVariable(snapshot, ref.name.slice("env:".length), shell)
        : undefined);
    if (value === undefined) {
      unresolvedNames.push(ref.name);
    } else {
      resolvedNames.push(ref.name);
      expanded += raw.slice(cursor, ref.start) + value;
      cursor = ref.end;
    }
  }
  if (unresolvedNames.length > 0) {
    return { status: "unresolved", unresolvedNames, resolvedNames };
  }
  expanded += raw.slice(cursor);
  return { status: "resolved", expanded, resolvedNames };
}

/**
 * Fix variable-name boundaries when path-argument parts are assembled
 * part-wise (T013-FIX-01 FIX1, review P1-1). A part ending in an
 * unbraced `$NAME` followed by a part starting with a variable-name
 * character (`[A-Za-z0-9_]`) would glue into `$NAMEx` — a different
 * variable — so the trailing reference is rewritten to its braced
 * form (`${NAME}`), which expands identically to `$NAME`. A `$`
 * preceded by an odd run of backslashes is an escaped literal `$`,
 * not a reference, and is left alone; a verbatim (single-quoted)
 * part's `$` is literal too. Braced references (`${NAME}`) and
 * special variables (`$?`, `$$`, `$1`, …) are self-terminating and
 * never rewritten. Returns the (possibly rewritten) part texts.
 */
export function fixVariableBoundaries(
  parts: readonly { text: string; verbatim: boolean }[],
): string[] {
  const texts = parts.map((p) => p.text);
  for (let i = 0; i + 1 < texts.length; i += 1) {
    if (parts[i]?.verbatim === true) continue;
    const next = texts[i + 1] as string;
    if (!/^[A-Za-z0-9_]/.test(next)) continue;
    const cur = texts[i] as string;
    const m = /\$([A-Za-z_][A-Za-z0-9_]*)$/.exec(cur);
    if (m === null) continue;
    const dollarIndex = m.index;
    let backslashes = 0;
    for (let j = dollarIndex - 1; j >= 0 && cur[j] === "\\"; j -= 1) {
      backslashes += 1;
    }
    if (backslashes % 2 === 1) continue; // escaped `$`: literal, not a reference
    texts[i] = `${cur.slice(0, dollarIndex)}\${${m[1] as string}}`;
  }
  return texts;
}

/**
 * Report-safe description of one variable use: name, whether it
 * resolved, and the affected source range. The value is never included.
 */
export function describeVariableUsage(
  name: string,
  resolved: boolean,
  sourceSpan: SourceSpan,
): { name: string; resolved: boolean; sourceSpan: SourceSpan } {
  return { name, resolved, sourceSpan };
}
