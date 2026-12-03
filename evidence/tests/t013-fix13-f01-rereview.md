# P036 T013-FIX-13-F01-FIX1 独立再审查记录

- 审查员：独立审查员（全新会话，与施工员隔离）
- 审查对象：分支 `t013-fix13-f01`，施工 tip `49258c6`（FIX1 commit `209ab65`“destination is the last TOKEN slot”+ 验收日志 commit `49258c6`），已验证可干净 rebase 到当前 main `a64e716`，rebase 后 tip `9fa62d4`（本记录测试的实际状态）；base 对照为 main `a64e716`（已含 FIX-13-F01-F03）
- 任务原文：原审查记录 `evidence/tests/t013-fix13-f01-review.md` §5 F-01（P1 回归：末位多余 splat 把已配对的目标翻成源；`Copy-Item .\src .\dest @files` 修后报 `READ dest`，`Move-Item` 更补发 `DELETE dest`）
- 审查日期：2026-12-01 UTC
- 方法：只读审查（除本记录文件外未改审查 worktree 任何文件；未动施工 worktree 与分支）。审查 worktree `~/workspace/projects/P036-shellfootprint-t013-fix13-f01-rereview`（detached HEAD `49258c6`，另建临时分支 `tmp-f01-rereview-rebase` rebase 到 main `a64e716`，测试均在 rebase 后状态上跑）；base 对照 worktree `~/workspace/projects/P036-shellfootprint-t013-fix13-f01-rereview-base`（detached HEAD `a64e716`）。两 worktree 内 `node_modules` 均为到主仓库的 symlink。CLI 与测试均亲自跑；CLI 一律 `--shell pwsh --cwd 'C:\ws' --format json`。探针脚本 `/tmp/f01-rereview-probe.py`（43 组 × 双树）、`/tmp/f01-rereview-probe2.py`（7 组）、`/tmp/f01-rereview-probe3.py`（4 组），共 54 组；完整输出见 §3。

## Verdict：FIX VERIFIED

原审查 FAIL 的唯一原因 F-01（末位 splat 回归）已修好：三组回归用例修后与 base 输出完全一致（`READ src + WRITE dest + UNMODELLED_NODE`，Move-Item 仅 `DELETE src`），且 F-01 核心验收 19 组全部保持原审查“修后正确”的输出（§3.1）。未发现新回归：§3.2 其余 handler 抽查、F-02 具名混绑（仍为先存问题，未变）、自加边缘形状（双首位/双末位 splat、首尾双 splat、splat 后接 flag）全部符合预期或与 base 一致；F-03（`Set-Location @files .\x` 报告终态 cwd）已关闭——修后报告 `cwd` 为 null，rules 层 `UNKNOWN_CWD` 且无 READ，与 F-03 合并时注明的“rules-layer UNKNOWN_CWD applies once FIX-13-F01 lands”一致。

测试套件亲自重跑（rebase 后状态）：typecheck 0、verify:oracle 1277 检查 0 失败、靶向 pwsh 272/272、全量 1254/1254 零失败；与施工员 rebase 后日志逐项一致（全量差值 +12 恰为 F-03 的 12 个 report 测试，见 §4）。

新发现仅一项 P2 先存观察（R-01，§5）：`Copy-Item .\src .\dest extra` 中多余的第三个 TOKEN 位置参数仍取目标角色（`READ dest + WRITE extra`，COMPLETE）——与 base 完全一致，FIX1 未引入；属原审查 F-06 多余位置参数家族，留待跟进任务。

## 1. Diff 核对（逐行）

`git diff a64e716...9fa62d4`（即分支相对当前 main 的全部内容）共 26 文件、+1827/−90：

