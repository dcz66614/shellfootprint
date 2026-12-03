/**
 * P036 T009 — CLI argument parsing tests.
 *
 * Pure parser tests: no analysis runs, no child process, no I/O.
 * The parser never echoes the command text or a `--var` value in
 * an error, so those assertions pin the privacy rule as well.
 */
import { describe, expect, it } from "vitest";
import {
  CliUsageError,
  parseArgs,
} from "../../src/cli/args.js";

const DEFAULT_CWD = "/home/example.test/workspace";

function parse(argv: string[]) {
  return parseArgs(argv, DEFAULT_CWD);
}

function parseFails(argv: string[]): string {
  try {
    parse(argv);
  } catch (err) {
    expect(err).toBeInstanceOf(CliUsageError);
    return (err as Error).message;
  }
  throw new Error(`expected parseArgs(${JSON.stringify(argv)}) to fail`);
}

describe("parseArgs — top level", () => {
  it("fails with no subcommand", () => {
    expect(parseFails([])).toContain("missing subcommand");
  });

  it("fails on an unknown subcommand", () => {
    expect(parseFails(["serve"])).toContain("unknown subcommand");
  });

  it("returns help for --help", () => {
    expect(parse(["--help"])).toEqual({ kind: "help" });
    expect(parse(["-h"])).toEqual({ kind: "help" });
  });

  it("returns version for --version", () => {
    expect(parse(["--version"])).toEqual({ kind: "version" });
  });

  it("returns help for analyze --help", () => {
    expect(parse(["analyze", "--help"])).toEqual({ kind: "help" });
  });
});

describe("parseArgs — analyze defaults", () => {
  it("defaults cwd to the startup directory, platform by shell, format to text", () => {
    const parsed = parse([
      "analyze",
      "--shell",
      "bash",
      "--command",
      "cat ./README.md",
    ]);
    expect(parsed).toEqual({
      kind: "analyze",
      options: {
        shell: "bash",
        command: "cat ./README.md",
        cwd: DEFAULT_CWD,
        cwdSource: "default",
        platform: "posix",
        format: "text",
        variables: {},
      },
    });
  });

  it("defaults pwsh to the windows platform", () => {
    const parsed = parse([
      "analyze",
      "--shell",
      "pwsh",
      "--command",
      "Get-Content .\\README.md",
    ]);
    expect(parsed.kind).toBe("analyze");
    if (parsed.kind === "analyze") {
      expect(parsed.options.platform).toBe("windows");
      expect(parsed.options.shell).toBe("pwsh");
    }
  });

  it("accepts powershell as a pwsh alias", () => {
    const parsed = parse([
      "analyze",
      "--shell",
      "powershell",
      "--command",
      "Get-Content .\\README.md",
    ]);
    expect(parsed.kind).toBe("analyze");
    if (parsed.kind === "analyze") {
      expect(parsed.options.shell).toBe("pwsh");
    }
  });

  it("accepts --flag=value form", () => {
    const parsed = parse([
      "analyze",
      "--shell=bash",
      "--command=cat ./README.md",
      "--format=json",
    ]);
    expect(parsed.kind).toBe("analyze");
    if (parsed.kind === "analyze") {
      expect(parsed.options.format).toBe("json");
      expect(parsed.options.command).toBe("cat ./README.md");
    }
  });

  it("accepts an explicit --platform and --cwd", () => {
    const parsed = parse([
      "analyze",
      "--shell",
      "bash",
      "--command",
      "cat ./README.md",
      "--cwd",
      "/tmp/work",
      "--platform",
      "windows",
    ]);
    expect(parsed.kind).toBe("analyze");
    if (parsed.kind === "analyze") {
      expect(parsed.options.cwd).toBe("/tmp/work");
      expect(parsed.options.cwdSource).toBe("explicit");
      expect(parsed.options.platform).toBe("windows");
    }
  });
});

