# T013-FIX-04 独立审查记录

- 审查对象：commit `e285a9a`（分支 `t013-fix04`，rebase 到 main `909d0fd`）
- 审查 worktree：`~/workspace/projects/P036-shellfootprint-t013-fix04-review`（从 `e285a9a` 新建 detached，施工 worktree 未动）
- 审查员：独立审查员（全新会话，与施工会话无关；只审查，不修代码、不合并）
- 日期：2026-12-01 ~06:35 UTC
- 审查依据：`evidence/review/FIX_TASKS.md` 的 T013-FIX-04 行；`evidence/review/REVIEW_PACK_01.md` 的 P0-04、P1-05、P2-09 条目；`git diff 909d0fd..e285a9a`

## 结论：FIX VERIFIED

无 P0、无 P1。P0-04、P1-05、P2-09 的全部复现输入均已关闭；两层（`analyze.ts` 顶层 cwd 扫描与 `rules/bash.ts` 引擎）现复用同一份 `resolveBashCommandName`，判定一致。附 2 条 P2（见 §7），均不阻塞。

## 1. 任务验收逐项核对

| 验收项 | 结果 |
|---|---|
| 引擎真正复用同一份归一化逻辑（非复制） | ✅ 通过。`src/rules/bash.ts:92,706` import 并调用 `src/core/bashCommandName.ts` 的 `resolveBashCommandName`；`src/core/analyze.ts:77-80,752` 调用同一函数。仓库内无第二份实现（grep 仅两处调用点 + 模块本身）。 |
| `/usr/bin/cd` 不应用 | ✅ 通过。探针 R1/R10：PARTIAL_UNKNOWN，`UNKNOWN_COMMAND`，finalCwd 保持 workspace，`cat ./x` 按 workspace 解析为 `READ x`（非 `/tmp/x`）。 |
| `builtin` / `"cd"` / `\cd` / `command` / `time` 前缀与引号命令名两层判定一致 | ✅ 通过。探针 R2–R8、R11–R12、B2、B3、B7、B8、B12、B14：引擎与顶层一致应用（finalCwd 与 READ 目标一致，无自相矛盾）。 |
| `command -v` 被拒绝误认 | ✅ 通过。探针 R9/B9：`command -v cd` / `command -v cat` 均 PARTIAL_UNKNOWN，`UNKNOWN_COMMAND 0-7`，cwd 不动；B9 中 `cat` 的 READ 正确丢失（`command -v cat` 本就不执行 cat）。 |

## 2. 共享模块抽取核对（`src/core/bashCommandName.ts` 新建，135 行）

- `bashArgText`、`normalizeBashWord` 与 base `909d0fd` 的 `analyze.ts` 内版本**逐字一致**（python difflib 比对，仅 `function` → `export function` 差别）。
- `resolveBashCommandName` 与旧版的唯一差别是新增 `nameSpan` 返回字段：初始取 `event.nameSpan`，每剥一层前缀就更新为被剥后词的 span；其余逻辑（引号归一化、剥 `command`/`builtin`/`time`、只跳 `-p`/`--`、遇其他 flag 停剥、含 `/` 即外部）逐行一致，无走样。
- `analyze.ts` 其余调用点：`tokenizeBashFragment` 的 `norm`（L450）仍用 `normalizeBashWord`，行为不变；`deriveFinalCwd`（L752 用 `resolved.name`/`resolved.args`，L807 用 `bashArgText`）只取 name/args，忽略新增的 `nameSpan`，正确。
- 循环 import：无。`core/bashCommandName.ts` 只从 `parsers/bash.ts` 与 `core/types.ts` 做 **type-only import**（编译后擦除），不经过 `analyze.ts`；`rules/bash.ts → core/bashCommandName.ts` 为单向依赖。

## 3. 守卫集 BUILTIN_WORDS 核对（`src/rules/bash.ts:192-198`）

