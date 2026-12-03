# P036 T013 — 独立审查索引（REVIEW_INDEX）

- 候选 commit：`9a7a6e0`（main，T012 合并后）
- 审查日期：2026-12-01
- 本包文件：
  - `REVIEW_PACK_01.md` — 规范审查包：P0 6 条、P1 16 条、P2 31 条（每条含严重度、文件:行号、规格依据、复现输入与实际输出、影响面、建议修复任务）
  - `REVIEW_REPORT.md` — 审查报告：方法、结论、T014 前置条件
  - `FIX_TASKS.md` — P0/P1 新修复任务记录（T013-FIX-01..15，只建任务、不修代码）
  - `reviewer-a.md` / `reviewer-b.md` / `reviewer-c.md` — 三路审查员原始报告全文
- 验收：`npm run verify:review-pack`（脚本 `scripts/verify-review-pack.ts`）。

## 覆盖表（七个面，全部覆盖）

| 面 | 审查员 | 文件（行数） | 关键源码行 |
|---|---|---|---|
| parser | A | `src/parsers/bash.ts`（741）、`src/parsers/powershell.ts`（805） | bash `spanOf` L224、`sliceText` L242、`convertArgument` L240–360、`buildCommand` L368、`visit` L498–677；pwsh `KNOWN_PWSH_CMDLETS` L47、`CMDLET_ALIASES` L82、`toSpan` L250、`sliceText` L261、`classifyVariable` L268、`walk` L442–690、`isParseError` 判定 L700–725 |
| 路径解析 | A | `src/paths/resolve.ts`（613）、`src/paths/variables.ts`（339） | `isGlobPattern` L116、`isTildePath` L143、`parseWindows` L185、`normalizeLexicalPath` L238、`joinAbsolute` L372、`resolvePath` L416、`applyCd` L543；`parseVariableReferences` L142、`expandVariables` L276 |
| 规则 | B | `src/rules/bash.ts`（2100）、`src/rules/powershell.ts`（3183） | bash 引擎 dispatch `baseName` :703、`handleGrep` :~1180–1230、`findHttpUrl` :1672、`handleCurl` :1693、`handleGit` :~1830、`handleRm` :1447–1470、`handleCd` :2022；pwsh `isDotDotTarget` :263、`resolveOrUnknown` :~850、`handleGetChildItem` :1123、`handleSetLocation` :1233–1255、`handleRemoveItem` :1375、`handleGit` :1863、`previewGate` :~2500、`scanDynamicEvents` :~2650 |
| UNKNOWN 聚合 | B | `src/core/analyze.ts`（1218）、`src/core/report.ts`（518）、`src/core/types.ts`（130）、`src/core/limits.ts`（50） | `resolveBashCommandName` :256、`deriveBashFinalCwd` :801、`derivePwshFinalCwd` :944；`deriveStatus` :167、`enforceUnknownMirror` :213、`buildReport` :365、`validateReport` :~430、`computeLimitations` :~300 |
| API | C | `src/cli/args.ts`（273）、`src/cli/format.ts`（83）、`src/cli/run.ts`（134）、`src/cli/main.ts`（26）、`bin/shellfootprint.js`（40）、`bin/ts-resolve-hooks.mjs`（50）、`src/server/server.ts`（297）、`src/server/start.ts`（60）、`src/server/static.ts`（188） | cli `EXIT_OK/INTERNAL/USAGE` L44–46、`VARIABLE_NAME` L93、`MAX_CLI_VARIABLES=32` L91；server `ALLOWED_HOST` L49、非 127.0.0.1 抛错 L131–134、日志 L158、`readCappedBody` L245、`buildMeta` L65；static `decodeURIComponent` L93、`..` 段拒 L102 |
| 隐私 | C | `scripts/verify-privacy.ts`（487）、`src/server/server.ts`、`src/cli/*`、`src/ui/api.ts`（42） | 注释剥离器 `stripComments` L75；fetch 白名单 L338–342；storage 检查 L362；server 日志仅方法/路径/状态/耗时；CLI stdout/stderr 不含原始命令/变量值（C 探针 0 命中） |
| 构建 | C | `package.json`、`vite.config.ts`（6）、`playwright.config.ts`（16）、`tests/e2e/playwright.config.ts`（32）、`scripts/compute-metrics.ts`（568）、`scripts/verify-oracle.ts`（397） | `build:server` 用裸 `esbuild`（未声明进 devDependencies）；`serve` = build:server + node；根 webServer `baseURL http://127.0.0.1:5173` L8、timeout 120s L10–14；`PROBE_BYTES=8192` L87、`percentile` L244 |

另读（对照）：`src/ui/` 12 文件（C 全文）、`tests/parser/`、`tests/paths/`、`tests/semantics/`、`tests/fixtures/`、`tests/report/`、`tests/cli/`、`tests/server/`、`tests/ui/`、`tests/e2e/`、`tests/privacy/`、`tests/metrics/`、`tests/adversarial/`、`fixtures/`（60 条 Oracle + `ORACLE_INDEX.md`）、`METRICS_REPORT.md`、`evidence/tests/t010-deferred.md`、`evidence/tests/t011-deferred.md`、`docs/ADR-001`、`docs/ADR-002`。

## 发现统计

| 严重度 | 数量 | 条目 |
|---|---|---|
| P0 | 6 | P0-01 单引号变量展开、P0-02 非 ASCII span、P0-03 条件/后台 cd、P0-04 `/usr/bin/cd`、P0-05 `&>` 判 READ、P0-06 pwsh 不可解析 `Set-Location` |
| P1 | 16 | P1-01 续行拆词、P1-02 裸 UNC、P1-03 splatting、P1-04 `! cd`、P1-05 命令名归一化不一致、P1-06 快照值空格、P1-07 `git -C`、P1-08 `rm -r` 目录 kind、P1-09 `grep -f`、P1-10 `curl --url`、P1-11 `-o -`、P1-12 悬空 `-o`、P1-13 pwsh `git clone` 目标、P1-14 F-03、P1-15 F-09、P1-16 `serve` 不构建 UI |
| P2 | 31 | P2-01..P2-31（见 REVIEW_PACK_01.md；含 9 条已登记项复现确认与 2 条“已核实行为，非缺陷”） |

## 审查员独立性

- 审查员 A、B、C 各自在全新会话中工作，与 T003–T012 的全部施工会话无关；本次审查首次阅读分管文件。
- 三路审查员全程只读：未写、未改任何业务文件；探针脚本只放在 `/tmp`；唯一的环境改动是 worktree 内 `npm ci` 安装依赖。
- 协调员未参与 T003–T012 施工；协调员亲自复现 8 项关键探针（6 条 P0 + B P1-1 + C P1-3），记录见 `evidence/tests/t013-coordinator-probes.log`。
- 本包的去重与定级裁决由协调员作出，分歧处已在 REVIEW_PACK_01.md 条目内注明（P0-03 的 A/B 定级分歧；P2-15 的 A/C 合并；P1-05 的 A/B 合并）。

## 已知登记项核对结果（摘要）

属实仍在：F-03、F-09、F-10、F-12、T010 F-03/F-05/N-02、D-01、N-01、D-02..D-07；F-11 属实但登记低估（实测 P0）；P2-2 登记文本不符、行为正确（应修正或废止）；P2-3 属实、解读可辩护、留待规格方裁决；SF-U-16 的 EXEC cat 已修复属实。详见 REVIEW_PACK_01.md 末节。
