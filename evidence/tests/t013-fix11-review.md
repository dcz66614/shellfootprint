# P036 T013-FIX-11 独立审查记录

- 审查员：独立审查员（全新会话，与施工员及之前所有任务无关）
- Worktree：`~/workspace/projects/P036-shellfootprint-t013-fix11-review`（分支 `t013-fix11-review`，commit `e38dd25`，base `e345a7c`）
- 审查对象原文：`evidence/review/FIX_TASKS.md` 的 T013-FIX-11 行；`evidence/review/REVIEW_PACK_01.md` 的 P1-01、P1-04、P2-05、P2-08；`git diff e345a7c..e38dd25` 全量
- 审查日期：2026-12-01
- **结论：FAIL — F-01（P1）必须修后复审**

## 审查方法（亲自跑，不采信施工员自述）

- 逐行读完 `e345a7c..e38dd25` 的全部 diff（`src/parsers/bash.ts`、`src/core/analyze.ts`、`src/rules/bash.ts` 及 4 个测试文件），并对照源码核对关键机制。
- 用 worktree 内已构建的 CLI 逐项复现（直接跑 launcher，不走 npm banner）：
  `node --no-warnings --experimental-transform-types bin/shellfootprint.js analyze --shell bash --cwd /tmp/ws --format json --command '<cmd>'`
  共 32 组探针：`/tmp/fix11-probes.sh`（22 组）+ `/tmp/fix11-probes2.sh`（8 组）+ `&` 对照 2 组。
- 亲自跑：`npm run typecheck`、`npm run verify:oracle`、靶向 4 个测试文件、全量 `vitest run`。

## 已核实通过的项（附复现证据，cwd 均为 /tmp/ws）

### P1-01：续行合并（word + word）——通过

- `cat foo\<LF>bar.txt` → `COMPLETE_WITHIN_SUBSET`，`READ foobar.txt @4-16`，`EXEC cat`，0 unknowns。
- 三重续行 `cat foo\<LF>ba\<LF>r.txt` → `READ foobar.txt @4-18`。
- 命令名拆分 `ca\<LF>t ./x` → `EXEC cat @0-5`，`READ x @6-9`，COMPLETE；多段拆分 `c\<LF>a\<LF>t ./x` → `EXEC cat @0-7`，链式折叠正确。
- cd 目标续行 `cd /tm\<LF>p; cat ./x` → cwd `/tmp`，`READ ../x` known，COMPLETE。
- 边界正确：`cat foo\<LF> bar.txt`（续行后有空格）仍为两 READ（`foo @4-7` + `bar.txt @10-17`）；CRLF 间隙 `cat foo\<CR><LF>bar.txt` 不合并（两 READ），符合“恰 2 字节 `\\\n`”的判定。

### P1-04：无条件位置的 `! cd` 照常移动 cwd ——通过

- `! cd /tmp; cat ./x` → cwd `/tmp`，`READ ../x` [exact, known]，`UNSUPPORTED_OPERATOR @0-1`，`PARTIAL_UNKNOWN`。READ 目标与报告 cwd 一致，无 P0-03 类自相矛盾。
- `! cd ./sub` → cwd `/tmp/ws/sub`，与翻转后的钉点一致。
- `! cd /tmp && cat ./x` → cwd `/tmp`（cd 本身无条件，正确）；`! cd /tmp & cat ./x` → cwd 保持 `/tmp/ws`（后台 cd 不应用）；`! cd /tmp | cat ./x` → `PIPELINE_CD`，cwd 不变。

### P2-08：`!` 内层命令的效果保留，且否定不泄漏 ——通过