| 文件 | 改动 | 核对 |
|---|---|---|
| `src/rules/powershell.ts` | +337/−90（行数含 FIX-13-F01 本体 +207/−90 与 FIX1 +48/−4 的累计） | 与声称一致；见 §2 |
| `tests/semantics/powershell.test.ts` | +279（FIX-13-F01 16 新测试 + FIX1 5 新测试，含 `it.each` 展开） | 与声称一致；FIX1 的 5 个见 §2 |
| `tests/adversarial/adversarial.test.ts` | +41（FIX-13-F01 1 测试 + FIX1 1 report 级 pin） | 与声称一致 |
| `evidence/tests/t013-fix13-f01-*.log` ×11 + `t013-fix13-f01-fix1-*.log` ×10 | 验收日志 | 仅日志，无代码影响 |
| `evidence/tests/t013-fix13-f01-review.md` | 156 行（原审查 FAIL 记录，由施工员随 FIX1 提交） | 原文无改动 |

禁碰文件零改动（`git diff --name-only a64e716...9fa62d4` grep 验证，无命中）：`fixtures/commands`、`fixtures/expected`、`fixtures/ORACLE_INDEX.md`、`package-lock.json`、`evidence/s0/`、`METRICS_REPORT.md`。另核：`src/parsers/`、`src/core/`、`src/paths/` 零改动（本次只动 `src/rules/powershell.ts`；F-03 的 `src/core/analyze.ts` 改动来自 main `a64e716` 本身，不在分支 diff 内）。

Rebase 核对：临时分支从 `49258c6` rebase 到 main `a64e716`，3 个 commit（`44f757f`、`209ab65`、`49258c6`）全部干净应用，零冲突，rebase 后 tip `9fa62d4`；`git status` 干净。本记录所述全部测试与 CLI 均在该 rebase 后状态上跑。

### §2 FIX1 改动逐行核实（`src/rules/powershell.ts:1699–1727`，rebase 后行号）

1. `destIdx` 计算（L1699–1717）：无具名 `-Destination` 时，先找最后一个 kind 为 `token` 的槽位（`lastTokenIdx`）；若其下标 ≥ 1 则为目标；否则找下标 ≥ 1 的第一个 dynamic 槽位作为目标（`destIsDynamic = true`）；两者皆无则 `destIdx = -1`。✓ 与注释一致；机制上与原审查建议的“目标 = 1 号槽”不同，但见第 4 点——该选择是正确的。
2. `sourceSlots`（L1722–1727）：具名 `-Destination` 存在时全部槽位均为源；否则取目标之前的槽位；无目标时全部槽位均为源（后续按 `MISSING_DESTINATION`/`MISSING_PATH` 处理）。✓ 与注释一致。
3. 其余 `handleCopyMove` 逻辑未动：dynamic 源槽先报 `UNMODELLED_NODE`（L1734 起）、`destIsDynamic` 时不报 `MISSING_DESTINATION`、`namedSource === null && sourceSlots.length === 0` 时才报 `MISSING_PATH`（L1749）、`dest === null && !destIsDynamic` 时报缺失（L1757）。✓ 与原审查 §2 第 5 点描述的其余部分一致。
4. “不是 slot 1”的选择已验证正确：`Copy-Item @files .\src .\dest`（§3.1 第 16 组）与 `Copy-Item .\a.txt @files .\dest`（第 20 组）修后仍为 `READ src/a.txt + WRITE dest`，与 base 效果集一致；若按 slot-1 规则会误报 `WRITE src` 并把真目标判超限。两组均有语义 guard 测试 pin 住（FIX1 新增 2 个 guard，见下）。✓
5. FIX1 新增测试（`209ab65`）：语义 5 个——3 个末位 splat（`Copy-Item .\src .\dest @files`、`Move-Item .\src .\dest @files`、`Copy-Item .\a.txt .\b.txt @files`，均断言 `READ src/a.txt + WRITE dest/b.txt + UNMODELLED_NODE` 唯一 unknown，Move-Item 仅 `DELETE src`）+ 2 个 guard（`@files .\src .\dest`、`.\a.txt @files .\dest`）；对抗 1 个 report 级 pin（同上两组末位 splat 的完整 effects/unknowns 摘要断言，含 span 10–15/16–22/23–29）。✓ 数量与内容均与 commit message 一致；原审查指出“施工员测试未覆盖末位 splat 形状”的缺口已补上。
6. 边界说明：该规则只在末位槽为 dynamic 时才与 base 规则（末槽即目标）产生差异；纯 token 命令下 `lastTokenIdx` 即末槽，与 base 行为完全一致（§3 第 11/37 组验证）。目标之后的多余 dynamic 槽不进入 `sourceSlots`，由 phase-2 扫描报 `UNMODELLED_NODE`（§3 第 34/35/44/45 组验证，无一漏报）。

