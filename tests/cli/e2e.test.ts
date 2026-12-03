/**
 * P036 T009 — CLI end-to-end tests (real child process).
 *
 * Spawns the actual launcher (`node --no-warnings
 * --experimental-transform-types bin/shellfootprint.js`, i.e. the
 * exact command behind `npm run cli`) so the resolve hook, the
 * transform-types flag and the thin entry are all exercised, not
 * just the in-process runner. One test additionally runs the
 * literal `npm run cli` acceptance command: npm prepends its own
 * banner lines to stdout, so that test strips the banner before
 * parsing — the CLI's own stdout is pure JSON (see the direct
 * spawn test), the banner is npm's, not the CLI's.
 *
 * Static analysis only: no spawned command string is executed by
 * the CLI under test; the child process is the CLI itself.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { sha256Command, validateReport } from "../../src/core/report.js";

const execFileAsync = promisify(execFile);

const ROOT = process.cwd();
const BIN = join(ROOT, "bin", "shellfootprint.js");
const COMMAND = "find ./tmp -type f -delete";
const CWD = "/home/example.test/workspace";
const PWSH_CWD = "C:\\Users\\example.test\\workspace";
const SECRET = "super-secret-value-123";
const SPAWN_TIMEOUT = 30_000;

interface SpawnResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function spawnCli(args: string[], cwd: string = ROOT): Promise<SpawnResult> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ["--no-warnings", "--experimental-transform-types", BIN, ...args],
      { cwd, timeout: SPAWN_TIMEOUT },
    );
    return { code: 0, stdout, stderr };
  } catch (err) {
    const failure = err as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof failure.code === "number" ? failure.code : -1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
    };
  }
}

describe("e2e — acceptance-shaped runs", () => {
  it(
    "acceptance command: exit 0, stdout is exactly one valid JSON report",
    async () => {
      const { code, stdout, stderr } = await spawnCli([
        "analyze",
        "--shell",
        "bash",
        "--cwd",
        CWD,
        "--command",
        COMMAND,
        "--format",
        "json",
      ]);
      expect(code).toBe(0);
      const parsed = JSON.parse(stdout);
      expect(validateReport(parsed)).toEqual([]);
      expect(parsed.schema).toBe("shellfootprint.report/v1");
      expect(parsed.status).toBe("COMPLETE_WITHIN_SUBSET");
      expect(parsed.commandSha256).toBe(sha256Command(COMMAND));
      expect(parsed.effects.map((fx: { kind: string }) => fx.kind)).toEqual([
        "READ",
        "DELETE",
        "EXEC",
      ]);
      expect(stdout).not.toContain(COMMAND);
      expect(stderr).not.toContain(COMMAND);
      expect(stderr).toContain("explicit --cwd");
    },
    SPAWN_TIMEOUT,
  );

  it(
    "literal `npm run cli` acceptance command: exit 0, JSON parses after npm's banner",
    async () => {
      let code = -1;
      let stdout = "";
      let stderr = "";
      try {
        const result = await execFileAsync(
          "npm",
          [
            "run",
            "cli",
            "--",
            "analyze",
            "--shell",
            "bash",
            "--cwd",
            CWD,
            "--command",
            COMMAND,
            "--format",
            "json",
          ],
          { cwd: ROOT, timeout: SPAWN_TIMEOUT },
        );
        code = 0;
        stdout = result.stdout;
        stderr = result.stderr;
      } catch (err) {
        const failure = err as { code?: number; stdout?: string; stderr?: string };
        code = typeof failure.code === "number" ? failure.code : -1;
        stdout = failure.stdout ?? "";
        stderr = failure.stderr ?? "";
      }
      expect(code).toBe(0);
      // npm prints its own `> ...` banner lines to stdout before the
      // CLI's output; the JSON document starts at the first `{` line.
      const jsonStart = stdout.indexOf("{");
      expect(jsonStart).toBeGreaterThanOrEqual(0);
      const parsed = JSON.parse(stdout.slice(jsonStart));
      expect(validateReport(parsed)).toEqual([]);
      expect(parsed.commandSha256).toBe(sha256Command(COMMAND));
      expect(stderr).not.toContain(COMMAND);
    },
    SPAWN_TIMEOUT,
  );

  it(
    "text run: exit 0, human-readable summary, no raw command",
    async () => {
      const { code, stdout, stderr } = await spawnCli([
        "analyze",
        "--shell",
        "bash",
        "--cwd",
        CWD,
        "--command",
        COMMAND,
      ]);
      expect(code).toBe(0);
      expect(stdout).toContain("status: COMPLETE_WITHIN_SUBSET");
      expect(stdout).toContain("cwd (after analysis):");
      expect(stdout).not.toContain(COMMAND);
      expect(stderr).toBe("");
    },
    SPAWN_TIMEOUT,
  );

  it(
    "pwsh run with a Windows cwd: exit 0, READ effect",
    async () => {
      const { code, stdout } = await spawnCli([
        "analyze",
        "--shell",
        "pwsh",
        "--cwd",
        PWSH_CWD,
        "--command",
        "Get-Content .\\README.md",
        "--format",
        "json",
      ]);
      expect(code).toBe(0);
      const parsed = JSON.parse(stdout);
      expect(validateReport(parsed)).toEqual([]);
      expect(parsed.shell).toBe("pwsh");
      expect(parsed.platform).toBe("windows");
      expect(parsed.effects.map((fx: { kind: string }) => fx.kind)).toContain("READ");
    },
    SPAWN_TIMEOUT,
  );
});

describe("e2e — errors and privacy", () => {
  it(
    "usage error exits 2 with the message on stderr",
    async () => {
      const { code, stdout, stderr } = await spawnCli([
        "analyze",
        "--shell",
        "bash",
      ]);
      expect(code).toBe(2);
      expect(stdout).toBe("");
      expect(stderr).toContain("shellfootprint: error: --command is required");
    },
    SPAWN_TIMEOUT,
  );

  it(
    "does not persist the raw command anywhere in the working directory",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "shellfootprint-cli-"));
      try {
        expect(readdirSync(dir)).toEqual([]);
        const { code } = await spawnCli(
          [
            "analyze",
            "--shell",
            "bash",
            "--cwd",
            dir,
            "--command",
            COMMAND,
            "--format",
            "json",
          ],
          dir,
        );
        expect(code).toBe(0);
        expect(readdirSync(dir)).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    SPAWN_TIMEOUT,
  );

  it(
    "never leaks a --var value to stdout or stderr",
    async () => {
      const { code, stdout, stderr } = await spawnCli([
        "analyze",
        "--shell",
        "bash",
        "--cwd",
        CWD,
        "--command",
        "cat ./README.md",
        "--var",
        `API_KEY=${SECRET}`,
        "--format",
        "json",
      ]);
      expect(code).toBe(0);
      expect(stdout).not.toContain(SECRET);
      expect(stderr).not.toContain(SECRET);
    },
    SPAWN_TIMEOUT,
  );
});
