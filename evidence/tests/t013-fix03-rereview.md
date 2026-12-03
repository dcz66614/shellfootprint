# P036 T013-FIX-03 — 独立复审报告（FIX1 复审）

- 复审员：独立复审员（全新会话，与施工员和首轮审查员均无关）
- 复审对象：`~/workspace/projects/P036-shellfootprint-t013-fix03`，分支 `t013-fix03`
- 当前尖端：`8961a17`（其下 `e303754` FIX1 + `89e9256` 施工 + `8961a17` 审查记录；base 已 rebase 到 `1b98460`）
- 复审依据：首轮审查报告 `evidence/tests/t013-fix03-review.md`（结论 FAIL，P1-01 必须修 + P2-01/P2-02/P2-03）；
  FIX1 复现记录 `evidence/tests/t013-fix03-fix1-repro.log`（9 组）
- 复审日期：2026-12-01（UTC 约 06:40–06:50）
- 模型路线：Copilot–Codex 桥 `127.0.0.1:8322`，复审前 `curl /health` 为 `ok:true`
  （token 有效，剩余 2245 秒；WorkBuddy 反代未用；复审本身未走任何模型调用，全部为本地探针与测试）

## 结论：FIX VERIFIED

首轮审查的必须修条目 P1-01 已修好（3 组新复现全部通过，且补了回归样本）；
原 5 组复现仍通过；P2-03 已收窄、P2-01 已如实登记；回归门禁全绿，
全量仅有的 2 失败是已知的负载敏感 flake，与 base 表现一致，无新增失败；
向前扫描未引入新的 fail-open。新发现 1 项 P2（`|&` 管道，base 已有、
parser 层），不阻塞本次合并，建议另派 follow-up（见 P2-04）。

## 改动范围核对

`git diff 1b98460..e303754 --stat`：14 个文件，与任务书一致——
`src/rules/bash.ts`、`src/core/analyze.ts`（仅头注释）、
`tests/semantics/bash.test.ts`、`tests/report/analyze.test.ts` +
10 份 `evidence/tests/t013-fix03-*.log`。无超出范围的改动。
工作树干净（`git status` 无修改）。

## 亲自跑的复现（真实 CLI，cwd `/tmp/ws`）

调用方式与首轮审查一致：
`node --no-warnings --experimental-transform-types bin/shellfootprint.js analyze --shell bash --cwd /tmp/ws --command '<输入>'`
（全部退出码 0。）

### 1. P1-01 三组新复现：已修

| 输入 | 实际输出 | 判定 |
|---|---|---|
| `cd /tmp 2>/dev/null & cat ./x` | `cwd: /tmp/ws`，`READ x [exact, known]`，`WRITE /dev/null`，仅 `UNSUPPORTED_OPERATOR`，PARTIAL | 已修：无 `../x` |
| `cd /tmp > out.txt & cat ./x` | `cwd: /tmp/ws`，`WRITE out.txt [exact, known]`（相对路径），`READ x`，仅 `UNSUPPORTED_OPERATOR`，PARTIAL | 已修：无 `../out.txt`、无 `../x` |
| `cd /tmp 2>/dev/null \| cat; cat ./x` | `cwd: /tmp/ws`，`READ x` + `PIPELINE_CD (bytes 0-2)` + `STDIN`，PARTIAL | 已修：无 `../x`，且补发了 `PIPELINE_CD` |

三组输出与 FIX1 日志 `t013-fix03-fix1-repro.log` 第 7–9 组逐项一致。

### 2. 原 5 组复现：仍通过