## 3. CLI 探针复核（亲自跑，`--cwd 'C:\ws'`，FIX vs BASE）

说明：FIX 列为 rebase 后分支（`9fa62d4`）；BASE 列为 main `a64e716`。`cwd` 未注明时均为 `C:\ws`。原审查的 base 是 `00dc8a6`，本次 base 是当前 main——凡 base 行为与原审查记录不同的地方均已注明原因（均为 main 上已合并的 F-03 等改动所致）。

### 3.1 回归用例（原 FAIL 原因）：全部修好，与 base 输出完全一致

| 命令 | 修后（亲自跑） | base（亲自跑） |
|---|---|---|
| `Copy-Item .\src .\dest @files` | PARTIAL_UNKNOWN：READ src + WRITE dest + UNMODELLED_NODE 23–29 | 同左（完全一致） |
| `Move-Item .\src .\dest @files` | PARTIAL_UNKNOWN：READ src + WRITE dest + DELETE src + UNMODELLED_NODE 23–29 | 同左（完全一致） |
| `Copy-Item .\a.txt .\b.txt @files` | PARTIAL_UNKNOWN：READ a.txt + WRITE b.txt + UNMODELLED_NODE 26–32 | 同左（完全一致） |

### 3.2 F-01 核心验收（原审查 §3.1）：全部保持修后正确

