# `npm run serve`: what it builds, and what happens without a built UI

(P036 T013-FIX-15, fixing review finding P1-16.)

## What `npm run serve` does

`serve` builds **both** bundles before starting the server:

```
npm run build && npm run build:server && node dist-server/server/start.js
```

- `npm run build` runs the typecheck and then `vite build`, which
  produces the static UI in `dist/` (including `dist/index.html`).
- `npm run build:server` runs the typecheck again and then bundles
  the server entry point (`src/server/start.ts`) with esbuild into
  `dist-server/server/start.js`.
- `node dist-server/server/start.js` then starts the loopback server
  (127.0.0.1 only), serving the API and the static UI from `dist/`.

The repeated typecheck (once per build step) is intentional and
accepted: it keeps the two build steps independent instead of
rewiring the script chain to save one run.

## Clean checkout

On a clean checkout (no `dist/`, no `dist-server/`), `npm run serve`
works directly: it builds the UI first, so `GET /` returns 200.
Before this fix `serve` only ran `build:server`, so on a clean
checkout the server started, the API answered normally, and only
`GET /` silently returned `404 {"error":"not found"}` — the UI was
unusable with no indication of why.

## Running the server bundle directly

`node dist-server/server/start.js` builds **nothing**. It requires a
built UI already present in the static directory (default
`<repo>/dist`, or the directory given with `--static-dir`).

When `<static-dir>/index.html` is missing, the entry point refuses
to start: it prints an explicit error to stderr and exits with
code 1, instead of starting a server whose `GET /` would silently
404. The error is exactly two lines (the second is one long line,
shown here as printed — `<absolute path>` and `<static-dir>` stand
for the real paths on your machine):

```
error: the static UI is not built: <absolute path>/index.html does not exist.
Run `npm run build` to build the UI into <static-dir>, or start the server with `npm run serve` (which builds the UI first). If the UI lives elsewhere, pass --static-dir <dir> pointing at a directory containing index.html.
```

To fix it, run `npm run build` (builds the UI into `dist/`) and
start the server again, or simply use `npm run serve`.

## Scope of the check

The missing-UI check lives only in the CLI entry point
(`src/server/start.ts`). It does **not** live in `startServer`
(`src/server/server.ts`): programmatic callers — tests included —
may start the server with an arbitrary or empty static directory,
and they are unaffected. An explicit `--static-dir` value is
checked the same way as the default `dist/`: the entry point
refuses to start when that directory has no `index.html`.

The check judges `index.html` by the same rule the server serves
by: symlinks are resolved, and an `index.html` that is a symlink
pointing outside the static directory is refused (it would 404
`GET /` even though the link itself "exists"). A symlink pointing
to a file inside the directory is accepted. The error names the
actual failure — "does not exist" only when the file is really
absent; a path that exists but is not a file (for example a
directory named `index.html`) is reported as "exists but is not
a file", and an escaping symlink as "resolves outside the static
directory".
