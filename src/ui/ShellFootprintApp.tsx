/**
 * P036 ShellFootprint — main UI (T011).
 *
 * Desktop-first single page, three columns (PROJECT_BOOK.md §5.1):
 * top input area, left command sequence, middle impact graph, right
 * effect details, bottom directory tree. The status bar with the
 * §5.3 disclaimer is in the header and therefore always visible.
 *
 * The UI only calls POST /api/analyze to display a report. It never
 * executes the analysed command, never persists the raw command
 * (no localStorage / sessionStorage / logging), and never contacts
 * any host other than the loopback server that served the page.
 */

import { useEffect, useState } from "react";
import type { AnalysisReport } from "../core/types.js";
import type { ServerMeta } from "../server/server.js";
import { analyzeCommand, fetchMeta } from "./api.js";
import { CommandSequence } from "./CommandSequence.js";
import { defaultExpandedFor, DirectoryTree } from "./DirectoryTree.js";
import { EffectDetails } from "./EffectDetails.js";
import { ImpactGraph } from "./ImpactGraph.js";
import {
  buildAnalyzeInput,
  InputPanel,
  parseVariables,
  type InputValues,
} from "./InputPanel.js";
import { StatusBar } from "./StatusBar.js";
import "./styles.css";

export function ShellFootprintApp(): React.ReactElement {
  const [values, setValues] = useState<InputValues>({
    shell: "bash",
    platform: "posix",
    cwd: "/home/sam/work",
    command: "find ./tmp -type f -delete",
    variablesText: "",
  });
  const [report, setReport] = useState<AnalysisReport | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedEffectId, setSelectedEffectId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [meta, setMeta] = useState<ServerMeta | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchMeta().then((m) => {
      if (!cancelled) setMeta(m);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const onAnalyze = (): void => {
    if (values.command.trim() === "") {
      setError("请输入一条命令。");
      return;
    }
    if (values.cwd.trim() === "") {
      setError("请输入工作目录。");
      return;
    }
    const parsed = parseVariables(values.variablesText);
    if (parsed.error !== null) {
      setError(parsed.error);
      return;
    }
    setError(null);
    setAnalyzing(true);
    void analyzeCommand(buildAnalyzeInput(values))
      .then((next) => {
        setReport(next);
        const firstUnknown = next.effects.find((e) => e.kind === "UNKNOWN");
        setSelectedEffectId(firstUnknown?.id ?? next.effects[0]?.id ?? null);
        setExpanded(defaultExpandedFor(next));
      })
      .catch((err: unknown) => {
        // Fixed message only: never echo the request or its content.
        setError(
          err instanceof Error ? err.message : "分析请求失败，请确认本地服务正在运行。",
        );
      })
      .finally(() => {
        setAnalyzing(false);
      });
  };

  const togglePath = (fullPath: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(fullPath)) next.delete(fullPath);
      else next.add(fullPath);
      return next;
    });
  };

  return (
    <div className="sf-app">
      <header className="sf-header">
        <h1>ShellFootprint — 命令影响图</h1>
        <StatusBar report={report} />
      </header>
      <main>
        <InputPanel
          values={values}
          onChange={setValues}
          onAnalyze={onAnalyze}
          analyzing={analyzing}
          formError={error}
        />
        {report === null ? (
          <p className="empty-note">
            输入命令并点击「分析影响」。分析只展示静态报告，不执行命令。
          </p>
        ) : (
          <>
            <div className="columns">
              <CommandSequence
                command={values.command}
                effects={report.effects}
                selectedEffectId={selectedEffectId}
                onSelectEffect={setSelectedEffectId}
              />
              <ImpactGraph
                report={report}
                command={values.command}
                selectedEffectId={selectedEffectId}
                onSelectEffect={setSelectedEffectId}
              />
              <EffectDetails
                report={report}
                selectedEffectId={selectedEffectId}
                onSelectEffect={setSelectedEffectId}
              />
            </div>
            <DirectoryTree
              report={report}
              expanded={expanded}
              onToggle={togglePath}
              onSelectEffect={setSelectedEffectId}
            />
          </>
        )}
      </main>
      <footer className="sf-footer">
        <p>
          {meta === null
            ? "版本信息不可用（本地服务未返回 /api/meta）。"
            : `应用 v${meta.app} · 规格 ${meta.spec} · 规则 ${meta.rules} · 解析器 ${Object.entries(meta.parsers)
                .map(([name, version]) => `${name} ${version}`)
                .join("、")}`}
        </p>
        <p>仅本地运行：本界面只访问同一 loopback 服务，不联网、不持久化命令。</p>
      </footer>
    </div>
  );
}