| 输入 | 实际输出 | 判定 |
|---|---|---|
| `cat ./a.txt && cd /tmp && cat ./b.txt` | `cwd: indeterminate`，`CONDITIONAL_CD` + `UNKNOWN_CWD`，仅 `READ a.txt` known，PARTIAL | 通过 |
| `false && cd /tmp; cat ./x` | `CONDITIONAL_CD` + `UNKNOWN_CWD`，无 `../x`，PARTIAL | 通过 |
| `false \|\| cd /tmp; cat ./x` | `CONDITIONAL_CD`（"runs only when the preceding command fails"）+ `UNKNOWN_CWD`，无 `../x`，PARTIAL | 通过 |
| `cd /tmp & cat ./x` | `cwd: /tmp/ws`，`READ x`，仅 `UNSUPPORTED_OPERATOR`，PARTIAL | 通过 |
| `cd /tmp \| cat; cat ./x` | `cwd: /tmp/ws`，`READ x` + `PIPELINE_CD` + `STDIN`，PARTIAL | 通过 |
| `cd ./a && cd ./b && cat ./x.txt` | 一个 `CONDITIONAL_CD`（第二个 `cd`）+ `UNKNOWN_CWD`，PARTIAL | 通过 |

### 3. 向前扫描的修法：正确（代码 + 边界探针双重核对）

- 代码核对：`src/rules/bash.ts:412-423` 的向前扫描与
  `src/core/analyze.ts:886-897`（`deriveBashFinalCwd`）的扫描逻辑一致：
  从 `i + 1` 起，遇下一个 `command` 事件即停；遇 `operator` 事件按
  `=== "|" / === "&"` 置位后停；其余事件（`redirect`、`dynamic`、
  `unknown`）一律跳过。两层至此重新对齐。
- 边界探针（cwd `/tmp/ws`）：

| 输入 | 实际输出 | 判定 |
|---|---|---|
| `cd /tmp 2>/dev/null 1>/dev/null & cat ./x`（多重定向） | `READ x`，两个 `WRITE /dev/null`，仅 `UNSUPPORTED_OPERATOR` | 通过 |
| `cd /tmp \| cat 2>/dev/null; cat ./x`（管道后命令带重定向） | `READ x` + `PIPELINE_CD` + `STDIN` | 通过 |
| `cd /tmp; cat ./x`（无条件 cd 回归对照） | `cwd: /tmp`，`READ ../x [exact, known]`，COMPLETE | 通过：`cd` 仍应用 |
| `cd /tmp 2>/dev/null; cat ./x`（扫描停在 `;`） | `cwd: /tmp`，`READ ../x`，COMPLETE | 通过：扫描未越过 `;` 去误判 |
| `cd /tmp 2>/dev/null && cat ./x`（`&&` 前的 cd） | `cwd: /tmp`，`READ ../x`，COMPLETE | 通过 |
| `cd /tmp > out.txt \| cat; cat ./x`（重定向后接管道） | `WRITE out.txt` + `READ x` + `PIPELINE_CD` | 通过 |
| `cd /tmp 2>/dev/null`（行尾无算符） | `cwd: /tmp`，COMPLETE | 通过：无后续算符时 cd 正常应用 |
| `cat ./a && cd /tmp 2>/dev/null & cat ./x`（条件 + 后台叠加） | `READ a` + `READ x`，仅 `UNSUPPORTED_OPERATOR`，`cwd: /tmp/ws` | 通过：后台分支优先，与报告层一致 |
| `cd /tmp & cd /var; cat ./x`（P2-02 形状） | `CONDITIONAL_CD` + `UNKNOWN_CWD`，PARTIAL | 通过：与首轮一致，过度保守未变 |

### 4. P2-03 / P2-01：已收窄、已登记

- P2-03 已修：`src/core/analyze.ts:49-58` 末句现为
  “that asymmetry is closed for conditional, backgrounded, and pipelined `cd`:
  for those shapes the report now claims only what is unconditional, and the
  engine resolves only what is unconditional. It is not closed for a `cd`
  hidden inside an unmodelled construct (see the T013-FIX-03 residual below)”
  ——收窄到条件/后台/管道 `cd` 三类，并明确指向残留项。不再作全称断言。
- P2-01 未修、如实登记：`analyze.ts:60-70` “Known limitations” 新增
  “T013-FIX-03 residual (review P2-01, parser layer, follow-up)”条目，
  写明 `if` / `for` / 大括号组内的 `cd` 不发命令事件、引擎仍按旧 cwd 解析、
  须 parser 改动、超出本次范围。探针复核 `if true; then cd /tmp; fi; cat ./x`
  仍为 `cwd: indeterminate` + `READ x [exact, known]`（与首轮一致，未恶化）。
  本复审不把它当新发现，也不要求本次修掉。

