/**
 * P036 ShellFootprint — loopback-only local HTTP API (T010).
 *
 * Source of truth: PROJECT_BOOK.md §7.4 (POST /api/analyze,
 * GET /api/meta, bind 127.0.0.1 only, no CORS, no request-body
 * logging, no persistence) and IMPLEMENTATION_PLAN.md §6 (T010),
 * with frozen limits from `src/core/limits.ts`.
 *
 * The server is a thin transport over the single shared core
 * function `analyzeCommand` (book §7.3, ADR-001: it is async and
 * must be awaited). It contains no analysis logic of its own and
 * never duplicates the rule catalogue.
 *
 * Safety rules (fail-closed):
 * - Binds `127.0.0.1` only. Any other host is refused at
 *   construction time, never silently downgraded.
 * - No `Access-Control-Allow-Origin` header is ever set, on any
 *   response (book: no cross-origin access; the frozen limit
 *   `CORS_WILDCARD_ALLOWED` is false).
 * - Request bodies are capped at `MAX_REQUEST_BYTES` (64 KiB). A
 *   larger body is rejected with 413 and the connection is closed;
 *   the excess is never buffered.
 * - Logs carry method, path, status and duration only. The request
 *   body, the raw command text, the cwd and variable values are
 *   never logged (frozen `PRIVACY` limits). Error responses never
 *   echo request content either: validation failures return a fixed
 *   message.
 * - Nothing is persisted: no request is written to disk, and no
 *   file is created anywhere. Static serving is read-only (see
 *   `./static.js`).
 * - The server never executes the analysed command, never starts a
 *   child process, never fetches from the network, and never reads
 *   the host environment — variables come only from `input.variables`.
 */

import { createServer as createHttpServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeCommand } from "../core/analyze.js";
import {
  API_LISTEN_HOST,
  MAX_REQUEST_BYTES,
} from "../core/limits.js";
import type { AnalyzeInput } from "../core/types.js";
import { serveStatic } from "./static.js";

/** Only the loopback address is ever allowed. Anything else is a construction error. */
const ALLOWED_HOST = API_LISTEN_HOST;

/** Default static directory: the Vite build output at the repo root. */
function defaultStaticDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "..", "dist");
}

export interface ServerMeta {
  app: string;
  spec: string;
  rules: string;
  parsers: Record<string, string>;
}

/** `GET /api/meta` payload. Versions come from package.json; unknown when unreadable. */
export function buildMeta(): ServerMeta {
  let app = "unknown";
  const parsers: Record<string, string> = {};
  try {
    const require = createRequire(import.meta.url);
    const pkg = require("../../package.json") as {
      version?: unknown;
      dependencies?: Record<string, unknown>;
    };
    if (typeof pkg.version === "string") app = pkg.version;
    for (const name of ["tree-sitter", "tree-sitter-bash", "tree-sitter-pwsh"]) {
      const version = pkg.dependencies?.[name];
      if (typeof version === "string") parsers[name] = version;
    }
  } catch {
    // Meta stays usable with "unknown" versions; the API does not fail.
  }
  return { app, spec: "1.0.0", rules: "1.0.0", parsers };
}

export interface ShellFootprintServerOptions {
  /** Listen host. Must be 127.0.0.1; anything else throws. Defaults to 127.0.0.1. */
  host?: string;
  /** Listen port. 0 (the default) picks an ephemeral port. */
  port?: number;
  /** Directory of the built UI. Defaults to `<repo>/dist`. */
  staticDir?: string;
  /** Analysis function. Defaults to the shared `analyzeCommand`. Injectable for tests. */
  analyze?: (input: AnalyzeInput) => Promise<unknown>;
  /** Log sink. Receives method, path, status and duration only. Defaults to console. */
  log?: (line: string) => void;
}

export interface StartedServer {
  server: Server;
  host: string;
  port: number;
}

/** True when `value` is a plain JSON object (not null, not an array). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Make a request path safe to log (F-04, defence in depth). Control
 * characters — the log-forgery vector (a crafted path could otherwise
 * inject fake log lines) — are replaced, and the path is capped.
 * Residual: a secret placed verbatim in a URL path by the requester
 * themself can still appear in local logs, exactly as with any
 * access log; the frozen PRIVACY limits cover the body, the raw
 * command text, the cwd and variable values, not the request line.
 */
export function sanitizeLogPath(path: string): string {
  return path
    .replace(/[^\x20-\x7e]/g, "_")
    .slice(0, 512);
}

