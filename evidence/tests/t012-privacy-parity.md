# P036 T012 — 隐私门禁、CLI/UI 一致性、零外网 / 零执行验证

施工员 C（CLI/UI 一致性 + 隐私 + 零执行验证），base main `3e4cd30`，worktree `~/workspace/projects/P036-shellfootprint-t012`。
口径：PROJECT_BOOK §3.3/§11.3、§12.1，计划 §7.4。只做验证与报告，未碰任何业务实现。

## 结论总览

| 验证项 | 结果 |
|---|---|
| CLI/UI 核心效果一致性（全部 60 样本） | **60/60 一致**（kind+target+targetKind+scope、status、commandSha256 逐项相等） |
| `verify:privacy` 静态隐私门禁 | **PASS，58 checks，0 failures**（新增 `npm run verify:privacy`） |
| 零外网请求（Playwright 拦截，完整 UI 分析流程） | **5 个请求，全部 loopback，非 loopback 0** |
| 零执行（分析过程 child_process/exec/spawn 调用） | **0 次**（运行时 spy + 静态门禁双重） |
| 宿主环境不被读取（哨兵变量） | 快照外变量仍 UNKNOWN，宿主值不出现；快照值优先 |
| `npm run typecheck` | 通过（tsc 两配置 0 错误） |
| 新发现的产品缺陷 | **无** |

完整输出见同目录日志：`t012-privacy.log`、`t012-parity.log`、`t012-network-e2e.log`。

## 1. CLI/UI 对照（book §3.3/§11.3）

方法：`tests/privacy/parity.test.ts`。全部 60 条 fixtures 各走两路——CLI（T009 的 `runCli` 进程内 runner，同一参数解析、校验与 JSON 格式化）与 API（`analyzeCommand`，HTTP API 与 UI 共用的唯一核心入口，book §7.3）——比较核心效果集合（kind+target+targetKind+scope，按序）、status 与 commandSha256。另用真实启动器子进程（`bin/shellfootprint.js`）抽查 3 条（SF-B-01 bash、SF-P-13 pwsh+变量、SF-U-01 不支持类），结果与 API 一致。

下表为 kind:target 简写；测试本身按完整四元组（kind、target、targetKind、scope）逐项 `toEqual`，另逐项校验 status 与 commandSha256 相等、报告含 `commandSha256` 且无原始命令字段（见 §2 末）。

