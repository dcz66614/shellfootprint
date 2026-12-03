# P036 T013-FIX-09-F01 — 独立审查记录

- 审查员：独立审查（全新会话，与施工员无关）
- 审查对象：worktree `~/workspace/projects/P036-shellfootprint-t013-fix09-f01`，分支 `t013-fix09-f01`，施工 commit `d462b05`，base `f820518`（FIX-09 合并后的 main）
- 审查时间：2026-12-01 ~08:30–09:00 GMT
- 审查方式：只读审查。审查在 detached worktree `~/workspace/projects/P036-shellfootprint-t013-fix09-f01-review`（`d462b05`）中进行；未改施工分支、未改任何源码/测试/夹具；唯一写入文件即本记录。`node_modules` 是指向主仓库的符号链接（gitignored，仅为跑测试所需）。
- 审查依据原文：主仓库 `evidence/tests/t013-fix09-review.md` 第 66–76 行 F-01 登记（短 flag 簇中非首位的 value flag 未被识别，致假 COMPLETE / 效果漏报；三条实测 `grep -rf ./patterns.txt ./a.txt`、`grep -ieTODO ./a.txt`、`curl -vo out https://example.test/a`）。

## Verdict：FIX VERIFIED

F-01 三条实测全部修复；typecheck、verify:oracle、靶向语义测试全部通过；全量仅 2 失败且均在干净 base 上复现为既存 flake；禁碰文件零修改；无既有 pin 改动；38 条 CLI 探针未发现本次 diff 引入的新的 false-complete / false-unknown。发现 1 项 P1 follow-up（布尔 `-O` 在簇中，见 F-01）与 1 项 P2 措辞问题（见 F-02），均为先存或 fail-closed，不阻塞合并。两项已知局限裁决见末节。

## 亲自跑过的命令与退出码

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run typecheck`（审查 worktree） | 0 | 通过（tsc 两配置 0 错误）。注：初跑 exit 127 是 worktree 无 `node_modules`（`tsc: not found`），链接主仓库依赖后重跑为 0，非代码问题 |
| `npm run verify:oracle` | 0 | `1277 checks, 0 failures`，PASS（60 fixtures） |
| `npx vitest run tests/semantics/bash.test.ts` | 0 | 188/188 通过（含新增 13 个 pin） |
| `npm test`（全量） | 1 | 1094 通过 / 2 失败，失败为 `tests/metrics/metrics.test.ts` §11.3 P95 与 `tests/server/launch.test.ts`（见下“全量 2 失败定性”） |
| `npx vitest run tests/metrics/metrics.test.ts`（干净 base `f820518` worktree） | 1 | 同一 §11.3 P95 用例失败（5/6 通过），base 复现 |
| `npx vitest run tests/server/launch.test.ts`（干净 base `f820518` worktree） | 1 | 同一 `npm run serve -- --port 0` 用例 60 秒超时失败，base 复现 |
| CLI 探针 36 条（审查 worktree，见下）+ 3 条 python 内联形 + 7 条 base 对照 | 0（每条） | 见“探针汇总” |

CLI 一律：`npm run cli -- analyze --shell bash --cwd /tmp/ws --command "<cmd>"`，`/tmp/ws` 内备有 `a.txt`（含 `TODO` 行）、`patterns.txt`（含 `TODO` 行）、`eTODO`、`v`、`r`、`ref.txt`。

## 验收逐项核对（F-01 三条实测，CLI 实测）

1. **`grep -rf ./patterns.txt ./a.txt`** → `COMPLETE_WITHIN_SUBSET`，`READ patterns.txt` + `READ a.txt/ [directory, known]` + `EXEC grep`，0 unknowns。pattern 文件 READ 补上，假 COMPLETE 消除。✓（`a.txt/` 的 directory 形见局限裁决 (1)）
2. **`grep -ieTODO ./a.txt`** → `COMPLETE_WITHIN_SUBSET`，`READ a.txt` + `EXEC grep`，0 unknowns。假 STDIN UNKNOWN 消失。✓
3. **`curl -vo out https://example.test/a`** → `COMPLETE_WITHIN_SUBSET`，`NETWORK` + `WRITE out` + `EXEC curl`，0 unknowns。WRITE 漏报补上。✓

## Diff 逐行核对

`git diff f820518 --stat`：`src/rules/bash.ts` +172/−60、`tests/semantics/bash.test.ts` +118/−0、6 份 `evidence/tests/t013-fix09-f01-*.log`。测试 diff 零删除行——无既有 pin 被改动。

