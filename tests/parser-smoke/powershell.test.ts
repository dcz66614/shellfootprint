// P036 S0 parser smoke — PowerShell (tree-sitter-pwsh).
// Static parsing only: the samples below are strings fed to the parser.
// Nothing here is executed.
//
// NOTE: tree-sitter-pwsh 0.38.1 ships an ESM-only Node binding
// (bindings/node/index.js uses top-level await), so require() fails on
// Node 24 with ERR_REQUIRE_ASYNC_MODULE. Load it with dynamic import().
// Node also emits a DEP0151 deprecation warning about the package "main"
// field lacking an extension; it is a warning, not an error.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Parser = require("tree-sitter");

const OUT_DIR = join(process.cwd(), "parser-smoke");

const SAMPLES: Array<{ id: string; command: string }> = [
  { id: "pwsh-01", command: "Get-Content .\\README.md" },
  { id: "pwsh-02", command: "Remove-Item .\\tmp\\*.log -Force" },
  { id: "pwsh-03", command: "Invoke-WebRequest https://example.test/a -OutFile .\\a.zip" },
  { id: "pwsh-04", command: "Set-Content .\\out.txt -Value hello" },
  { id: "pwsh-05", command: "Copy-Item .\\a.txt .\\b.txt" },
];

const ERROR_SAMPLE = {
  id: "pwsh-error-01",
  command: 'Get-ChildItem | Where-Object { $_.Name -eq "x"',
};

interface ErrorNodeInfo {
  type: string;
  startIndex: number;
  endIndex: number;
  missing: boolean;
}

function collectErrorNodes(node: any, out: ErrorNodeInfo[]): void {
  if (node.type === "ERROR" || node.isMissing === true) {
    out.push({
      type: node.type,
      startIndex: node.startIndex,
      endIndex: node.endIndex,
      missing: node.isMissing === true,
    });
  }
  for (let i = 0; i < node.childCount; i++) {
    collectErrorNodes(node.child(i), out);
  }
}

describe("powershell parser smoke (tree-sitter-pwsh)", () => {
  let parser: any;

  beforeAll(async () => {
    const Pwsh = (await import("tree-sitter-pwsh")).default;
    parser = new Parser();
    parser.setLanguage(Pwsh);
  });

  it("parses 5 samples without errors", () => {
    mkdirSync(OUT_DIR, { recursive: true });
    for (const sample of SAMPLES) {
      const tree = parser.parse(sample.command);
      const root = tree.rootNode;
      const text = [
        `# ${sample.id}`,
        `command: ${sample.command}`,
        `rootType: ${root.type}`,
        `hasError: ${root.hasError}`,
        `tree: ${root.toString()}`,
        "",
      ].join("\n");
      writeFileSync(join(OUT_DIR, `${sample.id}.txt`), text);
      expect(root.type).toBe("program");
      expect(root.hasError).toBe(false);
    }
  });

  it("exposes parse errors as ERROR / MISSING nodes (maps to UNKNOWN / PARSE_ERROR)", () => {
    mkdirSync(OUT_DIR, { recursive: true });
    const tree = parser.parse(ERROR_SAMPLE.command);
    const root = tree.rootNode;
    const errors: ErrorNodeInfo[] = [];
    collectErrorNodes(root, errors);
    const text = [
      `# ${ERROR_SAMPLE.id}`,
      `command: ${ERROR_SAMPLE.command}`,
      `rootType: ${root.type}`,
      `hasError: ${root.hasError}`,
      `errorNodes: ${JSON.stringify(errors)}`,
      `tree: ${root.toString()}`,
      "",
    ].join("\n");
    writeFileSync(join(OUT_DIR, `${ERROR_SAMPLE.id}.txt`), text);
    expect(root.hasError).toBe(true);
    expect(errors.length).toBeGreaterThan(0);
  });
});
