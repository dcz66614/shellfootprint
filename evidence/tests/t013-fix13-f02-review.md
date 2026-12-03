# P036 T013-FIX-13-F02 独立审查记录

- 审查员：独立审查员（全新会话，与施工员隔离）
- 审查对象：分支 `t013-fix13-f02`，tip `000b670`（“named -Path/-LiteralPath + positional destination binding (F-02)”），base main `19dc88b`
- 任务原文：T013-FIX-13-F01 审查记录 `evidence/tests/t013-fix13-f01-review.md` §5 F-02（P1：具名 `-Path` 与位置混绑，`Copy-Item -Path @files .\dest` 误报 MISSING_DESTINATION + READ dest）与复审记录 `evidence/tests/t013-fix13-f01-rereview.md`（F-02 仍 OPEN，须同时覆盖 `-LiteralPath` 与非 splat 触发）
- 审查日期：2026-12-01 UTC
- 方法：只读审查（除本记录文件外未改审查 worktree 任何文件；未动施工 worktree 与分支）。审查 worktree `~/workspace/projects/P036-shellfootprint-t013-fix13-f02-review`（detached HEAD `000b670`），base 对照 worktree `~/workspace/projects/P036-shellfootprint-t013-fix13-f02-review-base`（detached HEAD `19dc88b`）。两 worktree 内 `node_modules` 均为到主仓库的 symlink。main 在审查期间未动（仍为 `19dc88b`），分支已基于当前 main，无需 rebase。CLI 与测试均在审查 worktree 内亲自跑；CLI 一律 `--shell pwsh --cwd 'C:\ws' --format json`。探针脚本 `/tmp/f02-rereview-probe.py`，主矩阵 25 组 × 双树，另 4 组额外探针；完整输出见 §3。

## Verdict：FIX VERIFIED

F-02 的全部验收点已达到：具名 `-Path`/`-LiteralPath` + 位置目标的混绑修对，splat 与非 splat 两种触发均已修复，且无新回归。25 组主矩阵中恰好 12 组变化、全部是预期内的修复（含 `-PATH` 大写与 `-Recurse` 夹杂形状）；其余 13 组与 base 逐字节一致。测试全绿：typecheck 0、oracle 1277/0、靶向 pwsh 195/195、parser 172/172、全量 1260/1260。无阻断项；仅 1 项 P2（先存、F-06 家族）与 1 条 NOTE（先存约定），均不构成 FAIL 原因。

## 1. Diff 核对（逐行）

`git diff 19dc88b...t013-fix13-f02` 共 7 文件、+431/−18，与施工员声称的范围一致：

| 文件 | 改动 | 核对 |
|---|---|---|
| `src/rules/powershell.ts` | +65/−18 | 仅 `handleCopyMove` 及其注释（见 §2） |
| `tests/semantics/powershell.test.ts` | +123（5 新测试） | 与声称一致；覆盖 splat `-Path`/`-LiteralPath`、非 splat 触发、`$UNSET`、动态目标、超限槽、守卫 |
| `tests/adversarial/adversarial.test.ts` | +36（1 新测试） | 与声称一致；经真实 `analyzeCommand` 入口，span 精确 pin |
| `evidence/tests/t013-fix13-f02-*.log` ×4 | 验收日志 + 探针输出 + diff | 仅日志，无代码影响 |

禁碰文件零改动（`git diff --name-only 19dc88b...t013-fix13-f02` grep 验证，无命中）：`fixtures/commands`、`fixtures/expected`、`fixtures/ORACLE_INDEX.md`、`package-lock.json`、`evidence/s0/`、`METRICS_REPORT.md`。另核：`src/parsers/`、`src/core/`、`src/paths/` 零改动（本次只动 `src/rules/powershell.ts`）。

## 2. 施工改动逐行核实

