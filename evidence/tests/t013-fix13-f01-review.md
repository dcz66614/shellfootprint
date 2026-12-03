# P036 T013-FIX-13-F01 独立审查记录

- 审查员：独立审查员（全新会话，与施工员隔离）
- 审查对象：`~/workspace/projects/P036-shellfootprint-t013-fix13-f01-review`，detached HEAD `e53a45c`（分支 `t013-fix13-f01` 的施工 commit），base `00dc8a6`
- 任务原文：`evidence/tests/t013-fix13-review.md` §5 F-01（P1：Copy-Item/Move-Item 的 splatted 源导致目标被误标为源）
- 审查日期：2026-12-01 UTC
- 方法：只读审查（除本记录文件外未改审查 worktree 任何文件；未动施工 worktree 与分支）。审查 worktree 内 `node_modules` 为到主仓库的 symlink。CLI 与测试均在审查 worktree 内亲自跑；base 对照在 `~/workspace/projects/P036-shellfootprint-t013-fix13-f01-basecheck`（detached HEAD `00dc8a6`）里跑。CLI 一律 `--shell pwsh --cwd 'C:\ws' --format json`。探针矩阵脚本 `/tmp/f01-review-probe.py`，完整输出 `/tmp/f01-review-probe.txt`（56 组 × 双树）。

## Verdict：FAIL

F-01 的核心验收点已达到（`Copy-Item @files .\dest` / `Move-Item @files .\dest` 不再把目标读作源、不再 DELETE 目标），但本次提交引入了一个新的同类 P1 回归：**末位多余 splat 会把已配对的目标翻成源**——`Copy-Item .\src .\dest @files` 在 base 上正确报告 `WRITE dest`，修后报告 `READ dest`；`Move-Item .\src .\dest @files` 修后更对 `dest` 补发 `DELETE dest`。这是 F-01 同类的错误效果归属，且是本次改动新引入的（base 全对），按定级规则为 P1，必须修后再审，不能合并。

其余 findings：P1 × 2（均为先存问题、follow-up，不构成 FAIL 原因：F-02 具名+位置混绑缺口修前后完全一致；F-03 终态 cwd 仍滑向 `.\x`，修前后完全一致）、P2 × 3。

## 1. Diff 核对（逐行）

`git diff 00dc8a6..e53a45c` 共 14 文件、+1016/−90，与施工员声称的范围一致：

| 文件 | 改动 | 核对 |
|---|---|---|
| `src/rules/powershell.ts` | +207/−90 | 与声称一致，见 §2 |
| `tests/semantics/powershell.test.ts` | +193（16 新测试） | 与声称一致；覆盖 Copy/Move 核心、Set/Add-Content、Out-File、Export-Csv、New-Item、Set-Location、Invoke-WebRequest、Start-Process、git、Rename-Item、多路径 cmdlet |
| `tests/adversarial/adversarial.test.ts` | +21（1 新测试） | 与声称一致；`Copy-Item @files .\dest` / `Move-Item @files .\dest` 写目标、Move-Item 无 DELETE |
| `evidence/tests/t013-fix13-f01-*.log` ×11 | 验收日志 | 仅日志，无代码影响 |

禁碰文件零改动（`git diff --name-only 00dc8a6..e53a45c` grep 验证，无命中）：`fixtures/commands`、`fixtures/expected`、`fixtures/ORACLE_INDEX.md`、`package-lock.json`、`evidence/s0/`、`METRICS_REPORT.md`。另核：`src/parsers/`、`src/core/`、`src/paths/` 零改动（本次只动 `src/rules/powershell.ts`）。

### §2 施工改动逐行核实

