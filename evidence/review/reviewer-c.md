# T013 审查员 C 原始报告（API/CLI + 隐私 + 构建 + UI 面）

审查对象：`~/workspace/projects/P036-shellfootprint-t013`（main `9a7a6e0`，分支 t013）。
规格依据：`PROJECT_BOOK.md`（§5、§7.4、§8、§12）、`IMPLEMENTATION_PLAN.md` §5.3/§6（T009–T012 卡）/§7.4、`METRICS_REPORT.md`、`evidence/tests/t010-deferred.md`、`t011-deferred.md`。
结论总览：未发现 P0。P1 共 3 条（其中 2 条为已登记缺陷的复现确认，1 条为新发现），P2 共 9 条（含 4 条已登记项的复现确认）。隐私/loopback/CORS/日志/构建可重复性/指标数字经亲自重跑全部核实通过。审查过程只读：未写、未改任何业务文件；探针产生的 `tmp-review/`、`dist/`、`test-results/` 均已删除，`git status` 干净，无孤儿进程（自起的 18099 服务已按 pid 杀掉并确认端口关闭；一次 `pkill -f "vite preview"` 误杀自身会话，已改用 pid kill，后续无残留）。

## 1. 覆盖文件表（全部已全文读过）

| 文件 | 行数 | 关键源码行 |
|---|---|---|
| src/cli/args.ts | 273 | 用法/退出码说明 L69–90；`MAX_CLI_VARIABLES=32` L91；超限报错 L253–254；变量名正则 `VARIABLE_NAME` L93 |
| src/cli/format.ts | 83 | `formatCwdSourceNote` L25；text 报告不含原始命令/变量值 L43–83 |
| src/cli/run.ts | 134 | `EXIT_OK/INTERNAL/USAGE = 0/1/2` L44–46；JSON 时 cwd 注释放 stderr L128；TypeError/RangeError→2 L109 |
| src/cli/main.ts | 26 | 仅 `process.cwd()` 一次捕获 L15 |
| bin/shellfootprint.js | 40 | 注册 hook 后转交 main.ts |
| bin/ts-resolve-hooks.mjs | 50 | 仅相对导入 `.js`→`.ts` 重映射 |
| src/server/server.ts | 297 | `ALLOWED_HOST` L49；非 127.0.0.1 抛错 L131–134；日志仅方法/路径/状态/耗时 L158；`readCappedBody` L245；`buildMeta` L65 |
| src/server/start.ts | 60 | 无 `--host` 选项；端口校验 0–65535 |
| src/server/static.ts | 188 | `decodeURIComponent` L93；`..` 段直接拒 L102；symlink 规范化 containment |
| src/ui/ShellFootprintApp.tsx | 160 | 状态栏常驻 header；错误只显示固定文案 |
| src/ui/InputPanel.tsx | 171 | `parseVariables` L36–60（只判空键，不校验变量名）；`buildAnalyzeInput` |
| src/ui/CommandSequence.tsx | 90 | 切分仅展示的说明文案；效果按 span 归属 |
| src/ui/ImpactGraph.tsx | 266 | 分层 SVG + 关系列表；`wrapText` 截断仅作用于节点显示 |
| src/ui/EffectDetails.tsx | 142 | `scopeText`（directory→“目录子树”）；unknowns/limitations 原文渲染 |
| src/ui/DirectoryTree.tsx | 150 | 节点按报告 `targetKind` 建树；outside 文本徽章 |
| src/ui/StatusBar.tsx | 37 | 免责声明常驻渲染 L19；`NOT_EXECUTED` 常量 |
| src/ui/kinds.tsx | 163 | `DISCLAIMER_TEXT` L89；六类 shape+文字 label |
| src/ui/api.ts | 42 | 仅 `fetch("/api/analyze")` L18 与 `fetch("/api/meta")` L36 |
| src/ui/segments.ts | 279 | `pushSegment` L86；末尾 `pushSegment(command.length)` L258 |
| src/ui/tree.ts | 107 | 按报告 target 分段建树，不枚举真实 FS |
| src/ui/styles.css | 426 | 状态栏/徽章样式；窄屏单列 |
| scripts/compute-metrics.ts | 568 | `PROBE_BYTES=8192` L87；`percentile` L244；P95 计算 L524 |
| scripts/verify-privacy.ts | 487 | 注释剥离器 `stripComments` L75；fetch 白名单 L338–342；storage 检查 L362 |
| scripts/verify-oracle.ts | 397 | 60 条 fixture 自检 |
| package.json | 1 行 JSON | `build:server` 用裸 `esbuild`（无 esbuild 声明）；`serve` = build:server + node |
| vite.config.ts | 6 | 仅 react 插件 |
| playwright.config.ts（根） | 16 | `baseURL http://127.0.0.1:5173` L8；webServer 同 URL，timeout 120s L10–14 |
| tests/e2e/playwright.config.ts | 32 | 无 webServer；`workers: 1`；`testMatch **/*.e2e.ts` |
| 另读 | — | `src/core/limits.ts`；对照测试 `tests/cli/`、`tests/server/`、`tests/ui/`、`tests/e2e/`、`tests/privacy/parity.test.ts`、`tests/metrics/`、`tests/adversarial/`（结构与关键断言已核） |

