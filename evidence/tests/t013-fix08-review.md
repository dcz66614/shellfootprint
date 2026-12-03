# T013-FIX-08 独立审查记录（审查员：全新会话，与施工员无关）

- 审查对象：T013-FIX-08（P1-15 / T005 F-09：Bash 读路径 `..` 终结目标 fail-closed）
- 任务原文：`evidence/review/FIX_TASKS.md` T013-FIX-08 行；`evidence/review/REVIEW_PACK_01.md` T013-P1-15 条
- 施工位置：`~/workspace/projects/P036-shellfootprint-t013-fix08`（分支 `t013-fix08`，base `e345a7c`，改动未提交）
- 审查 worktree：`~/workspace/projects/P036-shellfootprint-t013-fix08-review`
  （detached HEAD `e345a7c`，施工的 4 个改动文件逐文件原样复制过来；
  `git diff e345a7c --stat` 与施工侧完全一致：4 文件，+175/−18。
  `node_modules` 为指向主工程的只读符号链接，未安装、未改产品代码，未向审查 worktree 提交任何内容。）
- 审查日期：2026-12-01 ~07:40–08:05 UTC；CLI 探针 cwd 均为 `/tmp/ws`

## 结论：FIX VERIFIED

施工声称的全部内容均由审查员亲自复现/重跑证实。P0/P1 发现 0 条；P2 发现 2 条（均为任务范围外的残留/交接项，不阻塞合并）。

## 1. 逐行审 diff（`git diff e345a7c`）

文件集：`METRICS_REPORT.md`、`src/rules/bash.ts`、`tests/adversarial/adversarial.test.ts`、
`tests/semantics/bash.test.ts`——恰为任务文件集，无超出改动。
禁碰文件零触碰：`fixtures/commands`、`fixtures/expected`、`fixtures/ORACLE_INDEX.md`、
`package-lock.json`、`evidence/s0/` 均不在 diff 内（`git diff --name-only` 核对）。

### `src/rules/bash.ts`（+86/−3 行，实质三处守卫 + 1 个谓词 + 1 条消息）