1. `Segment.items` 新增 `{ type: "dynamic"; event }`，`Segment.dynamicPositionals: PwshEvent[]`（`src/rules/powershell.ts:330–345`）。✓ 与注释一致。
2. `buildSegments`：不产 token 的 splatting marker（`kind:"unmodeled"` + `dynamic` + `reason:"splatting"`）按 span 包含关系去重，只保留最外层 marker，进 `dynamicItems`，段关闭时并入 `items` 按 `startByte` 排序（约 L505–540）。✓。`@files[0]` / `@files.Count` 的内外双 marker 只留外层，语义测试断言单 UNKNOWN（10–19 / 10–22），CLI 复核一致。
3. `bindParams`：dynamic 项遇 `pending` 具名参数时被该参数消费（值保持 null，`pendingUnknown` 时补 `UNMODELLED_PARAMETER`）；无 pending 时进 `dynamicPositionals`（约 L1049–1085）。✓。`Get-Content -Path @files` / `Set-Content -Path @files -Value hello` / `Copy-Item -Path @files -Destination .\dest` 仍报 `MISSING_PATH`，与修前一致（CLI §3 X21/X22/F01j）。
4. `positionalSlots` / `slotToken` / `extraSlots`（约 L1137–1210）：位置槽按源顺序合并 token 与 dynamic 占位；`slotToken(i)` 在槽位为 dynamic 或缺失时返 null；`extraSlots` 只对超限 token 发 `EXTRA_ARGUMENT`，dynamic 槽留给 phase-2。✓ 机制与注释一致。
5. `handleCopyMove`（L1670 起）：`destSlot = slots[slots.length - 1]`（L1685），`sourceSlots = slots.slice(0, -1)`（L1686）；dynamic 源槽先报 `UNMODELLED_NODE`（防 `MISSING_*` 段 span 吞掉它）；`destIsDynamic` 时不报 `MISSING_DESTINATION`；`namedSource === null && sourceSlots.length === 0` 时才报 `MISSING_PATH`。前半正确（修好了 F-01 首位 splat），但 L1685 的“末槽即目标”是 F-01（P1，§5）的新回归根因。
6. 其余 handler 一律 `segment.positionals[i]` → `slotToken(segment, i)`：Set-Location（L1390）、Set/Add-Content、Out-File、Export-Csv、New-Item（path/name/type 三槽）、Invoke-WebRequest（Uri 槽）、Start-Process（FilePath 槽）、git 子命令槽。✓ 逐项 CLI 复核见 §3。
7. `handleStartProcess` 的 `rest` 过滤现含 dynamic 项，span 计算改走 `itemSpan`；`handlePowershellNative` / `handleInterpreter` / `handlePackageManager` 的 span 计算同样改走 `itemSpan`（dynamic 项计入 span）。✓。可观测变化只有 X14 的 span 收窄（见 F-05，精度提升，非缺陷）；X29/X30（`Write-Output @files`、`python @files`）修前后输出完全一致。

## 3. CLI 探针复核（亲自跑，`--cwd 'C:\ws'`，FIX vs BASE）

### 3.1 F-01 核心验收：全部通过