- `! cat ./a.txt` → `READ a.txt @6-13` + `EXEC cat @2-5` + `UNSUPPORTED_OPERATOR @0-1`，与翻转后的 ADV-B10b 及语义测试一致。
- `! cat ./a.txt | wc -l` → cat 得 READ/EXEC，wc 为普通 `EXEC`（parser 测试 + CLI 均证实否定只作用于 cat；wc 的 `STDIN` UNKNOWN 为既存行为）。
- `! nosuchcmd ./a.txt` → `UNSUPPORTED_OPERATOR @0-1` + `UNKNOWN_COMMAND @2-11`，fail-closed。

### P2-05：`$(...)` 作整条语句时原因码为 COMMAND_SUBSTITUTION ——通过

- `$(rm -rf ./x)` → `PARTIAL_UNKNOWN` + `COMMAND_SUBSTITUTION @0-13`，无 READ。
- `` `rm -rf ./x` `` → `BACKTICK_SUBSTITUTION @0-12`；`<(rm ./x)` → `PROCESS_SUBSTITUTION @0-9`。
- 混合名 `$(echo hi)y ./a.txt` → `UNKNOWN_COMMAND @0-11`（与施工注释“混合名保持旧行为”一致）。
- `$(echo hi) > ./out.txt` → `WRITE out.txt` + `COMMAND_SUBSTITUTION @0-10`（重定向仍建模）；`$(echo hi) ./a.txt` → 仅 `COMMAND_SUBSTITUTION`，无 READ（fail-closed）。

### 其他已核实的边界

- 空 `!`、空 `!;` → `PARSE_ERROR`，cwd null，零效果（bash 本身视为空语法错误，fail-closed）。
- 翻转的钉点与新语义一致：ADV-B10b、语义测试两处、`tests/report/analyze.test.ts` 的 negated-cd pin（`/tmp/ws/sub` 由 CLI 亲自复现；BASH_CWD 版由靶向测试通过证实）。
- 死代码清理确为清理：`analyze.ts` 移除 `negated_command`——全部 32 组探针输出中再无该 nodeType 的 unknown 事件；`rules/bash.ts` 旧分支删除后落入通用 `UNMODELLED_NODE`（fail-closed）。
- Diff 逐行核对：`isLineContinuationGap`（bash.ts:487）只认间隙恰 2 字节且文本恰为 `\\\n`；`mergeContinuedWords`（:520）`i -= 1` 链式折叠正确；命令名折叠（:607）只折一个前导 word 且要求 name 非 null；P2-05 单子节点判定（`namedChildren(child).length === 1`）覆盖 `command_substitution`/`process_substitution`（backtick 同属前者）。

## 发现

### F-01（P1，必须修）：`!` 事件遮住前面的 `&&`/`||`/`|`，使条件/管道位置的 `! cd` 被无条件应用

根因：两层的算符状态跟踪都把 `!` 当成普通算符，覆盖掉前一个算符——

- `src/rules/bash.ts:1221`（`processOperator`）：`this.lastOperator = event.operator`，`!` 覆盖 `&&`/`||`；`:1239-1249` 的 `case "&": case "!":` 清 `prevWasPipe`/`lastPipeSpan`，`!` 覆盖 `|`。
- `src/core/analyze.ts:798`（`deriveBashFinalCwd`）：`lastOperator = event.operator`，同款覆盖。报告层与引擎层同时错、彼此一致，所以无自相矛盾，但都与真实语义不符。

施工注释（`src/parsers/bash.ts:824-827`）称“negated cd 因此像普通 cd 一样移动 cwd（never CONDITIONAL_CD：`!` 把 lastOperator 置为 `"!"`，不在 `&&`/`||`/`&` 条件集合里）”——该论断只在 `! cd` 本身处于无条件位置时成立；`!` 前还有条件算符时不成立。

复现（`--cwd /tmp/ws`，`--format json`）：