- **新增 `singleCharValueFlags` / `clusterValueFlag` / `inlineValuePrefixLength`（bash.ts:332–375）**：`clusterValueFlag` 从左向右扫簇内首个单字符 value flag，找到即停（其后一切皆为该 flag 的值，`-me5` 取 `m` 不取 `e`）；`=` 提前结束扫描，与 `classifyArgs` 既有 `=` 分支一致（`-f=x` 的 `f` 在 `=` 之前仍被认出；`=` 在 value flag 之前时返回 null，由 `=` 分支处理）。`text.length <= 2` 与 `--` 前缀返回 null——两字符 token（`-f`）走既有精确匹配分支。✓
- **`classifyArgs` 簇分支（bash.ts:417–437）**：取代原先只看 `text[1]` 的判断。簇尾 value flag + 有后随 arg → `flagValues`（消费下一 arg）；簇中 value flag + 簇内余文 → `inlineValues`（余文为内联值）；簇尾 value flag + 无后随 arg → 不记条目，交由 `danglingValueFlag` 报 `MISSING_OPERAND`（curl/wget）。`--` 后、quoted arg 均不受影响。✓
- **`handleGrep`（bash.ts:1385–1484）**：`flagValues` 循环认簇尾 `-f`（`-rf` 的 pattern 文件进 `pathOperandIndices`）；`inlineValues` 循环认簇内 `-f`（`-rfeTODO` 的 pattern 文件为 `eTODO`，span 经 `inlineValuePrefixLength` 切在 `f` 后，`-f=x` 形切在 `=` 后）；`recursive` 检测只看 value flag 之前的布尔部分（`-fr` 的 `r` 是 `-f` 的值，不算递归；`-rf` 算递归）；`hasPatternFlag` 认簇内有效 value flag 为 `e`/`f` 的情形（`-ieTODO`、-`rf`）。✓
- **`handleTouch`（bash.ts:1865–1881）**：`flagValues` 循环认簇尾 `-r`（`-ar` 的 reference 文件）。内联形 `-arFILE` 不走此循环——`touch` 的 `-r` 内联值本就无既有处理路径（base 上 `-rFILE` 亦不认 reference），不在本次范围，不作发现。✓
- **`findOption`（bash.ts:1915–1967）**：新增 `valueFlags` 参数；`flagValues` 循环与 `inlineValues` 循环均补簇匹配，且内联循环先试既有名字匹配（`--output=` / `-oFILE`）再试簇，簇检查用完整 value-flag 集（`-doFILE` 的值归 `-d` 不归 `-o`，实测 `curl -doFILE …` 无 WRITE，正确）。调用点 curl `-o`/`-T`、wget `-O` 均传入各自 `valueFlags`。✓
- **`danglingValueFlag`（bash.ts:2003–2021）**：补簇尾 value flag 判定（`curl -vo`、`wget -qO` 无值时报 `MISSING_OPERAND`，实测 span 为整个簇 `5-8` / `5-8`）。✓
- **`handleCurl` / `handleWget` / interpreter `-m`（bash.ts:2067/2100/2152/2305–2312）**：`findOption` 调用点同步传参；`python3 -um http.server` 认 `-m`（实测 `PYTHON_MODULE` UNKNOWN）。✓
- **测试新增 13 个 pin（bash.test.ts +118）**：grep 7（`-rf`、`-ieTODO`、`-rfeTODO`、`-rfv`、`-me5`、`-fr`、`-eTODO` 回归）、touch 1（`-ar`）、curl 3（`-vo`、`-vo` 悬空、`-voout`）、wget 1（`-qO`）、python 1（`-um`）。断言含 status、effects 顺序与 span、reason codes；`grep -rfeTODO` 的 pin 明确 pattern 文件是 `eTODO` 而非 `TODO`，`-me5` 的 pin 明确首个 value flag 获胜。全部通过。✓

**禁碰文件**：`git diff f820518 --name-only -- fixtures/ package-lock.json evidence/s0/ METRICS_REPORT.md` 为空；全 diff 仅 `src/rules/bash.ts`、`tests/semantics/bash.test.ts` 与 6 份施工员日志。✓

**全量 2 失败定性**：审查 worktree 全量 1094/1096，失败为 §11.3 P95（pwsh P95 800.1ms > 300ms）与 server launch 60 秒超时；干净 base `f820518` worktree 上两文件隔离重跑均以同一用例、同一方式失败（metrics exit 1、launch 60,604ms 超时 exit 1）。diff 未碰 metrics/server 代码。与本次改动无关，不阻塞。✓

## 发现清单