- `isDotDotTarget(displayTarget)`：`=== ".."` 或以 `"/.."` 结尾。pwsh 版另有 `"\\.."` 臂，
  Bash 版有意去掉，注释理由是 POSIX 下 `\` 是普通文件名字符。理由成立，且由探针证实：
  `cat \\..`（源码双反斜杠）解析后目标为字面文件 `\..`，仍正常 READ file/exact + COMPLETE（见 §3），
  不是父目录；`cat \..`（单反斜杠转义）解析后目标确为 `..`，守卫命中（见 §3）。
  谓词作用于已解析的 `displayTarget`（非原始文本），与模块头注释“不得读 displayTarget 文本”的禁令一致——
  唯一读 displayTarget 的地方就是这个守卫本身。
- `DOTDOT_MESSAGE` 与 pwsh 版逐字相同。
- `handlePathOperand` 守卫：仅当 `contextNoun === "read target"` 时触发，发
  `unknown.dotdot-target` / `DOTDOT_TARGET`，`suppressExec = true`，不 emit。
  调用点核对：`"read target"` 仅两处（`handleRead` 与 `handleGrep` 的文件操作数），
  `"write target"`、`"traversal target"`、`"delete target"`、`"source file"`、`"destination file"`、
  `"directory target"`、`"touch target"`、`"clone source"`、`"clone target"` 均未被波及（见 §4 残留 P2-1）。
- `handleGrep` 的 `-f`/`--file` 循环守卫：`..` 终结的 pattern 文件同样 DOTDOT_TARGET，
  无 READ、`suppressExec = true`、`continue` 处理下一个 `-f`（`grep -f .. -f x foo.txt` 仍 READ `x`，见 §3）。
  suppressExec 与 `handlePathOperand` 的“主操作数不可解析即抑制 EXEC”惯例一致；
  与重定向守卫（EXEC 保留）的不对称是有意的、与既有未解析重定向分支一致（注释已写明）。
- `processRedirect` 守卫：仅 `!isWrite`（输入重定向，含 `2<` 这类带 fd 的输入形）时触发，
  不 `suppressExec`，`cat > ..` 写重定向不受影响。守卫位于已解析分支之后，未解析分支早已提前返回，
  不会把未解析目标误判。
- 模块头 F-09 注释已更新：写明三处守卫与 `rm -rf ..` narrowing、`cat > ..` 不变，旧表述改为历史说明，未删改。

### `tests/semantics/bash.test.ts`（+65 行）

新增 `describe("dotdot read targets (T005 F-09, T013-FIX-08)")`：`it.each` 6 条
（`cat ..` / `cat ../..` / `cat ./..` / `cat ../x/..` / `head ..` / `grep foo ..`，
逐条断言 PARTIAL_UNKNOWN + `UNKNOWN unknown.dotdot-target <span>` + 无 READ + 精确 message），
`grep -f .. foo.txt`、`cat < ..` 各 1 条，控制组 3 条
（`cat ./dir/..` → READ `.` directory + COMPLETE；`cat ../x` → READ file/exact；
`rm -rf ..` → DELETE directory/directory/possible + COMPLETE）。
断言与审查员 CLI 复现逐项一致（span 亦一致，见 §2）。

### `tests/adversarial/adversarial.test.ts`（+32/−12 行）

KNOWN T005 F-09 pin 翻转：旧 `cat ..` → COMPLETE + READ/EXEC 的 pin 改为
`ADV-F09-bash`（PARTIAL_UNKNOWN + DOTDOT_TARGET + F-09 limitation，无 READ、无 EXEC），
新增 `ADV-F09-bash-redirect`（`cat < ..`：DOTDOT_TARGET + EXEC 保留）。
文件头注释同步改为“(fixed by T013-FIX-08)…旧行为只 pin 在 git 历史里”。翻转是故意的、有据的。

### `METRICS_REPORT.md` §5（纯追加 +10 行，原文保留）

修正案措辞经核对准确：列举的 8 个形状（`cat ..` / `cat ../..` / `cat ./..` / `cat ../x/..` /
`head ..` / `grep foo ..` / `grep -f ..` pattern 文件 / `cat < ..` 输入重定向）与 CLI 复现实测一致；
“全语料唯一”退役的三个旁证与原文出处一致——P1-08（`rm -rf ./mydir`，FIX-07，FIX_TASKS.md 第 13 行）、
P1-13（pwsh `git clone` 目标，FIX-10）、P2-22（`Remove-Item .\mydir`，FIX-07 同家族，
FIX_TASKS.md 第 13 行“(+P2-22 同家族)”与第 28 行）；并写明 `rm -rf ..` narrowing 与 `cat > ..` 写语义不变。
原文段落未改动，只在其后追加修正案。

## 2. CLI 复现（审查员自写探针脚本，逐项亲自跑；全部与施工声称一致）

| 输入 | 实测（审查 worktree） | 结论 |
|---|---|---|
| `cat ..` | PARTIAL_UNKNOWN；UNKNOWN `unknown.dotdot-target` 4-6；无 READ、无 EXEC；F-09 limitation | ✓ |
| `cat ../..` | PARTIAL_UNKNOWN；DOTDOT_TARGET 4-9；无 READ、无 EXEC；F-09 limitation | ✓ |
| `cat ./..` | PARTIAL_UNKNOWN；DOTDOT_TARGET 4-8；无 READ、无 EXEC；F-09 limitation | ✓ |
| `cat ../x/..` | PARTIAL_UNKNOWN；DOTDOT_TARGET 4-11；无 READ、无 EXEC；F-09 limitation | ✓ |
| `head ..` | PARTIAL_UNKNOWN；DOTDOT_TARGET 5-7；无 READ、无 EXEC；F-09 limitation | ✓ |
| `grep foo ..` | PARTIAL_UNKNOWN；DOTDOT_TARGET 9-11；无 READ、无 EXEC；F-09 limitation | ✓ |
| `grep -f .. foo.txt` | PARTIAL_UNKNOWN；DOTDOT_TARGET 8-10 + STDIN 0-4；无 READ、无 EXEC | ✓（STDIN 与语义测试断言一致） |
| `cat < ..` | PARTIAL_UNKNOWN；EXEC cat 保留；DOTDOT_TARGET 6-8；无 READ；F-09 limitation | ✓ |
| `cat ./dir/..` | COMPLETE；READ `.` directory/directory/known + EXEC（解析器归一化为 `.`，守卫正确不触发） | ✓ 对照 |
| `cat ../x` | COMPLETE；READ `../x` file/exact + EXEC | ✓ 对照 |
| `rm -rf ..` | COMPLETE；DELETE `..` directory/directory/possible + EXEC（SF-B-04 narrowing 不变） | ✓ 对照 |
| `cat > ..` | WRITE `..` file/exact + EXEC 保留（写路径不在范围；另有既存 STDIN UNKNOWN 致状态 PARTIAL_UNKNOWN，见注） | ✓ 对照 |

注：`cat > ..` 的 PARTIAL_UNKNOWN 来自既存的 `unknown.stdin`（`cat` 无输入操作数即报 STDIN），
与本次改动无关；WRITE 效果本身未变。

## 3. 额外边界探针（审查员自构，12 条）

| 输入 | 实测 | 评价 |
|---|---|---|
| `cat ../..//x` | COMPLETE；READ `../../x` file/exact + EXEC | ✓ 终段是 `x`，正确不触发 |
| `cat ".."` | PARTIAL_UNKNOWN；DOTDOT_TARGET 4-8；无 READ/EXEC | ✓ 引号形亦命中（解析后目标为 `..`） |
| `cat '..'` | PARTIAL_UNKNOWN；DOTDOT_TARGET 4-8 | ✓ 单引号形亦命中 |
| `cat \..` | PARTIAL_UNKNOWN；DOTDOT_TARGET 4-7 | ✓ 转义后目标为 `..`，命中正确 |
| `cat \\..` | COMPLETE；READ `\..` file/exact + EXEC | ✓ 字面文件 `\..`，`\\..` 排除成立 |
| `cat foo\..` | COMPLETE；READ `foo..` file/exact + EXEC | ✓ 终段 `foo..` 不是 `..` |
| `tail ..` | PARTIAL_UNKNOWN；DOTDOT_TARGET 5-7 | ✓ 同 handleRead 家族 |
| `wc ..` | PARTIAL_UNKNOWN；DOTDOT_TARGET 3-5 | ✓ 同 handleRead 家族 |
| `cat .. -n` | PARTIAL_UNKNOWN；DOTDOT_TARGET 4-6 | ✓ flag 不影响 |
| `cat ./../..` | PARTIAL_UNKNOWN；DOTDOT_TARGET 4-11 | ✓ |
| `cat ..//` | PARTIAL_UNKNOWN；DOTDOT_TARGET 4-8 | ✓ 解析器归一化掉尾斜杠后仍命中 |
| `cat .. x` | PARTIAL_UNKNOWN；READ `x` file/exact + DOTDOT_TARGET 4-6，无 EXEC | ✓ 兄弟操作数仍读，EXEC 被抑制 |
| `cat x/..`、`cat a/b/../..` | COMPLETE；READ `.` directory + EXEC | ✓ 归一化为 `.`，守卫正确不触发 |
| `grep -r foo ..` | PARTIAL_UNKNOWN；DOTDOT_TARGET 12-14 | ✓ 递归遍历形亦经 "read target" 守卫 |
| `cat < ../..` | PARTIAL_UNKNOWN；EXEC 保留；DOTDOT_TARGET 6-11 | ✓ |
| `grep -f ../.. foo.txt` | PARTIAL_UNKNOWN；DOTDOT_TARGET 8-13 + STDIN | ✓ |
| `grep -f .. -f x foo.txt` | PARTIAL_UNKNOWN；READ `x` + DOTDOT_TARGET 8-10 + STDIN，无 EXEC | ✓ 循环 `continue` 正确 |
| `cat 2< ..` | PARTIAL_UNKNOWN；EXEC 保留；DOTDOT_TARGET 7-9 | ✓ 带 fd 的输入重定向亦守卫 |
| `sort ..`、`less ..` | UNKNOWN_COMMAND（命令本身未建模） | 既存范围外，与本次无关 |
| `grep --file=.. foo.txt` | PARTIAL_UNKNOWN；仅 EXEC + STDIN，无 DOTDOT_TARGET、无 pattern READ | 见 P2-2（FIX-09 范围） |