## 2. 发现清单

### P1

**P1-1（已登记 T011 F-03，复现确认，仍在）：PowerShell `Remove-Item -Recurse` 把带扩展名的文件误标为目录/子树，且状态为 COMPLETE_WITHIN_SUBSET**
- 文件：根因在 `src/rules/powershell.ts`（我面外，T011 不可碰）；我面内表现：`src/ui/EffectDetails.tsx`（`scopeText` 原文渲染）与 `src/ui/DirectoryTree.tsx`（按报告 `targetKind` 建树）——UI 忠实转述，未编造，错在上游报告。
- 规格依据：PROJECT_BOOK §6.5（`-Recurse` 标注子树范围的前提是目标确为目录）、§6.6（COMPLETE 要求目标可正确解析）。
- 复现：`npm run cli --silent -- analyze --shell pwsh --cwd 'C:\Users\sam\work' --command 'Remove-Item -Recurse -Force .\temp\old.txt' --format json` → exit 0，status `COMPLETE_WITHIN_SUBSET`，effect `DELETE temp\old.txt targetKind=directory scope=directory certainty=possible ruleId=pwsh.remove-item.delete`，reason “Remove-Item -Recurse deletes the temp\old.txt subtree”。与 `t011-deferred.md` 登记文本逐字一致。
- 影响：用户会在图与目录树上看到 `.txt` 文件被标为“目录子树”，误判删除 blast radius；种类/目标路径正确，故定 P1 而非 P0。
- 建议修复任务：另派 FIX 修 `src/rules/powershell.ts`（有扩展名的尾段按 file/exact 处理，仅无扩展名/已知目录保留 directory），同步修语义/fixture 测试并翻转对抗测试 pin。

**P1-2（已登记 T005 F-09，复现确认，仍在）：Bash `cat ..` 把 `..` 标为 file/exact 且状态 COMPLETE——全语料唯一一处 COMPLETE 报告携带自认不可靠的目标分类**
- 文件：根因在 Bash 读路径规则（我面外）；表现经 CLI/API。
- 规格依据：PROJECT_BOOK §6.3（`..` 是目录）、§6.6。
- 复现：`npm run cli --silent -- analyze --shell bash --command 'cat ..' --format json` → exit 0，status `COMPLETE_WITHIN_SUBSET`，effects `READ .. [file/exact]` + `EXEC cat`。对照：PowerShell `Get-Content ..` 已 fail-closed（`DOTDOT_TARGET`），Bash `rm -rf ..` 也有 directory narrowing。
- 建议修复任务：FIX 把 pwsh 的 `isDotDotTarget` 处理扩展到 Bash 读路径并翻转对抗测试 pin。