1. `handleCopyMove` 新增 `namedSourceParam = namedParam(segment, "path") ?? namedParam(segment, "literalpath")`（存在性检查，非取值）。✓ 与注释一致；关键正在于此：`-Path @files` 的 splat 被具名参数消费后值保持 null，`namedValue` 返 null，但 `namedParam` 仍能判定具名源存在。
2. `destToken === null` 且具名源存在时，`destIdx = 0`（首个位置槽即目标，位置 1），`destIsDynamic = slots[0].kind === "dynamic"`。✓。`slots.length === 0` 时 `destIdx` 保持 −1，后续正常报 MISSING_DESTINATION（守卫测试 pin 住）。
3. 全位置情形的 FIX1 规则（“目标是末个 TOKEN 槽”）原样保留在 else 分支，逐字未动。✓。注释已写明两条规则的分工（具名源为例外），不易混淆。
4. `sourceSlots = slots.slice(0, destIdx)`：具名源时 `destIdx = 0`，故 `sourceSlots = []`——位置槽不再被当作源；源只剩具名 `namedValue`。✓。这正是 F-02 错位的根因修复点。
5. `dest === null && !destIsDynamic` 时报 MISSING_DESTINATION；动态目标（`Copy-Item -Path .\a.txt @files`）不报。✓。
6. 末尾新增 `if (destToken === null && namedSourceParam !== undefined) extraSlots(collector, segment, 1, cmdlet)`：具名源时目标之后的位置槽走超限报告而非静默丢弃。✓。`extraSlots` 只对 token 发 EXTRA_ARGUMENT，dynamic 槽留给 phase-2（见 `Copy-Item -Path .\a.txt @files .\dest` → UNMODELLED_NODE + EXTRA_ARGUMENT，与声称一致）。
7. 其余逻辑未动：`namedSource === null && sourceSlots.length === 0` 时报 MISSING_PATH（见 §4 的 MISSING_PATH 裁决）；`destToken !== null`（具名 `-Destination`）时全部位置槽仍为源（见 §5 的 P2）。

## 3. CLI 探针复核（亲自跑，`--cwd 'C:\ws'`，FIX vs BASE）

主矩阵 25 组，FIX 与 BASE 的 diff 恰好 12 组变化，全部预期内；其余 13 组逐字节一致。另 4 组额外探针见 §3.3。

### 3.1 已修复形状：12 组变化（全部预期内）

| 命令 | 修后（亲自跑） | base（亲自跑） |
|---|---|---|
| `Copy-Item -Path @files .\dest` | PARTIAL_UNKNOWN：UNKNOWN missing-path 0–29 + WRITE dest，无 MISSING_DESTINATION、无 READ dest | PARTIAL_UNKNOWN：READ dest + MISSING_DESTINATION 0–29（F-02 原文） |
| `Copy-Item -LiteralPath @files .\dest` | PARTIAL_UNKNOWN：UNKNOWN missing-path 0–36 + WRITE dest | PARTIAL_UNKNOWN：READ dest + MISSING_DESTINATION 0–36 |
| `Copy-Item -Path .\a.txt .\dest` | COMPLETE_WITHIN_SUBSET：READ a.txt + WRITE dest | PARTIAL_UNKNOWN：READ a.txt + READ dest + MISSING_DESTINATION 0–30 |
| `Move-Item -Path .\a.txt .\dest` | COMPLETE_WITHIN_SUBSET：READ a.txt + WRITE dest + DELETE a.txt（无 DELETE dest） | PARTIAL_UNKNOWN：READ a.txt + READ dest + DELETE a.txt + DELETE dest + MISSING_DESTINATION 0–30 |
| `Move-Item -Path @files .\dest` | PARTIAL_UNKNOWN：UNKNOWN missing-path 0–29 + WRITE dest | PARTIAL_UNKNOWN：READ dest + DELETE dest + MISSING_DESTINATION 0–29 |
| `Copy-Item -Path $UNSET .\dest` | PARTIAL_UNKNOWN：UNKNOWN unresolved-variable 16–22 + WRITE dest | PARTIAL_UNKNOWN：READ dest + MISSING_DESTINATION 0–29 |
| `Copy-Item -Path .\a.txt @files` | PARTIAL_UNKNOWN：READ a.txt + UNMODELLED_NODE 24–30，无 MISSING_DESTINATION | PARTIAL_UNKNOWN：READ a.txt + MISSING_DESTINATION 0–30 + UNMODELLED_NODE 24–30 |
| `Copy-Item -Path .\a.txt .\b.txt .\c.txt` | PARTIAL_UNKNOWN：READ a.txt + WRITE b.txt + EXTRA_ARGUMENT 32–39 | COMPLETE_WITHIN_SUBSET：READ a.txt + READ b.txt + WRITE c.txt（旧行为把第三位置当源、把 c.txt 当目标，且 COMPLETE——见 §3.2 说明） |
| `Copy-Item -Path .\a.txt @files .\dest` | PARTIAL_UNKNOWN：READ a.txt + UNMODELLED_NODE 24–30 + EXTRA_ARGUMENT 31–37 | PARTIAL_UNKNOWN：READ a.txt + WRITE dest + UNMODELLED_NODE 24–30 |
| `Copy-Item -PATH .\a.txt .\dest` | COMPLETE_WITHIN_SUBSET：READ a.txt + WRITE dest | PARTIAL_UNKNOWN：READ a.txt + READ dest + MISSING_DESTINATION 0–30 |
| `Move-Item -LiteralPath .\a.txt .\dest` | COMPLETE_WITHIN_SUBSET：READ a.txt + WRITE dest + DELETE a.txt | PARTIAL_UNKNOWN：READ a.txt + READ dest + DELETE a.txt + DELETE dest + MISSING_DESTINATION 0–37 |
| `Copy-Item -Path .\a.txt .\dest -Recurse` | COMPLETE_WITHIN_SUBSET：READ a.txt + WRITE dest | PARTIAL_UNKNOWN：READ a.txt + READ dest + MISSING_DESTINATION 0–39 |

