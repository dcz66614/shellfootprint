/**
 * T012 — CLI/UI parity, zero-execution and host-environment privacy
 * tests (P036).
 *
 * Source of truth: PROJECT_BOOK.md §3.3/§11.3 (CLI JSON and Web UI
 * agree on the core effect set for the same input — 100% over all
 * 60 samples) and IMPLEMENTATION_PLAN.md §7.4 (analysis never
 * spawns a process, never enumerates `process.env`, request logs
 * carry no command text, cwd or variable values).
 *
 * What runs here:
 * - Parity: every one of the 60 fixtures goes through the CLI
 *   (`runCli`, the T009 in-process runner — same arg parsing,
 *   validation and JSON formatting as the real launcher) and
 *   through `analyzeCommand` (the single core entry point the
 *   HTTP API and the UI share, book §7.3). The core effect set
 *   (kind + target + targetKind + scope, in order), the status and
 *   the command SHA-256 must be identical. Three fixtures are
 *   additionally driven through the real launcher subprocess
 *   (`bin/shellfootprint.js`) to prove the binary agrees too.
 * - Zero execution (§7.4): `child_process` spawn/exec calls are
 *   spied on before the core is (re-)imported, then all 60
 *   fixtures are analysed; the count must stay 0.
 * - Host environment (§7.4): a variable that exists only in the
 *   host process environment stays UNKNOWN in a full
 *   `analyzeCommand` run, its value never appears in the report,
 *   and a snapshot value wins over the host value.
 *
 * Static analysis only: no fixture command is ever executed. The
 * only child process spawned in this file is the CLI itself, in
 * the three launcher spot checks — the analysed command text is
 * its input data, never something it runs.
 */
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { analyzeCommand } from "../../src/core/analyze.js";
import type { AnalysisReport, AnalyzeInput } from "../../src/core/types.js";
import { sha256Command, validateReport } from "../../src/core/report.js";
import { EXIT_OK, runCli } from "../../src/cli/run.js";

const execFileAsync = promisify(execFile);

const ROOT = process.cwd();
const CMD_DIR = join(ROOT, "fixtures", "commands");
const BIN = join(ROOT, "bin", "shellfootprint.js");
const SPAWN_TIMEOUT = 30_000;

interface CommandFixture {
  id: string;
  shell: "bash" | "pwsh";
  command: string;
  cwd: string;
  platform: "posix" | "windows";
  variables?: Record<string, string>;
}

function loadFixtures(): CommandFixture[] {
  return readdirSync(CMD_DIR)
    .sort()
    .map((name) => JSON.parse(readFileSync(join(CMD_DIR, name), "utf-8")) as CommandFixture);
}

/** The §3.3/§11.3 core effect set: kind + target + targetKind + scope. */
function coreEffects(report: AnalysisReport): Array<{
  kind: string;
  target: string | null;
  targetKind: string;
  scope: string;
}> {
  return report.effects.map((fx) => ({
    kind: fx.kind,
    target: fx.target,
    targetKind: fx.targetKind,
    scope: fx.scope,
  }));
}

function toInput(fx: CommandFixture): AnalyzeInput {
  return {
    shell: fx.shell,
    command: fx.command,
    cwd: fx.cwd,
    platform: fx.platform,
    variables: fx.variables,
  };
}

/**
 * The report must not carry the raw command text: no `command`
 * field, and no string value anywhere in the document may equal
 * the full command. (A plain substring check is wrong here: short
 * commands such as `git status` legitimately appear inside fixed
 * rule reasons like "git status reads the working tree" — the
 * reason names the command, it does not reproduce the input.)
 */
function assertNoRawCommand(report: unknown, command: string): void {
  const walk = (value: unknown): void => {
    if (typeof value === "string") {
      expect(value).not.toBe(command);
    } else if (Array.isArray(value)) {
      value.forEach(walk);
    } else if (typeof value === "object" && value !== null) {
      for (const [key, entry] of Object.entries(value)) {
        expect(key).not.toBe("command");
        walk(entry);
      }
    }
  };
  walk(report);
}