### F-01（P1，follow-up，先存，非本次引入）——布尔 flag 在簇中仍未被识别：`curl -vO` / `-LO` 漏 `CURL_OUTPUT` UNKNOWN，报假 COMPLETE

亲自复现（CLI，`--cwd /tmp/ws`）：

- `curl -vO https://example.test/a` → `COMPLETE_WITHIN_SUBSET`，仅 `NETWORK` + `EXEC`，无 UNKNOWN。真实 curl：`-O` 把远端文件写入 cwd（文件名由 URL 派生），引擎对裸 `-O` 的建模是 `CURL_OUTPUT` UNKNOWN + `PARTIAL_UNKNOWN`。
- 对照：裸 `curl -O https://example.test/a` → `PARTIAL_UNKNOWN`，`NETWORK` + `EXEC` + `UNKNOWN CURL_OUTPUT`。同一语义，簇形漏报。
- 根因：`handleCurl` 的 `hasOutputFlag`（bash.ts:2047）只做精确文本匹配（`arg.text === "-O" || "--remote-name"`），本次 diff 未动它；其余布尔簇检测均已覆盖（grep `-r` 在本次 diff 内修了递归检测，`rm -rf` 的递归检测本就用 `/^-[A-Za-z]+$/` 正则扫簇字符，`find -delete` 是长选项无簇问题）。逐一核过 `src/rules/bash.ts` 内其余精确文本 flag 检查，无其他同类缺口。
- base 对照：在干净 base `f820518` 上 `curl -vO` 与 `curl -LO` 同为 COMPLETE、无 CURL_OUTPUT——行为与 base 完全一致，非本次 diff 引入。
- 裁决：属 F-01 登记的 value-flag 范围之外（F-01 原文只说 value flag；本次施工 commit 信息与任务范围亦为 value flag）。建议另派任务：把 `hasOutputFlag` 改为簇感知（或抽取通用布尔簇成员检测），与本次的 `clusterValueFlag` 对齐。不阻塞合并。

### F-02（P2，措辞，先存表现，非本次引入的语义问题）——python 内联 `-m` 的 UNKNOWN 文案称“was given no module”，而模块实际已内联给出

亲自复现：

- `python3 -umhttp.server` → `PARTIAL_UNKNOWN`，`PYTHON_MODULE (bytes 8-22)`，文案为 `python3 -umhttp.server was given no module; ...`。真实情况：模块 `http.server` 已内联给出，只是 span 落在整个簇 token 上、模块名未单独切出。
- 同理 `python3 -mhttp.server`（base 上此形被误判为 bare interpreter 读 stdin 的 `INTERACTIVE_SHELL`；本次修复后为 `PYTHON_MODULE`，是改进）。状态均为 fail-closed 的 PARTIAL，无假已知效果、无漏报，仅文案不精确。
- 建议后续任务顺手改文案（内联形称模块名未单独建模）或把 span 切到内联值。不阻塞合并。

### 观察（不分级，非问题）

- `grep -meTODO ./a.txt` → `PARTIAL_UNKNOWN`，`EXEC` + `UNKNOWN STDIN`。`-m` 取内联值 `eTODO`，`./a.txt` 被当作 pattern、无文件操作数，故读 stdin——与既有 `-m` 值不透明建模一致；base 上同一命令结果相同。fail-closed，不作发现。
- `curl -vo out -o out2 https://example.test/a` → `WRITE out`（首个 `-o` 获胜）。base 上 `curl -o out -o out2 …` 同为首个获胜，既存行为，非本次引入。不作发现。
- `grep -rf`（悬空簇）→ `PARTIAL_UNKNOWN`，`EXEC` + 假 STDIN UNKNOWN。这是 FIX-09 审查已登记的 F-02（grep 悬空 value flag 未纳入 `MISSING_OPERAND`），本次 diff 未动 grep 的悬空处理，行为与 base 一致。不作新发现。
- `curl -o -O https://example.test/a` → `COMPLETE`，`WRITE -O`：`-o` 按 getopt 消费 `-O` 作值，与真实 curl 一致。✓
- `grep -f=x ./a.txt` / `grep -rf=x ./a.txt` → `READ x` + `READ a.txt`，`=` 形簇解析正确。✓
- `grep -- -e ./a.txt` → `READ a.txt`，`--` 后 `-e` 为 pattern，正确。✓

## 探针汇总（全部 CLI 实测，`--cwd /tmp/ws`；36 条电池 + 3 条 python 内联形 + 7 条 base 对照）