## 4. 测试套件（审查员亲自跑，审查 worktree）

- `npm run typecheck`：0 错，通过。
- `npm run test:semantics -- bash`：380/380 通过（5 文件）。
- `npx vitest run tests/adversarial`：50/50 通过。
- `npm run verify:oracle`：1277 checks，0 failures，PASS。
- `npm test` 全量：1069 通过 + 2 失败（共 1071），与施工声称一致。
  两失败项：`tests/metrics/metrics.test.ts` §11.3 P95 门禁（实测 P95=574.7ms > 300ms 上限，
  负载敏感）与 `tests/server/launch.test.ts`（`npm run serve` 60 秒内未打印 listening 行，
  卡在 `build:server` 的 typecheck 阶段，负载下 tsc 过慢）。
- Base 对照（审查员新建临时 worktree `P036-shellfootprint-t013-fix08-basecheck`，干净 base `e345a7c`，
  同两文件隔离重跑）：同样 2 失败 / 5 通过，与修复版完全相同的失败形状。
  两失败均与本次改动无关（base 根本不含本次改动；P95 是计时门禁，launch 是启动超时）。
  隔离重跑两文件在修复版上仍失败、在 base 上亦失败，符合既存负载敏感 flake 的特征。
  Base 侧另核对：`cat ..` → COMPLETE + READ `..` file/exact（即本次修复的 bug 原貌）；
  `cat < ..` → COMPLETE + READ `..` file/exact；`grep -f missing.txt foo.txt` → READ + EXEC + STDIN。
  临时 base 对照 worktree 已在核对后删除。

