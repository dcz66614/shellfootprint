# P036 T013-FIX-11 独立复审记录（FIX1 复审）

- 复审员：独立复审员（全新会话，与施工员、初审员、FIX1 施工员均无关）
- Worktree：`~/workspace/projects/P036-shellfootprint-t013-fix11-rereview`（分支 `t013-fix11-rereview`，commit `5bbc988`；施工 commit `e38dd25`，base `e345a7c`）
- 复审对象原文：`~/workspace/projects/P036-shellfootprint-t013-fix11-review/evidence/tests/t013-fix11-review.md`（结论 FAIL，F-01 P1 必须修 + F-02/F-03/F-04 P2）；`git diff e38dd25..5bbc988` 全量；`evidence/review/FIX_TASKS.md` 的 T013-FIX-11 行；`evidence/review/REVIEW_PACK_01.md` 的 P1-01、P1-04、P2-05、P2-08
- 复审日期：2026-12-01
- **结论：FIX VERIFIED — F-01 已修、F-04 已删干净、F-02/F-03 已正式登记；新发现 R-01（P2，非阻塞，见下）**

## 复审方法（亲自跑，不采信 FIX1 施工员自述）

- 逐行读完 `e38dd25..5bbc988` 的全部 diff（`src/parsers/bash.ts`、`src/core/analyze.ts`、`src/rules/bash.ts` 及 3 个测试文件），并对照源码核对关键机制（`processOperator`、`deriveBashFinalCwd`、前向扫描、`pipelineHadNetwork`、`flushPending` 空安全、`negated` 残留 grep）。
- 用复审 worktree 内已构建的 CLI 逐项复现（launcher 直跑，`--cwd /tmp/ws --format json`）：
  `node --no-warnings --experimental-transform-types bin/shellfootprint.js analyze --shell bash --cwd /tmp/ws --format json --command '<cmd>'`
  共 35 组探针：`/tmp/rereview-probes.sh`（30 组，完整输出 `/tmp/rereview-probes.log`）+ 额外 5 组（`time ! cd`、`! cd` 连续两条、绝对 cd 重置、`time cd` 对照 2 组）。每组 `!` 形均配去 `!` 对照组。
  - 环境说明：复审 worktree 本无 `node_modules`，按 FIX1 施工员对 base 对照的做法，软链了 `~/workspace/projects/P036-shellfootprint-t013-fix11/node_modules`（gitignored，不改动仓库文件）；`git status` 全程干净。
- 亲自跑：`npm run typecheck`、`npm run verify:oracle`、靶向 4 个测试文件。
- `time ! cd` 一项用 `git archive e38dd25` 解包到 `/tmp/fix11-e38dd25`（node_modules 同样软链，未动任何仓库）作修前对照。

## 已核实通过的项（附复现证据，cwd 均为 /tmp/ws）

### F-01：`!` 对算符状态透明 —— 已修，4 组形状 + `&` 腿全部与去 `!` 对照组完全一致（仅多 `UNSUPPORTED_OPERATOR`）

1. `cd /tmp && ! cd /sub; cat ./x` → cwd `null`，`UNSUPPORTED_OPERATOR @11-12` + `CONDITIONAL_CD @13-15` + `UNKNOWN_CWD @26-29`，无 READ。对照 `cd /tmp && cd /sub; cat ./x` → cwd `null` + `CONDITIONAL_CD @11-13` + `UNKNOWN_CWD @24-27`。修前（初审记录）cwd 为 `/sub`、READ `../../sub/x` 已知——已消除。
2. `false && ! cd /tmp; cat ./x` → cwd `null`，`UNKNOWN_COMMAND @0-5` + `UNSUPPORTED_OPERATOR @9-10` + `CONDITIONAL_CD @11-13` + `UNKNOWN_CWD @24-27`，无 READ。对照 `false && cd /tmp; cat ./x` 一致。修前可证错误的 false-known（cwd `/tmp`、READ `../x`）已消除。
3. `cd /tmp || ! cd /sub; cat ./x` → cwd `null`，`UNSUPPORTED_OPERATOR @11-12` + `CONDITIONAL_CD @13-15` + `UNKNOWN_CWD @26-29`。对照 `cd /tmp || cd /sub; cat ./x` 一致。
4. `cat ./a.txt | ! cd /tmp; cat ./x` → cwd `/tmp/ws`，`READ a.txt @4-11` + `READ x @29-32` + `EXEC cat` ×2 + `UNSUPPORTED_OPERATOR @14-15` + `PIPELINE_CD @16-18`。对照 `cat ./a.txt | cd /tmp; cat ./x` → cwd `/tmp/ws` + `PIPELINE_CD @14-16`，READ 目标一致（`./x` 对输入 cwd 解析）。
5. `&` 腿：`cd /tmp & ! cd /sub; cat ./x` → cwd `null`，`UNSUPPORTED_OPERATOR @8-9` + `UNSUPPORTED_OPERATOR @10-11` + `CONDITIONAL_CD @12-14` + `UNKNOWN_CWD @25-28`，与 plain 对照 `cd /tmp & cd /sub; cat ./x`（`CONDITIONAL_CD @10-12` + `UNKNOWN_CWD @23-26`）一致——按 FIX1 日志与 `processOperator` 的 `!` 分支注释的保守裁决，不悄悄留例外。