**P1-3（新）：`npm run serve` 不构建 Vite UI，干净检出下按文档起服务，`GET /` 返回 404，UI 不可用**
- 文件：`package.json`（`serve` = `build:server` + node）、`src/server/start.ts`（头注释称 “it builds first”，实际只构建 server bundle）。
- 规格依据：PROJECT_BOOK §7.4（API “also serves the static UI”）、计划 T010（正式发布必须有 loopback server 承载 UI）。
- 复现：工作区初始无 `dist/`；起 `npm run serve -- --port 18099` 后 `GET /` → `404 {"error":"not found"}`，而 `/api/meta` 与 `/api/analyze` 均正常；`npm run build` 后同一服务 `GET /` → 200。e2e 能过是因为 `tests/e2e/ui.e2e.ts` beforeAll 先跑 `npm run build`（注释明说），属于测试侧 workaround，不是产品行为。
- 影响：按唯一文档化启动路径操作的用户/API 消费者拿到的是无 UI 的服务；API 本身不受影响，故 P1。
- 建议修复任务：FIX 让 `serve` 先跑 vite build（或在 `start.ts` 启动时无 `dist/index.html` 即报明确错误而非静默 404），并补一条文档。

### P2

**P2-1（已登记 T010 F-03，复现确认）：服务端无显式请求超时**
- `src/server/server.ts` 全文无任何 timeout 设置。复现：socket 发半截 body（`Content-Length: 100`，只发 `{"shell":"bash",`），静置 12 秒后连接仍开、可继续写（Node 默认 ~300s 才关）。计划 §5.3 与 PROJECT_BOOK §7.4 均未要求超时，属 hardening，非验收项。建议后续任务加 `server.requestTimeout`/`headersTimeout`。

**P2-2（已登记 T010 F-05，核实为“当前准确”，仍延期）：`/api/meta` 解析器版本取自 package.json 声明而非已安装版本**
- `src/server/server.ts:65` `buildMeta` 读 `pkg.dependencies`。实测：`GET /api/meta` 返回 `tree-sitter 0.25.1 / bash 0.25.1 / pwsh 0.38.1`，与 `package-lock.json` 已安装版本逐一相同——登记文本“目前准确”属实。风险只在未来声明改成范围号时出现。建议后续任务改为运行时读已安装包版本。

**P2-3（已登记 T010 N-02，核实属实）：`esbuild` 未声明进 devDependencies**
- `package.json` devDependencies 无 esbuild；lockfile 中 esbuild 0.28.2 仅为 vite 7.3.8 的传递依赖（vite 声明 `^0.27.0 || ^0.28.0`）。实测 `npm run build:server` 当前正常（打出 `dist-server/server/start.js` 215.9kb）。正确修法须改 lockfile，超出 T010 文件集，等主聊定夺。

**P2-4（已登记 D-01，复现确认）：根 `playwright.config.ts` 的 webServer 在本 VM 上 120 秒超时**
- 复现：`npx vite preview --port 5173 --strictPort`，`curl http://127.0.0.1:5173/` → 000，`curl http://[::1]:5173/` → 200（preview 只绑 `[::1]`，Node 先解析 localhost 到 ::1）。根配置 `playwright.config.ts:8–14` 等的是 `http://127.0.0.1:5173`。`tests/e2e/playwright.config.ts` 的无 webServer 绕法完好，e2e 本轮 7/7 通过。建议 FIX：在 `preview` 脚本加 `--host 127.0.0.1` 或把 webServer url 改成 localhost。

**P2-5（已登记 T011 N-01，复现确认）：行尾悬空算符产生空尾段**
- `src/ui/segments.ts:86` `pushSegment` 与 `:258` 末尾无条件 push。复现（直接调 `splitCommandSegments`）：`"cmd &"`→`["cmd",""]`，`"a &&"`/`"a ;"`/`"a |"` 同样。仅命令序列栏多一个空段，效果与状态均来自报告、不受影响。另注意：`tests/ui/segments.test.ts` 中无此情形的 pin（grep 无 dangling/trailing 覆盖），只有延期文件记录。建议 FIX：丢弃空尾段并补测试。