| 命令 | 修后（亲自跑） | base（亲自跑） |
|---|---|---|
| `Copy-Item @files .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE 10–16 + WRITE dest，无 READ dest、无 MISSING_DESTINATION | PARTIAL_UNKNOWN：MISSING_DESTINATION + READ dest |
| `Move-Item @files .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE 10–16 + WRITE dest，无 READ/DELETE dest | PARTIAL_UNKNOWN：MISSING_DESTINATION + READ dest + DELETE dest |
| `Copy-Item .\src @files` | PARTIAL_UNKNOWN：UNMODELLED_NODE 16–22 + READ src，无 MISSING_DESTINATION | PARTIAL_UNKNOWN：MISSING_DESTINATION + READ src |
| `Copy-Item @files` | PARTIAL_UNKNOWN：MISSING_DESTINATION 0–16 + UNMODELLED_NODE 10–16，无 MISSING_PATH | PARTIAL_UNKNOWN：MISSING_PATH |
| `Copy-Item @files[0] .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE 10–19 + WRITE dest | MISSING_DESTINATION + READ dest |
| `Copy-Item @files.Count .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE 10–22 + WRITE dest | MISSING_DESTINATION + READ dest |
| `Copy-Item @a @b .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE 10–12 + UNMODELLED_NODE 13–15 + WRITE dest | MISSING_DESTINATION + READ dest |
| `Copy-Item .\src .\dest`（不回归） | COMPLETE：READ src + WRITE dest，与 base 完全一致 | 同左 |
| `Copy-Item $UNSET .\dest`（不回归） | PARTIAL_UNKNOWN：UNRESOLVED_VARIABLE + WRITE dest，与 base 完全一致 | 同左 |
| `Copy-Item -Path @files -Destination .\dest`（不回归） | PARTIAL_UNKNOWN：MISSING_PATH + WRITE dest，与 base 完全一致 | 同左 |
| `Copy-Item @files -Destination .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE 10–16 + WRITE dest（比 base 的 MISSING_PATH 更精确） | MISSING_PATH + WRITE dest |
| `Copy-Item .\src -Destination @files` | PARTIAL_UNKNOWN：MISSING_DESTINATION + READ src，与 base 完全一致 | 同左 |
| `Copy-Item @files .\src .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE + READ src + WRITE dest（与 base 效果集一致，仅顺序不同） | 同左 |
| `Move-Item @files`（仅 splat） | PARTIAL_UNKNOWN：UNMODELLED_NODE + MISSING_DESTINATION，无 DELETE | MISSING_PATH |
| `Copy-Item @files .\dest -Recurse` | PARTIAL_UNKNOWN：UNMODELLED_NODE + WRITE dest | MISSING_DESTINATION + READ dest |
| `Copy-Item -Destination .\dest @files` | PARTIAL_UNKNOWN：UNMODELLED_NODE 30–36 + WRITE dest（比 base 的 MISSING_PATH 更精确） | MISSING_PATH + WRITE dest |
| `Copy-Item .\a.txt @files .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE + READ a.txt + WRITE dest | READ a.txt + WRITE dest + UNMODELLED_NODE |
| `Copy-Item -Recurse @files .\dest` | PARTIAL_UNKNOWN：UNMODELLED_NODE + WRITE dest | MISSING_DESTINATION + READ dest |
| `Copy-Item @files .\dest -Destination .\other` | PARTIAL_UNKNOWN：UNMODELLED_NODE + READ dest + WRITE other（与 base 效果集一致；`-Path` 可多值，`.\dest` 作第二源正确） | 同左 |

### 3.2 扩大范围逐项核查：修前错、修后对（Set-Location 除外，见 F-03）