1. `cd /tmp && ! cd /sub; cat ./x` → cwd `/sub`，`READ ../../sub/x` [exact, known]，unknowns 仅 `UNSUPPORTED_OPERATOR @11-12`，无 `CONDITIONAL_CD`。真实：`! cd /sub` 只在 `cd /tmp` 成功时运行，cwd 应为 indeterminate。对照（去掉 `!`）：`cd /tmp && cd /sub; cat ./x` → cwd `null` + `CONDITIONAL_CD @11-13` + `UNKNOWN_CWD @24-27`——P0-03 的既有正确行为，`!` 使其失效。
2. `false && ! cd /tmp; cat ./x` → cwd `/tmp`，`READ ../x` [exact, known]。真实：`false` 恒失败，`&&` 短路，`! cd /tmp` 绝不可能运行——可证错误的 false-known。
3. `cd /tmp || ! cd /sub; cat ./x` → cwd `/sub`，`READ ../../sub/x` [exact, known]，无 `CONDITIONAL_CD`。真实：`||` 分支是否运行取决于前一 cd 是否成功，静态不可知，应为 `CONDITIONAL_CD`。（`false || ! cd /tmp` 本身是对的——false 失败故分支必运行；但 `cd /tmp || ...` 的成功分支被 `!` 掩盖。）
4. `cat ./a.txt | ! cd /tmp; cat ./x` → cwd `/tmp`，`READ ../x` [exact, known]，无 `PIPELINE_CD`。真实：管道内的 cd 在子 shell 运行，父 shell cwd 应保持 `/tmp/ws`，`./x` 应为 `/tmp/ws/x`。对照：`! cd /tmp | cat ./x`（cd 在管道左侧）正确报 `PIPELINE_CD`——只有 `!` 夹在 `|` 与 cd 之间时失效。

定级 P1（非 P0）：状态仍为 `PARTIAL_UNKNOWN`（`!` 本身已报），无 false-COMPLETE；触发需 `! cd` 处于条件/管道位置，较罕见；引擎与报告一致，无自相矛盾。但属于 P0-03 同类 false-known，且是本次修复新引入的（修前整个 `negated_command` 为 unknown，cd 根本不应用），施工核心论断有误，须修后复审。

必须修：`!` 对算符状态应透明——`processOperator` 与 `deriveBashFinalCwd` 收到 `!` 时不覆盖 `lastOperator`（及其等价物）；引擎收到 `!` 时不清 `prevWasPipe`/`lastPipeSpan`；即 `! cd` 的条件/管道/后台判定与去掉 `!` 的同一 cd 完全一致。并补回归钉点：上述 4 组探针形状 + 对照组（plain `&& cd` 仍为 `CONDITIONAL_CD`）。

补充说明（`&` 腿）：`cd /tmp & ! cd /sub; cat ./x` → cwd `/sub`，而 plain 对照 `cd /tmp & cd /sub` → cwd `null` + `CONDITIONAL_CD`。按真实 bash，前台的 `! cd /sub` 在后台任务启动后无条件运行，cwd=`/sub` 是对的；`!` 版反而比 plain 版更准，与代码库对 `&` 后 cd 的保守处理（`CONDITIONAL_CD`）不一致，但不是 soundness 漏洞。修 F-01 时如统一按“`!` 透明”处理，`& ! cd` 会回到与 plain 一致的 `CONDITIONAL_CD`（保守、与代码库现有规则一致）；如认为应保留真实语义，需另行裁决并记入注释/ADR——不要悄悄留一个例外。

### F-02（P2）：续行切在引号/变量一半时不合并

