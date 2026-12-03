/**
 * P036 ShellFootprint — middle column: impact graph (T011,
 * PROJECT_BOOK.md §5.1/§5.2).
 *
 * Layered SVG (the plan's failure fallback: a layered SVG/list is
 * acceptable as long as the tree and the relations survive): one
 * command node per input segment on the left, one node per report
 * effect on the right, edges from a segment to the effects anchored
 * inside it. Every node carries its kind as text (READ / WRITE /
 * DELETE / NETWORK / EXEC / UNKNOWN), a distinct shape glyph and a
 * keyboard-readable name, plus a full legend above the graph. The
 * same relations are repeated as a plain-text list below the SVG so
 * the graph is usable without sight and without SVG.
 *
 * Selecting a node selects the effect in the details panel (and
 * vice versa). Nodes are keyboard-focusable buttons.
 */

import type { AnalysisReport, EffectRecord } from "../core/types.js";
import { EFFECT_KINDS, KIND_META, KindBadge, KindGlyph } from "./kinds.js";
import { segmentIndexForByte, splitCommandSegments } from "./segments.js";

const CMD_X = 8;
const CMD_W = 208;
const EFF_X = 288;
const EFF_W = 352;
const NODE_H = 56;
const GAP = 10;
const TOP = 8;
const SVG_W = 648;

/** Split `text` into lines of at most `maxChars` characters. */
function wrapText(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  let rest = text;
  while (rest.length > maxChars) {
    lines.push(rest.slice(0, maxChars));
    rest = rest.slice(maxChars);
  }
  if (rest !== "") lines.push(rest);
  return lines.length === 0 ? [""] : lines;
}

interface GraphNode {
  key: string;
  kind: "command" | EffectRecord["kind"];
  title: string;
  lines: string[];
  x: number;
  y: number;
  effectId: string | null;
  segmentIndex: number;
  ariaLabel: string;
}

interface ImpactGraphProps {
  report: AnalysisReport;
  command: string;
  selectedEffectId: string | null;
  onSelectEffect: (effectId: string) => void;
}