额外边界（自构，均通过）：

- `false || ! cd /tmp; cat ./x` → cwd `null` + `CONDITIONAL_CD @11-13` + `UNKNOWN_CWD @24-27`，与 plain 对照一致（工具不对 `false` 常量求值，两边同为保守的 CONDITIONAL_CD，FIX1 日志已明说）。
- `! cd /tmp && cat ./x` → cwd `/tmp`，`READ ../x`（无条件 `! cd` 仍应用，P1-04 未回退）。
- `cd /tmp && ! cd /sub && cat ./x` → cwd `null` + `CONDITIONAL_CD @13-15` + `UNKNOWN_CWD @28-31`（后一个 `&&` 不复活被条件化的 cd）。
- `echo hi | ! cd /tmp | cat ./x` → cwd `/tmp/ws` + `PIPELINE_CD @12-14` + `READ x @26-29`，与 plain 对照 `echo hi | cd /tmp | cat ./x` 一致（管道中段的 `! cd` 同样正确）。
- `! cd /tmp; ! cd /sub; cat ./x` → cwd `/sub`，`READ ../../sub/x`（连续两条无条件 `! cd` 依次应用）。
- `cd /tmp && ! cd /sub; cd /etc; cat ./x` → cwd `/etc`，`READ ../../etc/x`，`CONDITIONAL_CD` 仍在（后一个绝对 cd 正确重置 cwd）。

### P1-04：无条件位置的 `! cd` 仍应用 —— 通过（无回退）

- `! cd /tmp; cat ./x` → cwd `/tmp`，`READ ../x @15-18`，`UNSUPPORTED_OPERATOR @0-1`。
- `cd /tmp; ! cd /sub; cat ./x` → cwd `/sub`，`READ ../../sub/x @24-27`（`;` 后的 `! cd` 无条件）。
- `! cd /tmp & cat ./x` → cwd `/tmp/ws`（后台 cd 不应用）；`! cd /tmp | cat ./x` → cwd `/tmp/ws` + `PIPELINE_CD @2-4`。

### P1-01：续行合并 —— 通过（保持）

- `cat foo\<LF>bar.txt` → `COMPLETE_WITHIN_SUBSET`，`READ foobar.txt @4-16`，`EXEC cat`。
- 对照（无反斜杠的 `cat foo<LF>bar.txt`）→ `READ foo` + `UNKNOWN_COMMAND @8-15`，两词形未误合并。

### P2-08：`!` 内层命令效果保留 —— 通过（保持）

- `! cat ./a.txt` → `READ a.txt @6-13` + `EXEC cat @2-5` + `UNSUPPORTED_OPERATOR @0-1`。
- `! cat ./a.txt | wc -l` → cat 得 READ/EXEC，wc 为普通 `EXEC`（+ 既存 `STDIN` UNKNOWN），否定不泄漏。

### P2-05：`$(...)` 原因码 —— 通过（保持）

- `$(rm -rf ./x)` → `PARTIAL_UNKNOWN` + `COMMAND_SUBSTITUTION @0-13`，无 READ。
- `` `rm -rf ./x` `` → `BACKTICK_SUBSTITUTION @0-12`；`$(echo hi) > ./out.txt` → `WRITE out.txt` + `COMMAND_SUBSTITUTION @0-10`。

### F-04：`negated` 标志删除干净 —— 已核实

