/**
 * P036 ShellFootprint — frozen core type contract (T002).
 *
 * Source of truth: IMPLEMENTATION_PLAN.md §5 and PROJECT_BOOK.md §7
 * (SPEC_VERSION 1.0.0). These types are frozen: T003–T008 build against
 * them and must not widen them without an ADR.
 *
 * Status semantics (plan §5.5 / book §6.6):
 * - COMPLETE_WITHIN_SUBSET only when every effect-relevant AST node,
 *   command, variable and path is inside an explicitly modelled rule.
 * - Any unmodelled or dynamic part forces PARTIAL_UNKNOWN.
 * - Unrecoverable command boundaries force PARSE_ERROR.
 * - There is deliberately no SAFE status and no equivalent of one:
 *   COMPLETE_WITHIN_SUBSET is a coverage statement, not a safety verdict.
 *   The report never claims a command is safe.
 */

/** Shell whose grammar the command text is parsed with. Never guessed. */
export type ShellKind = "bash" | "pwsh";

/** Path flavour used for lexical normalisation. Explicit per request. */
export type PlatformKind = "posix" | "windows";

/** Input to the single core analysis entry point. */
export interface AnalyzeInput {
  shell: ShellKind;
  command: string;
  cwd: string;
  platform: PlatformKind;
  /**
   * Explicit caller-supplied variable snapshot only. The analyser never
   * reads process.env, the host shell profile, or any other ambient
   * environment. Values live in request memory only.
   */
  variables?: Record<string, string>;
}

/** The six fixed effect kinds. This set is closed. */
export type EffectKind =
  | "READ"
  | "WRITE"
  | "DELETE"
  | "NETWORK"
  | "EXEC"
  | "UNKNOWN";

/** Analysis status. Closed set; SAFE (or any equivalent) is forbidden. */
export type AnalysisStatus =
  | "COMPLETE_WITHIN_SUBSET"
  | "PARTIAL_UNKNOWN"
  | "PARSE_ERROR";

/** Byte + row/column span into the original command text. */
export interface SourceSpan {
  startByte: number;
  endByte: number;
  startRow: number;
  startColumn: number;
  endRow: number;
  endColumn: number;
}

/** One statically inferred effect (book §6.2). */
export interface EffectRecord {
  id: string;
  kind: EffectKind;
  /** Target path, network target, process name, or null when unknown. */
  target: string | null;
  targetKind:
    | "file"
    | "directory"
    | "pattern"
    | "network"
    | "process"
    | "unknown";
  scope: "exact" | "directory" | "pattern" | "unknown";
  certainty: "known" | "possible" | "unknown";
  /**
   * Lexically outside the workspace (cwd) after normalisation, or null
   * when the notion does not apply (network / process / unknown targets).
   * true is a boundary hint only — never an automatic verdict of malice.
   */
  outsideWorkspace: boolean | null;
  sourceSpan: SourceSpan;
  /** Stable rule id, e.g. "bash.find.delete" / "pwsh.remove-item.delete". */
  ruleId: string;
  /** Human-readable reason for this effect. No variable values. */
  reason: string;
}

/** One fail-closed unknown item: what could not be determined, and why. */
export interface UnknownRecord {
  reasonCode: string;
  message: string;
  sourceSpan: SourceSpan;
}

/** Frozen report schema identifier. */
export const REPORT_SCHEMA = "shellfootprint.report/v1" as const;

/** The analysis report (book §7.2). */
export interface AnalysisReport {
  schema: typeof REPORT_SCHEMA;
  shell: ShellKind;
  platform: PlatformKind;
  /** Resolved cwd, or null when the cwd itself is indeterminate. */
  cwd: string | null;
  status: AnalysisStatus;
  /** The command was never executed. Always true. */
  notExecuted: true;
  /** SHA-256 of the raw command text. The report carries no command text. */
  commandSha256: string;
  effects: EffectRecord[];
  unknowns: UnknownRecord[];
  limitations: string[];
}

/**
 * Core analysis entry point (plan §5.3 / book §7.3, as amended by
 * ADR-001). Asynchronous because the PowerShell parser
 * (`tree-sitter-pwsh`, ESM-only) loads via dynamic `import()`, so the
 * PowerShell rules are async; a synchronous signature cannot drive
 * them. The report schema is unchanged by ADR-001.
 *
 * Contract: pure static analysis — no shell, no child process, no
 * network, no host-environment reads. Same version + same input
 * must yield a deterministically equivalent effect set. CLI, HTTP
 * API and UI all share this one function.
 */
export type AnalyzeCommand = (input: AnalyzeInput) => Promise<AnalysisReport>;
