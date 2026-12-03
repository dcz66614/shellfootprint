/**
 * P036 T010 — local HTTP API behaviour tests.
 *
 * Covers the T010 acceptance evidence (PROJECT_BOOK.md §7.4,
 * IMPLEMENTATION_PLAN.md §6):
 * - loopback-only binding (the server listens on 127.0.0.1 and
 *   refuses any other host at construction);
 * - POST /api/analyze returns a `shellfootprint.report/v1` report
 *   for bash and pwsh, without echoing the command text;
 * - GET /api/meta returns app / spec / rules / parser versions;
 * - no CORS header is ever set (the frozen limit forbids even a
 *   same-origin allowance, let alone a wildcard);
 * - request bodies are capped at 64 KiB (413 above the cap);
 * - malformed input is a 400 with a fixed message that echoes
 *   nothing from the request;
 * - static UI files are served from the configured directory only,
 *   with traversal attempts answered 404;
 * - logs carry method, path, status and duration only — a unique
 *   marker string sent in a request body never appears in any log
 *   line, and no variable value ever reaches a log or a response;
 * - nothing is persisted: the static directory is unchanged by
 *   requests.
 *
 * No command string in any test is executed: every analysis goes
 * through the static `analyzeCommand` path.
 */
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API_LISTEN_HOST } from "../../src/core/limits.js";
import {
  createShellFootprintServer,
  sanitizeLogPath,
  startServer,
  type StartedServer,
} from "../../src/server/server.js";
import { resolveStaticPath } from "../../src/server/static.js";

const MARKER = "T010-SECRET-MARKER-7f3a9c";

let staticDir = "";
let outsideDir = "";
let started: StartedServer;
let logs: string[] = [];

function baseUrl(): string {
  return `http://${started.host}:${started.port}`;
}