说明：`Copy-Item -Path .\a.txt .\b.txt .\c.txt` 的变化是正确的语义收紧——具名源已占源槽，首个位置槽是目标，第三个位置槽在真实 PowerShell 里无参数可绑（绑定错误）；修后以 PARTIAL_UNKNOWN + EXTRA_ARGUMENT 报告，而非旧的 COMPLETE + WRITE c.txt（旧行为把 c.txt 当目标、b.txt 当源，是 F-02 同类的错误归属）。`-PATH` 大写与 `-Recurse` 夹杂两组是审查员加探的：参数名归一化与开关参数均不干扰新规则。

### 3.2 未回归形状：13 组逐字节一致

`Copy-Item .\src .\dest @files`（READ src + WRITE dest + UNMODELLED_NODE 23–29）、`Move-Item .\src .\dest @files`（仅 DELETE src）、`Copy-Item -Path @files -Destination .\dest`（MISSING_PATH + WRITE dest，已 pin）、`Copy-Item -Path .\a.txt`（READ a.txt + MISSING_DESTINATION）、`Copy-Item .\src .\dest`、`Copy-Item @files .\dest`、`Copy-Item @files .\src .\dest`、`Copy-Item .\a.txt @files .\dest`、`Copy-Item -Destination .\dest @files`、`Copy-Item -Path .\a.txt -Destination .\dest`、`Copy-Item -Path @files`、`Copy-Item .\src @files`——以上 12 组 FIX == BASE。另 `Copy-Item -Path .\a.txt -Destination .\dest .\extra`（COMPLETE，READ extra）FIX == BASE，见 §5 的 P2。

### 3.3 额外探针：具名目标为 splat

| 命令 | 修后 | base | 结论 |
|---|---|---|---|
| `Copy-Item -Path .\a.txt -Destination @files` | PARTIAL_UNKNOWN：READ a.txt + MISSING_DESTINATION 0–43 | 完全一致 | 具名目标被 splat 占位时目标未知，MISSING_DESTINATION 正确；与 base 一致 |
| `Move-Item -Path .\a.txt -Destination @files` | PARTIAL_UNKNOWN：READ a.txt + DELETE a.txt + MISSING_DESTINATION 0–43 | 完全一致 | 同上，仅 DELETE 源 |

NOTE（非缺陷，先存约定）：这两组里 `@files` 本身没有留下 UNMODELLED_NODE 痕迹——段 span 的 MISSING_DESTINATION（0–43）按 collector 的包含去重规则吞掉了它。这与已 pin 的 `-Path @files -Destination .\dest`（MISSING_PATH，无 UNMODELLED_NODE）是同一约定：被具名参数消费的 splat 由 MISSING_* 码代指。报告仍为 PARTIAL_UNKNOWN（fail-closed），且 FIX == BASE，本次未引入；记录在此，免得后人误以为效果被丢。

## 4. MISSING_PATH 裁决：接受施工员的决定，不构成 FAIL

`Copy-Item -Path @files .\dest` 修后仍报 MISSING_PATH（源侧）。审查员核实了施工员的依据，成立：