| 命令 | 修后（亲自跑） | 判定 |
|---|---|---|
| `Copy-Item @files .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE 10–16 + WRITE dest，无 READ dest、无 MISSING_DESTINATION | ✓（base：MISSING_DESTINATION + READ dest，F-01 原 bug） |
| `Move-Item @files .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE 10–16 + WRITE dest，无 READ/DELETE dest | ✓（base：READ dest + DELETE dest） |
| `Copy-Item .\src @files` | PARTIAL_UNKNOWN：UNMODELLED_NODE 16–22 + READ src，无 MISSING_DESTINATION | ✓（base：MISSING_DESTINATION） |
| `Copy-Item @files` | PARTIAL_UNKNOWN：MISSING_DESTINATION 0–16 + UNMODELLED_NODE 10–16 | ✓ 与原审查一致 |
| `Copy-Item @files[0] .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE 10–19 + WRITE dest | ✓ |
| `Copy-Item @files.Count .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE 10–22 + WRITE dest | ✓ |
| `Copy-Item @a @b .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE 10–12 + UNMODELLED_NODE 13–15 + WRITE dest | ✓ |
| `Copy-Item .\src .\dest`（不回归） | COMPLETE_WITHIN_SUBSET：READ src + WRITE dest，与 base 完全一致 | ✓ |
| `Copy-Item $UNSET .\dest`（不回归） | PARTIAL_UNKNOWN：UNRESOLVED_VARIABLE 10–16 + WRITE dest，与 base 完全一致 | ✓ |
| `Copy-Item -Path @files -Destination .\dest`（不回归） | PARTIAL_UNKNOWN：MISSING_PATH 0–42 + WRITE dest，与 base 完全一致 | ✓ |
| `Copy-Item @files -Destination .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE 10–16 + WRITE dest（比 base 的 MISSING_PATH 更精确） | ✓ |
| `Copy-Item .\src -Destination @files`（不回归） | PARTIAL_UNKNOWN：MISSING_DESTINATION 0–35 + READ src，与 base 完全一致 | ✓ |
| `Copy-Item @files .\src .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE + READ src + WRITE dest（与 base 效果集一致，仅 UNKNOWN 排放顺序不同：FIX 在前、base 在后） | ✓ |
| `Move-Item @files`（仅 splat） | PARTIAL_UNKNOWN：MISSING_DESTINATION 0–16 + UNMODELLED_NODE 10–16 | ✓ |
| `Copy-Item @files .\dest -Recurse` | PARTIAL_UNKNOWN：UNMODELLED_NODE 10–16 + WRITE dest | ✓ |
| `Copy-Item -Destination .\dest @files` | PARTIAL_UNKNOWN：UNMODELLED_NODE 30–36 + WRITE dest | ✓ |
| `Copy-Item .\a.txt @files .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE 18–24 + READ a.txt + WRITE dest | ✓ |
| `Copy-Item -Recurse @files .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE 19–25 + WRITE dest | ✓ |
| `Copy-Item @files .\dest -Destination .\other` | PARTIAL_UNKNOWN：UNMODELLED_NODE 10–16 + READ dest + WRITE other | ✓（与原审查一致：`-Path` 可多值，`.\dest` 作第二源正确） |

### 3.3 扩大范围逐项核查（原审查 §3.2 抽查 + F-03）

| 命令 | 修后（亲自跑） | 判定 |
|---|---|---|
| `Set-Location @files .\x; Get-Content .\y.txt` | PARTIAL_UNKNOWN：UNKNOWN_CWD ×2 + UNMODELLED_NODE，无 READ，报告 `cwd` 为 null | ✓ F-03 已关闭（原审查：终态 cwd 仍为 `C:\ws\x`；base 本组仍错报 `READ x\y.txt`，但其 `cwd` 已为 null——F-03 的 analyze.ts 部分） |
| `Set-Location @files .\x` | PARTIAL_UNKNOWN：UNKNOWN_CWD 0–12 + UNMODELLED_NODE 13–19，报告 `cwd` 为 null | ✓ F-03 已关闭（原审查：`cwd` 为 `C:\ws\x`） |
| `Set-Content @files .\x.txt` | PARTIAL_UNKNOWN：MISSING_PATH 0–26，无 WRITE | ✓ |
| `Out-File @files .\x.txt` | PARTIAL_UNKNOWN：MISSING_PATH 0–23，无 WRITE | ✓ |
| `New-Item @files myname file` | PARTIAL_UNKNOWN：MISSING_PATH 0–27，无 WRITE | ✓（比 base 的 NEW_ITEM_TYPE 更准） |
| `Invoke-WebRequest @files https://example.com` | PARTIAL_UNKNOWN：MISSING_URL 0–44，无 NETWORK | ✓ 按槽位模型修对；见 F-04（哈希表 splat 歧义，模型局限未变） |
| `Start-Process @files notepad.exe` | PARTIAL_UNKNOWN：MISSING_PROGRAM 0–32，无 EXEC | ✓ 按槽位模型修对；见 F-04 |
| `git @files status` | PARTIAL_UNKNOWN：EXEC git + GIT_SUBCOMMAND 0–17，无 READ `.` | ✓ |
| `Get-Content @files .\x.txt` | READ x.txt + UNMODELLED_NODE 12–18，与 base 完全一致 | ✓ 后位 token 仍读对 |

### 3.4 自加边缘形状（ stress “last TOKEN slot” 规则）

