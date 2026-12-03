# P036 T010 复审报告（FIX1 复核）

- TASK_ID: P036-T010-REREVIEW
- 复审对象：`~/workspace/projects/P036-shellfootprint-t010`，分支 `t010`，HEAD `ba347d4`（= FIX1 `1b66cf2` + 一轮审查报告；施工 `939d335`，base main `41672bd`）
- 复审员：全新会话独立复审，与施工与第一轮审查隔离；只复审，不改任何文件、不合并
- 复审依据：`IMPLEMENTATION_PLAN.md` §6 T010 任务卡、`PROJECT_BOOK.md` §7.4、第一轮审查报告 `evidence/tests/t010-review.md`
- 环境：Node v24.22.1，npm 10.9.4，Linux VM
- 结论：**FIX VERIFIED（可合并）** — F-01、F-02 已真正修好；F-04、F-06 已修；F-03、F-05 延期登记真实。新发现 N-01～N-04 均为 P2，不阻断合并。

## 亲自跑的验收（退出码）

| 命令 | 结果 |
|---|---|
| `npm run test:server` | 23/23 通过，exit 0（含新增 launch 测试 1 个 + server 测试 22 个） |
| `npm run test:privacy` | 9/9 通过，exit 0 |
| `npm run typecheck` | exit 0 |
| `npm test`（全量） | 748/748 通过，17 文件，exit 0（与 FIX1 日志 `t010-fix1-test-full.log` 一致） |
| `git status` | 干净；`git diff 41672bd..ba347d4 --name-only` 仅含 `package.json`、`src/server/{server,start,static}.ts`、`tests/server/{launch,server}.test.ts`、`.gitignore`（+`dist-server`）、`evidence/tests/` 日志与报告；core、parser、CLI 零修改 |

## 逐条复核

### F-01（P1，启动路径不通）— VERIFIED

- 修法：`package.json` 新增 `build:server`（`typecheck && esbuild src/server/start.ts --bundle --platform=node --format=esm --packages=external --outfile=dist-server/server/start.js`）与 `serve`（先构建再 `node dist-server/server/start.js`）；`src/server/start.ts:1-18` 文档改称 `npm run serve -- --port 8080`，并明说直接 `node src/server/start.ts` 不可用；新增 `tests/server/launch.test.ts`（86 行），按文档命令拉起进程、等 `listening on` 行、`GET /api/meta` 200 后杀掉。
- 亲自复跑（探针 1，`/tmp/t010-rereview-probe.mjs`，独立脚本）：`npm run serve -- --port 18751 --static-dir <tmp>` 拉起，日志见 `/tmp/t010-rereview-server.log`：`shellfootprint listening on http://127.0.0.1:18751`，随后 `GET /api/meta 200`。另亲自跑 `npm run build:server`（`dist-server/server/start.js 215.9kb`）后直接 `node dist-server/server/start.js --port 18752`，同样拉起、`/api/meta` 200（探针 2，11/11 通过）。
- 未引入新问题：构建产物 `dist-server` 已进 `.gitignore`；`--packages=external` 使原生 tree-sitter 保持外部导入，`/api/meta` 实测返回完整版本（见 F-05）。

### F-02（P1，符号链接越出目录）— VERIFIED

- 修法：`src/server/static.ts:52-84` 新增 `canonicalWithin()`（realpath + 最深已存在祖先回溯、缺失尾部重拼），`resolveStaticPath()` 先对 `staticDir` 做 `realpathSync`，再对解析路径做 canonical containment 检查；`serveStatic()` 目录分支对 `index.html` 重新走 `resolveStaticPath()` 再校验（`static.ts:158-172`）。
- 亲自复跑（探针 1 + 探针 2，`/tmp/t010-rereview-probe2.mjs`；静态目录外有 marker `TOPSECRET-T010-REREVIEW…`）：
  - `GET /link-secret.txt`（文件链接→目录外）→ 404，无泄露；`GET /linkdir/secret.txt`（目录链接→目录外）→ 404，无泄露
  - `GET /link-inside.js`（目录内链接）→ 200，正常服务
  - `GET /sub/`（`sub/index.html` 为指向目录外文件的链接）→ 404，无泄露
  - `GET /..%2f..%2fetc%2fpasswd` 穿越 → 404（回归）
- 残留说明（不阻断）：① 自环链接 `GET /loop` 返回 500 而非 404（`realpathSync` 抛 `ELOOP`，由 `server.ts` 通用 catch 转 500），无泄露、随后 `GET /api/meta` 仍 200，服务器存活；② realpath 校验与 `readFile` 之间仍有 TOCTOU 窗口（链接可在校验后被替换），loopback-only 且利用需静态目录写权限，属已知残留。

### F-04（P2，日志逐字记原始路径）— VERIFIED

- 修法：`src/server/server.ts:119-128` 新增 `sanitizeLogPath()`（替换 `[^\x20-\x7e]` 为 `_`，截断 512 字符），`res.on("finish")` 日志改走它；单元测试断言 `/a\nb\x7fc` → `/a_b_c`、600 字符路径截断至 ≤512。
- 亲自复跑（探针 1，服务器 stdout 存 `/tmp/t010-rereview-server.log`）：`GET /a%0AFAKE-LOG-LINE%0D%0AINJECTED%09x` → 404，日志中仅有一行 `GET /a%0AFAKE-LOG-LINE%0D%0AINJECTED%09x 404 2ms`，无以 `FAKE` 开头的注入行（10 条请求行核对过）；600 次重复的 `/x` 长路径，日志中 path token 实测恰好 512 字符。目录外 marker 未出现在日志中。

