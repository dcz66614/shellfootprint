/**
 * P036 ShellFootprint — report schema helpers (T008).
 *
 * Source of truth: PROJECT_BOOK.md §7.2 (report structure) and §6.6
 * (conservative status rules), IMPLEMENTATION_PLAN.md §5.5.
 *
 * This module is pure: it assembles and checks `AnalysisReport`
 * values from engine outputs. It never parses, never executes, never
 * reads the host environment or the filesystem, and it never changes
 * the frozen schema (`shellfootprint.report/v1`, types.ts).
 *
 * Fail-closed rules enforced here (not trusted to the engines):
 * - status is derived only from (parse error, unknowns, UNKNOWN
 *   effects): PARSE_ERROR beats PARTIAL_UNKNOWN beats COMPLETE.
 * - every UNKNOWN effect must have a matching `unknowns` entry with
 *   the identical span, and vice versa. A missing counterpart is
 *   repaired by adding it (never by dropping the known side), and
 *   the status is forced to PARTIAL_UNKNOWN. The repair never fires
 *   on the 60 frozen fixtures — both engines already mirror — it
 *   exists so a future engine regression cannot silently filter an
 *   unknown node out of the report.
 * - an unlisted unknown reason code still forces PARTIAL_UNKNOWN:
 *   the status table has no "complete" default.
 */

import { createHash } from "node:crypto";
import {
  REPORT_SCHEMA,
  type AnalysisReport,
  type AnalysisStatus,
  type EffectKind,
  type EffectRecord,
  type PlatformKind,
  type ShellKind,
  type SourceSpan,
  type UnknownRecord,
} from "./types.js";

/** SHA-256 of the raw command text (UTF-8). The report never carries the text. */
export function sha256Command(command: string): string {
  return createHash("sha256").update(command, "utf-8").digest("hex");
}

/**
 * Span covering the whole command. `endByte` is the UTF-8 byte
 * length; row/column count characters (Unicode code points), not
 * bytes, so a multi-byte character occupies one column (F-08).
 */
export function wholeCommandSpan(command: string): SourceSpan {
  const end = Buffer.from(command, "utf8").length;
  let endRow = 0;
  let endColumn = 0;
  for (const ch of command) {
    if (ch === "\n") {
      endRow += 1;
      endColumn = 0;
    } else {
      endColumn += 1;
    }
  }
  return {
    startByte: 0,
    endByte: end,
    startRow: 0,
    startColumn: 0,
    endRow,
    endColumn,
  };
}

/**
 * UNKNOWN status table: every unknown reason code the T006/T007
 * engines can emit, mapped to the status it forces. The table is
 * authoritative, not documentation: `statusForUnknownReason`
 * consults it, and `deriveStatus` consults that function, so a
 * `PARSE_ERROR` reason code forces PARSE_ERROR even when the
 * `isParseError` flag was not set (F-06). The table is not an
 * allow-list — any code not listed still forces PARTIAL_UNKNOWN,
 * and only PARSE_ERROR ever yields PARSE_ERROR.
 *
 * Codes were collected from the frozen Oracle (`fixtures/expected/`)
 * and from the `addUnknown` / `missingUnknown` / `unknownForEvent`
 * call sites in `src/rules/bash.ts` and `src/rules/powershell.ts`.
 */
export const UNKNOWN_REASON_STATUS_TABLE: Readonly<
  Record<string, AnalysisStatus>