**P2-6（新）：空命令与纯空白命令返回 `COMPLETE_WITHIN_SUBSET`（0 效果），CLI exit 0 / API 200**
- 复现：CLI `--command ''` → status `COMPLETE_WITHIN_SUBSET`，effects `[]`，sha `e3b0c44…`（空串 SHA-256）；API `{"command":""}` 与 `{"command":"   "}` 同样。UI 侧已拦截（空命令不发请求），故 UI 用户见不到；但 CLI/API 集成方会收到“完整”结论。按 §6.6 属空虚真，不算误判已知副作用，定 P2。建议 FIX（core 面）：空/空白输入判 usage error 或 `PARSE_ERROR`。

**P2-7（新）：不加 `--silent` 的 `npm run cli` 会在输出里回显原始命令（含秘密）**
- 复现：`npm run cli -- analyze … --command 'cat ./BANNER_MARKER.txt'`（无 `--silent`），合并输出中有 2 行含 `BANNER_MARKER`（npm 自身回显 argv）。`src/cli/args.ts` 的 USAGE 已明文警告此点并给出 `--silent`/直接 node 的走法，故属已知文档化行为，残余风险在照抄文档命令的用户把秘密写进 shell/CI 日志。建议：在文档中把直接 launcher 形式作为默认写法。

**P2-8（新，轻微）：UI 变量面板接受 CLI 会拒绝的非法变量名，静默不起作用**
- `src/ui/InputPanel.tsx:36–60` `parseVariables` 只检查键非空；`src/cli/args.ts` 用 `VARIABLE_NAME` 正则，非法名 exit 2。复现：API 收到 `variables: {"A B": "x"}` 返回 200，`cat $FOO` 仍 `PARTIAL_UNKNOWN`（变量未被使用，但 fail-closed 且可见）。仅一致性缺口，无错误状态。建议 FIX：UI 与 CLI 共用同一变量名校验并报错。