| 命令 | 修后（亲自跑） | base（亲自跑） | 判定 |
|---|---|---|---|
| `Set-Location @files .\x; Get-Content .\y.txt` | PARTIAL_UNKNOWN：UNKNOWN_CWD ×2 + UNMODELLED_NODE，无 READ | PARTIAL_UNKNOWN：READ `x\y.txt` + UNMODELLED_NODE | 效果已修对；但报告终态 cwd 仍为 `C:\ws\x`，见 F-03 |
| `Set-Content @files .\x.txt` | PARTIAL_UNKNOWN：MISSING_PATH，无 WRITE | WRITE x.txt + UNMODELLED_NODE | ✓ 修对 |
| `Add-Content @files .\x.txt` | PARTIAL_UNKNOWN：MISSING_PATH，无 WRITE | WRITE x.txt + UNMODELLED_NODE | ✓ 修对 |
| `Out-File @files .\x.txt` | PARTIAL_UNKNOWN：MISSING_PATH，无 WRITE | WRITE x.txt + UNMODELLED_NODE | ✓ 修对 |
| `Export-Csv @files .\x.csv` | PARTIAL_UNKNOWN：MISSING_PATH，无 WRITE | WRITE x.csv + UNMODELLED_NODE | ✓ 修对 |
| `New-Item @files myname file` | PARTIAL_UNKNOWN：MISSING_PATH，无 WRITE | NEW_ITEM_TYPE | ✓ 修对（比原来更准） |
| `New-Item .\p myname file` | COMPLETE：WRITE `p\myname`，与 base 一致 | 同左 | ✓ 不回归 |
| `Invoke-WebRequest @files https://example.com` | PARTIAL_UNKNOWN：MISSING_URL，无 NETWORK | NETWORK example.com + UNMODELLED_NODE | 按槽位模型修对；见 F-04（哈希表 splat 歧义） |
| `Start-Process @files notepad.exe` | PARTIAL_UNKNOWN：MISSING_PROGRAM，无 EXEC | EXEC notepad.exe + START_PROCESS_ARGS | 按槽位模型修对；见 F-04 |
| `git @files status` | PARTIAL_UNKNOWN：EXEC git + GIT_SUBCOMMAND，无 READ `.` | READ `.` + EXEC git + UNMODELLED_NODE | ✓ 修对 |
| `git clone @files https://example.com/r.git` | PARTIAL_UNKNOWN：EXEC + NETWORK url + WRITE `r` + UNMODELLED_NODE，与 base 一致 | 同左 | ✓ 无 rest 位移，修前已对 |
| `git clone https://example.com/r.git @files` | 同上，UNMODELLED_NODE 36–42，与 base 一致 | 同左 | ✓ 无 rest 位移 |
| `git clone @files` | PARTIAL_UNKNOWN：EXEC + MISSING_URL，与 base 一致 | 同左 | ✓ |
| `Copy-Item .\src .\dest -Destination @files` | PARTIAL_UNKNOWN：READ src + WRITE dest + UNMODELLED_NODE 36–42，与 base 一致 | 同左 | ✓（具名消费 splat 未被静默吞掉，phase-2 仍报 marker） |
| `Rename-Item @files .\b.txt` /  plain | PARTIAL_UNKNOWN：UNKNOWN_COMMAND，与 base 一致 | 同左 | ✓（F-01 建议的 Rename-Item 覆盖已验证：仍未知命令） |
| `Get-Content @files .\x.txt` / `Remove-Item @files .\x.txt` / `Test-Path @files .\x.txt` / `Get-ChildItem @files .\x.txt` | READ/DELETE x.txt + UNMODELLED_NODE，与 base 一致 | 同左 | ✓ 后位 token 仍读对 |
| `Set-Content -Path @files -Value hello` / `Get-Content -Path @files` | PARTIAL_UNKNOWN：MISSING_PATH，与 base 一致 | 同左 | ✓ 具名消费路径不变 |
| `Write-Output @files` / `python @files` | UNKNOWN_COMMAND / PYTHON_COMMAND，与 base 一致 | 同左 | ✓ `itemSpan` 改动无可观测影响 |

### 3.3 施工员日志核对

施工员 `evidence/tests/t013-fix13-f01-pre-repro.log`、`pre-repro2.log`、`post-cli.log`、`post-cli2.log` 与亲自重跑逐项一致：pre-repro 的 base 错位、post-cli 的修后矩阵、pre-repro2 的 11 组 base 行为（`Set-Location .\a .\b`、`Copy-Item -Path …` 两组、`git clone` 两组、`New-Item … extra`、`Start-Process notepad.exe @files`、`Invoke-WebRequest … -OutFile @files`、`Copy-Item @a @b .\dest`）均已在 base 上独立复现，输出一致。施工员全量日志两份（1129/1131 与 1130/1132，均为 2 失败）与亲自重跑一致（§4）。

## 4. 测试套件亲自重跑

| 命令 | 结果（亲自跑） | 施工员声称 |
|---|---|---|
| `npm run typecheck` | exit 0 | exit 0 ✓ |
| `npm run verify:oracle` | exit 0，1277 checks，0 failures，PASS | 1277/0 ✓ |
| `npx vitest run tests/parser/powershell.test.ts tests/semantics/powershell.test.ts tests/adversarial/adversarial.test.ts` | exit 0，3 文件，262/262 通过（parser 83 + semantics 128 + adversarial 51） | 靶向 211（parser 83 + semantics 128）✓；另亲自加跑 adversarial 51/51 |
| `npm test`（全量，审查树） | 1130/1132，仅 2 失败：`tests/metrics/metrics.test.ts` §11.3 P95（实测 405.0ms > 300ms）与 `tests/server/launch.test.ts`（60s 启动超时） | 两份日志均为 2 失败 ✓ |
| `npm test`（全量，干净 base `00dc8a6`） | 1114/1115，仅 1 失败：§11.3 P95（pwsh 486.0ms > 300ms） | base flakes 日志 1 失败（P95 587.5ms）✓ 同类复现 |
| `npx vitest run tests/server/launch.test.ts`（审查树单独重跑） | exit 0，1/1 通过（16.2s） | — |

