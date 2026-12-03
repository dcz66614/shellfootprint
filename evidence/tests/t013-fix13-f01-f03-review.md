# P036 T013-FIX-13-F01-F03 独立审查记录

- 审查员：独立审查员（全新会话，与施工员隔离）
- 审查对象：`~/workspace/projects/P036-shellfootprint-t013-fix13-f01-f03-review`，detached HEAD `03a3c6d`（分支 `t013-fix13-f01-f03` 的施工 commit），base `954bd5c`
- 任务原文：`evidence/tests/t013-fix13-f01-review.md` §5 F-03（P1：`Set-Location @files .\x` 效果已修对但报告终态 cwd 字段仍为 `C:\ws\x`）
- 审查日期：2026-12-01 UTC
- 方法：只读审查（除本记录文件外未改审查 worktree 任何文件；未动施工 worktree 与分支）。审查 worktree 内 `node_modules` 为到主仓库的链式 symlink（经施工 worktree 指向 `~/workspace/projects/P036-shellfootprint/node_modules`）。CLI 与测试均在审查 worktree 内亲自跑；base 对照在 `~/workspace/projects/P036-shellfootprint-t013-fix13-f01-f03-review-basecheck`（detached HEAD `954bd5c`，新建）里跑。CLI 一律 `npm run cli --silent -- analyze --shell pwsh --cwd 'C:\ws' --format json`（直接 `node bin/shellfootprint.js` 会死于 TS strip-only 模式，见 `bin/shellfootprint.js` 头注释，必须走 `npm run cli` 的 `--experimental-transform-types`）。探针脚本 `/tmp/f03-review-probe.py`、`/tmp/f03-review-probe2.py`，完整输出 `/tmp/f03-review-probe.txt`、`/tmp/f03-review-probe2.txt`（32 组 × 双树）。

## Verdict：FIX VERIFIED

F-03 的核心验收点全部达到：splat 在目标之前的全部形状 headline cwd 均为 null，且无回归、无新增 false-known。两项施工员登记的局限已裁决（§5–§6）：(1) 规则层 READ 仍在——确属 FIX-13-F01 规则层修复范围，与本任务无重叠、无冲突，不构成 FAIL 原因；(2) 尾随 splat 不触发——可接受的范围边界，P2，归入已登记的 F-06 多余位置参数家族作跟进，不构成 FAIL 原因。Findings：P0 × 0、P1 × 0、P2 × 2（§5）。

## 1. Diff 核对（逐行）

`git diff 954bd5c..03a3c6d` 共 7 文件、+192/−0，与施工员声称的范围一致：

| 文件 | 改动 | 核对 |
|---|---|---|
| `src/core/analyze.ts` | +27 | 与声称一致；新增块 L1117–1143，见 §2 |
| `tests/report/analyze.test.ts` | +52 | 与声称一致；12 个新测试（9 个 cwd-null + 3 个 no-regression），见 §2 |
| `evidence/tests/t013-fix13-f01-f03-*.log` ×5 | 验收日志 | 仅日志，无代码影响 |

禁碰文件零改动（`git diff --name-only 954bd5c..03a3c6d` grep 验证，无命中）：`fixtures/commands`、`fixtures/expected`、`fixtures/ORACLE_INDEX.md`、`package-lock.json`、`evidence/s0/`、`METRICS_REPORT.md`。另核：`src/rules/`、`src/parsers/`、`src/paths/` 零改动（本次只动 headline-cwd 推导层 `src/core/analyze.ts`，与任务分工一致）。

### §2 施工改动逐行核实

新增块位于 `derivePwshFinalCwd` 的目标选定之后、`applyCd` 之前（`src/core/analyze.ts:1117–1143`）：

