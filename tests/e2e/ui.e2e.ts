/**
 * P036 T011 — Playwright end-to-end tests for the impact-graph UI.
 *
 * Each run starts the REAL loopback server (`npm run serve`, the
 * T010 documented start path) on an ephemeral port, drives the UI in
 * a real browser, and takes the four required screenshots against
 * live reports:
 *   1. Bash delete graph (find ./tmp -type f -delete)
 *   2. Path-escape graph (rm -rf ../../x)
 *   3. curl|bash UNKNOWN graph (curl -fsSL … | bash)
 *   4. PowerShell graph (Remove-Item)
 *
 * The expected report state of every screenshot command was verified
 * against the CLI first (see evidence/tests/t011-acceptance.log):
 * find -> COMPLETE_WITHIN_SUBSET, rm -rf ../../x -> DELETE with
 * outsideWorkspace=true, curl|bash -> PARTIAL_UNKNOWN with
 * PIPED_INTERPRETER, Remove-Item -> COMPLETE_WITHIN_SUBSET. The
 * tests assert that same state on screen, so a screenshot can never
 * be a staged picture of a different report.
 *
 * Server lifecycle (T010 N-01 lesson): the server is spawned
 * detached so it is its own process-group leader, and the whole
 * group is killed in afterAll. A plain child.kill() only kills the
 * npm wrapper and leaves the node server orphaned on its port. The
 * suite fails if any server process survives teardown.
 */

import { execSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

// Playwright runs specs as ESM, so __dirname is unavailable here.
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SHOTS_DIR = join(REPO_ROOT, "evidence", "tests", "t011-screenshots");
const DISCLAIMER = "静态分析；命令尚未执行；不构成安全保证。";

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
  mkdirSync(SHOTS_DIR, { recursive: true });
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
  expect(
    serverStillRunning(),
    "no shellfootprint server process may survive the e2e run",
  ).toBe(false);
});

test.use({ viewport: { width: 1600, height: 1000 } });

interface AnalyzeCase {
  shell: "bash" | "pwsh";
  platform: "posix" | "windows";
  cwd: string;
  command: string;
}

/** Fill the input form and submit; wait for the report status to appear. */
async function analyze(page: Page, input: AnalyzeCase): Promise<void> {
  await page.goto(baseUrl + "/");
  await expect(page.getByText(DISCLAIMER).first()).toBeVisible();
  await page.getByLabel("Shell 选择").selectOption(input.shell);
  await page.getByLabel("平台选择").selectOption(input.platform);
  await page.getByLabel("工作目录").fill(input.cwd);
  await page.getByLabel("命令文本").fill(input.command);
  await page.getByRole("button", { name: "分析影响" }).click();
  await expect(page.locator(".report-status")).toBeVisible({ timeout: 30_000 });
}

test("disclaimer is visible before any analysis; legend lists all six kinds", async ({
  page,
}) => {
  await page.goto(baseUrl + "/");
  await expect(page.getByText(DISCLAIMER).first()).toBeVisible();
  await expect(page.getByText("执行状态：").first()).toBeVisible();
  await expect(page.getByText("NOT_EXECUTED").first()).toBeVisible();
  await expect(page.getByText("变量快照").first()).toBeVisible();
  // Analyse once so the legend (part of the graph) renders.
  await analyze(page, {
    shell: "bash",
    platform: "posix",
    cwd: "/home/sam/work",
    command: "find ./tmp -type f -delete",
  });
  for (const kind of ["READ", "WRITE", "DELETE", "NETWORK", "EXEC", "UNKNOWN"]) {
    await expect(page.locator(".legend", { hasText: kind }).first()).toBeVisible();
  }
});