> = {
  PARSE_ERROR: "PARSE_ERROR",
  ASSIGNMENT: "PARTIAL_UNKNOWN",
  BACKTICK_SUBSTITUTION: "PARTIAL_UNKNOWN",
  COMMAND_SUBSTITUTION: "PARTIAL_UNKNOWN",
  CONFIRM_REQUIRED: "PARTIAL_UNKNOWN",
  CURL_NO_URL: "PARTIAL_UNKNOWN",
  CURL_OUTPUT: "PARTIAL_UNKNOWN",
  DOTDOT_TARGET: "PARTIAL_UNKNOWN",
  DYNAMIC_CALL: "PARTIAL_UNKNOWN",
  DYNAMIC_EXPRESSION: "PARTIAL_UNKNOWN",
  EMPTY_COMMAND: "PARTIAL_UNKNOWN",
  ENCODED_COMMAND: "PARTIAL_UNKNOWN",
  ENV_ASSIGNMENT: "PARTIAL_UNKNOWN",
  ENV_COMMAND: "PARTIAL_UNKNOWN",
  EVAL: "PARTIAL_UNKNOWN",
  EXTRA_ARGUMENT: "PARTIAL_UNKNOWN",
  FIND_EXEC: "PARTIAL_UNKNOWN",
  GIT_CLONE_TARGET: "PARTIAL_UNKNOWN",
  GIT_PATH: "PARTIAL_UNKNOWN",
  GIT_REMOTE: "PARTIAL_UNKNOWN",
  GIT_SUBCOMMAND: "PARTIAL_UNKNOWN",
  HEREDOC: "PARTIAL_UNKNOWN",
  INTERACTIVE_SHELL: "PARTIAL_UNKNOWN",
  INTERPRETER_CODE: "PARTIAL_UNKNOWN",
  INVALID_URL: "PARTIAL_UNKNOWN",
  INVOKE_EXPRESSION: "PARTIAL_UNKNOWN",
  LITERAL_DOLLAR: "PARTIAL_UNKNOWN",
  MISSING_DESTINATION: "PARTIAL_UNKNOWN",
  MISSING_OPERAND: "PARTIAL_UNKNOWN",
  MISSING_PATH: "PARTIAL_UNKNOWN",
  MISSING_PROGRAM: "PARTIAL_UNKNOWN",
  MISSING_REDIRECT_TARGET: "PARTIAL_UNKNOWN",
  MISSING_URL: "PARTIAL_UNKNOWN",
  NEW_ITEM_TYPE: "PARTIAL_UNKNOWN",
  NODE_COMMAND: "PARTIAL_UNKNOWN",
  PACKAGE_INSTALL: "PARTIAL_UNKNOWN",
  PACKAGE_SUBCOMMAND: "PARTIAL_UNKNOWN",
  PIPELINE_CD: "PARTIAL_UNKNOWN",
  PIPED_INTERPRETER: "PARTIAL_UNKNOWN",
  POWERSHELL_ARGS: "PARTIAL_UNKNOWN",
  POWERSHELL_COMMAND: "PARTIAL_UNKNOWN",
  POWERSHELL_FILE: "PARTIAL_UNKNOWN",
  PROCESS_SUBSTITUTION: "PARTIAL_UNKNOWN",
  PYTHON_COMMAND: "PARTIAL_UNKNOWN",
  PYTHON_MODULE: "PARTIAL_UNKNOWN",
  REDIRECT_TARGET: "PARTIAL_UNKNOWN",
  SCRIPT_BLOCK: "PARTIAL_UNKNOWN",
  SCRIPT_FILE: "PARTIAL_UNKNOWN",
  STANDARD_STREAM: "PARTIAL_UNKNOWN",
  START_PROCESS_ARGS: "PARTIAL_UNKNOWN",
  STDIN: "PARTIAL_UNKNOWN",
  SUB_EXPRESSION: "PARTIAL_UNKNOWN",
  UNKNOWN_COMMAND: "PARTIAL_UNKNOWN",
  UNKNOWN_CWD: "PARTIAL_UNKNOWN",
  UNMODELLED_NODE: "PARTIAL_UNKNOWN",
  UNMODELLED_PARAMETER: "PARTIAL_UNKNOWN",
  UNRESOLVED_VARIABLE: "PARTIAL_UNKNOWN",
  UNSUPPORTED_OPERATOR: "PARTIAL_UNKNOWN",
  WGET_NO_URL: "PARTIAL_UNKNOWN",
  WGET_OUTPUT: "PARTIAL_UNKNOWN",
};

