/**
 * P036 ShellFootprint — bottom/drawer directory tree (T011,
 * PROJECT_BOOK.md §5.1).
 *
 * Groups the report's path targets by path level (see ./tree.ts).
 * Each node shows its name, the effect kinds on that exact target
 * as text badges, and — as text, never colour alone — whether the
 * target is lexically outside the workspace. The same target may
 * carry several effects (e.g. READ + DELETE on one directory); all
 * of them are listed on the node. Nodes with children are expandable
 * buttons with aria-expanded; expansion state is controlled by the
 * parent so tests can render both states.
 */

import type { AnalysisReport } from "../core/types.js";
import { KindBadge } from "./kinds.js";
import {
  allNodePaths,
  buildDirectoryTree,
  subtreeHasOutsideWorkspace,
  type TreeNode,
} from "./tree.js";

interface DirectoryTreeProps {
  report: AnalysisReport;
  expanded: ReadonlySet<string>;
  onToggle: (fullPath: string) => void;
  onSelectEffect: (effectId: string) => void;
}

function TreeNodeRow({
  node,
  depth,
  expanded,
  onToggle,
  onSelectEffect,
}: {
  node: TreeNode;
  depth: number;
  expanded: ReadonlySet<string>;
  onToggle: (fullPath: string) => void;
  onSelectEffect: (effectId: string) => void;
}): React.ReactElement {
  const isOpen = node.fullPath === "" || expanded.has(node.fullPath);
  const hasChildren = node.children.length > 0;
  const outside = subtreeHasOutsideWorkspace(node);
  return (
    <li className="tree-node">
      <div className="tree-row" style={{ paddingLeft: `${depth * 20}px` }}>
        {hasChildren ? (
          <button
            type="button"
            className="tree-toggle"
            aria-expanded={isOpen}
            aria-label={`${isOpen ? "折叠" : "展开"}目录 ${node.name}`}
            onClick={() => onToggle(node.fullPath)}
          >
            {isOpen ? "▾" : "▸"}
          </button>
        ) : (
          <span className="tree-toggle-spacer" aria-hidden="true" />
        )}
        <span className="tree-name">{node.name}</span>
        {node.effects.map((effect) => (
          <button
            key={effect.id}
            type="button"
            className="tree-effect"
            onClick={() => onSelectEffect(effect.id)}
            aria-label={`查看影响：${effect.kind} ${effect.target ?? "未知目标"}`}
          >
            <KindBadge kind={effect.kind} />
          </button>
        ))}
        {outside && <span className="outside-badge">超出工作目录</span>}
      </div>
      {hasChildren && isOpen && (
        <ul className="tree-children">
          {node.children.map((child) => (
            <TreeNodeRow
              key={child.fullPath}
              node={child}
              depth={depth + 1}
              expanded={expanded}
              onToggle={onToggle}
              onSelectEffect={onSelectEffect}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

export function DirectoryTree({
  report,
  expanded,
  onToggle,
  onSelectEffect,
}: DirectoryTreeProps): React.ReactElement {
  const tree = buildDirectoryTree(report.effects, report.platform);
  const hasPaths = tree.children.length > 0 || tree.effects.length > 0;
  return (
    <section className="directory-tree" aria-label="目录树">
      <h2>目录树</h2>
      <p className="tree-note">
        仅列出静态分析命名的路径目标；不枚举真实文件系统。同一目标可有多种影响。
      </p>
      {!hasPaths ? (
        <p className="empty-note">报告中没有路径目标。</p>
      ) : (
        <ul className="tree-root">
          {tree.effects.length > 0 && (
            <li className="tree-node">
              <div className="tree-row">
                <span className="tree-name">(工作目录本身)</span>
                {tree.effects.map((effect) => (
                  <button
                    key={effect.id}
                    type="button"
                    className="tree-effect"
                    onClick={() => onSelectEffect(effect.id)}
                    aria-label={`查看影响：${effect.kind} ${effect.target ?? "未知目标"}`}
                  >
                    <KindBadge kind={effect.kind} />
                  </button>
                ))}
              </div>
            </li>
          )}
          {tree.children.map((child) => (
            <TreeNodeRow
              key={child.fullPath}
              node={child}
              depth={0}
              expanded={expanded}
              onToggle={onToggle}
              onSelectEffect={onSelectEffect}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Default expansion for a report: every node path (trees here are small). */
export function defaultExpandedFor(report: AnalysisReport): Set<string> {
  return new Set(allNodePaths(buildDirectoryTree(report.effects, report.platform)));
}