async function runCliJson(fx: CommandFixture): Promise<AnalysisReport> {
  let stdout = "";
  let stderr = "";
  const argv = [
    "analyze",
    "--shell",
    fx.shell,
    "--platform",
    fx.platform,
    "--cwd",
    fx.cwd,
    "--command",
    fx.command,
    "--format",
    "json",
  ];
  for (const [name, value] of Object.entries(fx.variables ?? {})) {
    argv.push("--var", `${name}=${value}`);
  }
  const code = await runCli(
    argv,
    {
      stdout: { write: (text: string): void => { stdout += text; } },
      stderr: { write: (text: string): void => { stderr += text; } },
      cwd: ROOT,
    },
  );
  expect(code).toBe(EXIT_OK);
  // stdout is exactly one JSON document; stderr carries only the
  // cwd-source annotation (book §6.3), never the command text.
  const parsed = JSON.parse(stdout) as AnalysisReport;
  expect(validateReport(parsed)).toEqual([]);
  assertNoRawCommand(parsed, fx.command);
  expect(stderr).not.toContain(fx.command);
  for (const value of Object.values(fx.variables ?? {})) {
    expect(stdout).not.toContain(value);
    expect(stderr).not.toContain(value);
  }
  return parsed;
}

describe("CLI / API parity over all 60 fixtures (book §3.3/§11.3)", () => {
  const fixtures = loadFixtures();

  it("loads exactly 60 command fixtures", () => {
    expect(fixtures).toHaveLength(60);
  });

  it.each(fixtures.map((fx) => [fx.id, fx] as const))(
    "%s: CLI JSON core effect set equals the API report",
    async (_id, fx) => {
      const [cli, api] = await Promise.all([
        runCliJson(fx),
        analyzeCommand(toInput(fx)),
      ]);
      expect(cli.schema).toBe("shellfootprint.report/v1");
      expect(cli.status).toBe(api.status);
      expect(cli.commandSha256).toBe(sha256Command(fx.command));
      expect(cli.commandSha256).toBe(api.commandSha256);
      expect(coreEffects(cli)).toEqual(coreEffects(api));
    },
    SPAWN_TIMEOUT,
  );

  it(
    "real launcher subprocess agrees with the API on one bash, one pwsh-with-variables and one unsupported fixture",
    async () => {
      const cases = ["SF-B-01", "SF-P-13", "SF-U-01"];
      for (const id of cases) {
        const fx = fixtures.find((f) => f.id === id) as CommandFixture;
        const argv = [
          "--no-warnings",
          "--experimental-transform-types",
          BIN,
          "analyze",
          "--shell",
          fx.shell,
          "--platform",
          fx.platform,
          "--cwd",
          fx.cwd,
          "--command",
          fx.command,
          "--format",
          "json",
        ];
        for (const [name, value] of Object.entries(fx.variables ?? {})) {
          argv.push("--var", `${name}=${value}`);
        }
        const { stdout } = await execFileAsync(process.execPath, argv, {
          cwd: ROOT,
          timeout: SPAWN_TIMEOUT,
        });
        const cli = JSON.parse(stdout) as AnalysisReport;
        expect(validateReport(cli)).toEqual([]);
        assertNoRawCommand(cli, fx.command);
        const api = await analyzeCommand(toInput(fx));
        expect(cli.status).toBe(api.status);
        expect(cli.commandSha256).toBe(api.commandSha256);
        expect(coreEffects(cli)).toEqual(coreEffects(api));
      }
    },
    SPAWN_TIMEOUT * 3,
  );
});

