/**
 * P036 T009 — CLI runner tests (in-process, injected I/O).
 *
 * `runCli` is driven directly with captured stdout/stderr, so
 * these tests pin the exit-code contract and output purity
 * without spawning a child process. The real binary is covered
 * by `e2e.test.ts`.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { analyzeCommand } from "../../src/core/analyze.js";
import { sha256Command, validateReport } from "../../src/core/report.js";
import { EXIT_INTERNAL, EXIT_OK, EXIT_USAGE, runCli, type CliIo } from "../../src/cli/run.js";

const COMMAND = "find ./tmp -type f -delete";
const CWD = "/home/example.test/workspace";
const PWSH_CWD = "C:\\Users\\example.test\\workspace";
const SECRET = "super-secret-value-123";

interface Captured {
  io: CliIo;
  stdout: string[];
  stderr: string[];
}

function makeIo(cwd: string = CWD): Captured {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stdout: { write: (text: string) => { stdout.push(text); } },
    stderr: { write: (text: string) => { stderr.push(text); } },
    cwd,
  };
  return { io, stdout, stderr };
}

function outText(captured: Captured): string {
  return captured.stdout.join("");
}

function errText(captured: Captured): string {
  return captured.stderr.join("");
}

describe("runCli — JSON output", () => {
  it("exits 0 and writes exactly one valid report to stdout", async () => {
    const captured = makeIo();
    const code = await runCli(
      ["analyze", "--shell", "bash", "--cwd", CWD, "--command", COMMAND, "--format", "json"],
      captured.io,
    );
    expect(code).toBe(EXIT_OK);
    const parsed = JSON.parse(outText(captured));
    expect(validateReport(parsed)).toEqual([]);
    expect(parsed.schema).toBe("shellfootprint.report/v1");
    expect(parsed.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(parsed.commandSha256).toBe(sha256Command(COMMAND));
    expect(parsed.commandSha256).toBe(
      createHash("sha256").update(COMMAND, "utf-8").digest("hex"),
    );
    expect(outText(captured)).not.toContain(COMMAND);
  });

  it("keeps stdout pure JSON and puts the cwd note on stderr", async () => {
    const captured = makeIo();
    await runCli(
      ["analyze", "--shell", "bash", "--cwd", CWD, "--command", COMMAND, "--format", "json"],
      captured.io,
    );
    expect(outText(captured).trim().startsWith("{")).toBe(true);
    expect(outText(captured).trim().endsWith("}")).toBe(true);
    expect(errText(captured)).toContain("cwd (input):");
    expect(errText(captured)).toContain("explicit --cwd");
    expect(errText(captured)).not.toContain(COMMAND);
  });

  it("analyses pwsh with the powershell alias and windows defaults", async () => {
    const captured = makeIo();
    const code = await runCli(
      [
        "analyze",
        "--shell",
        "powershell",
        "--cwd",
        PWSH_CWD,
        "--command",
        "Get-Content .\\README.md",
        "--format",
        "json",
      ],
      captured.io,
    );
    expect(code).toBe(EXIT_OK);
    const parsed = JSON.parse(outText(captured));
    expect(validateReport(parsed)).toEqual([]);
    expect(parsed.shell).toBe("pwsh");
    expect(parsed.platform).toBe("windows");
    expect(parsed.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(parsed.effects.map((fx: { kind: string }) => fx.kind)).toContain("READ");
  });
});

describe("runCli — text output and exit codes", () => {
  it("defaults to text, exits 0, and annotates the defaulted cwd", async () => {
    const captured = makeIo();
    const code = await runCli(
      ["analyze", "--shell", "bash", "--command", COMMAND],
      captured.io,
    );
    expect(code).toBe(EXIT_OK);
    const text = outText(captured);
    expect(text).toContain("status: COMPLETE_WITHIN_SUBSET");
    expect(text).toContain(`cwd (input): ${CWD} [source: default: startup working directory (process.cwd())]`);
    expect(text).toContain(`command sha256: ${sha256Command(COMMAND)}`);
    expect(text).not.toContain(COMMAND);
    expect(errText(captured)).toBe("");
  });

  it("exits 0 for a PARTIAL_UNKNOWN report", async () => {
    const captured = makeIo();
    const code = await runCli(
      ["analyze", "--shell", "bash", "--command", "curl https://example.test/a.sh | bash"],
      captured.io,
    );
    expect(code).toBe(EXIT_OK);
    expect(outText(captured)).toContain("status: PARTIAL_UNKNOWN");
  });

  it("exits 0 with a PARSE_ERROR report for an oversize command", async () => {
    const captured = makeIo();
    const oversize = "x".repeat(64 * 1024 + 1);
    const code = await runCli(
      ["analyze", "--shell", "bash", "--command", oversize, "--format", "json"],
      captured.io,
    );
    expect(code).toBe(EXIT_OK);
    const parsed = JSON.parse(outText(captured));
    expect(validateReport(parsed)).toEqual([]);
    expect(parsed.status).toBe("PARSE_ERROR");
    expect(parsed.effects).toEqual([]);
    expect(parsed.commandSha256).toBe(sha256Command(oversize));
  });

  it("exits 0 with a valid report for an empty command", async () => {
    const captured = makeIo();
    const code = await runCli(
      ["analyze", "--shell", "bash", "--command", "", "--format", "json"],
      captured.io,
    );
    expect(code).toBe(EXIT_OK);
    expect(validateReport(JSON.parse(outText(captured)))).toEqual([]);
  });

  it("prints help to stdout with exit 0", async () => {
    const captured = makeIo();
    expect(await runCli(["--help"], captured.io)).toBe(EXIT_OK);
    expect(outText(captured)).toContain("Usage: shellfootprint analyze");
    expect(errText(captured)).toBe("");
  });

  it("prints the version with exit 0", async () => {
    const captured = makeIo();
    expect(await runCli(["--version"], captured.io)).toBe(EXIT_OK);
    expect(outText(captured)).toMatch(/^shellfootprint \d+\.\d+\.\d+\n$/);
  });
});

describe("runCli — usage errors (exit 2, stderr only)", () => {
  it.each([
    ["missing --command", ["analyze", "--shell", "bash"]],
    ["missing --shell", ["analyze", "--command", "ls"]],
    ["unknown shell", ["analyze", "--shell", "zsh", "--command", "ls"]],
    ["relative --cwd", ["analyze", "--shell", "bash", "--command", "ls", "--cwd", "rel/path"]],
    ["unknown option", ["analyze", "--shell", "bash", "--command", "ls", "--nope"]],
    ["no subcommand", []],
  ])("%s", async (_label, argv) => {
    const captured = makeIo();
    const code = await runCli(argv, captured.io);
    expect(code).toBe(EXIT_USAGE);
    expect(outText(captured)).toBe("");
    expect(errText(captured)).toContain("shellfootprint: error:");
    expect(errText(captured)).not.toContain(COMMAND);
  });

  it("never echoes a --var value in a usage error", async () => {
    const captured = makeIo();
    const code = await runCli(
      ["analyze", "--shell", "bash", "--command", "ls", "--var", "NOEQUALS-" + SECRET],
      captured.io,
    );
    expect(code).toBe(EXIT_USAGE);
    expect(errText(captured)).not.toContain(SECRET);
  });
});

describe("runCli — internal errors (exit 1, stderr only)", () => {
  it("exits 1 when the analysis function throws a non-usage error", async () => {
    const captured = makeIo();
    const code = await runCli(
      ["analyze", "--shell", "bash", "--command", COMMAND, "--format", "json"],
      captured.io,
      {
        analyze: async () => {
          throw new Error("simulated core failure");
        },
      },
    );
    expect(code).toBe(EXIT_INTERNAL);
    expect(outText(captured)).toBe("");
    expect(errText(captured)).toContain("shellfootprint: internal error:");
    expect(errText(captured)).not.toContain(COMMAND);
  });

  it("exits 1 when the produced report fails validation", async () => {
    const captured = makeIo();
    const code = await runCli(
      ["analyze", "--shell", "bash", "--command", COMMAND, "--format", "json"],
      captured.io,
      {
        analyze: async (input) => {
          const real = await analyzeCommand(input);
          return { ...real, schema: "not-a-report" } as unknown as typeof real;
        },
      },
    );
    expect(code).toBe(EXIT_INTERNAL);
    expect(outText(captured)).toBe("");
    expect(errText(captured)).toContain(
      "shellfootprint: internal error: produced report failed validation",
    );
    expect(errText(captured)).not.toContain(COMMAND);
  });
});

describe("runCli — variable values never leak", () => {
  it("hides --var values in both JSON and text output", async () => {
    for (const format of ["json", "text"] as const) {
      const captured = makeIo();
      const code = await runCli(
        [
          "analyze",
          "--shell",
          "bash",
          "--command",
          "cat ./README.md",
          "--var",
          `API_KEY=${SECRET}`,
          "--format",
          format,
        ],
        captured.io,
      );
      expect(code).toBe(EXIT_OK);
      expect(outText(captured)).not.toContain(SECRET);
      expect(errText(captured)).not.toContain(SECRET);
      if (format === "text") {
        expect(outText(captured)).toContain("API_KEY");
      }
    }
  });
});