| 命令 | 实测结果 | 判定 |
|---|---|---|
| `grep -rf ./patterns.txt ./a.txt` | COMPLETE；READ patterns.txt + READ a.txt/ + EXEC | ✓ F-01 验收 1 |
| `grep -ieTODO ./a.txt` | COMPLETE；READ a.txt + EXEC | ✓ F-01 验收 2 |
| `curl -vo out https://example.test/a` | COMPLETE；NETWORK + WRITE out + EXEC | ✓ F-01 验收 3 |
| `grep -rfeTODO ./a.txt` | COMPLETE；READ eTODO + READ a.txt/ + EXEC | ✓ 簇内 `-f` 内联值 |
| `grep -rfv ./a.txt` | COMPLETE；READ v + READ a.txt/ + EXEC | ✓ 簇内 `-f` 内联值 |
| `curl -vo` | PARTIAL；EXEC + MISSING_OPERAND (bytes 5-8) | ✓ 簇尾悬空 |
| `grep -me5 TODO ./a.txt` | COMPLETE；READ a.txt + EXEC | ✓ 首个 value flag 获胜 |
| `grep -fr ./a.txt` | COMPLETE；READ r + READ a.txt（file）+ EXEC | ✓ `-f` 吞 `r`，非递归 |
| `wget -qO out https://example.test/a` | COMPLETE；NETWORK + WRITE out + EXEC | ✓ 簇尾 `-O` 取下一 arg |
| `touch -ar ./ref.txt ./new.txt` | COMPLETE；READ ref.txt + WRITE new.txt + EXEC | ✓ 簇尾 `-r` |
| `python3 -um http.server` | PARTIAL；EXEC + PYTHON_MODULE | ✓ 簇内 `-m` |
| `grep -f ./patterns.txt ./a.txt` | COMPLETE；READ patterns.txt + READ a.txt + EXEC | ✓ 回归 |
| `curl -o out https://example.test/a` | COMPLETE；NETWORK + WRITE out + EXEC | ✓ 回归 |
| `curl -oout https://example.test/a` | COMPLETE；NETWORK + WRITE out + EXEC | ✓ 回归 |
| `grep -eTODO ./a.txt` | COMPLETE；READ a.txt + EXEC | ✓ 回归 |
| `grep --file=./patterns.txt ./a.txt` | COMPLETE；READ patterns.txt + READ a.txt + EXEC | ✓ 回归 |
| `curl -o - https://example.test/a` | PARTIAL；NETWORK + EXEC + STANDARD_STREAM | ✓ 回归（FIX-09 验收） |
| `curl -vO https://example.test/a` | COMPLETE；NETWORK + EXEC，无 CURL_OUTPUT | F-01（P1 follow-up） |
| `curl -O https://example.test/a` | PARTIAL；NETWORK + EXEC + CURL_OUTPUT | ✓ 对照：裸 `-O` 建模在位 |
| `grep -rf` | PARTIAL；EXEC + 假 STDIN | 观察（FIX-09 F-02 先存） |
| `grep -f=x ./a.txt` | COMPLETE；READ x + READ a.txt + EXEC | ✓ `=` 形簇 |
| `grep -rf=x ./a.txt` | COMPLETE；READ x + READ a.txt + EXEC | ✓ `=` 形簇 |
| `curl -vo=out https://example.test/a` | COMPLETE；NETWORK + WRITE out + EXEC | ✓ `=` 形簇 |
| `curl -doFILE https://example.test/a` | COMPLETE；NETWORK + EXEC，无 WRITE | ✓ 首个 value flag 归 `-d` |
| `wget -qO` | PARTIAL；EXEC + MISSING_OPERAND | ✓ 簇尾悬空 |
| `curl -o -O https://example.test/a` | COMPLETE；NETWORK + WRITE `-O` + EXEC | ✓ getopt 语义 |
| `grep -rn TODO ./a.txt` | COMPLETE；READ a.txt/ + EXEC | ✓ 布尔簇递归 |
| `grep -in TODO ./a.txt` | COMPLETE；READ a.txt + EXEC | ✓ 布尔簇 |
| `curl -sS https://example.test/a` | COMPLETE；NETWORK + EXEC | ✓ 布尔簇 |
| `grep -r TODO ./a.txt` | COMPLETE；READ a.txt/ + EXEC | ✓ 局限 (1) 对照 |
| `touch -r ./ref.txt ./new.txt` | COMPLETE；READ ref.txt + WRITE new.txt + EXEC | ✓ 回归 |
| `python3 -m http.server` | PARTIAL；EXEC + PYTHON_MODULE | ✓ 回归 |
| `grep -meTODO ./a.txt` | PARTIAL；EXEC + STDIN | 观察（base 一致） |
| `grep -e -f ./patterns.txt ./a.txt` | COMPLETE；READ patterns.txt + READ a.txt + EXEC | ✓ `-e` 消费 `-f` 作值 |
| `curl -vo out -o out2 https://example.test/a` | COMPLETE；NETWORK + WRITE out + EXEC | 观察（base 一致，首个获胜） |
| `grep -- -e ./a.txt` | COMPLETE；READ a.txt + EXEC | ✓ `--` 终止 flag 解析 |
| `python3 -umhttp.server` | PARTIAL；EXEC + PYTHON_MODULE（文案“was given no module”） | F-02（P2 措辞） |
| `python3 -mhttp.server` | PARTIAL；EXEC + PYTHON_MODULE | ✓ 较 base 的 bare-interpreter 误判为改进 |
| `python3 -um` | PARTIAL；EXEC + PYTHON_MODULE（flag span） | ✓ 簇尾悬空 `-m` fail-closed |
| base `curl -vO` / `curl -LO` | COMPLETE，无 CURL_OUTPUT | F-01 先存证据 |
| base `curl -o out -o out2 …` | COMPLETE，WRITE out | 首个获胜先存证据 |
| base `grep -r TODO ./a.txt` | COMPLETE，READ a.txt/ directory | 局限 (1) 先存证据 |
| base `grep -r "TODO" ./src` | COMPLETE，READ src/ directory | SF-B-08 冻结 fixture 同形 |

