# P036 T010 — deferred items (recorded in-repo)

These items were found by the first independent review (2026-12-01) and
the re-review (2026-12-01), classified as P2, and deliberately NOT fixed
in T010. This file is the in-repo record the re-review asked for (N-03):
the deferrals previously lived only in the FIX1 commit message.

## F-03 — no explicit request timeout (P2, deferred)

The server sets no explicit per-request timeout. A client that opens a
request and never finishes its body holds the connection until Node's
defaults close it (the review measured the connection still open after
10 s; Node's default server timeouts apply, ~300 s). The task card and
PROJECT_BOOK §7.4 do not require a timeout; adding one is a hardening
task for a later pass, not a T010 acceptance item. No code in
`src/server/` sets any timeout — verified by grep.

## F-05 — /api/meta parser versions come from package.json declarations (P2, deferred)

`GET /api/meta` reports the parser versions declared in package.json
(`tree-sitter` 0.25.1, `tree-sitter-bash` 0.25.1,
`tree-sitter-pwsh` 0.38.1), not the versions resolved from the
installed packages. The declarations are exact pins, so the values are
currently accurate (verified against the live /api/meta response and the
installed versions in the re-review). Reading the installed versions at
runtime would be the robust fix; it is deferred to a later task.

## N-02 — esbuild is not a declared devDependency (P2, deferred)

`npm run build:server` invokes `esbuild` (0.28.2), which is only present
as a transitive dependency of vite (7.3.8). A vite upgrade that changes
its esbuild version or drops it would break `npm run serve`. Declaring
esbuild as a devDependency is the correct fix, but it requires editing
`package-lock.json`, which is outside T010's allowed file set (the task
brief forbids touching the lockfile). This is a dependency decision for
the main chat / a later task, not a T010 change. The build flags used
(`--bundle --platform=node --format=esm --packages=external
--outfile=...`) are stable esbuild features, so the breakage risk is
low in the meantime.

**已闭合（T013-PRECOND，2026-12-01；主聊已批准）：** esbuild 0.28.2
已声明进 `devDependencies`（`package.json`，与 lockfile 已解析版本
一致的精确 pin），`package-lock.json` 已更新——diff 仅一行（根
`devDependencies` 加 `"esbuild": "0.28.2"`；`node_modules/esbuild`
条目本就存在，无其他改动）。全量测试 + `npm run build` + `npm run
serve` 构建均通过（见 `evidence/tests/t013-precond-acceptance.log`）。

## Fixed in FIX2 (not deferred)

- N-01: the launch test killed only the `npm` wrapper, leaving the real
  server process orphaned. Fixed by spawning detached and killing the
  whole process group (`killGroup` in `tests/server/launch.test.ts`).
- N-04: `start.ts --help` printed the defunct `node src/server/start.ts`
  usage line. Fixed to print the documented `npm run serve -- ...` form.