引擎 switch 里有 builtin 语义的 case：`cd`（L772）、`echo`/`printf`/`pwd`（L775-777）、`eval`（L780）——**5 个全在集里**。漏掉的后果是路径形 builtin 会落进 builtin case（如旧 `baseName` 行径），现守卫（L751）将其拦去 `UNKNOWN_COMMAND`，fail-closed。

- `env`（L763 自有 case，只发 `ENV_COMMAND` UNKNOWN）不在集里：合理——`/usr/bin/env …` 走 `env` case 仍是 UNKNOWN，无误建模。
- `command`/`builtin`/`time` 在 switch 里无 case：解析后无可剥词时（如裸 `command`）落 default → `UNKNOWN_COMMAND`，合理。
- `source`/`.` 在引擎 switch 里无 case（落 default → `UNKNOWN_COMMAND`），而 `analyze.ts` 顶层将其标 cwd 不可靠：两层都是 fail-closed 方向，无矛盾。

## 4. nameSpan 改动核对

- `time cat ./a.txt`：EXEC span 5-8（`cat` 的词，非 `time` 的 0-4）✅。
- `command /usr/bin/cd /tmp; cat ./x`：UNKNOWN span 8-19（`/usr/bin/cd` 的词，非 `command` 的 0-7）✅。
- `/usr/bin/cat ./a.txt`：EXEC span 0-12（整条路径词）✅；`"cat" ./a.txt`：EXEC span 0-5（含引号，沿用 parser 的 nameSpan，与 P2-09 原条目“span 含引号”一致）✅。
- 未发现 span 指到错误词的情况。

## 5. 回归测试核对（`tests/semantics/bash.test.ts`，新增 14 个 `it`）

14 个新测试的期望值已逐条按输入字符串手工重算偏移（status/效果/span/OUT 标志），**全部正确**，与 CLI 探针实测一致（见 §6；注：测试里 `READ ../../../tmp/x` 的 `../` 层数取决于测试 cwd 深度，审查 worktree 下实测为 `../../../../../tmp/x`，系 cwd 不同所致，非错误）。新测试块内无 `&&` 断言——未把 `&&` 条件 cd 的行为 pin 死（FIX-03 领地），✅。

## 6. CLI 探针记录（审查 worktree，`node bin/shellfootprint.js analyze --shell bash --command … --format json`；cwd = 审查 worktree）

### 6.1 审查包复现输入（P0-04 / P1-05 / P2-09）

| # | 输入 | 状态 | finalCwd | 效果（kind target span）/ unknowns |
|---|---|---|---|---|
| R1 P0-04 | `/usr/bin/cd /tmp; cat ./x` | PARTIAL_UNKNOWN | workspace | READ x 22-25, EXEC cat 18-21, UNKNOWN 0-11 / UNKNOWN_COMMAND 0-11 |
| R2 | `builtin cd /tmp; cat ./x` | COMPLETE_WITHIN_SUBSET | /tmp | READ ../../../../../tmp/x 21-24 OUT, EXEC cat 17-20 |
| R3 | `"cd" /tmp; cat ./x` | COMPLETE_WITHIN_SUBSET | /tmp | READ …/tmp/x 15-18 OUT, EXEC cat 11-14 |
| R4 | `\cd /tmp; cat ./x` | COMPLETE_WITHIN_SUBSET | /tmp | READ …/tmp/x 14-17 OUT, EXEC cat 10-13 |
| R5 | `time cat ./a.txt` | COMPLETE_WITHIN_SUBSET | workspace | READ a.txt 9-16, EXEC cat 5-8 |
| R6 P2-09 | `"cat" ./a.txt` | COMPLETE_WITHIN_SUBSET | workspace | READ a.txt 6-13, EXEC cat 0-5 |
| R7 | `"cd" ./sub && cat ./a.txt` | COMPLETE_WITHIN_SUBSET | workspace/sub | READ sub/a.txt 18-25, EXEC cat 14-17 |
| R8 | `command cd ./sub && cat ./a.txt` | COMPLETE_WITHIN_SUBSET | workspace/sub | READ sub/a.txt 24-31, EXEC cat 20-23 |
| R9 | `command -v cd; cat ./x` | PARTIAL_UNKNOWN | workspace | READ x 19-22, EXEC cat 15-18, UNKNOWN 0-7 / UNKNOWN_COMMAND 0-7 |
| R10 P0-04 | `command /usr/bin/cd /tmp; cat ./x` | PARTIAL_UNKNOWN | workspace | READ x 30-33, EXEC cat 26-29, UNKNOWN 8-19 / UNKNOWN_COMMAND 8-19 |
| R11 | `command -p cd /tmp; cat ./x` | COMPLETE_WITHIN_SUBSET | /tmp | READ …/tmp/x 24-27 OUT, EXEC cat 20-23 |
| R12 | `command -- cd /tmp; cat ./x` | COMPLETE_WITHIN_SUBSET | /tmp | READ …/tmp/x 24-27 OUT, EXEC cat 20-23 |
| R13 | `time -- cat ./a.txt` | PARTIAL_UNKNOWN | workspace | UNKNOWN 0-4 / UNKNOWN_COMMAND 0-4 |
| R14 | `/usr/bin/cat ./a.txt` | COMPLETE_WITHIN_SUBSET | workspace | READ a.txt 13-20, EXEC cat 0-12 |
| R15 | `/usr/bin/echo hi` | PARTIAL_UNKNOWN | workspace | UNKNOWN 0-13 / UNKNOWN_COMMAND 0-13 |
| R16 | `'cd' /tmp; cat ./x` | COMPLETE_WITHIN_SUBSET | /tmp | READ …/tmp/x 15-18 OUT, EXEC cat 11-14 |