- `grep -rn "\.negated\|negated:" src/ tests/` → 零命中；`grep -rn "negated" src/` 仅剩注释文字与 `negated_command` 节点类型名，无任何 `.negated` 读取或置位。
- 测试侧三处 parser 钉点改 pin `not.toHaveProperty("negated")`（锁定删除），另补 `cd /tmp && ! cd /sub; cat ./x` 的 operator 顺序钉点 `["&&", "!", ";"]`。
- `src/rules/bash.ts:1198-1205` 注释中“real (negated) command event”一句是 FIX-11 遗留措辞（与 FIX1 改的 analyze.ts 注释措辞已统一为 plain 的做法不一致），仅注释文字，无行为影响——记为观察，不定级。

### F-02 / F-03：正式登记 —— 已核实

- F-02：`evidence/tests/t013-fix11-fix1.log`“已知局限”一节有正式登记；`src/parsers/bash.ts` 的 `mergeContinuedWords` 注释已由“registered follow-up”改为指向该日志的 F-02 登记。行为未变（不在 FIX-11 验收范围，属既存）。
- F-03：同一日志“已知局限”一节有正式登记；`src/parsers/bash.ts` 的 `negated_command` 注释已加指向该日志的说明。亲自复现：`! ! cat ./a.txt` → `PARTIAL_UNKNOWN` + `UNSUPPORTED_OPERATOR @0-1` + `UNKNOWN_COMMAND @2-3`，零 READ/EXEC——fail-closed，与登记一致。

### Diff 逐行核对（两层透明 + 无漏掉的算符状态字段）

- `src/rules/bash.ts` `processOperator`：`!` 不更新 `lastOperator`；`!` 分支只做 `flushPending()` + 报 `UNSUPPORTED_OPERATOR`，不碰 `prevWasPipe` / `lastPipeSpan` / `pipelineHadNetwork`。`lastOperator` 的唯一读点是 `handleCd`（:2256）；`prevWasPipe` / `lastPipeSpan` 的读点是 `inPipeline` 判定（:820）与 PIPED_INTERPRETER span 拼接（:986-1022）——四字段全覆盖，无遗漏。
  - `pipelineHadNetwork` 的处理已亲自验证：`curl https://example.com | ! python3` → `NETWORK` + `EXEC python3` + `UNSUPPORTED_OPERATOR @27-28` + `PIPED_INTERPRETER @25-36`，与 plain 对照 `curl https://example.com | python3`（`PIPED_INTERPRETER @25-34`）一致——`!` 未清管道网络状态。
  - `flushPending()`（:727-729）`pending === null` 时直接返回；`!` 到达时 pending 恒为 null（分隔符总在 `!` 之前），该调用是防御性 no-op，无行为影响。
- `src/core/analyze.ts` `deriveBashFinalCwd`：operator 事件为 `!` 时不更新 `lastOperator`，与引擎层一致；`lastOperator` 在该函数的读点仅两处（:864 管道/后台判定、:872 `&&`/`||`/`&` 判定），均被 `!` 透明覆盖。
- 前向扫描（`nextIsPipe` / `nextIsBackground`，`rules/bash.ts:490-501` 与 `analyze.ts:853-864`）未动——核对成立：扫描在命令事件之后找第一个算符事件即 break；`!` 在语法上恒位于其命令之前（`negated_command` = `!` + 命令），不可能成为命令事件之后的第一个算符事件，故扫描不可能先撞上 `!`。
- `src/parsers/bash.ts`：`negated` 字段、`buildCommand` / `visit` 的 `negated` 参数透传全部删除；`negated_command` 注释已重写，旧错误论断（“never CONDITIONAL_CD”）已更正为“与去掉 `!` 的同一 cd 完全一致”，并写明两层透明规则位置与 F-03 登记指针。
- 改动文件清单干净：`git diff e38dd25..5bbc988 --name-only` 仅 `evidence/tests/t013-fix11-fix1*`（10 个日志/脚本）、`src/core/analyze.ts`、`src/parsers/bash.ts`、`src/rules/bash.ts`、`tests/parser/bash.test.ts`、`tests/report/analyze.test.ts`、`tests/semantics/bash.test.ts`。禁碰项未动：fixtures/commands、fixtures/expected、fixtures/ORACLE_INDEX.md、package-lock.json、evidence/s0/、METRICS_REPORT.md。