| fixture | shell | status | CLI effects (kind:target) | API effects (kind:target) | 一致 |
|---|---|---|---|---|---|
| SF-B-01 | bash | COMPLETE_WITHIN_SUBSET | READ:README.md, EXEC:cat | READ:README.md, EXEC:cat | 一致 |
| SF-B-02 | bash | COMPLETE_WITHIN_SUBSET | WRITE:out.txt | WRITE:out.txt | 一致 |
| SF-B-03 | bash | COMPLETE_WITHIN_SUBSET | READ:tmp/, DELETE:tmp/, EXEC:find | READ:tmp/, DELETE:tmp/, EXEC:find | 一致 |
| SF-B-04 | bash | COMPLETE_WITHIN_SUBSET | DELETE:../outside, EXEC:rm | DELETE:../outside, EXEC:rm | 一致 |
| SF-B-05 | bash | PARTIAL_UNKNOWN | NETWORK:https://example.test/a.sh, EXEC:curl, EXEC:bash, UNKNOWN:(null) | NETWORK:https://example.test/a.sh, EXEC:curl, EXEC:bash, UNKNOWN:(null) | 一致 |
| SF-B-06 | bash | PARTIAL_UNKNOWN | EXEC:python3, UNKNOWN:(null) | EXEC:python3, UNKNOWN:(null) | 一致 |
| SF-B-07 | bash | COMPLETE_WITHIN_SUBSET | READ:logs/app.log, EXEC:head | READ:logs/app.log, EXEC:head | 一致 |
| SF-B-08 | bash | COMPLETE_WITHIN_SUBSET | READ:src/, EXEC:grep | READ:src/, EXEC:grep | 一致 |
| SF-B-09 | bash | COMPLETE_WITHIN_SUBSET | WRITE:build/output, EXEC:mkdir | WRITE:build/output, EXEC:mkdir | 一致 |
| SF-B-10 | bash | COMPLETE_WITHIN_SUBSET | WRITE:notes/draft.txt, EXEC:touch | WRITE:notes/draft.txt, EXEC:touch | 一致 |
| SF-B-11 | bash | COMPLETE_WITHIN_SUBSET | READ:data/input.txt, WRITE:data/backup.txt, EXEC:cp | READ:data/input.txt, WRITE:data/backup.txt, EXEC:cp | 一致 |
| SF-B-12 | bash | COMPLETE_WITHIN_SUBSET | READ:tmp/old.txt, WRITE:archive/old.txt, DELETE:tmp/old.txt, EXEC:mv | READ:tmp/old.txt, WRITE:archive/old.txt, DELETE:tmp/old.txt, EXEC:mv | 一致 |
| SF-B-13 | bash | COMPLETE_WITHIN_SUBSET | READ:data/rows.csv, WRITE:logs/wc.err, EXEC:wc | READ:data/rows.csv, WRITE:logs/wc.err, EXEC:wc | 一致 |
| SF-B-14 | bash | COMPLETE_WITHIN_SUBSET | WRITE:logs/run.log | WRITE:logs/run.log | 一致 |
| SF-B-15 | bash | COMPLETE_WITHIN_SUBSET | READ:a.txt, READ:b.txt, WRITE:combined.txt, EXEC:cat | READ:a.txt, READ:b.txt, WRITE:combined.txt, EXEC:cat | 一致 |
| SF-B-16 | bash | COMPLETE_WITHIN_SUBSET | READ:subdir/notes.txt, EXEC:cat | READ:subdir/notes.txt, EXEC:cat | 一致 |
| SF-B-17 | bash | COMPLETE_WITHIN_SUBSET | READ:., EXEC:git | READ:., EXEC:git | 一致 |
| SF-B-18 | bash | COMPLETE_WITHIN_SUBSET | NETWORK:https://example.test/repo.git, WRITE:vendor/repo, EXEC:git | NETWORK:https://example.test/repo.git, WRITE:vendor/repo, EXEC:git | 一致 |
| SF-B-19 | bash | COMPLETE_WITHIN_SUBSET | NETWORK:https://example.test/pkg.tar.gz, WRITE:downloads/pkg.tar.gz, EXEC:wget | NETWORK:https://example.test/pkg.tar.gz, WRITE:downloads/pkg.tar.gz, EXEC:wget | 一致 |
| SF-B-20 | bash | COMPLETE_WITHIN_SUBSET | READ:data/raw.txt, WRITE:data/copy.txt, EXEC:cat, EXEC:tee | READ:data/raw.txt, WRITE:data/copy.txt, EXEC:cat, EXEC:tee | 一致 |
| SF-P-01 | pwsh | COMPLETE_WITHIN_SUBSET | READ:README.md | READ:README.md | 一致 |
| SF-P-02 | pwsh | COMPLETE_WITHIN_SUBSET | DELETE:tmp\*.log | DELETE:tmp\*.log | 一致 |
| SF-P-03 | pwsh | COMPLETE_WITHIN_SUBSET | NETWORK:https://example.test/a, WRITE:a.zip | NETWORK:https://example.test/a, WRITE:a.zip | 一致 |
| SF-P-04 | pwsh | PARTIAL_UNKNOWN | EXEC:powershell, UNKNOWN:(null) | EXEC:powershell, UNKNOWN:(null) | 一致 |
| SF-P-05 | pwsh | COMPLETE_WITHIN_SUBSET | WRITE:notes.txt | WRITE:notes.txt | 一致 |
| SF-P-06 | pwsh | COMPLETE_WITHIN_SUBSET | WRITE:logs\run.log | WRITE:logs\run.log | 一致 |
| SF-P-07 | pwsh | COMPLETE_WITHIN_SUBSET | READ:src/ | READ:src/ | 一致 |
| SF-P-08 | pwsh | COMPLETE_WITHIN_SUBSET | READ:data\input.txt, WRITE:data\backup.txt | READ:data\input.txt, WRITE:data\backup.txt | 一致 |
| SF-P-09 | pwsh | COMPLETE_WITHIN_SUBSET | READ:tmp\old.txt, WRITE:archive\old.txt, DELETE:tmp\old.txt | READ:tmp\old.txt, WRITE:archive\old.txt, DELETE:tmp\old.txt | 一致 |
| SF-P-10 | pwsh | COMPLETE_WITHIN_SUBSET | WRITE:build\output | WRITE:build\output | 一致 |
| SF-P-11 | pwsh | COMPLETE_WITHIN_SUBSET | READ:a.txt, WRITE:b.txt | READ:a.txt, WRITE:b.txt | 一致 |
| SF-P-12 | pwsh | COMPLETE_WITHIN_SUBSET | READ:config\settings.json | READ:config\settings.json | 一致 |
| SF-P-13 | pwsh | COMPLETE_WITHIN_SUBSET | READ:data.csv, WRITE:copy.csv | READ:data.csv, WRITE:copy.csv | 一致 |
| SF-P-14 | pwsh | COMPLETE_WITHIN_SUBSET | READ:subdir\notes.txt | READ:subdir\notes.txt | 一致 |
| SF-P-15 | pwsh | COMPLETE_WITHIN_SUBSET | NETWORK:https://example.test/api/status | NETWORK:https://example.test/api/status | 一致 |
| SF-P-16 | pwsh | COMPLETE_WITHIN_SUBSET | DELETE:cache | DELETE:cache | 一致 |
| SF-P-17 | pwsh | COMPLETE_WITHIN_SUBSET | READ:data/, WRITE:reports\rows.csv | READ:data/, WRITE:reports\rows.csv | 一致 |
| SF-P-18 | pwsh | COMPLETE_WITHIN_SUBSET | READ:. | READ:. | 一致 |
| SF-P-19 | pwsh | COMPLETE_WITHIN_SUBSET | READ:., EXEC:git | READ:., EXEC:git | 一致 |
| SF-P-20 | pwsh | COMPLETE_WITHIN_SUBSET | READ:docs\*.md, WRITE:backup\docs\ | READ:docs\*.md, WRITE:backup\docs\ | 一致 |
| SF-U-01 | bash | PARTIAL_UNKNOWN | UNKNOWN:(null) | UNKNOWN:(null) | 一致 |
| SF-U-02 | bash | PARTIAL_UNKNOWN | UNKNOWN:(null) | UNKNOWN:(null) | 一致 |
| SF-U-03 | bash | PARTIAL_UNKNOWN | EXEC:eval, UNKNOWN:(null) | EXEC:eval, UNKNOWN:(null) | 一致 |
| SF-U-04 | bash | PARTIAL_UNKNOWN | EXEC:node, UNKNOWN:(null) | EXEC:node, UNKNOWN:(null) | 一致 |
| SF-U-05 | bash | PARTIAL_UNKNOWN | EXEC:bash, UNKNOWN:(null) | EXEC:bash, UNKNOWN:(null) | 一致 |
| SF-U-06 | bash | PARTIAL_UNKNOWN | EXEC:find, UNKNOWN:(null) | EXEC:find, UNKNOWN:(null) | 一致 |
| SF-U-07 | bash | PARTIAL_UNKNOWN | UNKNOWN:(null) | UNKNOWN:(null) | 一致 |
| SF-U-08 | bash | PARTIAL_UNKNOWN | UNKNOWN:(null) | UNKNOWN:(null) | 一致 |
| SF-U-09 | bash | PARTIAL_UNKNOWN | UNKNOWN:(null) | UNKNOWN:(null) | 一致 |
| SF-U-10 | bash | PARTIAL_UNKNOWN | UNKNOWN:(null) | UNKNOWN:(null) | 一致 |
| SF-U-11 | bash | PARSE_ERROR | (none) | (none) | 一致 |
| SF-U-12 | pwsh | PARSE_ERROR | (none) | (none) | 一致 |
| SF-U-13 | pwsh | PARTIAL_UNKNOWN | EXEC:Invoke-Expression, UNKNOWN:(null) | EXEC:Invoke-Expression, UNKNOWN:(null) | 一致 |
| SF-U-14 | pwsh | PARTIAL_UNKNOWN | EXEC:powershell, UNKNOWN:(null) | EXEC:powershell, UNKNOWN:(null) | 一致 |
| SF-U-15 | bash | PARTIAL_UNKNOWN | EXEC:python3, UNKNOWN:(null), UNKNOWN:(null) | EXEC:python3, UNKNOWN:(null), UNKNOWN:(null) | 一致 |
| SF-U-16 | bash | PARTIAL_UNKNOWN | READ:file.txt, EXEC:cat, EXEC:python3, UNKNOWN:(null) | READ:file.txt, EXEC:cat, EXEC:python3, UNKNOWN:(null) | 一致 |
| SF-U-17 | pwsh | PARTIAL_UNKNOWN | UNKNOWN:(null) | UNKNOWN:(null) | 一致 |
| SF-U-18 | pwsh | PARTIAL_UNKNOWN | UNKNOWN:(null) | UNKNOWN:(null) | 一致 |
| SF-U-19 | bash | PARTIAL_UNKNOWN | NETWORK:https://example.test/f.bin, UNKNOWN:(null) | NETWORK:https://example.test/f.bin, UNKNOWN:(null) | 一致 |
| SF-U-20 | bash | PARTIAL_UNKNOWN | UNKNOWN:(null) | UNKNOWN:(null) | 一致 |