1. 机制同一：`namedSource === null && sourceSlots.length === 0` 时报 MISSING_PATH（`handleCopyMove` L~1770）。`-Path @files` 的 splat 被具名参数消费后值保持 null，`namedValue` 返 null；具名源分支下 `sourceSlots = []`，于是走同一条 MISSING_PATH 路径。这与 `-Path @files -Destination .\dest`（MISSING_PATH + WRITE dest）是同一条代码路径。
2. 约定已 pin：F-01 审查记录 §2 第 3 条与 §3（X21/X22/F01j）明确写明 `Copy-Item -Path @files -Destination .\dest` 与 `Get-Content -Path @files` 仍报 MISSING_PATH、与 base 一致；本次矩阵里 `-Path @files -Destination .\dest` 仍逐字节一致。MISSING_PATH 是具名参数值缺失时的既有约定码，不是本次引入的新行为。
3. 验收口径：F-02 的验收是“无 MISSING_DESTINATION + 无 READ dest”，两项均满足；报告状态仍为 PARTIAL_UNKNOWN（fail-closed），源本身确实未知（splat 内容不可知），MISSING_PATH 不是一个错误的已知值。
4. 测试显式 pin 住：语义测试断言 `unknownCodes(result)` 为 `[MISSING_PATH]`，对抗测试断言 `unks` 为 `["MISSING_PATH 0-29"]`——是明示取舍，不是疏漏。

## 5. Findings

### P2（先存、F-06 家族，不阻断）：具名 `-Destination` 后仍有位置参数被读作源

- 复现（修后与 base 逐字节一致，亲自双跑）：`Copy-Item -Path .\a.txt -Destination .\dest .\extra` → COMPLETE_WITHIN_SUBSET，effects `[READ a.txt, READ extra, WRITE dest]`，unknowns `[]`。真实 PowerShell 里 `-Path` 与 `-Destination` 均已具名，`.\extra` 没有位置参数可绑（应为绑定错误），却被读作源且报告 COMPLETE。
- 定性：先存问题（base 行为完全相同），本次提交既未引入也未修复——具名 `-Destination` 分支（`sourceSlots = slots`）是施工员按任务范围有意未动的。建议 F-06 跟进任务一并覆盖（与 R-01“全位置情形多余 TOKEN 槽占目标位”同属“多余位置参数”家族；R-01 在 FIX-13-F01-FIX1 复审里已登记为 P2）。

其余：无新发现。F-02 任务范围内的形状（splat / 非 splat、`-Path` / `-LiteralPath`、Move-Item、`$UNSET`、动态目标、超限槽、守卫）均已覆盖并通过；施工员声称的 6 个新测试全部真实存在且断言与 CLI 复核一致（§6）。

## 6. 测试核实（亲自跑，审查 worktree，TMPDIR 在 worktree 外）

- typecheck：exit 0
- verify:oracle：1277 checks，0 failures — PASS
- 靶向 pwsh（semantics powershell + adversarial）：195/195（base 189；+6 新测试，与声称一致）
- parser（bash + pwsh）：172/172
- 全量：29 文件，1260/1260 passed（base 1254；delta = 6 新测试，与声称一致）
- 新测试逐项核对：5 个语义测试（splat `-Path`/`-LiteralPath` 写目标、非 splat 触发 + Move-Item + `$UNSET`、动态目标未知、超限 EXTRA_ARGUMENT、守卫 MISSING_DESTINATION）与 1 个对抗测试（经真实 `analyzeCommand` 入口、span 精确 pin）的断言均与 §3 的 CLI 复核输出一致；无断言只测旧行为、无测试只覆盖已修形状之外的路径。

## 7. 备注

- 审查 worktree `~/workspace/projects/P036-shellfootprint-t013-fix13-f02-review`（detached HEAD `000b670`）与 base worktree `~/workspace/projects/P036-shellfootprint-t013-fix13-f02-review-base`（detached HEAD `19dc88b`）均保留；两 worktree 内 `node_modules` 为 symlink；审查结束时除本记录文件外 `git status` 干净；未改施工分支的工作树内容，未合并。
- 本记录提交于分支 `t013-fix13-f02`（父提交 `000b670`，仅追加本文件）；main 在审查期间未动（`19dc88b`），分支已基于当前 main，合并时由主聊按常规流程处理。
- 本次 FIX VERIFIED 的唯一待办是排队跟进项：P2（具名 `-Destination` 后多余位置参数，F-06 家族）与 R-01，建议 F-06 跟进任务一并覆盖；T014 发布仍需另行处理 review-pack check 7 的结构性 FAIL（Sam 待定）。