| 命令 | 修后（亲自跑） | 判定 |
|---|---|---|
| `Copy-Item @files .\dest @files2` | PARTIAL_UNKNOWN：UNMODELLED_NODE 10–16 + WRITE dest + UNMODELLED_NODE 24–31 | ✓ 末位 splat 不夺目标 |
| `Copy-Item @files @files2 .\dest` | PARTIAL_UNKNOWN：2× UNMODELLED_NODE + WRITE dest | ✓ |
| `Copy-Item .\src .\dest @files @more` | PARTIAL_UNKNOWN：READ src + WRITE dest + 2× UNMODELLED_NODE，与 base 完全一致 | ✓ |
| `Copy-Item .\src .\dest extra` | COMPLETE_WITHIN_SUBSET：READ src + READ dest + WRITE extra，与 base 完全一致 | 见 R-01（P2 先存，非阻断） |
| `Move-Item @files .\dest @files2` | PARTIAL_UNKNOWN：2× UNMODELLED_NODE + WRITE dest，无 READ/DELETE dest | ✓ |
| `Copy-Item @files .\src .\dest @files2` | PARTIAL_UNKNOWN：UNMODELLED_NODE + READ src + WRITE dest + UNMODELLED_NODE | ✓ 首尾双 splat 均报 |
| `Copy-Item .\src @files .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE 16–22 + READ src + WRITE dest | ✓ |
| `Copy-Item .\src .\dest @files; Get-Content .\z.txt` | PARTIAL_UNKNOWN：READ src + WRITE dest + READ z.txt + UNMODELLED_NODE，与 base 完全一致 | ✓ 末位 splat 不污染后续 cwd |
| `Copy-Item .\src @files @more` | PARTIAL_UNKNOWN：2× UNMODELLED_NODE + READ src，无 MISSING_DESTINATION | ✓ 目标 dynamic 时两个 splat 均报 |
| `Copy-Item @files @more` | PARTIAL_UNKNOWN：2× UNMODELLED_NODE | ✓ |
| `Move-Item @files @more .\dest` | PARTIAL_UNKNOWN：2× UNMODELLED_NODE + WRITE dest | ✓（base：READ dest + DELETE dest） |
| `Copy-Item .\src .\dest @files -Recurse` / `-Force` | 与 base 完全一致：READ src + WRITE dest + UNMODELLED_NODE | ✓ splat 后接 flag 不干扰 |
| `Remove-Item @files .\x.txt` | DELETE x.txt + UNMODELLED_NODE，与 base 完全一致 | ✓ 其余 handler 未受影响 |
| `Set-Location .\x` | COMPLETE_WITHIN_SUBSET，`cwd` 为 `C:\ws\x`，与 base 完全一致 | ✓ |
| `Set-Location $Dir/sub` | PARTIAL_UNKNOWN：UNRESOLVED_VARIABLE，`cwd` 为 null，与 base 完全一致 | ✓ FIX-06-F01 复合目标未回归 |
| `Start-Process notepad.exe @files` | PARTIAL_UNKNOWN：EXEC notepad.exe + START_PROCESS_ARGS 26–32 | ✓ F-05 的 span 收窄保持（base 为 0–32） |
| `Set-Location .\a .\b` | COMPLETE_WITHIN_SUBSET，`cwd` 为 `C:\ws\a`，与 base 完全一致 | ✓ F-06 先存未变 |
| `New-Item .\p myname file extra` | COMPLETE_WITHIN_SUBSET：WRITE `p\myname`，与 base 完全一致 | ✓ F-06 先存未变 |

### 3.5 F-02 具名混绑（排队跟进项，未变、未修）

| 命令 | 修后（亲自跑） | 判定 |
|---|---|---|
| `Copy-Item -Path @files .\dest` | PARTIAL_UNKNOWN：MISSING_DESTINATION 0–29 + READ dest，与 base 完全一致 | 先存问题，未变；排队跟进任务须覆盖 |
| `Copy-Item -Path .\a.txt .\dest` | PARTIAL_UNKNOWN：MISSING_DESTINATION 0–30 + READ a.txt + READ dest，与 base 完全一致 | 先存问题，未变（非 splat 触发） |
| `Copy-Item -LiteralPath @files .\dest` | PARTIAL_UNKNOWN：MISSING_DESTINATION 0–36 + READ dest，与 base 完全一致 | 先存问题，未变；`-LiteralPath` 与 `-Path` 行为相同，跟进任务须同时覆盖两者 |

### 3.6 施工员日志核对

施工员 `evidence/tests/t013-fix13-f01-fix1-post-cli.log`、`fix1-rebased-cli.log` 与亲自重跑逐项一致：三组回归用例、`Copy-Item @files .\dest @files2`、F-03 两组 Set-Location 的输出（含 span 与未知码）均已独立复现，输出一致。施工员旧版 `fix1-targeted.log`（268 测试）为 rebase 前的中间运行，已被 `fix1-rebased-targeted.log`（272 测试）取代；后者与亲自重跑完全一致（见 §4）。施工员旧版 `fix1-full.log`（1137/1138，仅 P95 flake）为 rebase 前运行（base `dc663c4`）；rebase 后日志 `fix1-rebased-full.log`（1241/1242，仅 1 失败）与亲自重跑的差值恰为 F-03 的 12 个 report 测试（见 §4）。

## 4. 测试套件亲自重跑（rebase 后状态 `9fa62d4`，审查 worktree）

| 命令 | 结果（亲自跑） | 施工员声称 |
|---|---|---|
| `npm run typecheck` | exit 0 | exit 0 ✓ |
| `npm run verify:oracle` | exit 0，1277 checks，0 failures，PASS | 1277/0 ✓ |
| `npx vitest run tests/parser/powershell.test.ts tests/semantics/powershell.test.ts tests/adversarial/adversarial.test.ts` | exit 0，3 文件，272/272 通过（parser 83 + semantics 136 + adversarial 53） | 靶向 272（rebase 后日志）✓；旧版 fix1 日志 268 为 rebase 前中间运行，已取代 |
| `npm test`（全量，审查树） | 1254/1254，零失败 | rebase 后日志 1241/1242（仅 1 失败：§11.3 P95 flake）——差值 +12 恰为 main 上 F-03 的 12 个 report 测试；本次运行 P95 未触发（负载敏感 flake） |
| `npm test`（全量，干净 base `a64e716`） | 1231/1231，零失败 | —（base 本身全绿） |

结论：全量差值 1254−1231 = 23，恰为 FIX-13-F01 新增的 17 测试 + FIX1 新增的 6 测试，全部通过；无任何非 flake 失败。测试套件本身不构成 FAIL 原因。

## 5. Findings

### F-03（P1，原审查 follow-up，现已 CLOSED）：`Set-Location @files .\x` 的报告终态 cwd 已为 null
- 复现（修后，`--cwd 'C:\ws'`，亲自跑）：`Set-Location @files .\x` → PARTIAL_UNKNOWN，unknowns `[UNKNOWN_CWD 0–12, UNMODELLED_NODE 13–19]`，报告 `cwd` 为 null；`Set-Location @files .\x; Get-Content .\y.txt` → 同样 unknowns 另加 `UNKNOWN_CWD 37–44`，无 READ，`cwd` 为 null。原审查记录的 `cwd` 为 `C:\ws\x` 已不存在。
- 关闭条件：F-03（`a64e716`，`derivePwshFinalCwd` 把 splat marker 当占位槽）+ 本次 FIX-13-F01（rules 层 `UNKNOWN_CWD` + 无 READ）两者结合；单有 F-03 时 base 仍错报 `READ x\y.txt`（§3.3），单有 FIX-13-F01 时按原审查记录 `cwd` 仍滑向 `.\x`。F-03 合并记录中“rules-layer UNKNOWN_CWD applies once FIX-13-F01 lands”的注记现已验证成立。
- 另：施工员语义测试标题称 “Set-Location @files .\x does not move the cwd to .\x”——现报告 `cwd` 字段本身亦为 null，标题所称在效果层与报告字段层均成立。

### F-02（P1，先存 follow-up，仍 OPEN，不构成 FAIL 原因）：具名 `-Path`/`-LiteralPath` + 位置目标混绑缺口仍存在
- 复现（修后与 base 输出完全一致，亲自双跑）：`Copy-Item -Path @files .\dest` 与 `Copy-Item -LiteralPath @files .\dest` 均 → `MISSING_DESTINATION + READ dest`；`Copy-Item -Path .\a.txt .\dest`（无 splat）同样 `MISSING_DESTINATION + READ a.txt + READ dest`。缺口与 splat 无关，FIX1 既未引入也未修复。
- 跟进任务须同时覆盖 splat 与非 splat 两种触发，以及 `-Path` 与 `-LiteralPath` 两种具名写法（修法方向见原审查 F-02：具名 `-Path`/`-LiteralPath` 存在时，首个位置槽即目标）。

### R-01（P2，新发现，先存观察，不构成 FAIL 原因）：多余 TOKEN 位置参数仍取目标角色
- 复现（修后与 base 输出完全一致，亲自双跑）：`Copy-Item .\src .\dest extra` → COMPLETE_WITHIN_SUBSET，effects `[READ src, READ dest, WRITE extra]`，unknowns `[]`。第三个 token 位置参数 `extra` 被当成目标，真正的目标 `.\dest` 被读作源，且报告为 COMPLETE（无任何 unknown 点名多余参数）。
- 定性：先存、与 splat 无关、本次未动；FIX1 commit message 所称 “No excess slots remain for Copy/Move” 仅对 dynamic 超限槽成立——token 超限槽仍按“末 token 即目标”悄悄重定角色。属原审查 F-06（多余位置参数被静默丢弃）同一家族，只是 Copy/Move 的形状是“重定角色”而非“丢弃”。登记即可，建议 F-06 跟进任务一并处理（Copy/Move 的多余 token 位置参数应报超限 unknown，而非静默改写目标）。

### F-04（P2，模型局限，未变）：哈希表 splat 歧义
- 原审查 F-04 未变：`Invoke-WebRequest @files https://example.com` 仍仅报 `MISSING_URL`（URL 的 NETWORK 消失）、`Start-Process @files notepad.exe` 仍仅报 `MISSING_PROGRAM`（EXEC 消失），且无 `EXTRA_ARGUMENT` 点名被丢的 token。工具无法区分数组与哈希表 splat，全线采用数组模型是一致的选择，状态保持 PARTIAL_UNKNOWN（fail-closed），不阻断。