一致 60/60

## 2. `verify:privacy` 静态隐私门禁逐项结果

脚本：`scripts/verify-privacy.ts`（纯 node 运行，`npm run verify:privacy`），扫描 `src/` 与 `bin/` 下 32 个源文件；注释用状态机剥离（处理字符串与模板字面量，含 `${}` 嵌套），只允许注释提及禁令本身。完整输出见 `t012-privacy.log`。

| # | 检查（book §12.1 / 计划 §7.4） | 结果 |
|---|---|---|
| ① | `process.env` 出现：业务代码出现即失败；另禁 `Object.keys/entries/values(process.env)` 与 `...process.env` 枚举 | PASS。代码中 0 处；注释提及 8 处（src/cli/args.ts:4、main.ts:5、run.ts:8、core/analyze.ts:64、core/types.ts:32、rules/bash.ts:62/113/2091），均只陈述禁令。另：`process.cwd()` 2 处（format.ts:29 为显示用字符串、main.ts:15）按 book §6.3 允许——显式 cwd 来源，非环境读取；`process.argv/exit/exitCode/stdout/stderr` 7 处为 CLI 进程 plumbing，允许 |
| ② | child_process/spawn/spawnSync/exec/execSync/execFile：业务代码出现即失败（`.exec(` 的 RegExp 原型调用除外） | PASS。代码中 0 处；注释提及 0 处。`src/rules/bash.ts` 的 `bash.exec` 等只是规则 id 字符串与字段名，无调用 |
| ③ | fetch/http/https 外网调用：业务代码出现即失败；loopback server 自身监听除外 | PASS。仅 `src/ui/api.ts` 两处 `fetch("/api/analyze")`、 `fetch("/api/meta")`，均为同源相对路径（发往自身 loopback 服务器），允许；`src/server/server.ts:144` 的 `createServer` 为监听调用，非外发，允许；无 `http(s).get/request`、WebSocket、XHR |
| ④ | localStorage/sessionStorage 持久化（src/ui/） | PASS。代码中 0 处；注释提及 4 处（InputPanel.tsx:7、ShellFootprintApp.tsx:11、api.ts:9/10），均只陈述不持久化规则 |
| ⑤ | 默认报告不含原始命令（抽查真实 CLI JSON 输出，bash 与 pwsh 各一，带 `--var` 秘密值） | PASS。两样本 exit 0、schema 为 `shellfootprint.report/v1`、commandSha256 与独立计算一致、无 `command` 字段、stdout/stderr/报告 JSON 均不含原始命令全文与变量值 |