结论：全量差值 1132−1115 = 17，恰为新增的 16 个语义测试 + 1 个对抗测试，全部通过；两项失败均为既存负载敏感 flake（P95 在干净 base 上复现；launch 在审查树上单独重跑即通过）。测试套件本身不构成 FAIL 原因。

## 5. Findings

### F-01（P1，新增回归，阻断）：末位多余 splat 把已配对的目标翻成源
- 复现（修后，`--cwd 'C:\ws'`，亲自跑；base 同命令全对）：
  - `Copy-Item .\a.txt .\b.txt @files` → PARTIAL_UNKNOWN，effects `[UNKNOWN unmodelled-node, READ a.txt (pwsh.copy-item.read), READ b.txt (pwsh.copy-item.read)]`，unknowns `[UNMODELLED_NODE 26–32]`。base：`[READ a.txt, WRITE b.txt, UNKNOWN unmodelled-node]`。
  - `Copy-Item .\src .\dest @files` → 同上：`READ src + READ dest + UNMODELLED_NODE 23–29`。base：`READ src + WRITE dest + UNMODELLED_NODE`。
  - `Move-Item .\src .\dest @files` → PARTIAL_UNKNOWN，effects `[UNKNOWN unmodelled-node, READ src, READ dest, DELETE src (pwsh.move-item.delete), DELETE dest (pwsh.move-item.delete)]`。base：`[READ src, WRITE dest, DELETE src, UNKNOWN unmodelled-node]`——修后对 `dest` 凭空多出 `READ + DELETE`，即对写目标的破坏性效果错误归属，与 F-01 原文最尖锐的情形（`DELETE dest`）完全相同，只是换了个触发形状。
- 根因：`handleCopyMove`（`src/rules/powershell.ts:1684–1686`）无条件取末槽为目标：`destSlot = slots[slots.length - 1]`，`sourceSlots = slots.slice(0, -1)`。槽数 ≤2 时正确（首位/中位 splat 时末槽确为目标）；槽数 ≥3 且 splat 在末位时，真正的目标（1 号槽）被划入 `sourceSlots`，splat 反而成了目标。正确模型应为：无具名 `-Destination` 时目标是 1 号槽（`slotToken(segment, 1)`），0 号槽及具名 `-Path` 为源，2 号及以后的槽为超限（`EXTRA_ARGUMENT`，dynamic 槽留给 phase-2）。`@files .\src .\dest`（3 槽、splat 在首位）修后正确，正是同一规则的另一面，证实“末槽即目标”只是碰巧在 splat 居首/居中时成立。
- 定级 P1：报告状态仍为 PARTIAL_UNKNOWN（fail-closed），但已知效果归属错误且涉及 DELETE；与 F-01 本身的定级（PARTIAL 报告内的错误归属 = P1）同类；且是本次提交新引入的回归（base 三组全对），施工员测试未覆盖末位 splat 形状（16 个新语义测试 + 1 个对抗测试均无 `… .\dest @files` 用例）。
- 修复方向：`handleCopyMove` 按槽位下标定角色（目标 = 1 号槽），超限槽走 `extraSlots`；补语义测试 `Copy-Item .\src .\dest @files` / `Move-Item .\src .\dest @files` / `Copy-Item .\a.txt .\b.txt @files`（修后应为 `READ src + WRITE dest + UNMODELLED_NODE`，Move-Item 仅 `DELETE src`）。