### F-05（P2，观察，非缺陷）：Start-Process 的 `START_PROCESS_ARGS` span 收窄保持
- 复现（亲自双跑）：`Start-Process notepad.exe @files` → 修后 `START_PROCESS_ARGS 26–32`（精确指向 `@files`），base 为 `0–32`。span 更准，未丢任何信息；FIX1 未动此行为。

### F-06（P2，先存，登记即可）：多余位置参数被静默丢弃且报告 COMPLETE
- 复现（修后与 base 完全一致，亲自双跑）：`Set-Location .\a .\b` → COMPLETE_WITHIN_SUBSET，`cwd` 为 `C:\ws\a`；`New-Item .\p myname file extra` → COMPLETE_WITHIN_SUBSET，WRITE `p\myname`，第四 token 无声消失。先存、与 splat 无关、本次未动；登记即可（见 R-01，建议与 R-01 一并处理）。

## 6. 已知局限定性汇总（沿用原审查 §6 (a)–(c)，本次未变）

- (a) 裸 splatting 可见原因码仍为 `MISSING_PATH`/`MISSING_DESTINATION` 而非 splatting 专属码：本次 `Copy-Item @files` 可见码为 `MISSING_DESTINATION` + `UNMODELLED_NODE`，源侧已有 `UNMODELLED_NODE` 点名 splat，符合预期。
- (b) `@(1,2)` / `@{a=1}` / `(@files)` 不变：本次未复测，改动不涉及 parser 层，无理由变化。
- (c) `> @files` 重定向目标未动：本次未复测，改动不涉及重定向处理。
- `git clone @files <url>` 的 rest 位移问题：不存在（原审查已确认，本次抽查 `git @files status` 修对，见 §3.3）。

## 7. 备注

- 审查 worktree `~/workspace/projects/P036-shellfootprint-t013-fix13-f01-rereview`（临时分支 `tmp-f01-rereview-rebase`，rebase 后 tip `9fa62d4`）与 base worktree `~/workspace/projects/P036-shellfootprint-t013-fix13-f01-rereview-base`（detached HEAD `a64e716`）均保留；两 worktree 内 `node_modules` 为 symlink；审查结束时除本记录文件外 `git status` 干净；未改施工分支的工作树内容，未合并。
- 本记录提交于分支 `t013-fix13-f01`（父提交 `49258c6`，仅追加本文件）；rebase 到当前 main 的验证见 §1（干净，tip `9fa62d4`），合并时由主聊按常规流程处理。
- 本次 FIX VERIFIED 的唯一待办是排队跟进项：F-02（具名混绑，P1）与 R-01/F-06（多余位置参数，P2），均不阻断本次合并；T014 发布仍需另行处理 review-pack check 7 的结构性 FAIL（Sam 待定）与 F-02 的派单时序（原定 FIX-13-F01 合并后再派）。