/** Status forced by one unknown reason code, per `UNKNOWN_REASON_STATUS_TABLE`. Unlisted codes fail closed to PARTIAL_UNKNOWN. */
export function statusForUnknownReason(
  reasonCode: string,
): "PARTIAL_UNKNOWN" | "PARSE_ERROR" {
  return UNKNOWN_REASON_STATUS_TABLE[reasonCode] === "PARSE_ERROR"
    ? "PARSE_ERROR"
    : "PARTIAL_UNKNOWN";
}

/**
 * Fail-closed status derivation. Precedence is strict:
 * parse error > any unknown > complete. A COMPLETE result requires
 * zero unknowns AND zero UNKNOWN effects. The parse-error branch
 * consults the status table as well as the flag: a `PARSE_ERROR`
 * reason code forces PARSE_ERROR even if `isParseError` was not
 * set (F-06).
 */
export function deriveStatus(input: {
  isParseError: boolean;
  unknowns: readonly UnknownRecord[];
  effects: readonly EffectRecord[];
}): AnalysisStatus {
  if (input.isParseError) return "PARSE_ERROR";
  if (
    input.unknowns.some(
      (un) => statusForUnknownReason(un.reasonCode) === "PARSE_ERROR",
    )
  ) {
    return "PARSE_ERROR";
  }
  if (input.unknowns.length > 0) return "PARTIAL_UNKNOWN";
  if (input.effects.some((fx) => fx.kind === "UNKNOWN")) return "PARTIAL_UNKNOWN";
  return "COMPLETE_WITHIN_SUBSET";
}

function spansEqual(a: SourceSpan, b: SourceSpan): boolean {
  return a.startByte === b.startByte && a.endByte === b.endByte;
}

/**
 * The `unknown.*` rule id / reason code convention both engines
 * share (`unknown.unresolved-variable` <-> `UNRESOLVED_VARIABLE`).
 * Used only when synthesising a missing `unknowns` entry.
 */
export function reasonCodeForUnknownRuleId(ruleId: string): string {
  if (ruleId.startsWith("unknown.")) {
    const code = ruleId
      .slice("unknown.".length)
      .toUpperCase()
      .replaceAll("-", "_");
    if (/^[A-Z][A-Z0-9_]*$/.test(code)) return code;
  }
  return "UNMODELLED_NODE";
}

/**
 * Enforce the UNKNOWN mirror invariant: every UNKNOWN effect has an
 * `unknowns` entry with the identical span, and every `unknowns`
 * entry has an UNKNOWN effect with the identical span. A missing
 * counterpart is added (never dropped); `repaired` reports whether
 * anything was added. Input arrays are not mutated. Effect order is
 * preserved; synthesised counterparts are appended.
 */
export function enforceUnknownMirror(
  effects: readonly EffectRecord[],
  unknowns: readonly UnknownRecord[],
): {
  effects: EffectRecord[];
  unknowns: UnknownRecord[];
  repaired: boolean;
} {
  const nextEffects = [...effects];
  const nextUnknowns = [...unknowns];
  let repaired = false;

  for (const fx of effects) {
    if (fx.kind !== "UNKNOWN") continue;
    const mirrored = nextUnknowns.some((un) => spansEqual(un.sourceSpan, fx.sourceSpan));
    if (!mirrored) {
      nextUnknowns.push({
        reasonCode: reasonCodeForUnknownRuleId(fx.ruleId),
        message: fx.reason,
        sourceSpan: { ...fx.sourceSpan },
      });
      repaired = true;
    }
  }
  for (const un of unknowns) {
    const mirrored = nextEffects.some(
      (fx) => fx.kind === "UNKNOWN" && spansEqual(fx.sourceSpan, un.sourceSpan),
    );
    if (!mirrored) {
      nextEffects.push({
        id: "",
        kind: "UNKNOWN",
        target: null,
        targetKind: "unknown",
        scope: "unknown",
        certainty: "unknown",
        outsideWorkspace: null,
        sourceSpan: { ...un.sourceSpan },
        ruleId: "unknown.unmodelled",
        reason: un.message,
      });
      repaired = true;
    }
  }
  return { effects: nextEffects, unknowns: nextUnknowns, repaired };
}

