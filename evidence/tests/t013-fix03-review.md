# P036 T013-FIX-03 — 独立审查报告

- 审查员：独立审查员（全新会话，与施工员无关）
- 审查对象：`~/workspace/projects/P036-shellfootprint-t013-fix03`，分支 `t013-fix03`
- 施工提交：`a4c9113`（base `6d2a267`）
- 验收依据：`evidence/review/REVIEW_PACK_01.md` 之 `### T013-P0-03` 完整条目；
  `evidence/review/FIX_TASKS.md` 之 T013-FIX-03 行
- 审查日期：2026-12-01（UTC 约 06:15–06:35）
- 模型路线：Copilot–Codex 桥 `127.0.0.1:8322`，审查前 `curl /health` 为 `ok:true`
  （WorkBuddy 反代未用；审查本身未走任何模型调用，全部为本地探针与测试）

## 结论：FAIL

5 组复现全部通过、新原因码 `CONDITIONAL_CD` 确实 fail-closed、回归门禁
（typecheck、verify:oracle 1277 检查）全绿；但审查员用真实 CLI 探针发现
**一条 P1 级 fail-open：后台 `cd` 后紧跟重定向时，施工员新增的
`nextIsBackground` 守卫失效，`cd` 仍被无条件应用**，报出错误的 known 路径，
与报告 `cwd` 自相矛盾——正是 T013-P0-03 要修掉的那类缺陷，只是换了一个
触发形状。同一相邻事件前瞻缺陷也存在于管道分支（`cd … 2>/dev/null | cat`
不发 `PIPELINE_CD`，属 base 已有问题，本次修复未顺带修掉）。修法很小
（与 `deriveBashFinalCwd` 一样向前扫描、跳过重定向事件），必须修完再合。

## 改动范围核对

`git diff 6d2a267..a4c9113 --stat`：10 个文件，与任务书一致——
`src/rules/bash.ts`、`src/core/analyze.ts`（仅头注释）、
`tests/semantics/bash.test.ts`、`tests/report/analyze.test.ts` +
6 份 `evidence/tests/t013-fix03-*.log`。无超出范围的改动。

## 亲自跑的复现（真实 CLI，cwd `/tmp/ws`）

调用方式（任务书所说的“真实 CLI”）：
`node --no-warnings --experimental-transform-types bin/shellfootprint.js analyze --shell bash --cwd /tmp/ws --command '<输入>'`
（注：首次尝试漏了 `analyze` 子命令，退出码 1、无输出；补上后正常。不是产品问题。）

### 第 1 组 — `cat ./a.txt && cd /tmp && cat ./b.txt`：通过

- `status: PARTIAL_UNKNOWN`，`cwd (after analysis): indeterminate`
- unknowns：`CONDITIONAL_CD (bytes 15-17)`、`UNKNOWN_CWD (bytes 30-37)`
- effects：仅 `READ a.txt [exact, known]` 是 known；无 `../b.txt`，无 known 路径 +
  `cwd=null` 的自相矛盾。**通过。**

### 第 2 组 — `false && cd /tmp; cat ./x` 与 `false || cd /tmp; cat ./x`：通过

- 两条均为 `PARTIAL_UNKNOWN`，`CONDITIONAL_CD (bytes 9-11)` +
  `UNKNOWN_CWD (bytes 22-25)`；无 `/tmp/x`（`../x`）的 known READ。
  `||` 版原因文案正确区分（"runs only when the preceding command fails"）。
  **通过。**

### 第 3 组 — `cd /tmp & cat ./x`：通过

- `status: PARTIAL_UNKNOWN`（仅因 `UNSUPPORTED_OPERATOR (bytes 8-9)`），
  `cwd (after analysis): /tmp/ws`，`READ x [exact, known]`，无 `../x`。
  **通过。**

### 第 4 组 — 对照 `cd /tmp | cat; cat ./x`：通过（行为不变）

- `READ x [exact, known]` + `PIPELINE_CD (bytes 0-2)` + `STDIN`，
  `cwd: /tmp/ws`。**通过。**

### 第 5 组 — `cd ./a && cd ./b && cat ./x.txt`：通过

- `PARTIAL_UNKNOWN`，仅一个 `CONDITIONAL_CD (bytes 10-12)`（第二个 `cd`），
  `UNKNOWN_CWD (bytes 24-31)`；无 `a/b/x.txt` known。**通过。**
  （第一个 `cd ./a` 在行首、无条件应用，符合 `deriveBashFinalCwd`；
  链式条件 `cd` 不累积。）