### 5. 回归（亲自跑，退出码均已核对）

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run verify:oracle` | exit 0；`1277 checks, 0 failures`，60 fixtures，状态分布 `COMPLETE_WITHIN_SUBSET 37 / PARTIAL_UNKNOWN 21 / PARSE_ERROR 2` |
| 靶向测试 `npx vitest run tests/semantics/bash.test.ts tests/report/analyze.test.ts` | 260/260 通过（首轮 255/255；FIX1 新增 3 个回归样本，另 2 个来自 rebase 带入） |
| 全量 `npm test` | **985/987**，2 失败：`tests/metrics/metrics.test.ts`（§11.3 P95 超门）与 `tests/server/launch.test.ts`（60 秒内未打印 listening 行） |
| 2 失败隔离复跑 | metrics P95 仍失败（负载敏感 flake，与首轮在 base 上的复现一致）；launch 隔离通过。两项与首轮报告的 base 表现一致，无新增失败 |

FIX1 回归样本已落盘（`tests/semantics/bash.test.ts:599,631` 附近，3 个
`T013-FIX-03-FIX1 (P1-01)` 用例），覆盖后台/管道两种重定向插位形状。

### 6. 新 fail-open 排查：无新引入；新发现 1 项 P2（base 已有）

向前扫描在 `command` 事件处即停，不可能越过下一个命令事件去读取
其后的算符——`cd /tmp 2>/dev/null; cat ./x` 探针证实扫描停在 `;`、
`cd` 正确应用（见 §3）。其余探针未发现 FIX1 引入的 fail-open。

#### P2-04 · `|&` 管道内的 `cd` 被无条件应用（新发现；base 已有，parser 层；不阻塞）

- 复现输入（cwd `/tmp/ws`）：`cd /tmp |& cat; cat ./x`
- 实际输出（尖端 `8961a17`）：`cwd (after analysis): /tmp`，
  `READ ../x [exact, known] [outside workspace]`，仅 `STDIN` 一个 UNKNOWN，
  状态 PARTIAL_UNKNOWN——无 `PIPELINE_CD`。真实语义：`|&` 是管道，
  `cd` 在子 shell 运行，不应移动父 shell cwd，后续 `./x` 应为 `/tmp/ws/x`。
- 根因（parser 层）：`src/parsers/bash.ts:666-677` 的 `pipeline` 分支只对
  子节点类型 `"|"` / `"!"` 发 `operator` 事件；`|&` token 不匹配任一分支，
  不发事件。于是引擎的向前扫描与 `deriveBashFinalCwd` 都看不到管道，
  两层一致地应用了 `cd`。`next.operator === "|"` 的等值比较本身没错——
  是事件根本没产生。
- base 对照（`/tmp/p036-base-rr` worktree，`1b98460`，node_modules 符号链接）：
  同一输入输出完全相同（`cwd: /tmp`，`READ ../x` known，无 `PIPELINE_CD`），
  且 base 上 P1-01 形状仍失败（`cd /tmp 2>/dev/null & cat ./x` → `READ ../x`），
  证实 `|&` 缺口是 base 已有、FIX1 未引入、FIX1 也未修掉。
- 定级说明：按首轮对 P2-01 的定级口径（base 已有、parser 不发事件是另一层
  问题、状态仍为 PARTIAL 而非 false-COMPLETE、超出 FIX-03 任务范围）定 P2，
  不列入本次必须修。修法须改 parser（为 `|&` 发 operator 事件并扩展
  `BashOperatorEvent` 的 operator 并集，两层随之覆盖），建议另派 follow-up 任务。
  注：首轮报告“无遗漏的算符情形”的结论因此不再成立——`|&` 是当时未探到的
  算符形状；其余算符（`;`、`&&`、`||`、`&`、`|`）本复审均已探针覆盖，无遗漏。

## 必须修的条目

无。P1-01 已修、P2-03 已收窄；P2-01 / P2-04 均为 base 已有的 parser 层
残留，已登记，建议 follow-up，不阻塞本次合并。