/** Deterministic effect ids `e1..eN` in the given (engine) order. Never re-sorts. */
export function renumberEffects(
  effects: readonly EffectRecord[],
): EffectRecord[] {
  return effects.map((fx, index) => ({ ...fx, id: `e${index + 1}` }));
}

/** The six fixed effect kinds, for validation. */
const EFFECT_KINDS: ReadonlySet<string> = new Set<string>([
  "READ",
  "WRITE",
  "DELETE",
  "NETWORK",
  "EXEC",
  "UNKNOWN",
]);

/** True when the byte span of an unknown covers a quote character in the command text. */
function spanCoversQuote(command: string, span: SourceSpan): boolean {
  const slice = Buffer.from(command, "utf8")
    .subarray(span.startByte, span.endByte)
    .toString("utf8");
  return slice.includes('"') || slice.includes("'");
}

/**
 * Evidence-driven limitations for one report. Every entry names the
 * concrete evidence for it; nothing is written when its trigger is
 * absent. The first entry is the standing disclaimer the spec
 * requires on every report surface (book §5.3/§12.3).
 */
export function computeLimitations(input: {
  platform: PlatformKind;
  /** False when the initial cwd is not an absolute path (T005 F-10). */
  initialCwdIsAbsolute: boolean;
  status: AnalysisStatus;
  effects: readonly EffectRecord[];
  unknowns: readonly UnknownRecord[];
  /** Raw command text, used only to test whether an expansion span covers a quote (F-11, F-07). */
  command: string;
}): string[] {
  const out: string[] = [
    "Static analysis only — the command was not executed; COMPLETE_WITHIN_SUBSET is a coverage statement, not a safety verdict.",
  ];
  if (input.platform === "windows") {
    out.push(
      "Windows was not tested on this machine (NOT_TESTED); Windows paths were checked lexically only.",
    );
  }
  if (!input.initialCwdIsAbsolute) {
    out.push(
      "The initial cwd is not an absolute path, so relative paths could not be resolved (T005 F-10: an illegal initial cwd leaves the workspace root unknown).",
    );
  }
  const codes = new Set(input.unknowns.map((un) => un.reasonCode));
  if (codes.has("DOTDOT_TARGET")) {
    out.push(
      "A path ending in '..' is labelled file/exact by the path resolver although it is a directory (T005 F-09); such targets are reported UNKNOWN instead of guessed.",
    );
  }
  if (codes.has("LITERAL_DOLLAR")) {
    out.push(
      "A literal '$' in a path is over-detected as dynamic by the variable expander (T005 F-12); single-quoted literal '$' text is reported UNKNOWN, never guessed.",
    );
  }
  // T005 F-11 (quote-blind expansion) is written only when the
  // evidence is quote-related (F-07): a DYNAMIC_EXPRESSION unknown,
  // or an expansion unknown (UNRESOLVED_VARIABLE /
  // DYNAMIC_EXPRESSION) whose span covers a quote character in the
  // command text. An unquoted unresolved variable (e.g.
  // `cat $UNSET_VAR/file.txt`) does not trigger it.
  const expansionSpansQuote = input.unknowns.some(
    (un) =>
      (un.reasonCode === "UNRESOLVED_VARIABLE" ||
        un.reasonCode === "DYNAMIC_EXPRESSION") &&
      spanCoversQuote(input.command, un.sourceSpan),
  );
  if (codes.has("DYNAMIC_EXPRESSION") || expansionSpansQuote) {
    out.push(
      "Variable expansion is quote-blind (T005 F-11): an expansion inside quotes is treated the same as an unquoted one; only the explicit variable snapshot is used, never the host environment.",
    );
  }
  if (input.effects.some((fx) => fx.ruleId === "pwsh.get-childitem.read")) {
    const heuristic = input.effects.some((fx) => {
      if (fx.ruleId !== "pwsh.get-childitem.read") return false;
      if (fx.scope === "pattern" || typeof fx.target !== "string") return false;
      const stripped = fx.target.replace(/[/\\]+$/, "");
      const last = stripped.split(/[/\\]/).pop() ?? "";
      return last.includes(".") && !last.startsWith(".");
    });
    if (heuristic) {
      out.push(
        "Get-ChildItem target kind is a lexical extension heuristic: a dotted directory name may be labelled file and a dotless file may be labelled directory.",
      );
    }
  }
  if (input.status === "PARSE_ERROR") {
    out.push(
      "The command boundary could not be recovered, so no effects are reported.",
    );
  }
  return out;
}

