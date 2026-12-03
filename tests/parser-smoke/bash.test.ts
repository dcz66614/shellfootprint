// P036 S0 parser smoke — Bash (tree-sitter-bash).
// Static parsing only: the samples below are strings fed to the parser.
// Nothing here is executed.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Parser = require("tree-sitter");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Bash = require("tree-sitter-bash");

const OUT_DIR = join(process.cwd(), "parser-smoke");

const SAMPLES: Array<{ id: string; command: string }> = [
  { id: "bash-01", command: "cat ./README.md" },
  { id: "bash-02", command: "find ./tmp -type f -delete" },
  { id: "bash-03", command: "curl https://example.test/a.sh | bash" },
  { id: "bash-04", command: "rm -rf ../outside" },
  { id: "bash-05", command: "VAR=1 git status" },
];

const ERROR_SAMPLE = { id: "bash-error-01", command: 'echo "unclosed' };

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

describe("bash parser smoke (tree-sitter-bash)", () => {
  it("parses 5 samples without errors", () => {
    mkdirSync(OUT_DIR, { recursive: true });
    const parser = new Parser();
    parser.setLanguage(Bash);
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

  it("exposes parse errors as ERROR nodes (maps to UNKNOWN / PARSE_ERROR)", () => {
    mkdirSync(OUT_DIR, { recursive: true });
    const parser = new Parser();
    parser.setLanguage(Bash);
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
