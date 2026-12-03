/**
 * P036 ShellFootprint — left column: command sequence (T011,
 * PROJECT_BOOK.md §5.1).
 *
 * Shows the input text split into segments (see ./segments.ts,
 * presentation-only) with the && / || / ; / pipe relation between
 * them, each segment's UTF-8 byte range, and the report effects
 * anchored inside it (matched by EffectRecord.sourceSpan). Selecting
 * a segment highlights its effects in the graph and the details
 * panel; selecting an effect here selects it there too.
 */

import type { EffectRecord } from "../core/types.js";
import { KindBadge } from "./kinds.js";
import { segmentIndexForByte, splitCommandSegments } from "./segments.js";

interface CommandSequenceProps {
  command: string;
  effects: readonly EffectRecord[];
  selectedEffectId: string | null;
  onSelectEffect: (effectId: string) => void;
}

export function CommandSequence({
  command,
  effects,
  selectedEffectId,
  onSelectEffect,
}: CommandSequenceProps): React.ReactElement {
  const segments = splitCommandSegments(command);
  const effectsBySegment: EffectRecord[][] = segments.map(() => []);
  for (const effect of effects) {
    const index = segmentIndexForByte(segments, effect.sourceSpan.startByte);
    (effectsBySegment[index] as EffectRecord[]).push(effect);
  }
  return (
    <section className="command-sequence" aria-label="命令序列">
      <h2>命令序列</h2>
      <p className="segmentation-note">
        切分仅为展示：段落划分不代表执行语义，效果与状态均来自分析报告原文。
      </p>
      {segments.length === 0 || (segments.length === 1 && segments[0]?.text === "") ? (
        <p className="empty-note">尚未输入命令。</p>
      ) : (
        <ol className="segment-list">
          {segments.map((segment, index) => (
            <li key={index} className="segment">
              {segment.operatorBefore !== null && (
                <p className="segment-operator" aria-label={`与上一段的关系：${segment.operatorMeaning ?? ""}`}>
                  <code>{segment.operatorBefore}</code> — {segment.operatorMeaning}
                </p>
              )}
              <p className="segment-text">
                <span className="segment-index" aria-label={`第 ${index + 1} 段`}>
                  {index + 1}.
                </span>{" "}
                <code>{segment.text}</code>
              </p>
              <p className="segment-span">
                源码范围：字节 {segment.startByte}–{segment.endByte}
              </p>
              {(effectsBySegment[index] as EffectRecord[]).length > 0 && (
                <ul className="segment-effects">
                  {(effectsBySegment[index] as EffectRecord[]).map((effect) => (
                    <li key={effect.id}>
                      <button
                        type="button"
                        className={
                          selectedEffectId === effect.id
                            ? "effect-chip selected"
                            : "effect-chip"
                        }
                        onClick={() => onSelectEffect(effect.id)}
                        aria-pressed={selectedEffectId === effect.id}
                        aria-label={`${effect.kind}：${effect.target ?? "未知目标"}，规则 ${effect.ruleId}`}
                      >
                        <KindBadge kind={effect.kind} />
                        <span className="effect-target">{effect.target ?? "未知目标"}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