/** Assemble a complete `shellfootprint.report/v1` report from engine outputs. */
export function buildReport(input: {
  shell: ShellKind;
  platform: PlatformKind;
  /** Resolved final cwd, or null when the cwd itself is indeterminate. */
  cwd: string | null;
  /** False when the initial cwd is not an absolute path (T005 F-10). */
  initialCwdIsAbsolute: boolean;
  command: string;
  effects: readonly EffectRecord[];
  unknowns: readonly UnknownRecord[];
  isParseError: boolean;
}): AnalysisReport {
  // PARSE_ERROR reports no effects, however the engine answered:
  // an unrecoverable boundary cannot vouch for any effect. The
  // UNKNOWN mirror invariant does not apply to PARSE_ERROR either
  // (its unknowns entry spans the whole command with no effect to
  // mirror it) — enforcing it here would synthesise an effect into
  // a report that must contain none. The PARSE_ERROR branch keys
  // off the flag OR a PARSE_ERROR reason code (F-06): otherwise a
  // report whose derived status is PARSE_ERROR could still carry
  // effects, which `validateReport` would reject.
  const isParseErrorReport =
    input.isParseError ||
    input.unknowns.some(
      (un) => statusForUnknownReason(un.reasonCode) === "PARSE_ERROR",
    );
  const rawEffects = isParseErrorReport ? [] : input.effects;
  const mirrored = isParseErrorReport
    ? { effects: [], unknowns: [...input.unknowns], repaired: false }
    : enforceUnknownMirror(rawEffects, input.unknowns);
  const effects = renumberEffects(mirrored.effects);
  const status = deriveStatus({
    isParseError: isParseErrorReport,
    unknowns: mirrored.unknowns,
    effects,
  });
  return {
    schema: REPORT_SCHEMA,
    shell: input.shell,
    platform: input.platform,
    cwd: input.cwd,
    status,
    notExecuted: true,
    commandSha256: sha256Command(input.command),
    effects,
    unknowns: mirrored.unknowns,
    limitations: computeLimitations({
      platform: input.platform,
      initialCwdIsAbsolute: input.initialCwdIsAbsolute,
      status,
      effects,
      unknowns: mirrored.unknowns,
      command: input.command,
    }),
  };
}

/**
 * Structural validation of a finished report. Returns a list of
 * violations; empty means the report satisfies the v1 schema and the
 * fail-closed status invariants. It checks shape and consistency
 * only — it cannot prove the effects are semantically right.
 */