1. 触发条件（L1133–1139）：`targetEvent !== undefined && group.events.some((e) => e.reason === DYNAMIC_REASONS.splatting && e.span.startByte < targetEvent.span.startByte)`。✓
   - 只认 `reason: "splatting"`：parser 发射点已核——`src/parsers/powershell.ts:719–733`（`@name` 变量）与 `:802–820`（`@files[0]` / `@files.Count` 这类 splatting-rooted 表达式）发射 `kind:"unmodeled"` + `reason: DYNAMIC_REASONS.splatting`（`DYNAMIC_REASONS.splatting === "splatting"`，`:106`）；其余 unmodelled 事件 reason 为 `"unmodelled-node-type"`（`:834`、`:846`），不会误触发。CLI 实证：A07（FIX-06-F01 复合目标 `$Dir/sub`，expandable_bareword 候选）仍解析为 `C:\ws\subdir\sub`；D04（splat 在复合目标之前）正确判 null——marker 检查是按 span 位置而非按 reason 排除候选，两者正交。
   - marker 在目标事件之前才触发：用 `span.startByte` 比较，目标本身（`.\x`）与 marker（`@files`）的 span 不重叠，比较良定。CLI 实证：A08/B02/B06（尾随 splat）均不触发，见 §3 与 §5 F-02。
   - `targetEvent === undefined` 时不触发：裸 splat（`Set-Location @files`）本来就走 `applyCd(state, "", …)` 得 null，A02 双树一致；不会空指针。
2. 处置（L1140–1143）：`markCwdUnreliable(state); continue;`——与函数内其余不可靠分支（pipeline、`&&`/`||`、opaque、动态命令）同一处置，且 `continue` 跳过本组后续的 `applyCd`，不留半截状态。✓ 状态机语义已实证：C05（第二条命令带 splat）把已建立的 `C:\ws\a` 毒化为 null；C06（splat 命令在前、plain 相对 cd 在后）终态仍为 null——相对 cd 相对未知 cwd 而言仍未知，sticky 不可靠是正确的，不是过度保守。
3. 注释（L1117–1132）：逐句属实——数组 splat 占位 / 哈希表 splat 按名绑定两种语义都使跟随 token 不是可靠目标；`-Path` 值在 splat 之后同样不定（数组 splat 已填 Path 槽，哈希表 splat 携 Path 即重复绑定错误）；尾随 marker 不动目标。唯一措辞问题：注释称“The rules layer already reports UNKNOWN_CWD for this shape (FIX-13-F01)”——在 **本 base（954bd5c）上尚未成立**（FIX-13-F01 审查 FAIL 未合并，规则层仍报 `READ x\y.txt`，见 §5 F-01）；该句只在 FIX-13-F01 合并后的终态成立。措辞问题，不影响代码正确性，见 P2 F-01。
4. 测试（`tests/report/analyze.test.ts`，+52 行，12 个新测试）：9 个 cwd-null（`@files`、`@files[0]`、`@files.Count`、`-Path @files`、`@files -Path`、`@a @b`、`cd` 别名、跨命令 `; Get-Content`）均断言 `report.cwd` 为 null 且 status 为 `PARTIAL_UNKNOWN`；3 个 no-regression（plain `.\x`、`$Dir/sub` + `--var`、`.\a @files` 尾随）断言具体 cwd 值。✓ 覆盖与 F-03 验收点一一对应；跨命令用例只断言 cwd 与 status，未把规则层 READ 写进断言——在当前 base 上该 READ 仍存在，测试未越权断言，范围正确。

## 3. CLI 探针复核（亲自跑，`--cwd 'C:\ws'`，FIX vs BASE）

### 3.1 F-03 核心验收：全部通过