R7/R8 说明：`cd` 在 `&&` 之前、本身无条件，故应用；`&&` 后的条件性是 FIX-03 的领地，本任务未断言它。

### 6.2 审查员自构边界探针（14 条）

| # | 输入 | 状态 | finalCwd | 结果判定 |
|---|---|---|---|---|
| B1 | `command /usr/bin/cat ./a.txt` | COMPLETE_WITHIN_SUBSET | workspace | READ a.txt 21-28, EXEC cat 8-20 ✅ 前缀后路径命令仍按 basename 分派 |
| B2 | `command builtin cd /tmp; cat ./x` | COMPLETE_WITHIN_SUBSET | /tmp | READ …/tmp/x 29-32 OUT ✅ 重复前缀逐层剥 |
| B3 | `"command" cd /tmp; cat ./x` | COMPLETE_WITHIN_SUBSET | /tmp | READ …/tmp/x 23-26 OUT ✅ 引号前缀可剥 |
| B4 | `/usr/bin/time cat ./a.txt` | PARTIAL_UNKNOWN | workspace | UNKNOWN 0-13；cat 的 READ 丢失，fail-closed（P2-14 包装命令缺口家族，见 §7 备注） |
| B5 | `CD /tmp; cat ./x` | PARTIAL_UNKNOWN | workspace | UNKNOWN 0-2；大小写敏感，`CD` 不是 `cd` ✅ |
| B6 | `./cd /tmp; cat ./x` | PARTIAL_UNKNOWN | workspace | UNKNOWN 0-4；相对路径命令名同样不应用 ✅ |
| B7 | `builtin "cd" /tmp; cat ./x` | COMPLETE_WITHIN_SUBSET | /tmp | READ …/tmp/x 23-26 OUT ✅ 前缀后引号名 |
| B8 | `time "cat" ./a.txt` | COMPLETE_WITHIN_SUBSET | workspace | READ a.txt 11-18, EXEC cat 5-10 ✅ 前缀后引号名 |
| B9 | `command -v cat ./a.txt` | PARTIAL_UNKNOWN | workspace | 仅 UNKNOWN 0-7，无 READ ✅（`command -v` 不执行） |
| B10 | `builtin pwd` | COMPLETE_WITHIN_SUBSET | workspace | 零效果 ✅ |
| B11 | `/usr/bin/pwd` | PARTIAL_UNKNOWN | workspace | UNKNOWN 0-12 ✅（路径形 pwd 不走 builtin no-op） |
| B12 | `command time cat ./a.txt` | COMPLETE_WITHIN_SUBSET | workspace | READ a.txt 17-24, EXEC cat 13-16 ✅ 嵌套前缀 |
| B13 | `builtin eval echo hi` | COMPLETE_WITHIN_SUBSET | null | EXEC eval 8-12，cwd 置不可靠 ✅ 与 eval 语义一致 |
| B14 | `time builtin cd /tmp; cat ./x` | COMPLETE_WITHIN_SUBSET | /tmp | READ …/tmp/x 26-29 OUT ✅ `time` + `builtin` 双前缀 |