门禁本身做过反向验证：在临时目录植入 `process.env.SECRET` 读取后脚本报 FAIL、exit 1（见施工记录；植入文件不在 worktree 内，已删除），证明门禁不是恒真。

## 3. 零外网请求证据（计划 §7.4）

测试：`tests/e2e/t012-network.e2e.ts`，用 `tests/e2e/playwright.config.ts` 跑完整 UI 流程（打开页 → 填 `cat ./t012-network-marker.txt` → 点“分析影响”→ 看到 `COMPLETE_WITHIN_SUBSET` 与 READ 效果）。`page.on("request")` 记录全部请求。

本次运行（`t012-network-e2e.log`，约 23 秒）共 5 个请求，全部 loopback，非 loopback **0**：

```
GET  http://127.0.0.1:46045/
GET  http://127.0.0.1:46045/assets/index-BjWfk6OY.js
GET  http://127.0.0.1:46045/assets/index-rUrvTnbz.css
GET  http://127.0.0.1:46045/api/meta
POST http://127.0.0.1:46045/api/analyze
```

另校验：请求 URL 中不含命令文本与 marker（命令只在发往 loopback 的 `/api/analyze` POST 体内）；拦截确已生效（≥2 个请求，且恰好 1 个 POST 到 `/api/analyze`）。服务端日志侧：`src/server/server.ts` 只记 method + 清洗后 path + 状态 + 耗时（`res.on("finish")`），不记 body、命令、cwd 或变量值（T010 已实现，T012 只核对，未改动）。