| 命令 | 修后（亲自跑） | base（亲自跑） |
|---|---|---|
| `Set-Location @files .\x`（A01） | PARTIAL_UNKNOWN，cwd null，UNMODELLED_NODE | PARTIAL_UNKNOWN，cwd `C:\ws\x` |
| `Set-Location @files`（A02） | PARTIAL_UNKNOWN，cwd null，UNKNOWN_CWD + UNMODELLED_NODE | 同左（本来已对） |
| `Set-Location @files[0] .\x`（A03） | PARTIAL_UNKNOWN，cwd null | PARTIAL_UNKNOWN，cwd `C:\ws\x` |
| `Set-Location -Path @files .\x`（A04） | PARTIAL_UNKNOWN，cwd null | PARTIAL_UNKNOWN，cwd `C:\ws\x` |
| `Set-Location @a @b .\x`（A05） | PARTIAL_UNKNOWN，cwd null，UNMODELLED_NODE ×2 | PARTIAL_UNKNOWN，cwd `C:\ws\x` |
| `Set-Location .\x`（A06，不回归） | COMPLETE_WITHIN_SUBSET，cwd `C:\ws\x`，与 base 完全一致 | 同左 |
| `Set-Location $Dir/sub` + `--var Dir=.\subdir`（A07，FIX-06-F01 验收点） | COMPLETE_WITHIN_SUBSET，cwd `C:\ws\subdir\sub`，与 base 完全一致 | 同左 |
| `Set-Location .\a @files`（A08，尾随 splat） | PARTIAL_UNKNOWN，cwd `C:\ws\a`，与 base 完全一致（见 §5 F-02 裁决） | 同左 |
| `Set-Location @files.Count .\x`（B04） | PARTIAL_UNKNOWN，cwd null | PARTIAL_UNKNOWN，cwd `C:\ws\x` |
| `Set-Location @files -Path .\x`（B05） | PARTIAL_UNKNOWN，cwd null | PARTIAL_UNKNOWN，cwd `C:\ws\x` |
| `cd @files .\x`（B03，cd 别名） | PARTIAL_UNKNOWN，cwd null | PARTIAL_UNKNOWN，cwd `C:\ws\x` |
| `Set-Location -LiteralPath @files .\x`（D03） | PARTIAL_UNKNOWN，cwd null | PARTIAL_UNKNOWN，cwd `C:\ws\x` |
| `Set-Location @files $Dir/sub` + `--var`（D04） | PARTIAL_UNKNOWN，cwd null | PARTIAL_UNKNOWN，cwd `C:\ws\subdir\sub` |
| `Set-Location @files $Dir` + `--var`（D08） | PARTIAL_UNKNOWN，cwd null | PARTIAL_UNKNOWN，cwd `C:\ws\subdir` |
| `Set-Location @files '.\x'`（D07，引号目标） | PARTIAL_UNKNOWN，cwd null | PARTIAL_UNKNOWN，cwd `C:\ws\x` |

### 3.2 边界探针（任务指定）

| 命令 | 修后（亲自跑） | base（亲自跑） | 判定 |
|---|---|---|---|
| `Set-Location @files .\x .\y`（B01，多位置） | PARTIAL_UNKNOWN，cwd null | PARTIAL_UNKNOWN，cwd `C:\ws\x` | ✓ splat 在首位目标之前即判 null，第二位置参数不影响 |
| `Set-Location .\x @files`（B02，splat 在目标之后） | PARTIAL_UNKNOWN，cwd `C:\ws\x` | 同左 | 尾随边界，见 §5 F-02 |
| `cd @files .\x`（B03，cd 别名） | PARTIAL_UNKNOWN，cwd null | PARTIAL_UNKNOWN，cwd `C:\ws\x` | ✓ 别名走同一 `set-location` 分支 |

### 3.3 不回归与状态机对照

| 命令 | 修后（亲自跑） | base（亲自跑） | 判定 |
|---|---|---|---|
| `Set-Location -Path .\x @files`（B06） | PARTIAL_UNKNOWN，cwd `C:\ws\x` | 同左 | ✓ -Path 值已定，尾随 splat 不动它 |
| `Set-Location .\x @files .\y`（D05） | PARTIAL_UNKNOWN，cwd `C:\ws\x` | 同左 | ✓ 尾随 splat + 更多 token，目标仍是 `.\x` |
| `cd .\x`（B07） | COMPLETE_WITHIN_SUBSET，cwd `C:\ws\x` | 同左 | ✓ |
| `Set-Location $Dir/sub` 无 `--var`（B08） | PARTIAL_UNKNOWN，cwd null，UNRESOLVED_VARIABLE | 同左 | ✓ |
| `Set-Location .\a; Set-Location @files .\x`（C05） | PARTIAL_UNKNOWN，cwd null | PARTIAL_UNKNOWN，cwd `C:\ws\a\x` | ✓ 第二组 splat 毒化已建立的 cwd |
| `Set-Location @files .\x; Set-Location .\a`（C06） | PARTIAL_UNKNOWN，cwd null | PARTIAL_UNKNOWN，cwd `C:\ws\x\a` | ✓ 相对 cd 相对未知 cwd 仍未知，sticky 正确 |
| `Get-Content .\y.txt; Set-Location @files .\x`（D06） | PARTIAL_UNKNOWN，cwd null，READ `y.txt`（首命令在初始 cwd 下解析，不受影响） | PARTIAL_UNKNOWN，cwd `C:\ws\x`，READ `y.txt` | ✓ 按组隔离，首命令的 READ 不变 |
| `Set-Location '$D'`（C07） | PARTIAL_UNKNOWN，cwd null，LITERAL_DOLLAR | 同左 | ✓ FIX-06-F01 单引号字面分支未动 |
| `Set-Location '*.txt'`（C08） | PARTIAL_UNKNOWN，cwd null，UNKNOWN_CWD | 同左 | ✓ glob fail-closed 未动 |
| `Set-Location @files[0]`（D01）/ `@files.Count`（D02，裸） | PARTIAL_UNKNOWN，cwd null，UNKNOWN_CWD + UNMODELLED_NODE | 同左 | ✓ 无目标时本来已 null |

