/**
 * P036 T011 — unit tests for the directory-tree builder.
 * The tree groups report targets by path level only; it never
 * enumerates the real filesystem.
 */
import { describe, expect, it } from "vitest";
import {
  allNodePaths,
  buildDirectoryTree,
  splitTargetPath,
  subtreeHasOutsideWorkspace,
} from "../../src/ui/tree.js";
import { escapeReport, findReport, nestedTreeReport } from "./fixtures.js";

describe("splitTargetPath", () => {
  it("strips a trailing separator", () => {
    expect(splitTargetPath("tmp/", "posix")).toEqual(["tmp"]);
  });
  it("splits Windows paths on backslash and slash", () => {
    expect(splitTargetPath("temp\\old.txt", "windows")).toEqual(["temp", "old.txt"]);
    expect(splitTargetPath("temp/old.txt", "windows")).toEqual(["temp", "old.txt"]);
  });
  it("keeps .. segments (escape paths stay visible)", () => {
    expect(splitTargetPath("../../x", "posix")).toEqual(["..", "..", "x"]);
  });
  it("returns [] for a null target", () => {
    expect(splitTargetPath(null, "posix")).toEqual([]);
  });
});

describe("buildDirectoryTree", () => {
  it("groups the find report under one tmp node with two effects", () => {
    const tree = buildDirectoryTree(findReport().effects, "posix");
    expect(tree.children).toHaveLength(1);
    const tmp = tree.children[0];
    expect(tmp?.name).toBe("tmp");
    expect(tmp?.effects.map((e) => e.kind).sort()).toEqual(["DELETE", "READ"]);
    // Non-path effects (EXEC process) are not tree nodes.
    expect(allNodePaths(tree)).toEqual(["tmp"]);
  });

  it("nests a/b/c.txt and a/d.txt under shared parents", () => {
    const tree = buildDirectoryTree(nestedTreeReport().effects, "posix");
    expect(allNodePaths(tree)).toEqual(["a", "a/b", "a/b/c.txt", "a/d.txt"]);
    const a = tree.children[0];
    expect(a?.children.map((c) => c.name)).toEqual(["b", "d.txt"]);
    const leaf = a?.children[0]?.children[0];
    expect(leaf?.effects.map((e) => e.kind)).toEqual(["READ"]);
  });

  it("keeps escape paths and flags the subtree outside the workspace", () => {
    const tree = buildDirectoryTree(escapeReport().effects, "posix");
    expect(allNodePaths(tree)).toEqual(["..", "../..", "../../x"]);
    expect(subtreeHasOutsideWorkspace(tree)).toBe(true);
    const x = tree.children[0]?.children[0]?.children[0];
    expect(x?.effects[0]?.outsideWorkspace).toBe(true);
  });

  it("skips network/process/unknown targets", () => {
    const tree = buildDirectoryTree(
      [
        {
          id: "n1",
          kind: "NETWORK",
          target: "https://example.com/x",
          targetKind: "network",
          scope: "exact",
          certainty: "known",
          outsideWorkspace: null,
          sourceSpan: {
            startByte: 0,
            endByte: 4,
            startRow: 0,
            startColumn: 0,
            endRow: 0,
            endColumn: 4,
          },
          ruleId: "bash.curl.network",
          reason: "network",
        },
      ],
      "posix",
    );
    expect(tree.children).toHaveLength(0);
    expect(tree.effects).toHaveLength(0);
  });
});