- `cat foo\<LF>"bar".txt` → `COMPLETE_WITHIN_SUBSET`，`READ foo` + `READ bar.txt`（各 exact/known）。真实 bash：`\<LF>` 删除后是单个词 `foobar.txt`，只读一个文件。工具以 COMPLETE 断言读了两个并不存在的文件（over-claim），漏了真实目标。
- `ca\<LF>"t" ./x` → `PARTIAL_UNKNOWN` + `UNKNOWN_COMMAND @0-2`，零 READ。真实：`cat ./x`。Fail-closed 方向。
- `cat foo\<LF>$V` → `READ foo` + `UNRESOLVED_VARIABLE`（$V 未合并，fail-closed）。
- 施工注释（bash.ts:514-519）称“仅 plain word 合并……是已登记的 follow-up，不悄悄粘合”，但全仓库只在该注释里出现一次“registered follow-up”，未见于验收日志或延期文件。属既存行为（修前同样两词），不在 FIX-11 验收范围（卡片只要求 word 间合并），定 P2：修 F-01 时不强制同批，但须把该 follow-up 记入正式延期记录（或补 word+string/concatenation 合并）。

### F-03（P2）：嵌套否定 `! ! cat ./a.txt` 丢失内层命令

→ `PARTIAL_UNKNOWN` + `UNSUPPORTED_OPERATOR @0-1` + `UNKNOWN_COMMAND @2-3`（文案“`!` is not in the known command catalogue”），零 READ/EXEC。真实读 `a.txt`。Fail-closed（少报、无 false-known），触发罕见。P2，登记即可。

### F-04（P2，观察）：`negated` 标志无消费方

grep 全 `src/`：除 `parsers/bash.ts` 置位（`:540` 参数、`:630` 展开）外，无任何 `.negated` 读取。`negated:true` 目前只是 parser 事件上的元数据；本次修复的机制实际走 `!` 算符事件 + 正常命令路径，不依赖该标志。无行为影响；如后续无消费计划，可保留作 parser 输出信息或在复审时说明。

### 观察（不定级）

- CRLF 间隙：`cat foo\<CR><LF>bar.txt` → 两 READ，不合并——符合 2 字节判定；两词形本身为 tree-sitter 既存行为，非本次回归。

## 验收命令与结果（亲自跑）

- `npm run typecheck` → exit 0。
- `npm run verify:oracle` → `1277 checks, 0 failures`，PASS。
- `npx vitest run tests/parser/bash.test.ts tests/semantics/bash.test.ts tests/report/analyze.test.ts tests/adversarial/adversarial.test.ts` → 4 文件，432 passed，0 failed。
- 全量 `npx vitest run` → 1070 passed / 2 failed（1072），失败为 `tests/metrics/metrics.test.ts` §11.3 P95（994.8ms > 300ms 门禁）与 `tests/server/launch.test.ts`（60 秒内未打出 listening 行，卡在 `tsc --noEmit`）。两者均与 FIX-11 无关，证据：① 施工员自己的全量日志（`evidence/tests/t013-fix11-full-test.log`）就是同样的 2 失败、1070/1072；② 我在 base commit `e345a7c` 的干净解包（`/tmp/fix11-base-check`，`git archive` 导出，未动任何仓库）上重跑 P95 测试，同样失败（pwsh P95=601.6ms > 300ms；bash 267.7ms）；③ 8 KiB 探针命令本身不含任何 `\\\n` 续行与否定，FIX-11 的新代码路径根本不会触发；④ 本 VM 当下极慢——单次 `npm run typecheck` 实测约 140 秒，launch 测试 60 秒预算在算术上就不可能通过。两项均为既存负载敏感 flake（与 FIX-05/FIX-06 审查记录的同一对 flake）。
- CLI 探针：`/tmp/fix11-probes.sh`（22 组）+ `/tmp/fix11-probes2.sh`（8 组）+ `&` 对照 2 组，全部亲自跑，关键输出见上。

## 结论

**FAIL** — F-01（P1）必须修后复审。P1-01、P1-04（无条件位置）、P2-05、P2-08 四项验收均已亲自复现通过，钉点翻转一致，typecheck / oracle / 靶向测试全绿；但 `!` 遮住条件/管道算符导致的新 false-known（`&&`/`||`/`|` 位置的 `! cd` 被无条件应用，`false && ! cd` 可证错误）是本次修复引入的 P0-03 同类漏洞，阻塞合并。