/**
 * Create (but do not start) the loopback HTTP server.
 * Throws `TypeError` when `host` is anything other than 127.0.0.1.
 */
export function createShellFootprintServer(
  options: ShellFootprintServerOptions = {},
): Server {
  const host = options.host ?? ALLOWED_HOST;
  if (host !== ALLOWED_HOST) {
    throw new TypeError(
      `ShellFootprint server binds ${ALLOWED_HOST} only; refusing host ${JSON.stringify(host)}`,
    );
  }
  const staticDir = options.staticDir ?? defaultStaticDir();
  const analyze = options.analyze ?? analyzeCommand;
  const log = options.log ?? ((line: string): void => {
    console.log(line);
  });
  const meta = buildMeta();

  const server = createHttpServer((req, res) => {
    const startedAt = Date.now();
    const method = req.method ?? "GET";
    // The path only: query and fragment never reach routing or logs.
    const urlPath = (req.url ?? "/").split(/[?#]/, 1)[0] as string;
    const sendJson = (status: number, body: unknown): void => {
      const text = JSON.stringify(body);
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(text),
      });
      res.end(text);
    };
    res.on("finish", () => {
      log(`${method} ${sanitizeLogPath(urlPath)} ${res.statusCode} ${Date.now() - startedAt}ms`);
    });

    void (async (): Promise<void> => {
      try {
        if (urlPath === "/api/meta" && method === "GET") {
          sendJson(200, meta);
          return;
        }
        if (urlPath === "/api/analyze") {
          if (method !== "POST") {
            res.writeHead(405, { allow: "POST" });
            res.end();
            return;
          }
          const body = await readCappedBody(req);
          if (body === null) {
            // The request stream is paused with the excess still
            // unread; close the connection once the 413 is sent so
            // the excess is never buffered by this process.
            res.once("close", () => {
              req.destroy();
            });
            sendJson(413, { error: "request body exceeds the 64 KiB limit" });
            return;
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(body.toString("utf8"));
          } catch {
            sendJson(400, { error: "request body is not valid JSON" });
            return;
          }
          if (!isRecord(parsed)) {
            sendJson(400, { error: "invalid analyze input" });
            return;
          }
          let report: unknown;
          try {
            report = await analyze(parsed as unknown as AnalyzeInput);
          } catch (err) {
            // Validation failures (TypeError / RangeError from the
            // core) and unexpected errors alike: a fixed message,
            // never an echo of request content.
            if (err instanceof TypeError || err instanceof RangeError) {
              sendJson(400, { error: "invalid analyze input" });
            } else {
              sendJson(500, { error: "analysis failed" });
            }
            return;
          }
          sendJson(200, report);
          return;
        }
        if (urlPath.startsWith("/api/")) {
          sendJson(404, { error: "unknown api route" });
          return;
        }
        const served = await serveStatic(staticDir, urlPath, method);
        if (served === null) {
          sendJson(404, { error: "not found" });
          return;
        }
        res.writeHead(served.status, {
          "content-type": served.contentType,
          "content-length": served.contentLength,
        });
        res.end(served.body);
      } catch {
        if (!res.headersSent) {
          sendJson(500, { error: "internal error" });
        } else {
          res.destroy();
        }
      }
    })();
  });
  return server;
}

/**
 * Read the request body, capped at `MAX_REQUEST_BYTES`.
 * Returns the bytes, or null when the body exceeds the cap. On
 * overflow the stream is paused (not destroyed, so the caller can
 * still send its rejection); the excess stays unread in the socket
 * buffer and is never buffered by this process.
 */
function readCappedBody(
  req: import("node:http").IncomingMessage,
): Promise<Buffer | null> {
  return new Promise((resolvePromise) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const settle = (value: Buffer | null): void => {
      if (settled) return;
      settled = true;
      resolvePromise(value);
    };
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_REQUEST_BYTES) {
        req.pause();
        settle(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      settle(Buffer.concat(chunks));
    });
    req.on("error", () => {
      settle(Buffer.concat(chunks));
    });
  });
}

/**
 * Create and start the server on the loopback address.
 * Resolves with the server and the actual host/port once listening.
 */
export function startServer(
  options: ShellFootprintServerOptions = {},
): Promise<StartedServer> {
  const host = options.host ?? ALLOWED_HOST;
  const port = options.port ?? 0;
  const server = createShellFootprintServer({ ...options, host, port });
  return new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("server did not bind a TCP address"));
        return;
      }
      resolvePromise({ server, host: address.address, port: address.port });
    });
  });
}