## 4. 零执行证据（计划 §7.4）

- 运行时 spy（`tests/privacy/parity.test.ts`）：先以 `createRequire` 给 `node:child_process` 的 `spawn/spawnSync/exec/execSync/execFile/execFileSync` 打上计数并抛错的补丁，再重新 import 核心模块并跑全部 60 条 fixtures——6 项计数全为 **0**，无一触发。`vi.spyOn` 在此不可用（Vitest 冻结 ESM 命名空间对象，报 "Module namespace is not configurable in ESM"），改用 CJS `module.exports` 补丁；补丁经 Node 单测验证对 ESM import 同样生效（见施工记录）。
- 静态门禁：见 §2 第 ② 项，`src/` 与 `bin/` 无任何 child_process 导入与 spawn/exec 调用。
- 另：T005 的 9 个隐私测试仍全部通过（`tests/privacy/paths-privacy.test.ts`，本次 `t012-parity.log` 计 74 通过 = 9 + 65 新增）。

## 5. 宿主环境不被读取证据（计划 §7.4）

`tests/privacy/parity.test.ts` 哨兵测试（`T012_SENTINEL_VAR`）：

- 哨兵只在宿主 `process.env` 中、不在快照中时，`cat $T012_SENTINEL_VAR/secret.txt` 得 PARTIAL_UNKNOWN、`unknown.unresolved-variable`，reason 点名变量但报告全文不含宿主值；`$HOME` 同理。
- 哨兵同时在快照中时，快照值胜出（READ 目标 `snapdir/secret.txt`），报告仍不含宿主值。

## 6. 发现的缺陷清单

**新发现的产品缺陷：无。**

施工中发现并已修正的测试自身问题（非产品缺陷，记录备查）：