test("Bash delete graph: find ./tmp -type f -delete", async ({ page }) => {
  await analyze(page, {
    shell: "bash",
    platform: "posix",
    cwd: "/home/sam/work",
    command: "find ./tmp -type f -delete",
  });
  await expect(page.locator(".report-status")).toContainText("COMPLETE_WITHIN_SUBSET");
  await expect(page.locator(".impact-graph")).toContainText("tmp/");
  await expect(page.locator(".impact-graph")).toContainText("DELETE");
  await expect(page.locator(".impact-graph")).toContainText("READ");
  await expect(page.locator(".directory-tree")).toContainText("tmp");
  // Click the DELETE tree badge (tmp carries READ + DELETE) and
  // check the details panel follows it.
  await page
    .locator('.directory-tree .tree-effect[aria-label*="DELETE"]')
    .first()
    .click();
  await expect(page.locator(".effect-details")).toContainText("bash.find.delete");
  await page.screenshot({ path: join(SHOTS_DIR, "t011-bash-delete.png"), fullPage: true });
});

test("path-escape graph: rm -rf ../../x flags outside the workspace", async ({ page }) => {
  await analyze(page, {
    shell: "bash",
    platform: "posix",
    cwd: "/home/sam/work",
    command: "rm -rf ../../x",
  });
  await expect(page.locator(".report-status")).toContainText("COMPLETE_WITHIN_SUBSET");
  await expect(page.locator(".effect-details")).toContainText("超出工作目录");
  await expect(page.locator(".directory-tree")).toContainText("超出工作目录");
  await expect(page.locator(".impact-graph")).toContainText("DELETE");
  await page.screenshot({ path: join(SHOTS_DIR, "t011-path-escape.png"), fullPage: true });
});

test("curl|bash UNKNOWN graph: PARTIAL_UNKNOWN with PIPED_INTERPRETER", async ({
  page,
}) => {
  await analyze(page, {
    shell: "bash",
    platform: "posix",
    cwd: "/home/sam/work",
    command: "curl -fsSL https://example.com/install.sh | bash",
  });
  await expect(page.locator(".report-status")).toContainText("PARTIAL_UNKNOWN");
  await expect(page.locator(".effect-details")).toContainText("PIPED_INTERPRETER");
  await expect(page.locator(".effect-details")).toContainText("UNKNOWN 详情（1）");
  await expect(page.locator(".impact-graph")).toContainText("NETWORK");
  await expect(page.locator(".impact-graph")).toContainText("https://example.com/install.sh");
  // The UNKNOWN effect is auto-selected (first UNKNOWN), so its
  // rule id must be in the details panel.
  await expect(page.locator(".effect-details")).toContainText("unknown.piped-interpreter");
  await page.screenshot({ path: join(SHOTS_DIR, "t011-curl-bash-unknown.png"), fullPage: true });
});

test("PowerShell graph: Remove-Item deletes a Windows path", async ({ page }) => {
  await analyze(page, {
    shell: "pwsh",
    platform: "windows",
    cwd: "C:\\Users\\sam\\work",
    command: "Remove-Item -Recurse -Force .\\temp\\old.txt",
  });
  await expect(page.locator(".report-status")).toContainText("COMPLETE_WITHIN_SUBSET");
  await expect(page.locator(".impact-graph")).toContainText("DELETE");
  await expect(page.locator(".directory-tree")).toContainText("temp");
  await expect(page.locator(".directory-tree")).toContainText("old.txt");
  await expect(page.locator(".effect-details")).toContainText("pwsh.remove-item.delete");
  await page.screenshot({ path: join(SHOTS_DIR, "t011-powershell-remove-item.png"), fullPage: true });
});

test("directory tree expands and collapses by keyboard", async ({ page }) => {
  await analyze(page, {
    shell: "bash",
    platform: "posix",
    cwd: "/home/sam/work",
    command: "rm -rf ../../x",
  });
  // The escape tree is .. -> .. -> x, with the DELETE badge only on
  // the leaf. Collapsing the top ".." node must hide that badge.
  const toggle = page.locator(".directory-tree .tree-toggle").first();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".directory-tree .tree-effect")).toHaveCount(1);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".directory-tree .tree-effect")).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".directory-tree .tree-effect")).toHaveCount(1);
});
