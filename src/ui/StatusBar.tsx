/**
 * P036 ShellFootprint — status bar (T011).
 *
 * PROJECT_BOOK.md §5.3: only COMPLETE_WITHIN_SUBSET /
 * PARTIAL_UNKNOWN / PARSE_ERROR may be shown, and the interface must
 * always display "静态分析；命令尚未执行；不构成安全保证。".
 * This bar is rendered in the page header on every render — before,
 * during and after any analysis — so the disclaimer is always
 * visible, and the NOT_EXECUTED execution status is always visible
 * next to it. There is no SAFE status and no equivalent of one.
 */

import type { AnalysisReport } from "../core/types.js";
import { DISCLAIMER_TEXT, EXECUTION_STATUS } from "./kinds.js";

export function StatusBar({ report }: { report: AnalysisReport | null }): React.ReactElement {
  return (
    <div className="status-bar" role="status" aria-label="分析状态">
      <span className="disclaimer">{DISCLAIMER_TEXT}</span>
      <span className="execution-status">
        执行状态：<strong>{EXECUTION_STATUS}</strong>
      </span>
      {report !== null && (
        <span className="report-status">
          报告状态：<strong>{report.status}</strong>
          <span className="status-note">
            {report.status === "COMPLETE_WITHIN_SUBSET"
              ? "（覆盖范围内的语法与副作用均已识别；这不代表安全）"
              : report.status === "PARTIAL_UNKNOWN"
                ? "（至少一个命令、路径或语义无法判断）"
                : "（语法解析失败，不能可靠建立完整命令结构）"}
          </span>
        </span>
      )}
    </div>
  );
}