export function ImpactGraph({
  report,
  command,
  selectedEffectId,
  onSelectEffect,
}: ImpactGraphProps): React.ReactElement {
  const segments = splitCommandSegments(command);
  const effectsBySegment: EffectRecord[][] = segments.map(() => []);
  for (const effect of report.effects) {
    const index = segmentIndexForByte(segments, effect.sourceSpan.startByte);
    (effectsBySegment[index] as EffectRecord[]).push(effect);
  }

  const commandNodes: GraphNode[] = segments.map((segment, index) => ({
    key: `cmd-${index}`,
    kind: "command",
    title: `命令 ${index + 1}`,
    lines: wrapText(segment.text === "" ? "(空)" : segment.text, 26).slice(0, 2),
    x: CMD_X,
    y: TOP + index * (NODE_H + GAP),
    effectId: null,
    segmentIndex: index,
    ariaLabel: `命令 ${index + 1}：${segment.text === "" ? "空" : segment.text}`,
  }));

  const effectNodes: GraphNode[] = [];
  let effectRow = 0;
  segments.forEach((segment, segmentIndex) => {
    for (const effect of effectsBySegment[segmentIndex] as EffectRecord[]) {
      const target = effect.target ?? "未知目标";
      effectNodes.push({
        key: effect.id,
        kind: effect.kind,
        title: effect.kind,
        lines: wrapText(target, 40).slice(0, 2),
        x: EFF_X,
        y: TOP + effectRow * (NODE_H + GAP),
        effectId: effect.id,
        segmentIndex,
        ariaLabel:
          `${effect.kind}：${target}，` +
          `目标类型 ${effect.targetKind}，确定性 ${effect.certainty}，` +
          `规则 ${effect.ruleId}` +
          (effect.outsideWorkspace === true ? "，超出工作目录" : ""),
      });
      effectRow += 1;
    }
  });

  const height =
    TOP * 2 +
    Math.max(commandNodes.length, effectNodes.length, 1) * (NODE_H + GAP);

  const edgeFor = (effectNode: GraphNode): { x1: number; y1: number; x2: number; y2: number } | null => {
    const cmd = commandNodes[effectNode.segmentIndex];
    if (cmd === undefined) return null;
    return {
      x1: CMD_X + CMD_W,
      y1: cmd.y + NODE_H / 2,
      x2: EFF_X,
      y2: effectNode.y + NODE_H / 2,
    };
  };

  const nodeRect = (node: GraphNode): React.ReactElement => {
    const isCommand = node.kind === "command";
    const meta = isCommand ? null : KIND_META[node.kind as EffectRecord["kind"]];
    const selected = node.effectId !== null && node.effectId === selectedEffectId;
    const width = isCommand ? CMD_W : EFF_W;
    const fill = selected ? "#fff7ed" : "#ffffff";
    const stroke = isCommand ? "#374151" : (meta?.color ?? "#374151");
    const dash = node.kind === "UNKNOWN" ? "5 3" : undefined;
    return (
      <g
        key={node.key}
        tabIndex={0}
        role="button"
        aria-label={node.ariaLabel}
        aria-pressed={node.effectId === null ? undefined : selected}
        onClick={() => {
          if (node.effectId !== null) onSelectEffect(node.effectId);
        }}
        onKeyDown={(event) => {
          if ((event.key === "Enter" || event.key === " ") && node.effectId !== null) {
            event.preventDefault();
            onSelectEffect(node.effectId);
          }
        }}
        style={{ cursor: node.effectId === null ? "default" : "pointer", outline: "none" }}
      >
        <rect
          x={node.x}
          y={node.y}
          width={width}
          height={NODE_H}
          rx={isCommand ? 4 : node.kind === "WRITE" ? 12 : 4}
          fill={fill}
          stroke={stroke}
          strokeWidth={selected ? 3 : 1.5}
          strokeDasharray={dash}
        />
        {!isCommand && meta !== null && (
          <g transform={`translate(${node.x + 16}, ${node.y + 28})`}>
            <KindGlyph kind={node.kind as EffectRecord["kind"]} />
          </g>
        )}
        <text
          x={node.x + (isCommand ? 10 : 30)}
          y={node.y + 21}
          fontSize="12"
          fontWeight="700"
          fill="#111827"
        >
          {node.title}
        </text>
        {node.lines.map((line, i) => (
          <text
            key={i}
            x={node.x + (isCommand ? 10 : 30)}
            y={node.y + 38 + i * 13}
            fontSize="11"
            fill="#374151"
          >
            {line}
          </text>
        ))}
      </g>
    );
  };

  return (
    <section className="impact-graph" aria-label="影响关系图">
      <h2>影响关系图</h2>
      <ul className="legend" aria-label="图例：影响类别">
        {EFFECT_KINDS.map((kind) => (
          <li key={kind}>
            <KindBadge kind={kind} />
            <span className="legend-meaning">{KIND_META[kind].meaning}</span>
          </li>
        ))}
      </ul>
      {effectNodes.length === 0 ? (
        <p className="empty-note">报告中没有影响记录。</p>
      ) : (
        <svg
          viewBox={`0 0 ${SVG_W} ${height}`}
          width="100%"
          role="group"
          aria-label="影响关系图：左侧为命令片段，右侧为影响节点，连线表示归属"
        >
          {effectNodes.map((node) => {
            const edge = edgeFor(node);
            if (edge === null) return null;
            const midX = (edge.x1 + edge.x2) / 2;
            return (
              <path
                key={`edge-${node.key}`}
                d={`M ${edge.x1} ${edge.y1} C ${midX} ${edge.y1}, ${midX} ${edge.y2}, ${edge.x2} ${edge.y2}`}
                fill="none"
                stroke="#9ca3af"
                strokeWidth="1.5"
                aria-hidden="true"
              />
            );
          })}
          {commandNodes.map(nodeRect)}
          {effectNodes.map(nodeRect)}
        </svg>
      )}
      <div className="graph-list">
        <h3>关系列表</h3>
        <ul>
          {report.effects.map((effect) => {
            const segmentIndex = segmentIndexForByte(
              segments,
              effect.sourceSpan.startByte,
            );
            const segment = segments[segmentIndex];
            return (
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
                >
                  <KindBadge kind={effect.kind} />
                  <span>
                    命令 {segmentIndex + 1}「{segment?.text ?? ""}」→{" "}
                    {effect.target ?? "未知目标"}（规则 {effect.ruleId}）
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