async function postAnalyze(body: unknown, raw?: string): Promise<Response> {
  return fetch(`${baseUrl()}/api/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: raw ?? JSON.stringify(body),
  });
}

beforeAll(async () => {
  staticDir = await mkdtemp(join(tmpdir(), "sf-server-"));
  await writeFile(join(staticDir, "index.html"), "<!doctype html><title>ShellFootprint</title>\n");
  await writeFile(join(staticDir, "app.js"), "console.log('ui');\n");
  // Symlinks pointing outside the static directory (F-02): the
  // server must never follow them out, even though the links
  // themselves live inside the directory.
  outsideDir = await mkdtemp(join(tmpdir(), "sf-server-outside-"));
  await writeFile(join(outsideDir, "secret.txt"), "TOPSECRET-T010-FIX1-MARKER\n");
  await symlink(join(outsideDir, "secret.txt"), join(staticDir, "link-secret.txt"));
  await symlink(outsideDir, join(staticDir, "linkdir"));
  started = await startServer({
    staticDir,
    log: (line: string) => {
      logs.push(line);
    },
  });
});

afterAll(async () => {
  started.server.closeAllConnections();
  await new Promise<void>((resolve) => {
    started.server.close(() => resolve());
  });
  await rm(staticDir, { recursive: true, force: true });
  await rm(outsideDir, { recursive: true, force: true });
});

/** Raw HTTP request that sends `path` exactly as given (fetch would normalise dot segments). */
function rawGet(path: string): Promise<{ status: number; text: string }> {
  return new Promise((resolvePromise, reject) => {
    const req = request(
      {
        host: started.host,
        port: started.port,
        path,
        method: "GET",
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolvePromise({
            status: res.statusCode ?? 0,
            text: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("loopback-only binding", () => {
  it("listens on 127.0.0.1", () => {
    const address = started.server.address();
    expect(address).not.toBeNull();
    if (address !== null && typeof address === "object") {
      expect(address.address).toBe("127.0.0.1");
      expect(address.port).toBeGreaterThan(0);
    }
    expect(started.host).toBe(API_LISTEN_HOST);
  });

  it("refuses any other host at construction", () => {
    expect(() => createShellFootprintServer({ host: "0.0.0.0" })).toThrow(TypeError);
    expect(() => createShellFootprintServer({ host: "localhost" })).toThrow(TypeError);
  });
});

describe("GET /api/meta", () => {
  it("returns app, spec, rules and parser versions", async () => {
    const res = await fetch(`${baseUrl()}/api/meta`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(typeof body.app).toBe("string");
    expect(body.spec).toBe("1.0.0");
    expect(body.rules).toBe("1.0.0");
    expect(body.parsers).toMatchObject({
      "tree-sitter": expect.any(String),
      "tree-sitter-bash": expect.any(String),
      "tree-sitter-pwsh": expect.any(String),
    });
  });

  it("sets no CORS header", async () => {
    const res = await fetch(`${baseUrl()}/api/meta`);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("POST /api/analyze", () => {
  it("analyses a bash command and returns a v1 report", async () => {
    const res = await postAnalyze({
      shell: "bash",
      command: "rm ./old.txt",
      cwd: "/home/example.test/workspace",
      platform: "posix",
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.schema).toBe("shellfootprint.report/v1");
    expect(body.shell).toBe("bash");
    expect(body.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(typeof body.commandSha256).toBe("string");
    expect(body).not.toHaveProperty("command");
    const effects = body.effects as Array<Record<string, unknown>>;
    expect(effects.some((e) => e.kind === "DELETE" && e.target === "old.txt")).toBe(true);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("analyses a pwsh command", async () => {
    const res = await postAnalyze({
      shell: "pwsh",
      command: "Remove-Item ./old.txt",
      cwd: "C:\\Users\\example.test\\workspace",
      platform: "windows",
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.shell).toBe("pwsh");
    expect(body.status).toBe("COMPLETE_WITHIN_SUBSET");
  });

  it("rejects malformed JSON with a fixed 400 message", async () => {
    const res = await postAnalyze(null, "{not json");
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe("request body is not valid JSON");
  });

  it("rejects an invalid shell with a fixed 400 message that echoes nothing", async () => {
    const res = await postAnalyze({
      shell: "zsh",
      command: MARKER,
      cwd: "/tmp",
      platform: "posix",
    });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).not.toContain(MARKER);
    expect(text).not.toContain("zsh");
  });

  it("rejects an oversize body with 413", async () => {
    const big = `{"shell":"bash","command":"${"x".repeat(70 * 1024)}","cwd":"/tmp","platform":"posix"}`;
    const res = await postAnalyze(null, big);
    expect(res.status).toBe(413);
  });

  it("answers GET on /api/analyze with 405", async () => {
    const res = await fetch(`${baseUrl()}/api/analyze`);
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
  });

  it("never leaks a variable value into the response", async () => {
    // NOTE: a variable value that resolves to a path target is
    // legitimate report output (the Oracle pins expanded values as
    // targets, e.g. SF-P-13 `$FilePath` -> `data.csv`), so this test
    // uses a value that is never a path target: `echo $SECRET`
    // produces no effect whose target could carry it.
    const res = await postAnalyze({
      shell: "bash",
      command: "echo $SECRET",
      cwd: "/home/example.test/workspace",
      platform: "posix",
      variables: { SECRET: MARKER },
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(MARKER);
    expect(text).not.toContain("echo $SECRET");
  });
});

describe("static UI serving", () => {
  it("serves index.html at /", async () => {
    const res = await fetch(`${baseUrl()}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("<title>ShellFootprint</title>");
  });

  it("serves other static files with a content type", async () => {
    const res = await fetch(`${baseUrl()}/app.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/javascript");
    expect(await res.text()).toContain("console.log('ui')");
  });

  it("answers a missing file with 404", async () => {
    const res = await fetch(`${baseUrl()}/no-such-file.js`);
    expect(res.status).toBe(404);
  });

  it("refuses path traversal, including encoded .. segments", async () => {
    // fetch() would normalise dot segments before sending, so the
    // traversal paths go over a raw request that sends them verbatim.
    for (const path of [
      "/../package.json",
      "/%2e%2e/%2e%2e/package.json",
      "/..%2f..%2fpackage.json",
    ]) {
      const { status, text } = await rawGet(path);
      expect(status).toBe(404);
      expect(text).not.toContain("shellfootprint");
    }
    // The guard itself, unit-tested directly.
    expect(resolveStaticPath(staticDir, "/../package.json")).toBeNull();
    expect(resolveStaticPath(staticDir, "/%2e%2e/secret.txt")).toBeNull();
    expect(resolveStaticPath(staticDir, "/index.html")).toBe(
      join(staticDir, "index.html"),
    );
  });

  it("refuses to follow symlinks out of the static directory (F-02)", async () => {
    for (const path of ["/link-secret.txt", "/linkdir/secret.txt"]) {
      const res = await fetch(`${baseUrl()}${path}`);
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain("TOPSECRET-T010-FIX1-MARKER");
    }
    expect(resolveStaticPath(staticDir, "/link-secret.txt")).toBeNull();
    expect(resolveStaticPath(staticDir, "/linkdir/secret.txt")).toBeNull();
    // A symlink to a file that stays inside the directory still serves.
    await symlink(join(staticDir, "app.js"), join(staticDir, "link-inside.js"));
    const res = await fetch(`${baseUrl()}/link-inside.js`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("console.log('ui')");
  });

  it("answers HEAD with the real file size and an empty body (F-06)", async () => {
    const res = await fetch(`${baseUrl()}/app.js`, { method: "HEAD" });
    expect(res.status).toBe(200);
    const expected = await readFile(join(staticDir, "app.js"));
    expect(res.headers.get("content-length")).toBe(String(expected.length));
    expect(await res.text()).toBe("");
  });

  it("answers an unknown route with 404", async () => {
    const res = await fetch(`${baseUrl()}/api/unknown`);
    expect(res.status).toBe(404);
  });
});

describe("logging and persistence", () => {
  it("logs method, path and status only — never request content", async () => {
    logs = [];
    await postAnalyze({
      shell: "bash",
      command: `echo ${MARKER}`,
      cwd: "/home/example.test/workspace",
      platform: "posix",
      variables: { MARKER_VAR: MARKER },
    });
    // Give the finish handler a turn to run.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).toMatch(/^POST \/api\/analyze \d{3} \d+ms$/);
      expect(line).not.toContain(MARKER);
    }
  });

  it("sanitizes logged paths: control characters are replaced (F-04)", () => {
    expect(sanitizeLogPath("/a\nb\x7fc")).toBe("/a_b_c");
    expect(sanitizeLogPath("/api/analyze")).toBe("/api/analyze");
    expect(sanitizeLogPath("/x".repeat(600)).length).toBeLessThanOrEqual(512);
  });

  it("leaves the static directory unchanged", async () => {
    const before = (await readdir(staticDir)).sort();
    await fetch(`${baseUrl()}/`);
    await postAnalyze({
      shell: "bash",
      command: "echo hi",
      cwd: "/tmp",
      platform: "posix",
    });
    const after = (await readdir(staticDir)).sort();
    expect(after).toEqual(before);
    expect(await readFile(join(staticDir, "index.html"), "utf8")).toContain(
      "<title>ShellFootprint</title>",
    );
  });
});

describe("no forbidden runtime calls in the server sources", () => {
  it("server sources never spawn, fetch, or read process.env", async () => {
    const serverSrc = await readFile(
      join(__dirname, "..", "..", "src", "server", "server.ts"),
      "utf8",
    );
    const staticSrc = await readFile(
      join(__dirname, "..", "..", "src", "server", "static.ts"),
      "utf8",
    );
    for (const src of [serverSrc, staticSrc]) {
      expect(src).not.toMatch(/child_process|spawn\(|exec\(|fetch\(|process\.env/);
    }
  });
});