### F-06（P2，HEAD Content-Length 为 0）— VERIFIED

- 修法：`StaticServeResult` 新增 `contentLength`（`static.ts:133`），`serveStatic()` 以读到的 `body.length` 填充、HEAD 时 body 置空但长度保留；`server.ts` 写头改用 `served.contentLength`。
- 亲自复跑（探针 2）：190 字节 `app.js` 的 `HEAD` → 200、`Content-Length: 190`、空 body。注：F-06 第二点（`POST /api/analyze` 不校验 Content-Type）规格未要求，FIX1 未改，按现状接受。

### F-03（P2，无显式请求超时）— VERIFIED（延期，登记真实）

- 现状核实：`grep -n "requestTimeout|headersTimeout|timeout" src/server/*.ts` 零命中，确无显式超时，Node 默认（约 300 秒）生效，与 FIX1 提交说明一致。loopback-only，影响低。延期不阻断。
- 登记位置：仅见于 FIX1 提交 `1b66cf2` 的提交说明；代码与 evidence 内无 F-03 字样（见 N-03）。

### F-05（P2，meta 版本取自依赖声明）— VERIFIED（延期，登记真实）

- 现状核实：`buildMeta()`（`server.ts`）仍读 `package.json` 依赖声明，未改；但亲自核对三项声明与已安装版本逐项一致：`tree-sitter 0.25.1`、`tree-sitter-bash 0.25.1`、`tree-sitter-pwsh 0.38.1`（声明 = `node_modules/<pkg>/package.json` version）；活体 `/api/meta` 返回 `{"app":"0.1.0","spec":"1.0.0","rules":"1.0.0","parsers":{"tree-sitter":"0.25.1","tree-sitter-bash":"0.25.1","tree-sitter-pwsh":"0.38.1"}}`，当前返回值真实。某依赖声明改为范围时才失真，延期合理。
- 登记位置：同 F-03，仅 FIX1 提交说明（见 N-03）。

## 新发现（均为 P2，不阻断）

### N-01（P2）：launch 测试用 SIGTERM 杀 npm 包装进程，会遗留孤儿服务器进程
- 文件：`tests/server/launch.test.ts:77-83`（`child.kill("SIGTERM")` + 10 秒后 SIGKILL）；`tests/server/server.test.ts` 无此问题（进程内起停）。
- 复现：本轮亲自跑 `npm run test:server` / `npm test` 后，`ps` 见 4 个孤儿进程 `node dist-server/server/start.js --port 0`（04:18–04:20 各轮测试各遗留 1 个），监听着临时端口；已由复审员按 PID 杀掉清理。根因：SIGTERM 只杀 npm，npm 不转发给 node 子进程，子进程被 init 收养继续监听。
- 建议（FIX2 或 T012 跟进）：launch 测试改为直接 spawn `node dist-server/server/start.js` 并杀其 PID，或杀整个进程组；不影响产品行为。

### N-02（P2）：`build:server` 依赖未声明的 esbuild
- 文件：`package.json`（`build:server` 调 `esbuild`，但 `devDependencies` 无 esbuild；实测 `node_modules/.bin/esbuild` 0.28.2 来自 vite 的传递依赖）。
- 影响：vite 升级/移除 esbuild 时 `npm run serve` 会报 `esbuild: not found`。建议：将 `esbuild` 加入 `devDependencies`（精确 pin）。

### N-03（P2）：F-03、F-05 的延期登记只存在于提交说明里
- 核实：`grep -rn "F-03|F-05" src tests evidence` 无 T010 相关命中（仅其他任务的 F 编号）；FIX1 提交 `1b66cf2` 说明写了延期，但仓库内无文件可查。建议：把两项延期记进 `evidence/tests/` 或 `src/server/server.ts` 注释（如 F-04 的注释做法），以免后人 grep 不到。

### N-04（P2，小）：`--help` 用法行仍印已失效的启动命令
- 文件：`src/server/start.ts`（`parseArgs` 的 `--help` 分支）：`usage: node src/server/start.ts [--port <0-65535>] [--static-dir <dir>]`。
- 说明：FIX1 未引入（939d335 已有），文档头注释已改对，只有该行漏改。建议顺手改成 `npm run serve -- --port …`。

## 结论

**FIX VERIFIED，可合并。** F-01、F-02、F-04、F-06 均经复审员亲自跑验收与活体探针验证；F-03、F-05 延期登记真实、现状与登记一致。N-01～N-04 均为 P2，建议 FIX2 或后续任务跟进，不阻断本轮合并。

合并前注意（非本复审的阻断项）：复审期间 main 侧 T009 已合并（`185a6a2`，见 MEMORY.md 2026-12-01 ~04:22 更新），T010 合并时须 rebase 到 `185a6a2` 再跑一次验收。
