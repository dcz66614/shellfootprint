/**
 * P036 ShellFootprint — browser client for the loopback API (T011).
 *
 * Source of truth: PROJECT_BOOK.md §7.4 (POST /api/analyze,
 * GET /api/meta, loopback only, no CORS, no request-body logging, no
 * persistence). This client only ever talks to the same origin that
 * served the page (the loopback server); it never contacts any other
 * host. It never logs, stores or persists the command text, the cwd
 * or variable values: nothing is written to localStorage,
 * sessionStorage or any log.
 */

import type { AnalyzeInput, AnalysisReport } from "../core/types.js";
import type { ServerMeta } from "../server/server.js";

/** POST /api/analyze. Returns the report; throws on any failure. */
export async function analyzeCommand(input: AnalyzeInput): Promise<AnalysisReport> {
  const res = await fetch("/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(`分析请求失败（HTTP ${res.status}）`);
  }
  const report = (await res.json()) as AnalysisReport;
  if (report === null || typeof report !== "object" || report.schema !== "shellfootprint.report/v1") {
    throw new Error("服务器返回了无法识别的报告");
  }
  return report;
}

/** GET /api/meta. Returns null when the metadata endpoint is unavailable. */
export async function fetchMeta(): Promise<ServerMeta | null> {
  try {
    const res = await fetch("/api/meta");
    if (!res.ok) return null;
    return (await res.json()) as ServerMeta;
  } catch {
    return null;
  }
}