## 7. P2 发现（不阻塞）

- **P2-1 · `builtin -p cd` 被误当成 `cd` 应用**（`src/core/bashCommandName.ts:119` 的 `-p` 跳过条件）。复现：`builtin -p cd /tmp; cat ./x` → COMPLETE_WITHIN_SUBSET，finalCwd=/tmp，READ `…/tmp/x`。真实 bash：`builtin: -p: invalid option`（rc=2，cwd 不动，本机 `bash -c` 实测）。根因是共享解析器对 `command`/`builtin`/`time` 三者一律跳过 `-p`，而 `-p` 只对 `command`（及 POSIX 的 `time -p`，实测 `time -p echo hello` 正常执行）合法；`builtin` 没有 `-p` 选项。定 P2：触发输入本身就是非法 bash，现实中无人这样写；且该逻辑是 FIX-04 之前 `analyze.ts` 已有的共享逻辑（抽取时逐字搬运），非本次引入。建议后续任务把 `-p` 跳过限定为前缀是 `command`/`time` 时。
- **P2-2 · `time -- cat` 被判 UNKNOWN（覆盖不足，fail-closed）**（`src/core/bashCommandName.ts:119`，`--` 跳过排除 `time`；`tests/semantics/bash.test.ts` 新测试显式 pin 此行为）。复现：`time -- cat ./a.txt` → PARTIAL_UNKNOWN，仅 `UNKNOWN_COMMAND 0-4`，cat 的 READ 丢失。真实 bash：`time -- echo hello` 实测会执行 echo（打印 hello）。模块注释称“`time` takes no `--”与实测不符，但行为是 fail-closed（PARTIAL，非假 COMPLETE），故定 P2。建议后续任务核对 bash `time` 关键字的 `--` 语义后决定是放行还是登记为已知缺口。
- 备注（非发现）：B4 `/usr/bin/time cat` → UNKNOWN、READ 丢失，fail-closed，属已登记的 P2-14 包装命令覆盖缺口家族（外部 `time` 程序与 shell `time` 关键字是两个东西，区分正确）。

## 8. 禁改范围核对

- `git diff 909d0fd..e285a9a --stat`：`fixtures/expected`、`package-lock.json`、`evidence/s0/`、`METRICS_REPORT.md` **零改动**。
- 业务文件改动仅：`src/core/bashCommandName.ts`（新建）、`src/core/analyze.ts`（删三处本地定义改 import）、`src/rules/bash.ts`（引擎归一化 + 守卫）；其余 `src/` 业务文件未碰。
- 另有 `evidence/tests/` 下 8 个施工员日志文件（`t013-fix04-*.log`）随 commit 进来，属施工记录，非禁改范围。

## 9. 跑过的命令与退出码（审查 worktree；node_modules 为指向施工 worktree 的软链，未改施工文件）

- `npm run typecheck` → 退出码 **0**。
- `npm run test:semantics -- bash` → **325 passed**（bash 语义 129 含 14 个新增、fixtures bash 36、pwsh 语义 90、parser-smoke 2、parser bash 68；5 文件全过），退出码 **0**。
- `npm run verify:oracle` → **1277 checks, 0 failures**，PASS，退出码 **0**。
- CLI 探针 30 条（R1–R16 + B1–B14）：见 §6，全部与预期一致。
- 逐字比对脚本：`bashArgText` / `normalizeBashWord` IDENTICAL；`resolveBashCommandName` 仅差 `nameSpan` 新增字段。