describe("parseArgs — --var snapshot", () => {
  it("collects repeatable --var entries", () => {
    const parsed = parse([
      "analyze",
      "--shell",
      "bash",
      "--command",
      "cat $DIR/file.txt",
      "--var",
      "DIR=./docs",
      "--var",
      "OTHER=x",
    ]);
    expect(parsed.kind).toBe("analyze");
    if (parsed.kind === "analyze") {
      expect(parsed.options.variables).toEqual({ DIR: "./docs", OTHER: "x" });
    }
  });

  it("lets a later --var win on a duplicate name", () => {
    const parsed = parse([
      "analyze",
      "--shell",
      "bash",
      "--command",
      "cat $DIR/file.txt",
      "--var",
      "DIR=./a",
      "--var",
      "DIR=./b",
    ]);
    expect(parsed.kind).toBe("analyze");
    if (parsed.kind === "analyze") {
      expect(parsed.options.variables).toEqual({ DIR: "./b" });
    }
  });

  it("rejects --var without '=' and never echoes the value", () => {
    const message = parseFails([
      "analyze",
      "--shell",
      "bash",
      "--command",
      "cat ./README.md",
      "--var",
      "SECRET-VALUE-NO-EQUALS",
    ]);
    expect(message).toContain("--var expects NAME=VALUE");
    expect(message).not.toContain("SECRET-VALUE-NO-EQUALS");
  });

  it("rejects an invalid --var name", () => {
    expect(
      parseFails([
        "analyze",
        "--shell",
        "bash",
        "--command",
        "cat ./README.md",
        "--var",
        "1BAD=x",
      ]),
    ).toContain("not a valid variable name");
  });

  it("rejects more than 32 --var entries", () => {
    const argv = ["analyze", "--shell", "bash", "--command", "cat ./README.md"];
    for (let i = 0; i < 33; i += 1) argv.push("--var", `V${i}=x`);
    expect(parseFails(argv)).toContain("at most 32 --var");
  });
});

describe("parseArgs — validation errors", () => {
  it("requires --shell", () => {
    expect(parseFails(["analyze", "--command", "ls"])).toContain("--shell is required");
  });

  it("requires --command", () => {
    expect(parseFails(["analyze", "--shell", "bash"])).toContain("--command is required");
  });

  it("rejects an unknown shell", () => {
    const message = parseFails(["analyze", "--shell", "zsh", "--command", "ls"]);
    expect(message).toContain("unsupported --shell");
    expect(message).toContain('"zsh"');
  });

  it("rejects an unknown format", () => {
    expect(
      parseFails([
        "analyze",
        "--shell",
        "bash",
        "--command",
        "ls",
        "--format",
        "yaml",
      ]),
    ).toContain("unsupported --format");
  });

  it("rejects an unknown platform", () => {
    expect(
      parseFails([
        "analyze",
        "--shell",
        "bash",
        "--command",
        "ls",
        "--platform",
        "plan9",
      ]),
    ).toContain("unsupported --platform");
  });

  it("rejects a relative --cwd", () => {
    expect(
      parseFails([
        "analyze",
        "--shell",
        "bash",
        "--command",
        "ls",
        "--cwd",
        "relative/path",
      ]),
    ).toContain("--cwd must be an absolute path");
  });

  it("accepts a Windows absolute --cwd", () => {
    const parsed = parse([
      "analyze",
      "--shell",
      "pwsh",
      "--command",
      "Get-Content .\\README.md",
      "--cwd",
      "C:\\Users\\example.test\\workspace",
    ]);
    expect(parsed.kind).toBe("analyze");
    if (parsed.kind === "analyze") {
      expect(parsed.options.cwd).toBe("C:\\Users\\example.test\\workspace");
    }
  });

  it("rejects an unknown option", () => {
    expect(
      parseFails(["analyze", "--shell", "bash", "--command", "ls", "--include-command"]),
    ).toContain("unknown option");
  });

  it("rejects a positional argument", () => {
    expect(
      parseFails(["analyze", "--shell", "bash", "--command", "ls", "extra"]),
    ).toContain("unexpected positional argument");
  });

  it("rejects a flag with no value", () => {
    expect(parseFails(["analyze", "--shell", "bash", "--command"])).toContain(
      "--command requires a value",
    );
  });
});
