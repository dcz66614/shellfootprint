/**
 * P036 ShellFootprint — local server entry point (T010).
 *
 * Run it with the `serve` script:
 *
 *   npm run serve -- --port 8080 [--static-dir dist]
 *
 * `serve` builds both bundles first: `npm run build` (typecheck +
 * the Vite UI into `dist/`) and then `build:server` (typecheck +
 * this entry point bundled into `dist-server/`). A clean checkout
 * therefore works with `npm run serve` alone; no separate build
 * step is needed before it.
 *
 * or, after `npm run build:server`, directly:
 *
 *   node dist-server/server/start.js --port 8080 [--static-dir dist]
 *
 * The direct form builds NOTHING: it requires a built UI already
 * present in the static directory (default `<repo>/dist`). When
 * `<static-dir>/index.html` is missing, this entry point refuses
 * to start (prints an error and exits non-zero) instead of
 * starting a server whose `GET /` would silently 404. Build the
 * UI first with `npm run build`, or use `npm run serve`.
 *
 * The build step is required: the sources are TypeScript and the
 * direct `node src/server/start.ts` form does NOT work on this Node
 * (the `.js` -> `.ts` import mapping does not happen at runtime).
 * The build bundles with esbuild (`--packages=external`, so the
 * native tree-sitter parsers stay external imports).
 *
 * The port flag is explicit at the command line (no environment
 * reads, no invented well-known port): omit `--port` for an
 * ephemeral port, which is printed on stdout once listening. The
 * server binds 127.0.0.1 only; any other host is refused by
 * `startServer`.
 *
 * This file only parses arguments, checks the built UI exists,
 * and starts the server. All routing, limits and privacy rules
 * live in `./server.js`.
 */

import { stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "./server.js";
import { resolveStaticPath } from "./static.js";

function parseArgs(argv: readonly string[]): {
  port: number | undefined;
  staticDir: string | undefined;
} {
  let port: number | undefined;
  let staticDir: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;
    if (arg === "--port" && i + 1 < argv.length) {
      const value = Number(argv[i + 1]);
      if (!Number.isInteger(value) || value < 0 || value > 65535) {
        throw new Error(`--port expects an integer 0-65535, got ${JSON.stringify(argv[i + 1])}`);
      }
      port = value;
      i += 1;
    } else if (arg === "--static-dir" && i + 1 < argv.length) {
      staticDir = argv[i + 1];
      i += 1;
    } else if (arg === "--help" || arg === "-h") {
      console.log("usage: npm run serve -- [--port <0-65535>] [--static-dir <dir>]");
      process.exit(0);
    } else {
      throw new Error(`unknown argument ${JSON.stringify(arg)} (see --help)`);
    }
  }
  return { port, staticDir };
}

/**
 * Default static directory: the Vite build output at the repo
 * root. Same formula as `defaultStaticDir` in `./server.js`:
 * this file is bundled to `dist-server/server/start.js`, so two
 * levels up is the repo root and `dist` is the UI output.
 */
function defaultStaticDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "..", "dist");
}

/**
 * Fail closed when the built UI is missing (T013-FIX-15, P1-16).
 *
 * The server would otherwise start normally — the API works — and
 * only `GET /` would silently 404, which a clean checkout hit
 * with the old `serve` script. This check lives ONLY in this CLI
 * entry point, not in `startServer`: programmatic callers (tests
 * included) may legitimately start the server with an arbitrary
 * or empty static directory, and they are unaffected. The check
 * covers both the default `dist/` and an explicit `--static-dir`
 * value: either way the entry point refuses to start when its
 * `index.html` is absent.
 *
 * The check uses the SAME rule the server itself serves by
 * (T013-FIX-15-FIX1, P1-01): `resolveStaticPath` from
 * `./static.js` resolves symlinks and refuses paths that escape
 * the static directory (F-02). A plain `stat(...).isFile()` would
 * follow an `index.html` symlink pointing OUTSIDE the directory
 * and pass it, while the server would then 404 `GET /` — the
 * exact silent failure this guard exists to prevent. A symlink
 * pointing to a file INSIDE the directory still passes, as the
 * server serves it.
 *
 * The error names the actual failure: missing, present but not a
 * file (e.g. a directory), or resolving outside the static
 * directory — never "does not exist" for a path that does exist
 * (FIX1, P2-02).
 */
async function assertUiBuilt(staticDir: string | undefined): Promise<void> {
  const dir = staticDir === undefined ? defaultStaticDir() : resolve(staticDir);
  const index = join(dir, "index.html");
  // `resolveStaticPath` returns null when the index escapes the
  // directory (symlink out) or the directory itself is missing. A
  // merely missing index resolves to a non-null path (missing
  // tail), so it is caught by the stat below.
  const resolved = resolveStaticPath(dir, "/index.html");
  let reason: string | null = null;
  if (resolved === null) {
    // Tell "static directory missing" apart from "index escapes
    // it": when the directory exists, a null result can only be
    // the containment check refusing the index.
    let dirExists = false;
    try {
      dirExists = (await stat(dir)).isDirectory();
    } catch {
      dirExists = false;
    }
    reason = dirExists
      ? `${index} resolves outside the static directory ${dir} (a symlink pointing outside it is not served)`
      : `${index} does not exist`;
  } else {
    try {
      if (!(await stat(resolved)).isFile()) {
        reason = `${index} exists but is not a file`;
      }
    } catch {
      reason = `${index} does not exist`;
    }
  }
  if (reason !== null) {
    console.error(
      `error: the static UI is not built: ${reason}.\n` +
        `Run \`npm run build\` to build the UI into ${dir}, or start the server with ` +
        `\`npm run serve\` (which builds the UI first). ` +
        `If the UI lives elsewhere, pass --static-dir <dir> pointing at a ` +
        `directory containing index.html.`,
    );
    process.exit(1);
  }
}

const { port, staticDir } = parseArgs(process.argv.slice(2));
await assertUiBuilt(staticDir);
const started = await startServer({ port, staticDir });
console.log(`shellfootprint listening on http://${started.host}:${started.port}`);
