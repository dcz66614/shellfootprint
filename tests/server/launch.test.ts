/**
 * P036 T010-FIX1 — launch test for the documented start path (F-01).
 *
 * Spawns exactly the documented command (`npm run serve -- --port 0`,
 * which builds first), waits for the "listening on" line, checks
 * `GET /api/meta` returns 200, then kills the process. This is the
 * test the first review found missing: nothing before it had ever
 * launched `start.ts` as a process.
 *
 * The direct `node src/server/start.ts` form is intentionally NOT
 * tested here: it does not work on this Node (the `.js` -> `.ts`
 * import mapping does not happen at runtime) and is not documented.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = join(__dirname, "..", "..");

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

/**
 * Kill the whole process group, not just the `npm` wrapper.
 *
 * `npm run serve` spawns the real server as a child (`node
 * dist-server/server/start.js`); a plain `child.kill("SIGTERM")`
 * only kills the wrapper and leaves the server orphaned listening
 * on its port (re-review N-01: four orphans were found after the
 * first launch-test runs). The child is spawned detached, so it is
 * its own group leader and `kill(-pid)` reaches the wrapper and
 * the server together. Falls back to `child.kill` when no pid is
 * available (should not happen in practice).
 */
function killGroup(
  child: ChildProcessWithoutNullStreams,
  signal: NodeJS.Signals,
): void {
  if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Group already gone (or, on a non-POSIX platform, negative
      // pids are not supported): fall through to killing the child.
    }
  }
  child.kill(signal);
}

describe("documented start path", () => {
  it(
    "npm run serve -- --port 0 launches the server and /api/meta answers 200",
    { timeout: 120_000 },
    async () => {
      const child = spawn("npm", ["run", "serve", "--", "--port", "0"], {
        cwd: REPO_ROOT,
        // Detached so the spawned server shares the child's process
        // group and can be killed together with the npm wrapper
        // (see killGroup below; plain child.kill leaves orphans).
        detached: true,
      });
      try {
        const port = await waitForListening(child, 60_000);
        expect(port).toBeGreaterThan(0);
        const res = await fetch(`http://127.0.0.1:${port}/api/meta`);
        expect(res.status).toBe(200);
        const body = (await res.json()) as Record<string, unknown>;
        expect(typeof body.app).toBe("string");
        expect(body.spec).toBe("1.0.0");
      } finally {
        killGroup(child, "SIGTERM");
        await waitForExit(child, 10_000);
      }
    },
  );
});