### F-02（P1，先存 follow-up，不构成 FAIL 原因）：具名 `-Path` + 位置目标混绑缺口仍存在
- 复现（修后与 base 输出完全一致，亲自双跑）：
  - `Copy-Item -Path @files .\dest` → PARTIAL_UNKNOWN，effects `[UNKNOWN missing-destination, READ dest]`，unknowns `[MISSING_DESTINATION 0–29]`——与 F-01 原文同一错位（目标被读作源 + 目标报缺失），只是经具名 `-Path` 触发。
  - 对照 `Copy-Item -Path .\a.txt .\dest`（无 splat）→ 同样 `MISSING_DESTINATION + READ a.txt + READ dest`。缺口与 splat 无关，是 `handleCopyMove` 的通用问题：`destFromPositional` 要求 `slots.length >= 2`（L1684），却不计具名 `-Path` 已占源槽；具名 `-Path` 的值又为 null（splat 被消费后值保持 null；实值同理），`namedValue` 返 null，于是 lone positional 被当成源。
- 定级 P1（PARTIAL 报告内的错误效果归属，同 F-01 定级），先存问题：base 行为完全相同，本次提交既未引入也未修复；按派单指示定级并登记，不当作本次失败。跟进任务须同时覆盖 splat 与非 splat 两种触发（修法：具名 `-Path`/`-LiteralPath` 存在时，首个位置槽即目标）。

### F-03（P1，先存 follow-up，不构成 FAIL 原因）：`Set-Location @files .\x` 的报告终态 cwd 仍滑向 `.\x`
- 复现（亲自跑）：
  - 修后 `Set-Location @files .\x` → PARTIAL_UNKNOWN，unknowns `[UNKNOWN_CWD 0–12, UNMODELLED_NODE 13–19]`，但报告 `cwd` 字段为 `C:\ws\x`。
  - 修后 `Set-Location @files` → 同样 unknowns，`cwd` 为 `None`（正确）。
  - 修后 `Set-Location @files .\x; Get-Content .\y.txt` → PARTIAL_UNKNOWN，`[UNKNOWN_CWD, UNMODELLED_NODE, UNKNOWN_CWD]`，无 READ，但终态 `cwd` 仍为 `C:\ws\x`。base 三组行为完全相同（除 base 的 `Get-Content` 错报 `READ x\y.txt` 外）。
- 根因：报告终态 cwd 由 `src/core/analyze.ts` 的 `derivePwshFinalCwd` 另行推导（不在本次改动的 `src/rules/` 内）。其候选过滤（L1048–1055）只认 `kind` 为 `argument` / `string` / `variable` / `expression` 的事件，不认 splatting marker（`kind:"unmodeled"`），于是 `.\x` 成为首个候选（L1088 `first = deduped[0]`）并被 `applyCd` 到 `C:\ws\x`。rules 层的效果已修对（`UNKNOWN_CWD`、无 READ），但报告的 `cwd` 字段仍是一个错误的已知值。
- 定级 P1（PARTIAL 报告内的错误已知值，同 F-01 定级），先存问题：base 完全相同，本次提交未引入；跟进任务应在 `derivePwshFinalCwd` 里把 unmodeled/dynamic marker 当作占位槽（或遇 splat 即判 cwd 不可靠）。另：施工员语义测试标题称 “Set-Location @files .\x does not move the cwd to .\x”，只断言了 effects/unknowns，未断言报告 `cwd`——标题所称的“不移动”只在效果层面成立，报告字段层面不成立，补测试时应断言 `cwd` 为 null。

### F-04（P2）：单位置参数 cmdlet 的 splat 占位丢掉了后位已知 token，且无任何 unknown 点名它
- 复现（修后，亲自跑）：
  - `Invoke-WebRequest @files https://example.com` → PARTIAL_UNKNOWN，仅 `[MISSING_URL 0–44]`，`https://example.com` 的 NETWORK 消失，且无 `EXTRA_ARGUMENT`（`handleInvokeWeb` 在 Uri 为 null 时提前返回，`extraSlots` 未执行；即使执行，段 span 的 `MISSING_URL` 也会在去重里吞掉它）。
  - `Start-Process @files notepad.exe` → PARTIAL_UNKNOWN，仅 `[MISSING_PROGRAM 0–32]`，无 EXEC，且 `notepad.exe`（按槽位模型应为 ArgumentList）无任何 unknown 点名（handler 在 program 为 null 时提前返回）。
