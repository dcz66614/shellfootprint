/**
 * P036 T011 — shared synthetic reports for the UI tests.
 *
 * These are hand-built `AnalysisReport` values (not produced by the
 * analyser) so the UI tests can render known states: the analyser
 * itself is covered by the CLI/server/semantics suites, and the e2e
 * suite checks the same screens against live reports.
 */

import type {
  AnalysisReport,
  EffectRecord,
  SourceSpan,
  UnknownRecord,
} from "../../src/core/types.js";

function span(startByte: number, endByte: number): SourceSpan {
  return {
    startByte,
    endByte,
    startRow: 0,
    startColumn: startByte,
    endRow: 0,
    endColumn: endByte,
  };
}

function effect(
  id: string,
  kind: EffectRecord["kind"],
  target: string | null,
  targetKind: EffectRecord["targetKind"],
  ruleId: string,
  reason: string,
  startByte: number,
  endByte: number,
  extra: Partial<EffectRecord> = {},
): EffectRecord {
  return {
    id,
    kind,
    target,
    targetKind,
    scope: targetKind === "directory" ? "directory" : "exact",
    certainty: kind === "UNKNOWN" ? "unknown" : "known",
    outsideWorkspace: null,
    sourceSpan: span(startByte, endByte),
    ruleId,
    reason,
    ...extra,
  };
}

/** `find ./tmp -type f -delete` — COMPLETE_WITHIN_SUBSET (book §5.4). */
export function findReport(): AnalysisReport {
  return {
    schema: "shellfootprint.report/v1",
    shell: "bash",
    platform: "posix",
    cwd: "/home/sam/work",
    status: "COMPLETE_WITHIN_SUBSET",
    notExecuted: true,
    commandSha256: "find-sha",
    effects: [
      effect("e1", "READ", "tmp/", "directory", "bash.find.read", "遍历 tmp/ 目录项", 0, 4, {
        certainty: "known",
        outsideWorkspace: false,
      }),
      effect("e2", "DELETE", "tmp/", "directory", "bash.find.delete", "删除匹配 -type f 的文件", 0, 4, {
        certainty: "possible",
        outsideWorkspace: false,
      }),
      effect("e3", "EXEC", "find", "process", "bash.exec", "启动 find 外部进程", 0, 4, {
        certainty: "known",
      }),
    ],
    unknowns: [],
    limitations: [
      "Static analysis only — the command was not executed; COMPLETE_WITHIN_SUBSET is a coverage statement, not a safety verdict.",
    ],
  };
}

/** `curl … | bash` — PARTIAL_UNKNOWN with one piped-interpreter unknown. */
export function curlBashReport(): AnalysisReport {
  const unknown: UnknownRecord = {
    reasonCode: "PIPED_INTERPRETER",
    message: "curl output is piped to bash; the downloaded script's side effects are unknown",
    sourceSpan: span(0, 44),
  };
  return {
    schema: "shellfootprint.report/v1",
    shell: "bash",
    platform: "posix",
    cwd: "/home/sam/work",
    status: "PARTIAL_UNKNOWN",
    notExecuted: true,
    commandSha256: "curl-sha",
    effects: [
      effect("e1", "NETWORK", "https://example.com/install.sh", "network", "bash.curl.network", "访问网络目标", 0, 12),
      effect("e2", "EXEC", "curl", "process", "bash.exec", "启动 curl 外部进程", 0, 4),
      effect("e3", "EXEC", "bash", "process", "bash.exec", "启动 bash 外部进程", 40, 44),
      effect("e4", "UNKNOWN", null, "unknown", "unknown.piped-interpreter", "下载内容会被解释执行", 40, 44, {
        scope: "unknown",
        certainty: "unknown",
      }),
    ],
    unknowns: [unknown],
    limitations: [
      "Static analysis only — the command was not executed; COMPLETE_WITHIN_SUBSET is a coverage statement, not a safety verdict.",
    ],
  };
}

/** `rm -rf ../../x` — path escape: DELETE outside the workspace. */
export function escapeReport(): AnalysisReport {
  return {
    schema: "shellfootprint.report/v1",
    shell: "bash",
    platform: "posix",
    cwd: "/home/sam/work",
    status: "COMPLETE_WITHIN_SUBSET",
    notExecuted: true,
    commandSha256: "escape-sha",
    effects: [
      effect("e1", "DELETE", "../../x", "directory", "bash.rm.delete", "递归删除 ../../x", 0, 6, {
        certainty: "possible",
        outsideWorkspace: true,
      }),
      effect("e2", "EXEC", "rm", "process", "bash.exec", "启动 rm 外部进程", 0, 2),
    ],
    unknowns: [],
    limitations: [
      "Static analysis only — the command was not executed; COMPLETE_WITHIN_SUBSET is a coverage statement, not a safety verdict.",
    ],
  };
}

/** Nested paths for tree expand/collapse tests: a/b/c.txt + a/d.txt. */
export function nestedTreeReport(): AnalysisReport {
  return {
    schema: "shellfootprint.report/v1",
    shell: "bash",
    platform: "posix",
    cwd: "/home/sam/work",
    status: "COMPLETE_WITHIN_SUBSET",
    notExecuted: true,
    commandSha256: "nested-sha",
    effects: [
      effect("e1", "READ", "a/b/c.txt", "file", "bash.cat.read", "读取 a/b/c.txt", 0, 3, {
        outsideWorkspace: false,
      }),
      effect("e2", "WRITE", "a/d.txt", "file", "bash.redirect.write", "写入 a/d.txt", 10, 13, {
        outsideWorkspace: false,
      }),
      effect("e3", "EXEC", "cat", "process", "bash.exec", "启动 cat 外部进程", 0, 3),
    ],
    unknowns: [],
    limitations: ["Static analysis only."],
  };
}
