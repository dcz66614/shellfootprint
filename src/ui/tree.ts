/**
 * P036 ShellFootprint — directory tree built from a report's effects
 * (T011, bottom/drawer "目录树", PROJECT_BOOK.md §5.1).
 *
 * Presentation only: it groups the path targets the report already
 * carries (`EffectRecord.target` with `targetKind` file / directory /
 * pattern) by path level. It never enumerates the real filesystem —
 * only targets the static analysis named. Non-path effects (network,
 * process, unknown targets) are not tree nodes; they stay visible in
 * the impact graph and the details panel.
 *
 * A node may carry several effects (e.g. READ + DELETE on the same
 * directory), and an effect whose target is lexically outside the
 * workspace keeps its `outsideWorkspace` flag on the node, shown as
 * text, never as colour alone.
 */

import type { EffectRecord, PlatformKind } from "../core/types.js";

export interface TreeNode {
  /** Single path segment (e.g. "tmp", "..", "old.txt"). */
  name: string;
  /** Full path from the tree root, using the report's separator. */
  fullPath: string;
  /** Effects whose target is exactly this node. */
  effects: EffectRecord[];
  /** Child path segments, in first-seen order. */
  children: TreeNode[];
}

/** Path separator for the report's platform flavour. */
function separatorFor(platform: PlatformKind): string {
  return platform === "windows" ? "\\" : "/";
}

/**
 * Split a report target into path segments. Handles a trailing
 * separator (`tmp/` -> ["tmp"]) and both separators on Windows.
 * Returns [] for a null/empty target.
 */
export function splitTargetPath(
  target: string | null,
  platform: PlatformKind,
): string[] {
  if (target === null || target === "") return [];
  const parts = target.split(platform === "windows" ? /[\\/]/ : "/");
  return parts.filter((part) => part !== "");
}

/**
 * Build the directory tree for the path effects of a report. The
 * root node is the workspace (cwd); its children are the top-level
 * path segments. Effects with a null target or a non-path
 * targetKind are skipped here (they are shown in the graph/details).
 */
export function buildDirectoryTree(
  effects: readonly EffectRecord[],
  platform: PlatformKind,
): TreeNode {
  const root: TreeNode = { name: "(工作目录)", fullPath: "", effects: [], children: [] };
  const separator = separatorFor(platform);
  for (const effect of effects) {
    if (
      effect.target === null ||
      (effect.targetKind !== "file" &&
        effect.targetKind !== "directory" &&
        effect.targetKind !== "pattern")
    ) {
      continue;
    }
    const parts = splitTargetPath(effect.target, platform);
    if (parts.length === 0) {
      root.effects.push(effect);
      continue;
    }
    let node = root;
    let path = "";
    for (const part of parts) {
      path = path === "" ? part : path + separator + part;
      let child = node.children.find((c) => c.name === part);
      if (child === undefined) {
        child = { name: part, fullPath: path, effects: [], children: [] };
        node.children.push(child);
      }
      node = child;
    }
    node.effects.push(effect);
  }
  return root;
}

/** Every node path in the tree (for default-expand and tests). */
export function allNodePaths(root: TreeNode): string[] {
  const paths: string[] = [];
  const walk = (node: TreeNode): void => {
    if (node.fullPath !== "") paths.push(node.fullPath);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return paths;
}

/** True when any effect on the node (or below it) is outside the workspace. */
export function subtreeHasOutsideWorkspace(node: TreeNode): boolean {
  if (node.effects.some((e) => e.outsideWorkspace === true)) return true;
  return node.children.some((c) => subtreeHasOutsideWorkspace(c));
}