- 定性：按本次修复的槽位模型（splat 占一个位置槽，数组 splat 语义）修后是对的——Uri/FilePath 槽确为未知；但按哈希表 splat 语义，`@files` 按名绑定，后位 token 才是 Uri/FilePath，修后就丢了一个已知效果。工具无法区分数组与哈希表 splat，本次全线采用数组模型是一致的选择，且状态保持 PARTIAL_UNKNOWN（fail-closed），故不阻断。登记为模型局限：后续若要区分，应在能判定 splat 形态时再认后位 token；至少应让被丢的 token 留下一条 `EXTRA_ARGUMENT`（目前被段 span 的 `MISSING_*` 去重吞掉）。
- 位置：`src/rules/powershell.ts` `handleInvokeWeb`（Uri 槽 `slotToken(segment, 0)`）、`handleStartProcess`（FilePath 槽 `slotToken(segment, 0)`）。施工员已将两组行为 pin 进语义测试（“reports the URL missing, never a network effect” / “reports the program missing, never an exec of it”），属有意取舍，非疏漏。

### F-05（P2，观察，非缺陷）：Start-Process 的 `START_PROCESS_ARGS` span 收窄是精度提升
- 复现（亲自双跑）：`Start-Process notepad.exe @files` → 修后 `START_PROCESS_ARGS 26–32`（精确指向 `@files`），base 为 `0–32`（整段）。根因是 `handleStartProcess` 的 `rest` 计算现含 dynamic 项（`itemSpan`）。span 更准，未丢任何信息；无测试 pin 住该 span，建议跟进任务补一个断言（26–32）以防回退。

### F-06（P2，先存，登记即可）：多余位置参数被静默丢弃且报告 COMPLETE
- 复现（修后与 base 完全一致，亲自双跑）：
  - `Set-Location .\a .\b` → COMPLETE_WITHIN_SUBSET，effects `[]`，unknowns `[]`，cwd `C:\ws\a`（第二位置参数无声消失；真实 PowerShell 会报绑定错误）。
  - `New-Item .\p myname file extra` → COMPLETE_WITHIN_SUBSET，WRITE `p\myname`，第四 token 无声消失（`extraSlots(…, 4, …)` 允 4 槽而 handler 只建模 3 槽）。
- 定性：先存、与 splat 无关、本次未动；登记即可，另派任务时顺带处理（`Set-Location` 应报超限 unknown；`New-Item` 的 keep 值应与建模槽数对齐或说明）。

## 6. 已知局限定性汇总（沿用 FIX-13 审查的 (a)–(c)，本次未变）

- (a) 裸 splatting 可见原因码仍为 `MISSING_PATH` 而非 splatting 专属码（FIX-13 F-02，P2）：本次 `Copy-Item @files` 可见码为 `MISSING_DESTINATION` + `UNMODELLED_NODE`，源侧已有 `UNMODELLED_NODE` 点名 splat，符合预期。
- (b) `@(1,2)` / `@{a=1}` / `(@files)` 不变（FIX-13 F-03，P2）：本次未复测，改动不涉及 parser 层，无理由变化。
- (c) `> @files` 重定向目标未动（FIX-13 F-04，P2）：本次未复测，改动不涉及重定向处理。
- `git clone @files <url>` 的 rest 位移问题：不存在。修后与 base 一致，`NETWORK <url> + WRITE r + UNMODELLED_NODE`，URL 与目录均正确（§3.2 X17/X18）。

## 7. 备注

- 审查 worktree 内 `node_modules` 为 symlink；审查结束时除本记录文件（untracked）外 `git status` 干净；未改施工分支，未合并。
- 施工员日志与亲自重跑逐项一致（§3.3）；测试套件亲自重跑结果见 §4，其中新增 17 测试全部通过，失败仅两项既存 flake。
- 本次 FAIL 的唯一原因是 F-01（末位 splat 回归）；F-02/F-03 为先存 P1 follow-up，F-04/F-05/F-06 为 P2。FIX1 应先修 F-01（`handleCopyMove` 按槽位下标定角色 + 补末位 splat 测试），F-02/F-03 可另派跟进任务。