### 回归钉点覆盖 —— 已核实

- F-01：语义测试 5 组（`&&` / `false &&` / `||` / `|` / `&`）+ parser 测试 1 组（operator 顺序 `["&&", "!", ";"]`）+ report cwd 钉点 4 行（`&&` / `||` / `&` 为 null，管道为原 cwd）——4 组形状 + `&` 腿 + 对照组全覆盖。
- 靶向测试由 FIX-11 审查时的 432 增至 442（新增 10 个 FIX1 钉点），亲自跑 442 passed。

## 发现

### R-01（P2，新发现，非阻塞）：`time ! cd /tmp` 丢失 cd（`time` 前缀 + `!` 组合缺口）

- 复现（`--cwd /tmp/ws`）：`time ! cd /tmp; cat ./x` → cwd `/tmp/ws`，`PARTIAL_UNKNOWN` + `UNKNOWN_COMMAND @5-6`（span 恰为 `!`）+ `READ x @20-23`（按未变的 cwd 解析）。真实 bash：`time` 只计时，`! cd /tmp` 在当前 shell 执行，cwd 应为 `/tmp`，`./x` 应为 `/tmp/x`。
- 对照：plain `time cd /tmp; cat ./x` → cwd `/tmp`，`COMPLETE_WITHIN_SUBSET`，`READ ../x`——`time` 前缀本身已被 FIX-04 建模，唯独 `time` + `!` 组合丢 cd。
- 定级 P2、非阻塞的理由：① 修前对照已证实既存——同一探针在 `e38dd25` 解包（`/tmp/fix11-e38dd25`，`git archive` 导出，未动任何仓库）上输出逐字节相同（cwd `/tmp/ws` + `UNKNOWN_COMMAND @5-6` + `READ x @20-23`），不是 FIX1 引入的回归；② 触发需 `time` 与 `!` 同时出现，罕见；③ 状态保持 `PARTIAL_UNKNOWN`（fail-closed 方向），无 false-COMPLETE；④ 不在 FIX-11 验收范围（卡片只要求 `negated_command` 递归与 `!` 透明）与 FIX1 任务范围（F-01/F-04/F-02/F-03 登记）内。建议登记为已知局限（`time` 前缀处理不递归进 `negated_command`），不随本次合并修。
- 注：READ 目标与报告 cwd 在此用例中自洽（都按 `/tmp/ws`），但两者共同偏离真实值——与 P1-04 原案同类但更弱（P1-04 是两层互不一致；此处是一致地错，且有 PARTIAL_UNKNOWN 兜底）。

## 验收命令与结果（亲自跑）

- `npm run typecheck` → exit 0。
- `npm run verify:oracle` → exit 0，`1277 checks, 0 failures`，PASS（60 fixtures；COMPLETE_WITHIN_SUBSET 37 / PARTIAL_UNKNOWN 21 / PARSE_ERROR 2）。
- `npx vitest run tests/parser/bash.test.ts tests/semantics/bash.test.ts tests/report/analyze.test.ts tests/adversarial/adversarial.test.ts` → exit 0，4 文件，442 passed，0 failed。
- CLI 探针：`/tmp/rereview-probes.sh`（30 组）+ 额外 5 组，全部亲自跑，关键输出见上；完整输出 `/tmp/rereview-probes.log`。
- 未跑全量 `vitest run`：靶向 4 文件 + oracle 已覆盖 FIX1 全部改动面；全量已知的 2 项既存 flake（metrics §11.3 P95、server launch）在 FIX1 日志里已有 base 对照，与本次改动无关，不重复跑。

## 结论

**FIX VERIFIED** — F-01（P1）已按初审要求修好：两层算符状态对 `!` 透明，4 组形状 + `&` 腿 + 自构边界探针全部与去 `!` 对照组一致，无条件位置的 `! cd` 仍应用；F-04 的 `negated` 标志删除干净、无残留引用；F-02/F-03 已在 `evidence/tests/t013-fix11-fix1.log` 的已知局限一节正式登记且代码注释指向该登记；回归钉点覆盖 4 组形状 + 对照组；typecheck / oracle（1277/0）/ 靶向测试（442 passed）全绿。唯一新发现 R-01（P2）是修前既存的 `time` + `!` 组合缺口，建议登记、不阻塞合并。
