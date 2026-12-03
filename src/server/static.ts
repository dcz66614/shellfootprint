/**
 * P036 ShellFootprint — safe static file serving for the local UI (T010).
 *
 * Source of truth: PROJECT_BOOK.md §7.4 (the local HTTP API also serves
 * the static UI) and IMPLEMENTATION_PLAN.md §6 (T010).
 *
 * Safety rules (fail-closed):
 * - Only files strictly inside `staticDir` are ever served. Any
 *   request path that escapes it (including `..` segments and
 *   percent-encoded `..`) is a 404, never a read.
 * - Symlinks are resolved before the containment check (F-02):
 *   a symlink inside the directory that points outside it — or a
 *   symlinked directory on the way to the file — is never followed
 *   out of the directory. Containment is checked on the real
 *   (canonical) path, not the lexical one.
 * - No directory listings. A directory path serves its `index.html`
 *   only when one exists inside the directory; otherwise 404. The
 *   `index.html` itself is containment-checked the same way.
 * - Only GET and HEAD. Anything else is a 404 (the router handles
 *   API methods; this module never serves a body for other methods).
 * - No `Content-Type` guessing from file content: a fixed extension
 *   map, defaulting to `application/octet-stream`.
 * - Nothing here writes to disk. Serving is read-only.
 */

import { realpathSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join, normalize, resolve, sep } from "node:path";

/** Extensions the built UI is expected to contain. */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/**
 * Canonical path of `absolute` with symlinks resolved, or null when
 * it escapes `realRoot`. `absolute` need not exist: the deepest
 * existing ancestor is canonicalised and the missing tail is
 * re-appended (a missing tail cannot contain a symlink, so it
 * cannot smuggle the path out). `realRoot` must already be a
 * canonical path (see `resolveStaticPath`).
 */
function canonicalWithin(realRoot: string, absolute: string): string | null {
  let candidate = absolute;
  const tail: string[] = [];
  for (;;) {
    let real: string;
    try {
      real = realpathSync(candidate);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
      const parent = dirname(candidate);
      if (parent === candidate) return null;
      tail.push(basename(candidate));
      candidate = parent;
      continue;
    }
    const rebuilt = tail.length === 0 ? real : join(real, ...tail.reverse());
    if (rebuilt === realRoot || rebuilt.startsWith(realRoot + sep)) {
      return rebuilt;
    }
    return null;
  }
}

/**
 * Resolve a request path to the canonical file path to serve, or
 * null when the request must not be served (escape attempt, a
 * symlink pointing outside the directory, malformed encoding, or a
 * missing file). Directory paths resolve to their `index.html`
 * (itself containment-checked); a missing index is null.
 */
export function resolveStaticPath(
  staticDir: string,
  requestPath: string,
): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return null;
  }
  // Strip the query string and fragment if a caller passes a raw URL.
  const pathOnly = decoded.split(/[?#]/, 1)[0] as string;
  // Reject any `..` segment outright, before normalisation: `normalize`
  // would silently fold a leading `..` away ("/../x" -> "/x") and map
  // the request onto an unrelated file inside the directory.
  if (pathOnly.split("/").some((segment) => segment === "..")) {
    return null;
  }
  const cleaned = normalize(pathOnly).replace(/^[/\\]+/, "");
  let realRoot: string;
  try {
    realRoot = realpathSync(resolve(staticDir));
  } catch {
    return null;
  }
  const absolute = resolve(join(realRoot, cleaned));
  if (absolute !== realRoot && !absolute.startsWith(realRoot + sep)) {
    return null;
  }
  const real = canonicalWithin(realRoot, absolute);
  if (real === null) {
    return null;
  }
  return real;
}

/** Content-Type for a file path, from its extension only. */
export function contentTypeFor(filePath: string): string {
  const dot = filePath.lastIndexOf(".");
  const ext = dot >= 0 ? filePath.slice(dot).toLowerCase() : "";
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

export interface StaticServeResult {
  status: number;
  contentType: string;
  /** Byte length of the file (also the Content-Length of a HEAD response). */
  contentLength: number;
  body: Buffer;
}

/**
 * Serve one static request. Returns null when the caller should
 * fall through to its own 404 handling (used for the `/` root when
 * no index exists); otherwise the status/body to send. A HEAD
 * request is answered with an empty body and the real file size as
 * Content-Length.
 */
export async function serveStatic(
  staticDir: string,
  requestPath: string,
  method: string,
): Promise<StaticServeResult | null> {
  if (method !== "GET" && method !== "HEAD") {
    return null;
  }
  const resolved = resolveStaticPath(staticDir, requestPath);
  if (resolved === null) {
    return null;
  }
  let target = resolved;
  try {
    const info = await stat(target);
    if (info.isDirectory()) {
      // Re-check containment: the index itself could be a symlink
      // pointing outside the directory.
      const index = resolveStaticPath(
        staticDir,
        `${requestPath.replace(/\/$/, "")}/index.html`,
      );
      if (index === null) {
        return null;
      }
      target = index;
      await stat(target);
    }
  } catch {
    return null;
  }
  let body: Buffer;
  try {
    body = await readFile(target);
  } catch {
    return null;
  }
  return {
    status: 200,
    contentType: contentTypeFor(target),
    contentLength: body.length,
    body: method === "HEAD" ? Buffer.alloc(0) : body,
  };
}
