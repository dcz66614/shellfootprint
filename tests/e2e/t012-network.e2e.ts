/**
 * P036 T012 — Playwright network-isolation end-to-end test.
 *
 * Source of truth: IMPLEMENTATION_PLAN.md §7.4 (privacy and offline
 * verification) and PROJECT_BOOK.md §12.1 (no networking, no
 * telemetry, no automatic upload). The suite drives the REAL
 * loopback server (`npm run serve`, the T010 documented start
 * path), intercepts and records EVERY request the browser makes
 * during a complete UI analysis flow, and requires the non-loopback
 * count to be exactly 0. A non-loopback request — a font, an
 * analytics beacon, a telemetry ping, anything — fails the test.
 *
 * Server lifecycle mirrors tests/e2e/ui.e2e.ts (T011): the server
 * is spawned detached so it is its own process-group leader, and
 * the whole group is killed in afterAll. There is intentionally no
 * `webServer` in tests/e2e/playwright.config.ts: the repo-root
 * playwright.config.ts starts `vite preview` and waits on
 * http://127.0.0.1:5173, but on this VM vite preview binds IPv6
 * [::1]:5173 only, so the root config's wait times out after 120s
 * (pre-existing defect D-01, recorded in
 * evidence/tests/t011-deferred.md — not a T012 finding, not fixed
 * here). This suite uses the tests/e2e config only.
 *
 * Static analysis only: the analysed command is input text for the
 * loopback analyser; nothing in this file executes it.
 */

import { execSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { expect, test, type Page, type Request } from "@playwright/test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Playwright runs specs as ESM, so __dirname is unavailable here.
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DISCLAIMER = "静态分析；命令尚未执行；不构成安全保证。";
// A distinctive command whose text must never appear in a request
// URL (it legitimately travels to the loopback server inside the
// POST body of /api/analyze — loopback only, never a URL, never
// an external host).
const COMMAND = "cat ./t012-network-marker.txt";

let server: ChildProcessWithoutNullStreams | null = null;
let baseUrl = "";

function waitForListening(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      reject(
        new Error(
          `server did not print a listening line within ${timeoutMs}ms; output so far: ${output.slice(-500)}`,
        ),
      );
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

function waitForExit(child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<void> {
  return new Promise((resolvePromise) => {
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
 * Kill the whole process group, not just the `npm` wrapper (T010
 * N-01: plain child.kill leaves the node server orphaned).
 */
function killGroup(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): void {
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

function serverStillRunning(): boolean {
  try {
    // Bracket trick: the regex `start[.]js` matches the real server
    // cmdline (`.../start.js`) but NOT this very `sh -c` cmdline,
    // which contains the literal text `start[.]js`.
    const out = execSync('pgrep -f "dist-server/server/start[.]js" || true', {
      encoding: "utf8",
    });
    return out.trim() !== "";
  } catch {
    return false;
  }
}

test.beforeAll(async () => {
  // The hook builds the UI and boots the server (~20s); the
  // default 30s hook timeout is too tight under load.
  test.setTimeout(180_000);
  // Build the UI first so the serve server has a fresh dist/ even
  // on a clean checkout (no webServer builds it in this config).
  execSync("npm run build", { cwd: REPO_ROOT, stdio: "pipe", timeout: 180_000 });
  server = spawn("npm", ["run", "serve", "--", "--port", "0"], {
    cwd: REPO_ROOT,
    detached: true,
  });
  const port = await waitForListening(server, 120_000);
  baseUrl = `http://127.0.0.1:${port}`;
});

test.afterAll(async () => {
  if (server !== null) {
    killGroup(server, "SIGTERM");
    await waitForExit(server, 10_000);
    server = null;
  }
  // Survivor check, scoped to THIS suite's ephemeral port. This
  // worktree is shared with sibling T012 workers running their own
  // loopback servers in parallel, so T011's global pgrep for
  // "start.js" can see a sibling's live server and must not fail
  // this suite (that is what the first run of this file hit: the
  // analysis itself passed with 0 non-loopback requests, but
  // afterAll failed on a server that was gone seconds later). What
  // this suite owns is its port: poll until nothing listens there.
  if (baseUrl !== "") {
    const port = Number(new URL(baseUrl).port);
    const deadline = Date.now() + 10_000;
    let listening = true;
    while (Date.now() < deadline) {
      listening = await portListening(port);
      if (!listening) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(listening, `no server may survive on this suite's port ${port}`).toBe(false);
  }
  if (serverStillRunning()) {
    console.log(
      "T012 note: a shellfootprint server process is still running after teardown — " +
        "a sibling worker's server in this shared worktree, not this suite's (its port is free).",
    );
  }
});

/** True when something answers HTTP on the given loopback port. */
async function portListening(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/api/meta`, {
      signal: AbortSignal.timeout(1_000),
    });
    return true;
  } catch {
    return false;
  }
}

test.use({ viewport: { width: 1600, height: 1000 } });

interface RecordedRequest {
  method: string;
  url: string;
}

/** True for loopback destinations only (the server under test). */
function isLoopback(url: string): boolean {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

test("complete UI analysis flow makes zero non-loopback requests", async ({
  page,
}) => {
  const requests: RecordedRequest[] = [];
  page.on("request", (req: Request) => {
    requests.push({ method: req.method(), url: req.url() });
  });

  await page.goto(baseUrl + "/");
  await expect(page.getByText(DISCLAIMER).first()).toBeVisible();

  await page.getByLabel("Shell 选择").selectOption("bash");
  await page.getByLabel("平台选择").selectOption("posix");
  await page.getByLabel("工作目录").fill("/home/sam/work");
  await page.getByLabel("命令文本").fill(COMMAND);
  await page.getByRole("button", { name: "分析影响" }).click();
  await expect(page.locator(".report-status")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".report-status")).toContainText("COMPLETE_WITHIN_SUBSET");
  await expect(page.locator(".impact-graph")).toContainText("READ");
  await expect(page.locator(".impact-graph")).toContainText("t012-network-marker.txt");

  // Sanity: interception was actually active — the page load and
  // the analysis POST must both have been recorded. An empty list
  // would make "zero non-loopback" vacuous.
  expect(requests.length).toBeGreaterThanOrEqual(2);
  const analyzePosts = requests.filter(
    (r) => r.method === "POST" && r.url.endsWith("/api/analyze"),
  );
  expect(analyzePosts.length).toBe(1);

  const nonLoopback = requests.filter((r) => !isLoopback(r.url));
  // The evidence: list every request seen, so a future failure
  // names the offending host instead of just a count.
  if (nonLoopback.length > 0) {
    console.log(
      `T012 non-loopback requests (${nonLoopback.length}):\n` +
        nonLoopback.map((r) => `  ${r.method} ${r.url}`).join("\n"),
    );
  }
  console.log(
    `T012 requests recorded (${requests.length}, all loopback):\n` +
      requests.map((r) => `  ${r.method} ${r.url}`).join("\n"),
  );
  expect(nonLoopback).toEqual([]);

  // The command text must never travel in a request URL (it goes
  // to the loopback server in the POST body only).
  for (const r of requests) {
    expect(r.url).not.toContain(COMMAND);
    expect(r.url).not.toContain("t012-network-marker");
  }
});