### 新原因码 — `CONDITIONAL_CD` 确实 fail-closed：通过（未采信施工员说法）

- `src/core/report.ts:151-157`：`statusForUnknownReason` 对未列入
  `UNKNOWN_REASON_STATUS_TABLE` 的码一律返回 `PARTIAL_UNKNOWN`
  （`CONDITIONAL_CD` 未列入该表，表头注释 L74-79 亦明文写了非 allow-list）。
- 上述全部探针实测状态均为 `PARTIAL_UNKNOWN`。**通过。**

### 额外探针（第 6 类，fail-open / fail-closed 排查）

| 输入 | 实际输出 | 判定 |
|---|---|---|
| `cat ./a && cd /tmp; cd /var; cat ./x` | `cwd: /var`，`READ ../../var/x [exact, known]`，PARTIAL（CONDITIONAL_CD 仍在） | 通过：后接无条件绝对 `cd` 正确重置 |
| `cat ./a && cd /tmp && cd /var && cat ./x` | 两个 CONDITIONAL_CD + UNKNOWN_CWD，PARTIAL | 通过：连续条件 `cd` 各自标出 |
| `cat ./a && cd /tmp; cd -; cat ./x` | UNKNOWN_CWD（`cd -` 目标不可解）+ UNKNOWN_CWD，PARTIAL | 通过：fail-closed |
| `cat ./a && cd /tmp; cd; cat ./x` | UNKNOWN_CWD（无参 `cd` 去 HOME，不在快照）+ UNKNOWN_CWD，PARTIAL | 通过：fail-closed |
| `cat ./a && cd /tmp; cd $DIR; cat ./x` | UNRESOLVED_VARIABLE + UNKNOWN_CWD，PARTIAL | 通过：动态 `cd` fail-closed |
| `cd /tmp; cat ./a && cd /var; cat ./x` | 首个 `READ ../a` 正确（/tmp 下），其后 CONDITIONAL_CD + UNKNOWN_CWD | 通过 |
| `cat ./a; cd /tmp; cat ./x` | COMPLETE，`cwd: /tmp`，`READ ../x` | 通过：`;` 后 `cd` 无条件，正确 |
| `cd /tmp && cat ./x \| cat` | `cwd: /tmp`，`READ ../x` known，PARTIAL（仅 STDIN） | 通过：`&&` 前的 `cd` 无条件应用 |
| `cat ./a && cd /tmp \|\| cd /var; cat ./x` | 两个 CONDITIONAL_CD（`&&`/`||` 各一）+ UNKNOWN_CWD | 通过 |
| `x=$(cd /tmp); cat ./x` | `cwd: /tmp/ws`，`READ x` known，PARTIAL（ENV_ASSIGNMENT） | 通过：命令替换内 `cd` 不影响父 shell |
| `(cd /tmp); cat ./x` | `cwd: /tmp/ws`，`READ x` known，PARTIAL（UNMODELLED_NODE） | 通过：子 shell `cd` 不应用，两层一致 |
| `cd /tmp && (cd /var); cat ./x` | `cwd: /tmp`，`READ ../x` known，PARTIAL（UNMODELLED_NODE） | 通过：子 shell 内 `cd` 不覆盖无条件 `cd` |
| `false & cd /tmp` | CONDITIONAL_CD + UNSUPPORTED_OPERATOR + UNKNOWN_COMMAND，PARTIAL，cwd indeterminate | 见 P2-02（与 analyze.ts 一致，但过度保守） |
| `if true; then cd /tmp; fi; cat ./x` / `for …; do cd /tmp; done; cat ./x` / `{ cd /tmp; }; cat ./x` | `cwd: indeterminate`，但 `READ x [exact, known]`（按 /tmp/ws 解析） | 见 P2-01（base 已有残留，非本次引入） |

## Findings

### P1-01 · 后台 `cd` 后紧跟重定向时仍被应用：`cd /tmp 2>/dev/null & cat ./x` 报出假 known 路径，与报告 cwd 矛盾（必须修）

- 位置：`src/rules/bash.ts:405-408`（`nextIsBackground` 只看 `events[i + 1]`）、
  `src/rules/bash.ts:2065-2072`（`handleCd` 的后台分支依赖该值）。
- 复现输入（cwd `/tmp/ws`）：
  `cd /tmp 2>/dev/null & cat ./x`
