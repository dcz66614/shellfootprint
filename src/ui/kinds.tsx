/**
 * P036 ShellFootprint — visual semantics for the six effect kinds (T011).
 *
 * Source of truth: PROJECT_BOOK.md §5.2 (kind -> colour suggestion and
 * mandatory text label) and §5.3 (status set). Colour is never the only
 * carrier: every kind always ships with its text label plus a distinct
 * shape/icon, a legend entry, and a keyboard-readable name.
 *
 * This module is presentation only. It never decides whether an effect
 * exists or what it means; that comes from the API report.
 */

import type { EffectKind } from "../core/types.js";

/** The six fixed effect kinds, in legend order (book §5.2). */
export const EFFECT_KINDS: readonly EffectKind[] = [
  "READ",
  "WRITE",
  "DELETE",
  "NETWORK",
  "EXEC",
  "UNKNOWN",
] as const;

/** Distinct SVG shape per kind, drawn next to the text label. */
export type KindShape =
  | "circle"
  | "square"
  | "triangle"
  | "diamond"
  | "hexagon"
  | "question";

export interface KindMeta {
  /** Mandatory text label (book §5.2, "必须显示的文字"). */
  label: EffectKind;
  /** Suggested colour (book §5.2, "视觉建议") — decorative only. */
  color: string;
  /** Distinct shape/icon so the kind is recognisable without colour. */
  shape: KindShape;
  /** One-line plain-language meaning, shown in the legend. */
  meaning: string;
}

export const KIND_META: Readonly<Record<EffectKind, KindMeta>> = {
  READ: {
    label: "READ",
    color: "#2563eb",
    shape: "circle",
    meaning: "读取文件或目录内容",
  },
  WRITE: {
    label: "WRITE",
    color: "#ea580c",
    shape: "square",
    meaning: "写入或创建文件内容",
  },
  DELETE: {
    label: "DELETE",
    color: "#dc2626",
    shape: "triangle",
    meaning: "删除文件或目录",
  },
  NETWORK: {
    label: "NETWORK",
    color: "#7c3aed",
    shape: "diamond",
    meaning: "访问网络目标",
  },
  EXEC: {
    label: "EXEC",
    color: "#0891b2",
    shape: "hexagon",
    meaning: "启动外部进程",
  },
  UNKNOWN: {
    label: "UNKNOWN",
    color: "#6b7280",
    shape: "question",
    meaning: "影响无法静态确定",
  },
};

/**
 * The status-bar disclaimer (book §5.3, verbatim). It is rendered in the
 * page header at all times — before, during and after any analysis — and
 * repeated next to the report status.
 */
export const DISCLAIMER_TEXT =
  "静态分析；命令尚未执行；不构成安全保证。";

/** Execution status. The UI never executes a command, so this is constant. */
export const EXECUTION_STATUS = "NOT_EXECUTED";

/**
 * Small inline SVG glyph for one kind, for use inside an <svg> (a <g>
 * centred on 0,0, sized to fit a 16x16 box). Shape + (for UNKNOWN) a
 * question mark and dashed outline make the kind recognisable without
 * colour.
 */
export function KindGlyph({ kind }: { kind: EffectKind }): React.ReactElement {
  const meta = KIND_META[kind];
  const stroke = meta.color;
  switch (meta.shape) {
    case "circle":
      return (
        <g aria-hidden="true">
          <circle cx="0" cy="0" r="6" fill="none" stroke={stroke} strokeWidth="2" />
        </g>
      );
    case "square":
      return (
        <g aria-hidden="true">
          <rect x="-6" y="-6" width="12" height="12" fill="none" stroke={stroke} strokeWidth="2" />
        </g>
      );
    case "triangle":
      return (
        <g aria-hidden="true">
          <polygon points="0,-7 7,6 -7,6" fill="none" stroke={stroke} strokeWidth="2" />
        </g>
      );
    case "diamond":
      return (
        <g aria-hidden="true">
          <polygon points="0,-7 7,0 0,7 -7,0" fill="none" stroke={stroke} strokeWidth="2" />
        </g>
      );
    case "hexagon":
      return (
        <g aria-hidden="true">
          <polygon points="0,-7 6,-3.5 6,3.5 0,7 -6,3.5 -6,-3.5" fill="none" stroke={stroke} strokeWidth="2" />
        </g>
      );
    case "question":
      return (
        <g aria-hidden="true">
          <circle cx="0" cy="0" r="6.5" fill="none" stroke={stroke} strokeWidth="1.5" strokeDasharray="3 2" />
          <text x="0" y="4.5" textAnchor="middle" fontSize="10" fontWeight="700" fill={stroke}>?</text>
        </g>
      );
  }
}

/**
 * HTML badge: shape glyph + mandatory text label. Used in the graph
 * legend, the details panel, the command sequence and the directory
 * tree, so the kind is readable as text everywhere it appears.
 */
export function KindBadge({ kind }: { kind: EffectKind }): React.ReactElement {
  const meta = KIND_META[kind];
  return (
    <span
      className={`kind-badge kind-${kind.toLowerCase()}`}
      style={{ borderColor: meta.color, color: meta.color }}
    >
      <svg width="14" height="14" viewBox="-8 -8 16 16" aria-hidden="true" focusable="false">
        <KindGlyph kind={kind} />
      </svg>
      <span>{meta.label}</span>
    </span>
  );
}
