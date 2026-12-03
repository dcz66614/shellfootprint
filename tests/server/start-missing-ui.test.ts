/**
 * P036 T013-FIX-15 (P1-16) — the server entry point refuses to start
 * without a built UI.
 *
 * `npm run serve` now builds the UI first, but the direct form
 * (`node dist-server/server/start.js`) builds nothing. Before this
 * fix the direct form started normally — the API worked — and only
 * `GET /` silently 404'd. The entry point now checks for
 * `<static-dir>/index.html` before starting and exits non-zero
 * with an explicit error when it is missing. The check uses the
 * same canonical-containment rule the server serves by
 * (T013-FIX-15-FIX1, P1-01): an `index.html` symlink pointing
 * outside the static directory is refused, while a symlink to a
 * file inside it is accepted.
 *
 * The bundle under test is built into a private temp directory
 * UNDER the repo root (plain esbuild, no typecheck — `npm run
 * typecheck` covers types separately) so this test never races the
 * launch test, which rebuilds `dist-server/` through `npm run
 * serve`. The temp directory must live under the repo root (not
 * the system tmpdir): the bundle leaves the native tree-sitter
 * parsers external, and Node resolves them by walking up from the
 * bundle's location to the repo's `node_modules`.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = join(__dirname, "..", "..");

function buildBundle(): { bundle: string; workDir: string } {
  const workDir = mkdtempSync(join(REPO_ROOT, ".tmp-fix15-"));
  const bundle = join(workDir, "start.js");
  execFileSync(join(REPO_ROOT, "node_modules", ".bin", "esbuild"), [
    join(REPO_ROOT, "src", "server", "start.ts"),
    "--bundle",
    "--platform=node",
    "--format=esm",
    "--packages=external",
    `--outfile=${bundle}`,
  ], { cwd: REPO_ROOT, stdio: "pipe" });
  return { bundle, workDir };
}

function removeDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best effort: a leftover temp dir under the repo root is
    // untracked scratch, never a test failure.
  }
}

function waitForListening(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      reject(new Error(`server did not print a listening line within ${timeoutMs}ms; output so far: ${output.slice(-500)}`));
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      const match = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output);
      if (match !== null) {
        clearTimeout(timer);
        resolvePromise(Number(match[1]));
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early with code ${code}; output so far: ${output.slice(-500)}`));
    });
  });
}

async function waitForExit(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<void> {
  await new Promise<void>((resolvePromise) => {
    const timer = setTimeout(() => {
      killGroup(child, "SIGKILL");
      resolvePromise();
    }, timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolvePromise();
    });
  });
}

function killGroup(
  child: ChildProcessWithoutNullStreams,
  signal: NodeJS.Signals,
): void {
  if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Group already gone: fall through to killing the child.
    }
  }
  child.kill(signal);
}

describe("start.ts missing-UI guard", () => {
  it(
    "exits non-zero with an explicit error when --static-dir has no index.html",
    { timeout: 120_000 },
    async () => {
      const { bundle, workDir } = buildBundle();
      const emptyDir = mkdtempSync(join(tmpdir(), "shellfootprint-fix15-empty-"));
      const child = spawn("node", [bundle, "--port", "0", "--static-dir", emptyDir], {
        cwd: REPO_ROOT,
        detached: true,
      });
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      try {
        const code = await new Promise<number | null>((resolvePromise) => {
          const timer = setTimeout(() => {
            killGroup(child, "SIGKILL");
            resolvePromise(null);
          }, 30_000);
          child.once("exit", (c) => {
            clearTimeout(timer);
            resolvePromise(c);
          });
        });
        expect(code).toBe(1);
        expect(stderr).toContain("the static UI is not built");
        expect(stderr).toContain("index.html");
        expect(stderr).toContain("npm run build");
      } finally {
        killGroup(child, "SIGKILL");
        await waitForExit(child, 10_000);
        removeDir(workDir);
        removeDir(emptyDir);
      }
    },
  );

  it(
    "exits non-zero when index.html is a directory, and says so (not 'does not exist')",
    { timeout: 120_000 },
    async () => {
      const { bundle, workDir } = buildBundle();
      const dirWithDirIndex = mkdtempSync(join(tmpdir(), "shellfootprint-fix15-dirindex-"));
      mkdirSync(join(dirWithDirIndex, "index.html"));
      const child = spawn("node", [bundle, "--port", "0", "--static-dir", dirWithDirIndex], {
        cwd: REPO_ROOT,
        detached: true,
      });
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      try {
        const code = await new Promise<number | null>((resolvePromise) => {
          const timer = setTimeout(() => {
            killGroup(child, "SIGKILL");
            resolvePromise(null);
          }, 30_000);
          child.once("exit", (c) => {
            clearTimeout(timer);
            resolvePromise(c);
          });
        });
        expect(code).toBe(1);
        expect(stderr).toContain("the static UI is not built");
        expect(stderr).toContain("exists but is not a file");
        expect(stderr).not.toContain("does not exist");
      } finally {
        killGroup(child, "SIGKILL");
        await waitForExit(child, 10_000);
        removeDir(workDir);
        removeDir(dirWithDirIndex);
      }
    },
  );

  it(
    "exits non-zero when index.html is a symlink pointing outside --static-dir",
    { timeout: 120_000 },
    async () => {
      const { bundle, workDir } = buildBundle();
      const outsideDir = mkdtempSync(join(tmpdir(), "shellfootprint-fix15-outside-"));
      const outsideFile = join(outsideDir, "real.html");
      writeFileSync(outsideFile, "<!doctype html><title>outside target</title>\n");
      const symDir = mkdtempSync(join(tmpdir(), "shellfootprint-fix15-symout-"));
      symlinkSync(outsideFile, join(symDir, "index.html"));
      const child = spawn("node", [bundle, "--port", "0", "--static-dir", symDir], {
        cwd: REPO_ROOT,
        detached: true,
      });
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      try {
        const code = await new Promise<number | null>((resolvePromise) => {
          const timer = setTimeout(() => {
            killGroup(child, "SIGKILL");
            resolvePromise(null);
          }, 30_000);
          child.once("exit", (c) => {
            clearTimeout(timer);
            resolvePromise(c);
          });
        });
        expect(code).toBe(1);
        expect(stderr).toContain("the static UI is not built");
        expect(stderr).toContain("resolves outside the static directory");
      } finally {
        killGroup(child, "SIGKILL");
        await waitForExit(child, 10_000);
        removeDir(workDir);
        removeDir(symDir);
        removeDir(outsideDir);
      }
    },
  );

  it(
    "starts normally when index.html is a symlink to a file inside --static-dir",
    { timeout: 120_000 },
    async () => {
      const { bundle, workDir } = buildBundle();
      const uiDir = mkdtempSync(join(tmpdir(), "shellfootprint-fix15-symin-"));
      const realFile = join(uiDir, "real.html");
      writeFileSync(realFile, "<!doctype html><title>fix15 inside link</title>\n");
      symlinkSync(realFile, join(uiDir, "index.html"));
      const child = spawn("node", [bundle, "--port", "0", "--static-dir", uiDir], {
        cwd: REPO_ROOT,
        detached: true,
      });
      try {
        const port = await waitForListening(child, 60_000);
        expect(port).toBeGreaterThan(0);
        const res = await fetch(`http://127.0.0.1:${port}/`);
        expect(res.status).toBe(200);
        expect(await res.text()).toContain("fix15 inside link");
      } finally {
        killGroup(child, "SIGTERM");
        await waitForExit(child, 10_000);
        removeDir(workDir);
        removeDir(uiDir);
      }
    },
  );

  it(
    "starts normally when --static-dir contains index.html",
    { timeout: 120_000 },
    async () => {
      const { bundle, workDir } = buildBundle();
      const uiDir = mkdtempSync(join(tmpdir(), "shellfootprint-fix15-ui-"));
      writeFileSync(join(uiDir, "index.html"), "<!doctype html><title>fix15 probe</title>\n");
      const child = spawn("node", [bundle, "--port", "0", "--static-dir", uiDir], {
        cwd: REPO_ROOT,
        detached: true,
      });
      try {
        const port = await waitForListening(child, 60_000);
        expect(port).toBeGreaterThan(0);
        const res = await fetch(`http://127.0.0.1:${port}/`);
        expect(res.status).toBe(200);
        expect(await res.text()).toContain("fix15 probe");
      } finally {
        killGroup(child, "SIGTERM");
        await waitForExit(child, 10_000);
        removeDir(workDir);
        removeDir(uiDir);
      }
    },
  );
});