- 实际输出：
  - `status: PARTIAL_UNKNOWN`（仅因 `UNSUPPORTED_OPERATOR`），`cwd (after analysis): /tmp/ws`
  - `READ ../x [exact, known] [outside workspace]`——即声称读 `/tmp/x`；
    真实目标是 `/tmp/ws/x`。同时 `WRITE ../out.txt` 变体
    （`cd /tmp > out.txt & cat ./x`）也一样：重定向自身的 WRITE 目标也被
    错解为 `/tmp/out.txt`。
  - 对照正确（无重定向时）：`cd /tmp & cat ./x` → `READ x`（/tmp/ws 下）。
- 影响：FIX_TASKS 的验收“后台 `cd` 不应用；报告不再出现 known 路径 +
  `cwd=null` 的自相矛盾”对这一形状未达成。状态仍是 PARTIAL（`&` 本身
  未建模），故不是 false-COMPLETE，定 P1；但 known READ 本身是错的，
  与 P0-03 所谴的缺陷同类，触发条件（`cd … 2>/dev/null &`）在真实
  agent 命令里并不罕见。
- 根因：引擎只检查紧邻的下一个事件是否为 `&`，而重定向是独立事件，
  插在 `cd` 命令事件与 `&` 算符事件之间，守卫直接失效。
  `src/core/analyze.ts:875-884` 的 `deriveBashFinalCwd` 是向前扫描、
  跳过非命令/非算符事件再判定 `nextIsBackground` 的——两层规则至此
  分叉：报告层认为后台 `cd` 不移动 cwd（故 `cwd=/tmp/ws`），引擎层
  却应用了它。
- 同根的另一形状（base 已有，本次修复应顺带修掉，同一处扫描可覆盖）：
  `cd /tmp 2>/dev/null | cat; cat ./x` → 引擎应用了管道内 `cd`
  （`READ ../x` known），且**连 `PIPELINE_CD` 都没发**（只有 `STDIN`），
  报告 `cwd=/tmp/ws`。已在 base（`6d2a267`，`/tmp/p036-base` worktree）
  上复测确认行为完全相同，属 base 已有问题；但 `nextIsPipe` 与
  `nextIsBackground` 是同一行相邻事件前瞻逻辑（`bash.ts:403-408`），
  修一处即修两处。
- 必须修：把 `nextIsPipe` / `nextIsBackground` 的判定改为与
  `deriveBashFinalCwd` 一致的向前扫描（跳过 `redirect` 等非命令/
  非算符事件，遇下一个命令事件即停），并补回归样本
  （`cd /tmp 2>/dev/null & cat ./x` 与 `cd /tmp 2>/dev/null | cat; cat ./x`）。
  注：条件分支（`lastOperator`）不受重定向影响，无需动。

### P2-01 · 残留的同类自相矛盾（base 已有，非本次引入）：if / for / 大括号组内的 `cd` 被引擎漏掉

- 位置：`src/rules/bash.ts`（引擎收不到 `negated`/未建模结构内的命令事件）；
  对照 `src/core/analyze.ts:834-845`（`unknownMayContainCurrentShellCd` →
  `markCwdUnreliable`）。
- 复现输入（cwd `/tmp/ws`）：`if true; then cd /tmp; fi; cat ./x`、
  `for i in 1; do cd /tmp; done; cat ./x`、`{ cd /tmp; }; cat ./x`
- 实际输出：三条均为 `cwd: indeterminate`，但 `READ x [exact, known]`
  （按 /tmp/ws 解析）；状态为 PARTIAL（UNMODELLED_NODE），故无
  false-COMPLETE。
- 影响：`analyze.ts` 头注释（见 P2-03）称不对称“已关闭”，对这一形状
  并不成立——引擎看不到未建模结构内的 `cd` 事件，只能按旧 cwd 解析，
  而报告层已置 null。超出 FIX-03 的任务范围（P0-03 的复现清单只含
  `&&`/`||`/`&`/后台，且 parser 不发事件是另一层问题），建议另派
  follow-up 任务，不列入本次必须修。
- 注：子 shell `(cd /tmp)` 与命令替换 `$(cd /tmp)` 不受影响——两层
  一致地不应用，探针已验证。

### P2-02 · `cmd & cd /tmp` 按条件处理：与 analyze.ts 一致，但语义上过度保守

- 位置：`src/rules/bash.ts:2073`、`src/core/analyze.ts:889-891`
  （`lastOperator === "&"` → 标 indeterminate）。