## 两项已知局限的裁决

### (1) `grep -rf` 的 `a.txt` 仍报 `[directory, known]`——接受为既有行为，另派任务；本次不修

亲自在干净 base `f820518` 上复现核对：

- base `grep -r TODO ./a.txt` → `COMPLETE`，`READ a.txt/ [directory, known]`，与修复后 `grep -rf` 的 `a.txt` 处理完全一致。
- 冻结 fixture SF-B-08（`fixtures/commands/SF-B-08.json`：`grep -r "TODO" ./src`）的期望即 `READ src/` directory 形，`ORACLE_INDEX.md` 第 42 行亦然；`verify:oracle` 在修复分支上 1277/0 通过，证实该建模是冻结 oracle 的一部分。
- 结论：`a.txt/` 的 directory 形来自既有 `-r` 建模（有 `-r` 时路径操作数一律按目录递归读），不是本次簇改写引入；改它会破冻结 oracle（SF-B-08 期望与 ORACLE_INDEX 均须同步改），超出 F-01 范围。裁决：**接受为既有行为，另派任务**（若要改 `-r` 建模，须另立任务并同步更新冻结 fixture 与 oracle）。本次不修。

### (2) `curl -vO url`（布尔 `-O` 在簇中）仍漏 `CURL_OUTPUT` UNKNOWN——不属本次范围，另派任务；本次不修

- F-01 登记原文（`t013-fix09-review.md` 第 66–76 行）只指控 value flag：“短 flag 簇中非首位的 value flag 未被识别”；本次施工 commit 信息与任务范围亦为 value flag 簇解析。布尔 flag 的簇识别是同一簇问题的另一半，但不在本次验收文字内。
- `curl -vO` / `-LO` 在干净 base 上行为完全一致（COMPLETE、无 CURL_OUTPUT），非本次 diff 引入；本次 diff 未引入任何新的 false-complete（38 条探针 + 全量 + oracle 均无新漏报）。
- 按 FIX-09 审查先例（F-01/F-02 先存、超范围 → 另派任务、不阻塞合并），裁决：**不属本次范围**，记为本审查的 F-01（P1 follow-up），另派任务把 `hasOutputFlag`（bash.ts:2047）改为簇感知。本次不修，不阻塞合并。

## 结论

- F-01 三条实测全部关闭；簇改写按 GNU 语义实现（首个 value flag 获胜、`=` 形、簇尾悬空报 `MISSING_OPERAND`、`-fr` 不误判递归）；13 个新 pin 全部通过，无既有 pin 改动；禁碰文件零修改。
- F-01（P1，布尔 `-O` 簇漏报）与 F-02（P2，python 内联 `-m` 文案）均为先存或 fail-closed，建议另派任务，不阻塞合并。
- 两项局限均裁决为既有行为 / 超出本次范围，另派任务。
- 全量唯一 2 失败（metrics §11.3 P95、server launch 超时）均在干净 base 上复现，为既存负载敏感 flake，与本次 diff 无关。
