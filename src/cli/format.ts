/**
 * P036 ShellFootprint — CLI report formatting (T009).
 *
 * Pure string building over a finished `AnalysisReport`. Neither
 * formatter emits the raw command text (the report carries only
 * `commandSha256`) or any variable value (the report carries no
 * variable values at all; `--var` names are listed without values).
 *
 * - JSON: exactly one `shellfootprint.report/v1` document, so
 *   stdout stays machine-readable with no extra lines.
 * - Text: a human-readable effects / unknowns / status summary
 *   plus the standing disclaimer (book §5.3) and the cwd source
 *   annotation (book §6.3).
 */

import type { AnalysisReport } from "../core/types.js";
import type { AnalyzeOptions } from "./args.js";

/** JSON output: the report document only, pretty-printed. */
export function formatJsonReport(report: AnalysisReport): string {
  return JSON.stringify(report, null, 2);
}

/** One-line cwd-source annotation (book §6.3). */
export function formatCwdSourceNote(options: AnalyzeOptions): string {
  const source =
    options.cwdSource === "explicit"
      ? "explicit --cwd"
      : "default: startup working directory (process.cwd())";
  return `cwd (input): ${options.cwd} [source: ${source}]`;
}

/** Human-readable text summary of a finished report. */
export function formatTextReport(
  report: AnalysisReport,
  options: AnalyzeOptions,
): string {
  const lines: string[] = [];
  lines.push("ShellFootprint — static analysis only; the command was not executed.");
  lines.push("COMPLETE_WITHIN_SUBSET is a coverage statement, not a safety verdict.");
  lines.push(`shell: ${report.shell}`);
  lines.push(`platform: ${report.platform}`);
  lines.push(formatCwdSourceNote(options));
  lines.push(
    `cwd (after analysis): ${report.cwd === null ? "indeterminate" : report.cwd}`,
  );
  lines.push(`status: ${report.status}`);
  lines.push(`command sha256: ${report.commandSha256}`);
  const variableNames = Object.keys(options.variables);
  lines.push(
    variableNames.length === 0
      ? "variables: none provided"
      : `variables: ${variableNames.length} provided (${variableNames.join(", ")}; values never shown)`,
  );
  lines.push("");
  lines.push(`effects (${report.effects.length}):`);
  if (report.effects.length === 0) {
    lines.push("  (none)");
  }
  for (const fx of report.effects) {
    const target = fx.target === null ? "(unknown target)" : fx.target;
    const outside = fx.outsideWorkspace === true ? " [outside workspace]" : "";
    lines.push(
      `  ${fx.id} ${fx.kind} ${target} [${fx.scope}, ${fx.certainty}]${outside} (${fx.ruleId}) — ${fx.reason}`,
    );
  }
  lines.push("");
  lines.push(`unknowns (${report.unknowns.length}):`);
  if (report.unknowns.length === 0) {
    lines.push("  (none)");
  }
  for (const un of report.unknowns) {
    lines.push(
      `  - ${un.reasonCode} (bytes ${un.sourceSpan.startByte}-${un.sourceSpan.endByte}): ${un.message}`,
    );
  }
  lines.push("");
  lines.push(`limitations (${report.limitations.length}):`);
  for (const limitation of report.limitations) {
    lines.push(`  - ${limitation}`);
  }
  return lines.join("\n");
}