- 复现输入：`false & cd /tmp` → `CONDITIONAL_CD` + PARTIAL，cwd indeterminate。
- 说明：bash 里 `&` 只是分隔符，其后的 `cd` 实际在父 shell 无条件执行；
  两层一致地把它当成条件 `cd` 是 fail-closed 方向（多报 UNKNOWN，少报
  known），不构成 false-complete，且是 base 已有的报告层规则，
  本次修复只是把它对齐到引擎层。任务书第 5 项问“是否成立”——成立，
  与 analyze.ts 一致；若要精化需改两层共用的规则，不属本次修复范围。
  建议在 `analyze.ts` 头注释或已知局限里一句话说明此过度保守。

### P2-03 · `src/core/analyze.ts` 头注释（L41-58）措辞过度绝对

- 位置：`src/core/analyze.ts:49-58`（本次改动段落）。
- 内容本身准确：`&&`/`||`/`&` 后 `cd` 的条件性、后台 `cd` 不应用、
  两层对齐的描述，与实测一致；旧“deliberate asymmetry”段落的关闭
  也是真实的（针对 P0-03 的 5 组复现）。
- 但末句“the report now claims only what is unconditional, and the
  engine resolves only what is unconditional”按字面理解为**全部**
  情形，而 P2-01 的 if/for/大括号组形状下引擎仍按旧 cwd 把后续相对
  路径解为 known。建议把该句收窄为条件 `cd` / 后台 `cd` 的范围，
  或在“Known limitations”里加一行登记 P2-01。
- 注：`handleCd` 的处理优先级（管道 → 后接 `&` → `&&`/`||`/`&` 后 →
  无条件）与 `deriveBashFinalCwd` 一致（`analyze.ts:886-891` 的
  `lastOperator === "|" || nextIsPipe || nextIsBackground` 先行、
  再条件分支）；`;` 后的 `cd` 无条件（`lastOperator === ";"` 不命中
  任何分支）、`|` 后的 `cd` 走管道分支、命令替换/if/循环内 `cd`
  由 parser 的 unknown 事件覆盖——均已探针核对，无遗漏的算符情形。
  唯一遗漏是 P1-01 的重定向插位，不是算符覆盖问题。

## 施工员已知局限核对（任务书第 5 项）

- “`false & cd /tmp` 按条件处理”——成立，与 `analyze.ts` 一致（见 P2-02）；
  属 fail-closed 的过度保守，非缺陷。
- “无后续相对路径的纯条件 `cd` 仍报 PARTIAL_UNKNOWN”——成立且合理：
  实测 `cat ./a.txt && cd /tmp` → PARTIAL，仅一个 `CONDITIONAL_CD`，
  无后续 UNKNOWN_CWD；与 P0-06 的论证一致（cwd 已承认为 indeterminate，
  状态机必须有对应的 UNKNOWN，否则自相矛盾）。新增测试亦覆盖此例
  （`tests/semantics/bash.test.ts` "cd after && with no later path still
  fails closed"）。

## 回归（亲自跑，退出码均已核对）

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run verify:oracle` | exit 0；`1277 checks, 0 failures`，60 fixtures，状态分布与 base 一致 |
| 靶向测试 `npx vitest run tests/semantics/bash.test.ts tests/report/analyze.test.ts` | 255/255 通过 |
| 全量 `npm test`（施工提交 `a4c9113`） | **972/974**，2 失败：`tests/metrics/metrics.test.ts`（P95 pwsh 超门）与 `tests/server/launch.test.ts`（`npm run serve` 60s 内未打印 listening 行，卡在 typecheck 阶段） |
| base 对照（`6d2a267`，`/tmp/p036-base` worktree，node_modules 符号链接） | `tests/metrics/metrics.test.ts` 1 failed / 6；`tests/server/launch.test.ts` 1 failed / 1；**两项失败在 base 上同样复现**，与本次改动无关。另在施工提交上重跑 metrics 文件一次，同样 1 failed——在本 VM 上是确定性复现，不是偶发抖动 |
| 施工员证据日志 | `evidence/tests/t013-fix03-repro.log` 等 6 份日志的输出与本人探针一致 |

## 必须修的条目（FAIL 的依据）

1. **P1-01**：`nextIsPipe` / `nextIsBackground` 改为向前扫描（跳过重定向
   事件），与 `deriveBashFinalCwd` 对齐；补回归样本
   `cd /tmp 2>/dev/null & cat ./x` 与 `cd /tmp 2>/dev/null | cat; cat ./x`，
   断言后者发 `PIPELINE_CD`、前者不应用 `cd` 且后续相对路径不再报 known。

P2-01 / P2-02 / P2-03 为观察与文档建议，不阻塞本次合并，但 P2-01 建议
另派 follow-up 任务、P2-03 建议随 P1-01 的修复一并收窄注释措辞。
