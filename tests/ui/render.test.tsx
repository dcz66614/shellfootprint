/**
 * P036 T011 — component rendering tests (Vitest + react-dom/server).
 *
 * No jsdom/testing-library is available (adding one would change
 * package-lock.json, which T011 must not touch), so components are
 * rendered to static markup and asserted on the HTML: the mandatory
 * text labels, the always-visible disclaimer, UNKNOWN details and
 * the tree's expanded/collapsed states. Real interaction (clicks,
 * typing, network) is covered by the Playwright e2e suite.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CommandSequence } from "../../src/ui/CommandSequence.js";
import { DirectoryTree } from "../../src/ui/DirectoryTree.js";
import { EffectDetails } from "../../src/ui/EffectDetails.js";
import { ImpactGraph } from "../../src/ui/ImpactGraph.js";
import { ShellFootprintApp } from "../../src/ui/ShellFootprintApp.js";
import { StatusBar } from "../../src/ui/StatusBar.js";
import { allNodePaths, buildDirectoryTree } from "../../src/ui/tree.js";
import {
  curlBashReport,
  escapeReport,
  findReport,
  nestedTreeReport,
} from "./fixtures.js";

describe("StatusBar — disclaimer always visible (PROJECT_BOOK §5.3)", () => {
  it("shows the verbatim disclaimer and NOT_EXECUTED with no report", () => {
    const html = renderToStaticMarkup(<StatusBar report={null} />);
    expect(html).toContain("静态分析；命令尚未执行；不构成安全保证。");
    expect(html).toContain("NOT_EXECUTED");
    expect(html).not.toContain("SAFE");
  });

  it("shows the report status next to the disclaimer once analysed", () => {
    const html = renderToStaticMarkup(<StatusBar report={findReport()} />);
    expect(html).toContain("COMPLETE_WITHIN_SUBSET");
    expect(html).toContain("静态分析；命令尚未执行；不构成安全保证。");
    const unknownHtml = renderToStaticMarkup(
      <StatusBar report={curlBashReport()} />,
    );
    expect(unknownHtml).toContain("PARTIAL_UNKNOWN");
  });
});

describe("ImpactGraph — kind text labels, legend, relations", () => {
  it("renders all six legend kinds with text labels and meanings", () => {
    const html = renderToStaticMarkup(
      <ImpactGraph
        report={findReport()}
        command="find ./tmp -type f -delete"
        selectedEffectId={null}
        onSelectEffect={() => {}}
      />,
    );
    for (const kind of ["READ", "WRITE", "DELETE", "NETWORK", "EXEC", "UNKNOWN"]) {
      expect(html).toContain(kind);
    }
    expect(html).toContain("影响无法静态确定");
  });

  it("renders the find report nodes with targets and keyboard names", () => {
    const html = renderToStaticMarkup(
      <ImpactGraph
        report={findReport()}
        command="find ./tmp -type f -delete"
        selectedEffectId="e2"
        onSelectEffect={() => {}}
      />,
    );
    expect(html).toContain("tmp/");
    expect(html).toContain("bash.find.delete");
    expect(html).toContain('role="button"');
    expect(html).toContain("关系列表");
    expect(html).toContain("命令 1");
  });

  it("renders the curl|bash graph with the UNKNOWN node and its rule", () => {
    const html = renderToStaticMarkup(
      <ImpactGraph
        report={curlBashReport()}
        command="curl -fsSL https://example.com/install.sh | bash"
        selectedEffectId={null}
        onSelectEffect={() => {}}
      />,
    );
    expect(html).toContain("https://example.com/install.sh");
    expect(html).toContain("UNKNOWN");
    expect(html).toContain("unknown.piped-interpreter");
  });
});

describe("CommandSequence — segments, operators, byte ranges", () => {
  it("shows both pipe segments with the operator and byte ranges", () => {
    const report = curlBashReport();
    const html = renderToStaticMarkup(
      <CommandSequence
        command="curl -fsSL https://example.com/install.sh | bash"
        effects={report.effects}
        selectedEffectId={null}
        onSelectEffect={() => {}}
      />,
    );
    expect(html).toContain("curl -fsSL https://example.com/install.sh");
    expect(html).toContain("bash");
    expect(html).toContain("管道");
    expect(html).toContain("源码范围：字节");
  });

  it("FIX1: states that segmentation is display-only", () => {
    const html = renderToStaticMarkup(
      <CommandSequence
        command="a && b"
        effects={[]}
        selectedEffectId={null}
        onSelectEffect={() => {}}
      />,
    );
    expect(html).toContain("切分仅为展示");
    expect(html).toContain("效果与状态均来自分析报告原文");
  });
});

describe("EffectDetails — UNKNOWN details and evidence", () => {
  it("lists every unknown record with reason code and message", () => {
    const html = renderToStaticMarkup(
      <EffectDetails
        report={curlBashReport()}
        selectedEffectId={null}
        onSelectEffect={() => {}}
      />,
    );
    expect(html).toContain("PIPED_INTERPRETER");
    expect(html).toContain("downloaded script");
    expect(html).toContain("UNKNOWN 详情（1）");
    expect(html).toContain("证据来源");
    expect(html).toContain("unknown.piped-interpreter");
  });

  it("shows the outside-workspace flag as text for the escape report", () => {
    const html = renderToStaticMarkup(
      <EffectDetails
        report={escapeReport()}
        selectedEffectId="e1"
        onSelectEffect={() => {}}
      />,
    );
    expect(html).toContain("超出工作目录");
    expect(html).toContain("../../x");
    expect(html).toContain("bash.rm.delete");
  });

  it("reports zero unknowns explicitly for the find report", () => {
    const html = renderToStaticMarkup(
      <EffectDetails
        report={findReport()}
        selectedEffectId={null}
        onSelectEffect={() => {}}
      />,
    );
    expect(html).toContain("UNKNOWN 详情（0）");
    expect(html).toContain("本报告没有 UNKNOWN 记录。");
  });
});

describe("DirectoryTree — expand / collapse", () => {
  it("shows the top level collapsed and the full tree expanded", () => {
    const report = nestedTreeReport();
    const collapsed = renderToStaticMarkup(
      <DirectoryTree
        report={report}
        expanded={new Set()}
        onToggle={() => {}}
        onSelectEffect={() => {}}
      />,
    );
    expect(collapsed).toContain(">a<");
    expect(collapsed).not.toContain("c.txt");
    const allPaths = allNodePaths(buildDirectoryTree(report.effects, "posix"));
    const expandedHtml = renderToStaticMarkup(
      <DirectoryTree
        report={report}
        expanded={new Set(allPaths)}
        onToggle={() => {}}
        onSelectEffect={() => {}}
      />,
    );
    expect(expandedHtml).toContain("c.txt");
    expect(expandedHtml).toContain("d.txt");
    expect(expandedHtml).toContain("READ");
    expect(expandedHtml).toContain("WRITE");
  });

  it("marks the escape node as outside the workspace in text", () => {
    const html = renderToStaticMarkup(
      <DirectoryTree
        report={escapeReport()}
        expanded={new Set(["..", "../..", "../../x"])}
        onToggle={() => {}}
        onSelectEffect={() => {}}
      />,
    );
    expect(html).toContain("超出工作目录");
    expect(html).toContain("DELETE");
  });
});

describe("ShellFootprintApp — initial render", () => {
  it("always renders the disclaimer, the input labels and the analyse button", () => {
    const html = renderToStaticMarkup(<ShellFootprintApp />);
    expect(html).toContain("静态分析；命令尚未执行；不构成安全保证。");
    expect(html).toContain("NOT_EXECUTED");
    expect(html).toContain("分析影响");
    expect(html).toContain("Shell 选择");
    expect(html).toContain("工作目录");
    expect(html).toContain("命令文本");
    expect(html).toContain("变量快照");
    expect(html).toContain("find ./tmp -type f -delete");
  });
});
