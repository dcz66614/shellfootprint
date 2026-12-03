/**
 * P036 T011 — unit tests for kind metadata, variable parsing and the
 * UI privacy red lines (no persistence, no execution, no logging of
 * the analysed command).
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EFFECT_KINDS, KIND_META } from "../../src/ui/kinds.js";
import { buildAnalyzeInput, MAX_VARIABLES, parseVariables } from "../../src/ui/InputPanel.js";

describe("kind metadata (PROJECT_BOOK §5.2)", () => {
  it("covers exactly the six fixed kinds", () => {
    expect([...EFFECT_KINDS].sort()).toEqual(
      ["DELETE", "EXEC", "NETWORK", "READ", "UNKNOWN", "WRITE"].sort(),
    );
  });

  it("gives every kind a text label and a distinct shape", () => {
    const shapes = new Set<string>();
    for (const kind of EFFECT_KINDS) {
      const meta = KIND_META[kind];
      expect(meta.label).toBe(kind);
      expect(meta.meaning.length).toBeGreaterThan(0);
      expect(meta.color).toMatch(/^#[0-9a-f]{6}$/);
      expect(shapes.has(meta.shape)).toBe(false);
      shapes.add(meta.shape);
    }
    expect(shapes.size).toBe(6);
  });
});

describe("parseVariables", () => {
  it("parses KEY=VALUE lines and ignores blanks", () => {
    const { variables, error } = parseVariables("NAME=value\n\nDIR=./data\n");
    expect(error).toBeNull();
    expect(variables).toEqual({ NAME: "value", DIR: "./data" });
  });

  it("keeps = inside the value", () => {
    const { variables } = parseVariables("A=b=c");
    expect(variables).toEqual({ A: "b=c" });
  });

  it("rejects a line without =", () => {
    const { error } = parseVariables("NOTAVAR");
    expect(error).toContain("KEY=VALUE");
  });

  it("rejects more than 32 variables", () => {
    const text = Array.from({ length: MAX_VARIABLES + 1 }, (_, i) => `K${i}=v`).join("\n");
    expect(parseVariables(text).error).toContain(`${MAX_VARIABLES}`);
  });
});

describe("buildAnalyzeInput", () => {
  it("omits variables when the snapshot is empty", () => {
    const input = buildAnalyzeInput({
      shell: "bash",
      platform: "posix",
      cwd: "/home/sam/work",
      command: "ls",
      variablesText: "",
    });
    expect(input).toEqual({
      shell: "bash",
      command: "ls",
      cwd: "/home/sam/work",
      platform: "posix",
    });
    expect("variables" in input).toBe(false);
  });

  it("carries the explicit snapshot when present", () => {
    const input = buildAnalyzeInput({
      shell: "pwsh",
      platform: "windows",
      cwd: "C:\\Users\\sam\\work",
      command: "Get-Content $F",
      variablesText: "F=.\\a.txt",
    });
    expect(input.variables).toEqual({ F: ".\\a.txt" });
  });
});

describe("UI privacy red lines", () => {
  const UI_DIR = join(__dirname, "..", "..", "src", "ui");

  it("no UI source persists or logs the command (no localStorage, no child_process)", () => {
    const forbidden = [
      "localStorage",
      "sessionStorage",
      "child_process",
      "execSync",
      "spawn(",
      "exec(",
      "console.log",
    ];
    for (const file of readdirSync(UI_DIR)) {
      if (!/\.(ts|tsx|css)$/.test(file)) continue;
      // Strip comments first: the doc comments name the forbidden
      // mechanisms to state the rule; only code must not use them.
      const text = readFileSync(join(UI_DIR, file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|\s)\/\/.*$/gm, "");
      for (const needle of forbidden) {
        expect(
          text.includes(needle),
          `${file} must not contain ${needle}`,
        ).toBe(false);
      }
    }
  });

  it("the only fetch targets are same-origin /api paths", () => {
    const api = readFileSync(join(UI_DIR, "api.ts"), "utf8");
    expect(api).toContain('"/api/analyze"');
    expect(api).toContain('"/api/meta"');
    expect(api).not.toMatch(/https?:\/\//);
  });
});