describe("zero execution during analysis (plan §7.4)", () => {
  it(
    "no child_process spawn/exec call happens while analysing all 60 fixtures",
    async () => {
      const counts: Record<string, number> = {
        spawn: 0,
        spawnSync: 0,
        exec: 0,
        execSync: 0,
        execFile: 0,
        execFileSync: 0,
      };
      // Patch the real builtin module object BEFORE the core is
      // (re-)imported, so any transitive import that launches a
      // process would go through the patched functions. `vi.spyOn`
      // cannot do this: Vitest freezes the ESM namespace object
      // ("Module namespace is not configurable in ESM"), but the
      // CJS `module.exports` object reached via `createRequire`
      // is mutable, and ESM named imports from a CJS builtin read
      // it live. The static gate (verify:privacy) additionally
      // forbids any child_process import in src/ at all; this spy
      // is the runtime tripwire for the same ban.
      const require = createRequire(import.meta.url);
      const cp = require("node:child_process") as unknown as Record<
        string,
        (...args: never[]) => unknown
      >;
      const originals = new Map<string, (...args: never[]) => unknown>();
      for (const name of Object.keys(counts)) {
        originals.set(name, cp[name] as (...args: never[]) => unknown);
        cp[name] = ((..._args: never[]) => {
          counts[name] = (counts[name] ?? 0) + 1;
          throw new Error(`T012 spy: child_process.${name} called during analysis`);
        }) as (...args: never[]) => unknown;
      }
      try {
        vi.resetModules();
        const fresh = (await import("../../src/core/analyze.js")) as {
          analyzeCommand: typeof analyzeCommand;
        };
        for (const fx of loadFixtures()) {
          await fresh.analyzeCommand(toInput(fx));
        }
      } finally {
        for (const [name, orig] of originals) cp[name] = orig;
      }
      expect(counts).toEqual({
        spawn: 0,
        spawnSync: 0,
        exec: 0,
        execSync: 0,
        execFile: 0,
        execFileSync: 0,
      });
    },
    300_000,
  );
});

describe("host environment is never read by analysis (plan §7.4)", () => {
  it("a variable present only on the host stays UNKNOWN and its value never appears", async () => {
    const sentinel = "t012-sentinel-value-xyz";
    process.env.T012_SENTINEL_VAR = sentinel;
    process.env.HOME = "/host/home-t012-should-not-be-used";
    try {
      const report = await analyzeCommand({
        shell: "bash",
        command: "cat $T012_SENTINEL_VAR/secret.txt",
        cwd: "/home/example.test/workspace",
        platform: "posix",
      });
      expect(report.status).toBe("PARTIAL_UNKNOWN");
      expect(report.effects).toHaveLength(1);
      expect(report.effects[0]).toMatchObject({
        kind: "UNKNOWN",
        ruleId: "unknown.unresolved-variable",
      });
      expect(report.effects[0]?.reason).toContain("T012_SENTINEL_VAR");
      expect(JSON.stringify(report)).not.toContain(sentinel);
      expect(JSON.stringify(report)).not.toContain("/host/home-t012-should-not-be-used");
    } finally {
      delete process.env.T012_SENTINEL_VAR;
      delete process.env.HOME;
    }
  });

  it("a snapshot value wins over the host value and the host value is never used", async () => {
    const sentinel = "t012-sentinel-value-xyz";
    process.env.T012_SENTINEL_VAR = sentinel;
    try {
      const report = await analyzeCommand({
        shell: "bash",
        command: "cat $T012_SENTINEL_VAR/secret.txt",
        cwd: "/home/example.test/workspace",
        platform: "posix",
        variables: { T012_SENTINEL_VAR: "snapdir" },
      });
      expect(report.status).toBe("COMPLETE_WITHIN_SUBSET");
      const read = report.effects.find((fx) => fx.kind === "READ");
      expect(read?.target).toBe("snapdir/secret.txt");
      expect(JSON.stringify(report)).not.toContain(sentinel);
    } finally {
      delete process.env.T012_SENTINEL_VAR;
    }
  });
});