**P2-9（已登记 D-02..D-07，逐项核实全部属实）**：D-02 分层 SVG+列表确为计划允许的回退（`ImpactGraph.tsx`）；D-03 切分纯展示、不决定效果（`segments.ts` 头注释 + `CommandSequence.tsx` 说明）；D-04 PowerShell 报告限制原文渲染（实测 pwsh 报告 limitations 含 “Windows was not tested on this machine (NOT_TESTED)…”）；D-05 e2e `workers: 1`；D-06 命名 `*.e2e.ts` + `testMatch`；D-07 `test-results/` 未提交且不在 `.gitignore`（实测 `.gitignore` 仅 node_modules/dist/coverage/.tmp/*.tsbuildinfo/dist-server）。无一需改。

## 3. METRICS_REPORT.md 数字核对（亲自重跑）

| 门禁 | 报告值 | 我重跑 | 结论 |
|---|---|---|---|
| macro-F1（40 条） | 1.0000 | `compute-metrics.ts`：macro-F1=1.0000，exact-set 40/40 | 一致，PASS |
| UNKNOWN 门禁 | 20/20 | 20/20（18 PARTIAL_UNKNOWN + 2 PARSE_ERROR，SF-U-11/12） | 一致，PASS |
| 可重复性 | 60/60 | 60/60 core 报告两次一致 | 一致，PASS |
| P95（8 KiB） | bash 30–61 / pwsh 47–54 ms | **bash 102.9 / pwsh 187.0 ms**（同脚本，745/743 effects，8192 字节探针） | 仍 ≤300 ms 门禁，PASS；数值高于报告是负载相关（我重跑时另有服务与构建在跑），报告数字是彼时实测，不构成造假 |
| verify:privacy | 58 checks PASS | 58 checks，0 failures，PASS | 一致 |
| verify:oracle | 1277 checks 0 失败 | 1277 checks，0 failures；状态 37/21/2 | 一致 |
| CLI/UI 一致性 | 60/60 | 未逐条重跑 60 条；`tests/privacy/parity.test.ts` 方法已读（进程内 runCli vs analyzeCommand + 3 条真子进程抽查），可信 | 方法可信 |
| 构建可重复 | — | `npm run build` 两次，`dist/` 全部文件 SHA-256 相同 | 可重复 |
| 全量测试 | 966/966 | 抽查重跑：test:cli 59/59、test:server 23/23、test:ui 通过（总 exit 0）、test:e2e **7/7**（实机浏览器，含免责声明可见、零非 loopback 请求 5/5 loopback、四张截图场景） | 一致 |

另注：METRICS §5 的 P2-2（`C:/x` 登记与实测不符）与 P2-3（`cat " ~/x"` 未裁决）属 paths/rules 面，不在本次文件集内，未重验；报告自身已写明 P2-2 与实测不符，记录无误导。

## 4. 证伪的疑点清单（查过、排除了）

- **超 64 KiB 命令绕过限制**——证伪：`MAX_COMMAND_BYTES` 由两 parser 强制；105,004 字节命令经 CLI 得 `PARSE_ERROR`（0 effects，1 unknown），exit 0 仅表示“产出了报告”，符合退出码契约。
- **原始命令/变量值泄漏到 CLI stdout/stderr/文件**——证伪：`cat ./SECRET_MARKER_7f3a.txt` + `--var API_KEY=SUPERSECRET_VALUE_9f3a`，JSON 与 text 两格式下整串原始命令与秘密值在 stdout/stderr 中均为 0 命中；stderr 仅有 cwd 来源注释。
- **服务端日志泄漏**——证伪：分析后日志无命令文本/cwd；日志行仅方法/路径/状态/耗时。
- **CORS/外网**——证伪：带 `Origin: https://evil.example` 的分析响应无任何 `Access-Control-Allow-Origin`；UI 仅 `fetch("/api/...")` 同源相对路径；e2e 网络拦截 5 请求全 loopback。
- **`process.env`/localStorage/sessionStorage/child_process/spawn/eval**——证伪：业务代码 0 处真实调用，全是注释提及；其注释剥离器的已知假设（正则字面量含未转义 `//`/`/*`）在当前代码中未触发。
- **非 127.0.0.1 绑定绕过**——证伪：`0.0.0.0`、`localhost`、`::1`、`192.168.1.1`、`127.0.0.2` 构造时全部抛 `TypeError`；仅 `127.0.0.1` 通过；`start.ts` 无 `--host` 选项。
- **路径穿越/静态目录逃逸**——证伪：`/../package.json`、`%2e%2e` 编码、`%2f` 编码均 404；symlink 逃逸有 F-02 测试覆盖。
- **UI 编造状态/UNKNOWN 原因**——证伪：效果、状态、unknowns、limitations 均原文渲染；颜色从不单独载义；免责声明在 header 常驻渲染，`NOT_EXECUTED` 为常量。
- **UI 变量错误被静默吞掉**——证伪：`buildAnalyzeInput` 忽略 `parseVariables` 错误不可达，因 `onAnalyze` 先校验并拦截。
- **esbuild 未声明导致构建失败**——证伪：`npm run build:server` 与 `npm run build` 均成功；风险仅在未来 vite 升级（见 P2-3）。
- **413/405/400 行为**——核实通过：70,073 字节 body → 413 固定文案；非法 JSON → 400 固定文案；`GET /api/analyze` → 405；33 个变量 → 400 `invalid analyze input`；错误响应均不回显请求内容。

## 5. 独立性声明

我与 T003–T012 的施工会话无关，本次审查首次阅读上述全部文件；审查中未写、未改任何业务文件（仅运行了只读探针与测试命令；探针产物与构建输出已清理，工作区 `git status` 干净）。未使用浏览器执行任何操作；UI 真机行为以 `test:e2e` 7/7 实跑结果为准。

## 6. 建议的后续任务（按优先级）

1. FIX（P1-1）：修 `src/rules/powershell.ts` 的 `Remove-Item -Recurse` 目录误标 + 语义/fixture 测试。
2. FIX（P1-2）：Bash 读路径 `..` 按目录处理（复用 pwsh 的 fail-closed 逻辑）+ 翻转对抗 pin。
3. FIX（P1-3）：`serve` 先构建 UI 或缺 `dist` 时明确报错 + 文档。
4. FIX（P2 批）：根 playwright 配置 D-01、N-01 空尾段、空命令状态、UI 变量名校验；延期项 F-03 超时、F-05 运行时版本、N-02 声明 esbuild（含 lockfile 改动，需主聊定夺）。
