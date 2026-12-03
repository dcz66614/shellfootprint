/**
 * P036 T009 — CLI report formatting tests.
 *
 * The formatters run over a real core report (via `analyzeCommand`,
 * T008) so the assertions cover the actual JSON/text the CLI
 * emits, not a hand-built fixture. Privacy pins: neither format
 * may contain the raw command text or a `--var` value.
 */
import { describe, expect, it } from "vitest";
import { analyzeCommand } from "../../src/core/analyze.js";
import { sha256Command, validateReport } from "../../src/core/report.js";
import {
  formatCwdSourceNote,
  formatJsonReport,
  formatTextReport,
} from "../../src/cli/format.js";
import type { AnalyzeOptions } from "../../src/cli/args.js";

const COMMAND = "find ./tmp -type f -delete";
const CWD = "/home/example.test/workspace";

function baseOptions(overrides: Partial<AnalyzeOptions> = {}): AnalyzeOptions {
  return {
    shell: "bash",
    command: COMMAND,
    cwd: CWD,
    cwdSource: "default",
    platform: "posix",
    format: "text",
    variables: {},
    ...overrides,
  };
}

describe("formatJsonReport", () => {
  it("emits exactly one parseable report that passes validateReport", async () => {
    const report = await analyzeCommand({
      shell: "bash",
      command: COMMAND,
      cwd: CWD,
      platform: "posix",
    });
    const out = formatJsonReport(report);
    expect(out.trim().startsWith("{")).toBe(true);
    const parsed = JSON.parse(out);
    expect(parsed.schema).toBe("shellfootprint.report/v1");
    expect(validateReport(parsed)).toEqual([]);
    expect(parsed.commandSha256).toBe(sha256Command(COMMAND));
  });

  it("contains no raw command text", async () => {
    const report = await analyzeCommand({
      shell: "bash",
      command: COMMAND,
      cwd: CWD,
      platform: "posix",
    });
    expect(formatJsonReport(report)).not.toContain(COMMAND);
  });
});

describe("formatTextReport", () => {
  it("summarises status, effects and sha, without the raw command", async () => {
    const report = await analyzeCommand({
      shell: "bash",
      command: COMMAND,
      cwd: CWD,
      platform: "posix",
    });
    const text = formatTextReport(report, baseOptions());
    expect(text).toContain("status: COMPLETE_WITHIN_SUBSET");
    expect(text).toContain("command sha256: ");
    expect(text).toContain("e1 READ");
    expect(text).toContain("e2 DELETE");
    expect(text).toContain("e3 EXEC");
    expect(text).toContain("Static analysis only");
    expect(text).not.toContain(COMMAND);
  });

  it("annotates the default cwd source", async () => {
    const report = await analyzeCommand({
      shell: "bash",
      command: COMMAND,
      cwd: CWD,
      platform: "posix",
    });
    const text = formatTextReport(report, baseOptions({ cwdSource: "default" }));
    expect(text).toContain("[source: default: startup working directory (process.cwd())]");
  });

  it("annotates an explicit cwd source", async () => {
    const report = await analyzeCommand({
      shell: "bash",
      command: COMMAND,
      cwd: CWD,
      platform: "posix",
    });
    const text = formatTextReport(report, baseOptions({ cwdSource: "explicit" }));
    expect(text).toContain("[source: explicit --cwd]");
  });

  it("lists variable names but never their values", async () => {
    const report = await analyzeCommand({
      shell: "bash",
      command: "cat $DIR/file.txt",
      cwd: CWD,
      platform: "posix",
      variables: { DIR: "./docs", SECRET: "super-secret-value-123" },
    });
    const text = formatTextReport(
      report,
      baseOptions({
        command: "cat $DIR/file.txt",
        variables: { DIR: "./docs", SECRET: "super-secret-value-123" },
      }),
    );
    expect(text).toContain("DIR");
    expect(text).toContain("SECRET");
    expect(text).not.toContain("super-secret-value-123");
    expect(text).not.toContain("cat $DIR/file.txt");
  });

  it("shows PARTIAL_UNKNOWN status and unknowns for curl | bash", async () => {
    const command = "curl https://example.test/a.sh | bash";
    const report = await analyzeCommand({
      shell: "bash",
      command,
      cwd: CWD,
      platform: "posix",
    });
    const text = formatTextReport(report, baseOptions({ command }));
    expect(text).toContain("status: PARTIAL_UNKNOWN");
    expect(text).toContain("PIPED_INTERPRETER");
    expect(text).not.toContain(command);
  });
});

describe("formatCwdSourceNote", () => {
  it("distinguishes explicit from default cwd", () => {
    expect(formatCwdSourceNote(baseOptions({ cwdSource: "explicit" }))).toContain(
      "explicit --cwd",
    );
    expect(formatCwdSourceNote(baseOptions({ cwdSource: "default" }))).toContain(
      "default: startup working directory",
    );
  });
});