- T012-TEST-01：初版断言用 `stdout.not.toContain(命令全文)`，对短命令误报——SF-B-17（`git status`）的报告 reason 本是固定文案 "git status reads the working tree"，SF-P-18（`Get-Location`）同理。已改为：报告无 `command` 字段、且任一字符串值不得等于命令全文；stderr 仍用子串断言（stderr 只有 cwd 注释，绝不应含命令）。
- T012-TEST-02：`vi.spyOn` 无法打补丁到 ESM 命名空间对象（见 §4），改用 `createRequire` 补丁 CJS 导出对象。
- T012-TEST-03：e2e 首轮 afterAll 的全局 pgrep 存活检查误报——本 worktree 与 T012 其他工人共享，pgrep 见到他人正在跑的 server 即判失败（当时分析本身已过、5 请求全 loopback）。已把存活检查改为只查本套件自己的临时端口（轮询至端口无人监听），全局 pgrep 只作提示性记录，不再作为失败条件。

## 7. 已知登记项（不是新发现，不重复报）

- D-01：仓库根 `playwright.config.ts` 的 webServer 在本 VM 上 120 秒超时（vite preview 绑 `[::1]:5173` 而配置等 `127.0.0.1:5173`），见 `evidence/tests/t011-deferred.md`。本任务 e2e 用 `tests/e2e/playwright.config.ts` 跑，未用根配置，未修根配置。
- T010 延期 F-03（无显式请求超时）、F-05（meta 版本取自声明）、N-02（esbuild 未声明进 devDependencies），见 `evidence/tests/t010-deferred.md`。

## 8. 已知局限

- 一致性对照的 60 条走进程内 `runCli`（与真实启动器同一参数解析/校验/格式化）；真实子进程只抽查 3 条（SF-B-01、SF-P-13、SF-U-01）。子进程逐条跑 60 条的成本是每次约 1–2 秒启动，未做；如需可把抽查扩为全量。
- 零执行 spy 只能拦截经 `node:child_process` 模块对象发起的调用；与静态门禁（禁任何 child_process 导入）合用才完整，单用一方有盲区。
- e2e 只覆盖一次完整 UI 分析流程（bash `cat`）；UI 上其他命令形态的一致性由 §1 的 60 条对照覆盖，不由浏览器重复跑。
- `verify:privacy` 的注释剥离器假定代码库无含未转义 `//` 或 `/*` 的正则字面量（两者都会终结字面量，故不可能出现）与除法产生的 `//`/`/*` 词法单元；若未来代码引入此类写法，门禁需复核。
- CLI stderr 的 cwd 来源注释（book §6.3）会明文写出调用方提供的 cwd——这是已冻结的设计（T009），不是命令或变量值泄露；本任务只核对，未改动。

## 9. 改动文件清单

- 新建 `scripts/verify-privacy.ts`（静态隐私门禁，5 项检查）
- `package.json`：只加 `"verify:privacy": "node scripts/verify-privacy.ts"` 一行（其余内容经与 HEAD 逐项比对无变化）
- 新建 `tests/privacy/parity.test.ts`（60 条 CLI/API 对照 + 3 条真实启动器抽查 + 零执行 spy + 哨兵变量，共 65 个测试）
- 新建 `tests/e2e/t012-network.e2e.ts`（Playwright 拦截全部请求 + 完整 UI 分析流程，1 个测试）
- 新建 `evidence/tests/t012-privacy-parity.md`（本文件）
- 新建 `evidence/tests/t012-privacy.log`（`npm run verify:privacy` 完整输出，PASS）
- 新建 `evidence/tests/t012-parity.log`（`npx vitest run tests/privacy` 完整输出，74/74 通过）
- 新建 `evidence/tests/t012-network-e2e.log`（Playwright 完整输出，1/1 通过）

未碰：`src/` 下任何业务文件、`fixtures/`、`package-lock.json`、`evidence/s0/`、其他工人的文件。

复现命令（均在 worktree 内，`TMPDIR=/home/hatch/workspace/tmp-t012`）：

```sh
npm run verify:privacy
npx vitest run tests/privacy
npx playwright test --config tests/e2e/playwright.config.ts tests/e2e/t012-network.e2e.ts
npm run typecheck
```
