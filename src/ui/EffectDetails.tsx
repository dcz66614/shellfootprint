/**
 * P036 ShellFootprint — right column: effect details (T011,
 * PROJECT_BOOK.md §5.1).
 *
 * Shows the selected effect's category, target scope, evidence
 * source (rule id + source span), certainty and UNKNOWN reason. The
 * UNKNOWN section always lists every unknown record of the report
 * (reason code + message), so an UNKNOWN is never a bare grey node:
 * the reason it could not be determined is on screen with it.
 */

import type { AnalysisReport, EffectRecord } from "../core/types.js";
import { KindBadge } from "./kinds.js";

interface EffectDetailsProps {
  report: AnalysisReport;
  selectedEffectId: string | null;
  onSelectEffect: (effectId: string) => void;
}

function certaintyText(certainty: EffectRecord["certainty"]): string {
  return certainty === "known"
    ? "已知"
    : certainty === "possible"
      ? "可能（模式/范围匹配）"
      : "未知";
}

function scopeText(effect: EffectRecord): string {
  if (effect.scope === "exact") return "精确目标";
  if (effect.scope === "directory") return "目录子树";
  if (effect.scope === "pattern") return "模式匹配范围";
  return "范围未知";
}

function outsideText(effect: EffectRecord): string {
  if (effect.outsideWorkspace === true) return "是：词法路径超出工作目录（仅为边界提示，不自动代表恶意）";
  if (effect.outsideWorkspace === false) return "否：在工作目录内";
  return "不适用（网络 / 进程 / 未知目标）";
}

export function EffectDetails({
  report,
  selectedEffectId,
  onSelectEffect,
}: EffectDetailsProps): React.ReactElement {
  const selected =
    report.effects.find((e) => e.id === selectedEffectId) ??
    report.effects.find((e) => e.kind === "UNKNOWN") ??
    report.effects[0] ??
    null;
  return (
    <section className="effect-details" aria-label="影响详情">
      <h2>影响详情</h2>
      {selected === null ? (
        <p className="empty-note">报告中没有影响记录。</p>
      ) : (
        <dl className="details-list">
          <div>
            <dt>操作类别</dt>
            <dd>
              <KindBadge kind={selected.kind} />
            </dd>
          </div>
          <div>
            <dt>目标</dt>
            <dd>{selected.target ?? "未知目标"}</dd>
          </div>
          <div>
            <dt>目标类型</dt>
            <dd>{selected.targetKind}</dd>
          </div>
          <div>
            <dt>目标范围</dt>
            <dd>{scopeText(selected)}</dd>
          </div>
          <div>
            <dt>超出工作目录</dt>
            <dd>{outsideText(selected)}</dd>
          </div>
          <div>
            <dt>证据来源</dt>
            <dd>
              规则 {selected.ruleId}；源码范围 字节 {selected.sourceSpan.startByte}–
              {selected.sourceSpan.endByte}（行 {selected.sourceSpan.startRow + 1}，列{" "}
              {selected.sourceSpan.startColumn + 1} 起）
            </dd>
          </div>
          <div>
            <dt>确定性</dt>
            <dd>{certaintyText(selected.certainty)}</dd>
          </div>
          <div>
            <dt>说明</dt>
            <dd>{selected.reason}</dd>
          </div>
        </dl>
      )}
      <div className="unknown-section">
        <h3>UNKNOWN 详情（{report.unknowns.length}）</h3>
        {report.unknowns.length === 0 ? (
          <p className="empty-note">本报告没有 UNKNOWN 记录。</p>
        ) : (
          <ul>
            {report.unknowns.map((unknown, index) => (
              <li key={`${unknown.reasonCode}-${index}`}>
                <p>
                  <strong>{unknown.reasonCode}</strong>
                </p>
                <p>{unknown.message}</p>
                <p className="unknown-span">
                  源码范围：字节 {unknown.sourceSpan.startByte}–{unknown.sourceSpan.endByte}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="limitations-section">
        <h3>报告限制</h3>
        <ul>
          {report.limitations.map((limitation, index) => (
            <li key={index}>{limitation}</li>
          ))}
        </ul>
        <p>
          <button
            type="button"
            className="link-button"
            onClick={() => {
              const firstUnknown = report.effects.find((e) => e.kind === "UNKNOWN");
              if (firstUnknown !== undefined) onSelectEffect(firstUnknown.id);
            }}
            disabled={report.effects.every((e) => e.kind !== "UNKNOWN")}
          >
            查看第一个 UNKNOWN 影响
          </button>
        </p>
      </div>
    </section>
  );
}