### 3.4 施工员日志核对

施工员 `pre-repro.log`（base 九组）与亲自重跑的 BASE 列逐项一致；`post-cli.log`（九组）与亲自重跑的 FIX 列逐项一致（包括 `Set-Location @files .\x; Get-Content .\y.txt` 的 READ 仍在，见 §5 F-01）。`verify-oracle.log`（1277/0）与亲自重跑一致（§4）。`full.log` 称 1226/1228（2 项既存 flake 失败）；亲自重跑为 1228/1228（两项 flake 本轮均通过，负载敏感，通过/失败逐轮浮动，不构成实质出入）。`base-flakes.log` 称 basecheck 在 `~/workspace/projects/P036-shellfootprint-t013-fix13-f01-f03-basecheck`——该目录在审查时已不存在（施工员未保留或已被清理），审查员新建了 `…-review-basecheck`（954bd5c）并跑了全量对照，见 §4。

## 4. 测试套件亲自重跑

| 命令 | 结果（亲自跑） | 施工员声称 |
|---|---|---|
| `npm run typecheck` | exit 0 | exit 0 ✓ |
| `npm run verify:oracle` | exit 0，1277 checks，0 failures，PASS | 1277/0 ✓ |
| `npx vitest run tests/report/analyze.test.ts` | exit 0，169/169 通过 | 12 个新测试 ✓（157 + 12 = 169） |
| `npm test`（全量，审查树） | 1228/1228，29 文件全过，0 失败 | 日志 1226/1228（2 flake）——本轮两项 flake 均通过，见 §3.4 |
| `npm test`（全量，干净 base `954bd5c`，新建 basecheck） | 1216/1216，29 文件全过，0 失败 | base 1214/1216（2 flake）——本轮全过 |

结论：全量差值 1228−1216 = 12，恰为新增的 12 个测试，全部通过；其余 1216 项在双树上全过，无回归。本轮双树均 0 失败，两项既存负载敏感 flake（metrics §11.3 P95、server launch）未触发，无需 base 复现对照。

## 5. Findings

### F-01（P2，措辞 + 先存问题，不构成 FAIL 原因）：规则层 READ 仍在，headline 与 effects 短暂不一致
- 复现（亲自跑，FIX 与 BASE 的 effects 完全一致）：
  - `Set-Location @files .\x; Get-Content .\y.txt` → FIX：PARTIAL_UNKNOWN，cwd null，但 effects 仍有 `READ x\y.txt`（`pwsh.get-content.read`，"after Set-Location .\x, y.txt resolves under x/"）；BASE：同 effects，cwd `C:\ws\x`。
- 定性：该 READ 是规则层（`src/rules/powershell.ts`，独立于本次改动的 `src/core/analyze.ts`）用自己的 cd 追踪把 `.\y.txt` 解析到 `x\y.txt` 的结果，确属 FIX-13-F01 规则层修复的范围——FIX-13-F01 审查 §3.2 已在施工树 `e53a45c` 上验证同一形状修后为 UNKNOWN_CWD ×2 + UNMODELLED_NODE、无 READ；它只是随 FIX-13-F01 的 F-01 回归（末位 splat 翻目标）未合并而滞留在 main 上。本次 headline 修复与之无重叠（不同文件、不同字段、不同层），无冲突：终态（FIX-13-F01 FIX1 合并后）两层一致为 null + 无 READ；中间态本修复严格减少 false-known 字段（2 → 1），未引入任何新的 false 字段；READ 本身 FIX==BASE，未被本提交改动或放大。
- 另：`src/core/analyze.ts:1125–1126` 注释称“The rules layer already reports UNKNOWN_CWD for this shape (FIX-13-F01)”——在当前 base 上尚未成立（仅在 FIX-13-F01 树上成立），应改为“(FIX-13-F01, once merged)”之类。措辞问题，跟进任务顺带改一行即可。
- 定级 P2：先存 P1（规则层错误已知效果）已有归属（FIX-13-F01 FIX1），本任务不重复定级、不阻断。