## 5. 发现清单

### P0：无
### P1：无

### P2-1（残留，F-09 在 source/clone-source 操作数上仍存，须另派 FIX 任务）

- `cp .. dest` → 仍 COMPLETE，READ `..` file/exact + WRITE dest + EXEC。
- `mv .. dest` → 仍 COMPLETE，READ `..` file/exact + WRITE dest + DELETE `..` file/exact + EXEC
  （DELETE 由 source 形态派生，同根）。
- `git clone .. dest` → 仍 COMPLETE，READ `..` file/exact（`native.git.read`）+ WRITE dest directory + EXEC。
- 根因：守卫只挂在 `contextNoun === "read target"` 的 `handlePathOperand` 调用上，
  `"source file"`（cp/mv）与 `"clone source"`（git clone）不在其内。
  按本次任务的验收口径（FIX_TASKS.md 行 + 审查任务第 3 项：source/destination 不被波及），
  这属于任务范围外的残留，不构成对本次 FIX 的 FAIL；但它是同一 F-09 误标家族的未修实例，
  建议另派 FIX 任务把守卫扩展到 source/clone-source 操作数，或把守卫下移到 `resolveOperand`/`fileForm` 层。
  （`diff`/`sed -f`/`awk -f`/`source`/`ln -s` 均为 UNKNOWN_COMMAND 未建模命令，不在此列。）

### P2-2（交接：`grep --file=..` 内联形不在本次处理范围，属 FIX-09）

- `grep --file=.. foo.txt` → 无 DOTDOT_TARGET、无 pattern READ，仅 EXEC + STDIN UNKNOWN。
  `handleGrep` 的 `-f` 循环只认分离式 `-f`/`--file` 值参数（`classifyArgs` 集合内），
  内联 `--file=..` 根本不进入该循环——这是 FIX-09 任务（“`grep -f/--file` 视为 pattern 来源（含 `--file=` 内联形）”）的范围，
  本次 diff 未碰该路径，非本次引入。提请 FIX-09 施工时一并确认内联形的 `..` 目标走 DOTDOT_TARGET。

## 6. 备注

- `grep -f` 守卫抑制 EXEC，而普通可解析的 `-f` 文件（如 `grep -f missing.txt foo.txt`，base 实测 READ + EXEC）
  仍发 EXEC：此不对称是“主操作数不可解析即抑制 EXEC”的既有惯例在 pattern 文件上的延伸，
  与新测试的 pin 一致，审查员不列为问题，仅记录供后续任务知晓。
- 审查期间未修改产品代码、未合并、未改施工分支；审查记录仅写入本文件。