export function validateReport(report: AnalysisReport): string[] {
  const violations: string[] = [];
  if (report.schema !== REPORT_SCHEMA) {
    violations.push(`schema must be ${REPORT_SCHEMA}, got ${String(report.schema)}`);
  }
  if (report.shell !== "bash" && report.shell !== "pwsh") {
    violations.push(`shell must be bash or pwsh, got ${String(report.shell)}`);
  }
  if (report.platform !== "posix" && report.platform !== "windows") {
    violations.push(`platform must be posix or windows, got ${String(report.platform)}`);
  }
  if (report.notExecuted !== true) {
    violations.push("notExecuted must be true");
  }
  if (!/^[0-9a-f]{64}$/.test(report.commandSha256)) {
    violations.push("commandSha256 must be 64 lowercase hex characters");
  }
  if (report.cwd !== null && typeof report.cwd !== "string") {
    violations.push("cwd must be a string or null");
  }
  if (
    !Array.isArray(report.limitations) ||
    report.limitations.some((l) => typeof l !== "string" || l.length === 0)
  ) {
    violations.push("limitations must be an array of non-empty strings");
  }
  const ids = new Set<string>();
  report.effects.forEach((fx, index) => {
    if (fx.id !== `e${index + 1}`) {
      violations.push(`effect ${index} id must be e${index + 1}, got ${fx.id}`);
    }
    if (ids.has(fx.id)) violations.push(`duplicate effect id ${fx.id}`);
    ids.add(fx.id);
    if (!EFFECT_KINDS.has(fx.kind as EffectKind)) {
      violations.push(`effect ${fx.id} has unknown kind ${String(fx.kind)}`);
    }
  });
  const hasUnknownEffect = report.effects.some((fx) => fx.kind === "UNKNOWN");
  if (report.status === "COMPLETE_WITHIN_SUBSET") {
    if (hasUnknownEffect) violations.push("COMPLETE report must not contain an UNKNOWN effect");
    if (report.unknowns.length > 0) violations.push("COMPLETE report must not contain unknowns");
  } else if (report.status === "PARTIAL_UNKNOWN") {
    // The mirror invariant (`enforceUnknownMirror`) requires an
    // UNKNOWN effect AND an unknowns entry with matching spans, so
    // validation requires both, not either (F-05). The span-by-span
    // mirror check below runs for every non-PARSE_ERROR status and
    // pins the correspondence.
    if (!hasUnknownEffect || report.unknowns.length === 0) {
      violations.push("PARTIAL_UNKNOWN report needs an UNKNOWN effect and an unknowns entry");
    }
  } else if (report.status === "PARSE_ERROR") {
    if (report.effects.length > 0) violations.push("PARSE_ERROR report must not contain effects");
    if (report.unknowns.length === 0) violations.push("PARSE_ERROR report needs an unknowns entry");
    if (!report.unknowns.some((un) => un.reasonCode === "PARSE_ERROR")) {
      violations.push("PARSE_ERROR report needs a PARSE_ERROR unknowns entry");
    }
  } else {
    violations.push(`unknown status ${String(report.status)}`);
  }
  if (report.status !== "PARSE_ERROR") {
    for (const un of report.unknowns) {
      if (
        !report.effects.some(
          (fx) =>
            fx.kind === "UNKNOWN" &&
            fx.sourceSpan.startByte === un.sourceSpan.startByte &&
            fx.sourceSpan.endByte === un.sourceSpan.endByte,
        )
      ) {
        violations.push(
          `unknowns entry ${un.reasonCode} at ${un.sourceSpan.startByte}-${un.sourceSpan.endByte} has no matching UNKNOWN effect`,
        );
      }
    }
    for (const fx of report.effects) {
      if (fx.kind !== "UNKNOWN") continue;
      if (
        !report.unknowns.some(
          (un) =>
            un.sourceSpan.startByte === fx.sourceSpan.startByte &&
            un.sourceSpan.endByte === fx.sourceSpan.endByte,
        )
      ) {
        violations.push(
          `UNKNOWN effect ${fx.id} at ${fx.sourceSpan.startByte}-${fx.sourceSpan.endByte} has no matching unknowns entry`,
        );
      }
    }
  }
  return violations;
}