### F-02（P2，范围边界裁决，不构成 FAIL 原因）：尾随 splat 不触发，headline 仍为目标值
- 复现（亲自跑，FIX 与 BASE 完全一致）：
  - `Set-Location .\a @files` → PARTIAL_UNKNOWN，cwd `C:\ws\a`，UNMODELLED_NODE。
  - `Set-Location .\x @files` → PARTIAL_UNKNOWN，cwd `C:\ws\x`。
  - `Set-Location -Path .\x @files` → PARTIAL_UNKNOWN，cwd `C:\ws\x`。
  - 传导：`Set-Location .\a @files; Get-Content .\y.txt` → PARTIAL_UNKNOWN，cwd `C:\ws\a`，`READ a\y.txt`（与 BASE 一致）。
- 裁决：**可接受的范围边界，不改为“段内遇 splat 即判 cwd 不可靠”。**理由：
  1. F-03 的缺陷是**目标错位**（splat 占了目标槽，跟随 token 被误认为目标），而尾随 splat 不错位：数组语义与哈希表语义都认 `.\a` 是目标（0 号槽 / 唯一位置参数），分歧只在命令能否成功绑定（空 splat / 良性键则成功，非空数组 / 携 Path 的哈希表则绑定错误、cwd 不动）。这是**成功不确定性**，不是目标识别错误。
  2. 成功不确定性已有登记的同类项：FIX-13-F01 审查 F-06（P2）——`Set-Location .\a .\b` → COMPLETE_WITHIN_SUBSET、cwd `C:\ws\a`（真实 PowerShell 下多余位置参数恒报绑定错误、cwd 应不动），亲自复核 C02 双树一致。尾随 splat 与它同构（多余位置参数，只是动态的），且报告状态已是 PARTIAL_UNKNOWN（比 F-06 的 COMPLETE 更 fail-closed）。施工员称的“一行改动”（去掉 `span.startByte < targetEvent.span.startByte` 条件）只会修掉 splat 拼写、留下 `.\a .\b` 的已知-token 拼写，是 per-case 补丁，与“类级别修复代替逐案补丁”的门禁纪律相悖。
  3. 正确的类级别修复是 F-06 的：多余位置参数（已知或动态）使本次 `Set-Location` 的 cwd 效果不可靠。尾随 splat 应作为 F-06 跟进任务的子项一并处理，而不是扩进本任务的验收。
  4. 本提交未引入该行为：全部尾随形状 FIX==BASE，无回归。
- 定级 P2：登记即可，跟进任务归属 F-06。

## 6. 已知局限定性汇总

- (a) 规则层 READ（§5 F-01）：FIX-13-F01 范围，FIX1 合并后两层一致；本任务无重叠、无冲突。
- (b) 尾随 splat（§5 F-02）：可接受边界，P2，归入 F-06 跟进。
- (c) Sticky 不可靠（C06）：`Set-Location @files .\x; Set-Location .\a` 终态仍 null——相对 cd 相对未知 cwd 仍未知，行为正确，非缺陷。
- (d) `@(1,2)` / `@{a=1}` / `(@files)` 与 `> @files` 重定向：本次未复测，改动不涉及 parser 层与重定向处理，且触发条件只认 `reason:"splatting"` 的 marker，`@(...)` / `@{...}` 不含 splatting 变量节点（parser 注释，`src/parsers/powershell.ts:809–811`），无理由变化。

## 7. 备注

- 审查 worktree 内 `node_modules` 为 symlink；审查结束时 `git status` 干净（全量测试中途产生的 `.tmp-fix15-mqYJwn/` 为测试 debris，套件自行清理）；除本记录文件（untracked）外未改审查 worktree 任何文件；未改施工分支，未合并。
- 施工员日志与亲自重跑逐项一致（§3.4），仅 full 日志的 flake 计数因负载浮动而不同（1226/1228 vs 1228/1228），其实质相同。
- 本次 FIX VERIFIED 的依据是 F-03 验收点全过且零 P0/P1；§5 的两项 P2 均有明确的已有归属（FIX-13-F01 FIX1、F-06 跟进），不挡合并。
