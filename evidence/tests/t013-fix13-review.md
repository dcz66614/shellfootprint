# P036 T013-FIX-13 独立审查记录

- 审查员：独立审查员（全新会话，与施工员无关）
- 审查对象：`~/workspace/projects/P036-shellfootprint-t013-fix13-review`，detached HEAD `9337408`（分支 t013-fix13 的施工 commit），base `e345a7c`
- 任务原文：`evidence/review/FIX_TASKS.md` T013-FIX-13 + `evidence/review/REVIEW_PACK_01.md` §T013-P1-03（`@files` splatting 被当字面文件名）
- 审查日期：2026-12-01 UTC
- 方法：只读审查，未改仓库任何文件（审查结束时 `git status` 干净）。审查 worktree 内无 `node_modules`，CLI 与测试均在 /tmp 副本（`cp -a` 9337408 + 复制 base worktree 的 `node_modules`）`/tmp/fix13-review-run` 里跑；base 对照在 `~/workspace/projects/P036-shellfootprint-t013-fix13-baseline`（HEAD e345a7c，自带 node_modules）里跑。CLI 一律 `--shell pwsh --cwd 'C:\ws' --format json`。

## Verdict：FIX VERIFIED

P1-03 已关闭：base 上全部 splatting 形态均为 false-complete（`COMPLETE_WITHIN_SUBSET` + 字面 `READ "@files"` 等），修后全部变为 `PARTIAL_UNKNOWN`、无字面 READ。验收套件全部亲自重跑通过。以下 findings 均为后续任务（follow-up），无一阻断本次合并：P1 × 1（位置参数角色错位，见 F-01）、P2 × 3。

## 1. Diff 核对（逐行）

`git diff e345a7c..9337408` 共 9 文件、+717/−2：

| 文件 | 改动 | 核对 |
|---|---|---|
| `src/parsers/powershell.ts` | +98/−2 | 与声称一致，见 §2 |
| `tests/parser/powershell.test.ts` | +134（8 新测试） | 与声称一致；用例覆盖裸 splatting ×3、成员/下标访问、$ 对照、引号形、`@()`/`@{}`、`@@`/`@` |
| `tests/semantics/powershell.test.ts` | +94（9 新测试） | 与声称一致；覆盖裸/快照/混合/`-Path`/引号/`$files` 对照 |
| `evidence/tests/t013-fix13-*.log` ×6 | 验收日志 | 仅日志，无代码影响 |

禁碰文件零改动（`git diff --name-only` grep 验证，无命中）：`fixtures/`（commands/expected/ORACLE_INDEX.md）、`package-lock.json`、`evidence/s0/`、`METRICS_REPORT.md`、`src/parsers/bash.ts`、`src/core/`、`src/rules/`、`src/paths/`。

### §2 施工改动逐行核实

1. `classifyVariable`：`@` 开头 → `variableKind:"splatting"`，name 去 `@`。✓。注：`@_`/`@?`/`@env:PATH` 也落入此分支（语法层面是 variable 节点即判 splatting）；CLI 复核均为 UNKNOWN，fail-closed 方向正确（见 §3）。
2. `DYNAMIC_REASONS` 新增 `splatting: "splatting"`。✓。
3. walk `variable` 分支：splatting 发 `kind:"unmodeled"`（`dynamic:true, unmodeled:true, reason:"splatting", detail:{name, variableKind}`），不下钻。✓。`emitEvent` 的 `grammarType` 取自节点类型，仍为 `"variable"`（测试据此断言 marker 存在，合理）。
4. walk 通用分支：`kind==="expression"` 且文本以 `@` 开头且子树含 splatting variable → 同样发 unmodeled/splatting marker，并只走 `walkSplattingSubtree`（仅含 splatting 变量的子树），下标/索引/`"x.txt"` 等后代不再产生事件。✓。`@(...)`/`@{...}` 不含 splatting variable 节点，不受影响。✓。
5. `containsSplattingVariable` 递归 + `walkSplattingSubtree` 选择性下钻：代码与注释一致；对 `@files[$i]`，`$i` 不再发事件，parser 测试明确断言无 `$i`/`0`/`"x.txt"` 事件。✓。

## 2. 关键判断核实：只标 dynamic/unmodeled 不够，必须改 kind（成立）

施工员称：只给 variable 事件打 flag 不够，因为 rules 层仍会把它转成路径 token。亲自核对代码，成立：

- `src/rules/powershell.ts` `eventToToken`：`case "variable"` 一律返回 token（`source:"variable"`），不看 dynamic/unmodeled；而 `case "unmodeled"` 仅当 `grammarType === "expandable_bareword"` 时才成 token，splatting marker（grammarType `"variable"`）返回 null。→ variable 事件必然产 token，unmodeled 事件不产。
- `scanDynamicEvents`（phase 2）：等于已消费 token span 的事件直接跳过（`equalToken.used` 即跳过）。→ 即使 variable 事件带 dynamic 标记，Get-Content 处理器消费 token 后（`token.used=true`）phase 2 也不会再报 UNKNOWN。
- `handleGetContent`：无 token 时才报 `missingUnknown`（MISSING_PATH）；有 token 时 `resolveOrUnknown` 按字面解析。→ base 上 `@files` token 被按字面解析为已知 READ。
- base 对照实测（§3）证实：base 上 `Get-Content @files` → `COMPLETE_WITHIN_SUBSET`、`READ "@files"`；`Set-Location @files; Get-Content .\x.txt` → cwd 移到 `C:\ws\@files`、`READ "@files\x.txt"`。

取舍是否合理：合理，且是任务禁碰范围（`src/rules/` 禁改）下唯一能满足“下游不再报已知 READ”硬要求的 parser 层做法。副作用排查：

- 消费 `kind:"variable"` 事件的仅两处：`src/rules/powershell.ts` `buildSegments`/`eventToToken`（上）和 `src/core/analyze.ts:1053` 的 Set-Location 片段扫描（候选限 argument/string/variable/expression）。splatting 改 kind 后，`Set-Location @files` 在片段扫描里无候选 → `targetRaw=""` → cwd 置 null，与 CLI 实测一致（cwd null，UNKNOWN_CWD ×2 + UNMODELLED_NODE），是正确方向。
- parser 层信息未丢：marker 保留 `detail {name, variableKind:"splatting"}`、span、reason `"splatting"`；rules 层 phase 2 在未被吞掉时报 UNMODELLED_NODE（见混合形）。
- 快照值不被查阅：正确——字符串快照无法枚举数组元素；`--var files=x.txt` 时修后仍无 READ（§3）。
- oracle fixture：无 `@files`/splatting fixture，`verify:oracle` 1277 检查 0 失败（亲自重跑）；report 层只读 effects/unknowns，无影响。

## 3. CLI 探针复核（亲自跑，`--cwd 'C:\ws'`）

完整矩阵脚本 `/tmp/fix13-probe.py`，结果 `/tmp/fix13-probe-review.txt`（修后）与 `/tmp/fix13-probe-base.txt`（base）。施工员第 4 项声称全部证实：

| 命令 | 修后（亲自跑） | base（亲自跑） |
|---|---|---|
| `Get-Content @files` | PARTIAL_UNKNOWN，MISSING_PATH 0–18，无 READ | COMPLETE，READ "@files" |
| `Get-Content @files` + `--var files=x.txt` | 同上，无 READ、无 "x.txt" | COMPLETE，READ "@files" |
| `Get-Content @args` / `@PSBoundParameters` | PARTIAL_UNKNOWN，MISSING_PATH | COMPLETE，READ "@args" / "@PSBoundParameters" |
| `Get-Content @files.Count` / `@files[0]` / `@files[$i]` / `@files["x.txt"]` | 全部 PARTIAL_UNKNOWN，MISSING_PATH，无 READ（无 "0"/"$i"/"x.txt" 泄漏） | 前三者 COMPLETE + 字面 READ；`@files[$i]` 本已 PARTIAL（UNRESOLVED_VARIABLE，$i），修后改 MISSING_PATH，仍 fail-closed |
| `Get-Content @files -Path .\x.txt` | PARTIAL_UNKNOWN：READ x.txt + UNMODELLED_NODE 12–18 | COMPLETE：READ x.txt + READ "@files" |
| `Get-Content -Path @files` | PARTIAL_UNKNOWN，MISSING_PATH | COMPLETE，READ "@files" |
| `Get-Content $files`（无快照 / 有快照） | UNRESOLVED_VARIABLE / COMPLETE + READ x.txt（不变） | 相同（不变） |
| `Get-Content '@files'` / `"@files"` | COMPLETE + READ "@files"（字面，不变） | 相同 |
| `Get-Content @(1,2)` / `@{a=1}` / `(@files)` | COMPLETE + 字面 READ（不变，见局限 b） | 相同 |
| `Get-Content @@files` / `Get-Content @` | PARSE_ERROR（不变） | 相同 |
| `Set-Location @files; Get-Content .\x.txt` | PARTIAL_UNKNOWN，cwd null（None）；UNKNOWN_CWD 0–12 + UNMODELLED_NODE 13–19 + UNKNOWN_CWD 33–40 | COMPLETE，cwd `C:\ws\@files`，READ "@files\x.txt" |

自构边界探针（脚本同上 + `/tmp/fix13-probe2.py`）：

| 命令 | 修后（亲自跑） | 判定 |
|---|---|---|
| `Get-Content @files, .\x.txt`（逗号数组形） | PARSE_ERROR 0–27 | 与 base 完全相同，既存语法限制，非回归，fail-closed |
| `Copy-Item @files .\dest` | PARTIAL_UNKNOWN：MISSING_DESTINATION + **READ dest**（pwsh.copy-item.read） | 见 F-01（P1） |
| `Move-Item @files .\dest` | PARTIAL_UNKNOWN：MISSING_DESTINATION + **READ dest + DELETE dest** | 见 F-01（P1，最尖锐） |
| `Copy-Item $UNSET .\dest`（对照） | PARTIAL_UNKNOWN：UNRESOLVED_VARIABLE + WRITE dest | 角色正确，证实错位是 splatting 无 token 特有 |
| `Copy-Item -Path @files -Destination .\dest` | PARTIAL_UNKNOWN：MISSING_PATH + WRITE dest | 角色正确（具名参数不受错位影响） |
| `Copy-Item .\a.txt @files`（splat 作目标） | PARTIAL_UNKNOWN：MISSING_DESTINATION + READ a.txt | 正确 |
| `Get-Content @files .\x.txt` | PARTIAL_UNKNOWN：READ x.txt + UNMODELLED_NODE 12–18 | 正确；且此处 UNMODELLED_NODE 未被吞（无段 span 的 MISSING_PATH） |
| `Remove-Item @files` / `Remove-Item @files .\x.txt` | MISSING_PATH / DELETE x.txt + UNMODELLED_NODE 12–18 | 正确 |
| `Set-Content -Path @files -Value hello` | PARTIAL_UNKNOWN，MISSING_PATH，无 WRITE | 正确 |
| `Get-Content @_` / `@?` / `@env:PATH` | 全部 PARTIAL_UNKNOWN，MISSING_PATH | base 上均为字面 READ；修后 fail-closed，正确方向 |
| `Get-Content @files` + `--var files=`（空快照） | PARTIAL_UNKNOWN，MISSING_PATH | 正确 |
| `Write-Output @files` | PARTIAL_UNKNOWN，UNKNOWN_COMMAND（命令本身未建模） | 与 base 相同 |
| `Get-Content @files \| Out-File .\o.txt` | PARTIAL_UNKNOWN：MISSING_PATH + WRITE o.txt | 正确 |
| `Get-Content -LiteralPath @files` / `Get-Content @a @b` | PARTIAL_UNKNOWN，MISSING_PATH | 正确 |

## 4. 测试套件亲自重跑（/tmp 副本，node_modules 自 base 复制）

| 命令 | 结果（亲自跑） | 施工员声称 |
|---|---|---|
| `npm run typecheck` | exit 0 | exit 0 ✓ |
| `npm run test:parser` | exit 0，4 文件，163/163 通过 | 163/163 ✓ |
| `npm run test:semantics -- pwsh` | exit 0，3 文件，289/289 通过 | 289/289 ✓ |
| `npm run verify:oracle` | exit 0，1277 checks，0 failures，PASS | 1277/0 ✓ |
| `npm test`（全量，额外跑） | 1074/1076，仅 2 失败：`tests/metrics/metrics.test.ts` §11.3 P95（实测 626.1ms > 300ms 门禁）与 `tests/server/launch.test.ts`（60s 启动超时） | 1074/1076，同一 2 项 ✓；两项均在施工员 `evidence/tests/t013-fix13-base-flakes.log` 里于 base 上复现过，属既存负载敏感 flake，与本次改动无关（改动只碰 pwsh parser + pwsh 测试） |

## 5. Findings

### F-01（P1，新增，follow-up）：位置参数角色错位——`Copy-Item`/`Move-Item` 的 splatted 源导致目标被误标为源
- 复现（修后，`--cwd 'C:\ws'`）：
  - `Copy-Item @files .\dest` → `PARTIAL_UNKNOWN`，effects `[UNKNOWN unknown.missing-destination, READ dest (pwsh.copy-item.read)]`，unknowns `[MISSING_DESTINATION 0–23]`。
  - `Move-Item @files .\dest` → `PARTIAL_UNKNOWN`，effects `[UNKNOWN unknown.missing-destination, READ dest (pwsh.move-item.read), DELETE dest (pwsh.move-item.delete)]`，unknowns `[MISSING_DESTINATION 0–23]`。
  - 对照 `Copy-Item $UNSET .\dest` → `UNRESOLVED_VARIABLE + WRITE dest`（角色正确）；`Copy-Item -Path @files -Destination .\dest` → `MISSING_PATH + WRITE dest`（角色正确）。
- 根因：`handleCopyMove` 按位置数定角色——无具名 `-Destination` 且 `positionals.length >= 2` 时才把最后一个当目标。splatting 不产 token，`.\dest` 成为唯一 positional，于是被当成源（READ），目标判空（MISSING_DESTINATION）；Move-Item 还据此对 dest 发 DELETE。整体仍是 PARTIAL_UNKNOWN（fail-closed），但报告里含对错误文件的已知 READ/DELETE 效果——其中 DELETE dest 是对破坏性效果的错误归属（真实被删的是未知的 splatted 源，dest 是写目标）。
- 定级 P1：报告状态 fail-closed，但已知效果归属错误且涉及 DELETE；与 T013-P1-04 同类（PARTIAL 但效果与事实不一致）。不阻断本次合并——修法在 rules 层（`handleCopyMove` 需感知段内未消费的 splatting unmodeled 事件，把首个位置参数空位当未知源），超出本次 parser-only 权属，应另派任务。建议该任务同时覆盖 `Rename-Item` 等同类多位置参数 cmdlet，并补语义测试。

### F-02（P2，已登记局限 a，定性：可接受作过渡）
- 裸 splatting 可见原因码是 MISSING_PATH 而非 splatting 专属码；消息文本 `"Get-Content has no path argument; the target cannot be determined"` 在事实上略不准——参数是给了（`@files`），只是无法解析。机制已核实：`unknownForEvent` 的映射表无 `"splatting"` 条目，fallback 为 UNMODELLED_NODE；但 handler 先发的段 span MISSING_PATH UNKNOWN（0–18）在 `Collector.addUnknown` 的包含去重里把后发的 splatting UNMODELLED_NODE（12–18）吞掉。混合形（有真实路径时无段 span UNKNOWN）能正常露出 UNMODELLED_NODE 12–18，证实 marker 本身工作。
- 定性：fail-closed 方向正确，不误导安全结论；仅可读性/精确性损失。专属码需在 `src/rules/powershell.ts` 的 `unknownForEvent` 加映射，属本次禁碰范围，应另派任务（顺带可修消息文本）。

### F-03（P2，已登记局限 b，确认超出范围）
- `@(1,2)`、`@{a=1}`、`(@files)` 修前后不变，仍报字面已知 READ（亲自在 base 与修后双跑，输出完全相同）。根因不同：三者不含 splatting `variable` 节点（数组/哈希字面量与括号表达式是另一类未建模结构），P1-03 任务文本只覆盖 `@` 开头变量。应留待后续（与重定向目标同类，见 F-04）。

### F-04（P2，已登记局限 c，确认超出范围；附带：同类既存 false-complete）
- `Get-Content .\x.txt > @files` 修后与 base 输出完全相同：`COMPLETE_WITHIN_SUBSET`，`READ x.txt + WRITE "@files" (pwsh.redirect.write)`，unknowns 为空。重定向目标走 `redirection` 事件的 `detail.target` 文本，不经过 variable 分支，故本次未动。属既存 false-complete（`@files` 不是字面文件），但与本次改动无关、修前已存在，应另派任务处理重定向目标的 splatting/动态值。

## 6. 已知局限定性汇总
- (a) MISSING_PATH 可见码：可接受作过渡，fail-closed，见 F-02（P2）。
- (b) `@(1,2)`/`@{a=1}`/`(@files)`：确实超出范围，既存，见 F-03（P2）。
- (c) `> @files` 未动：确实超出范围，既存且修前后完全一致，见 F-04（P2）。
- 无新的 false-complete：全部 29+8 组 CLI 探针中，修后无一例 COMPLETE + 错误已知效果；唯一错误已知效果是 F-01 的 PARTIAL 报告内角色错位。

## 7. 备注
- 审查 worktree 本身无 `node_modules`，故 CLI/测试在 /tmp 副本跑；审查结束 `git status` 干净，未向仓库写任何文件。本记录在 `/tmp/t013-fix13-review.md`。
- 施工员日志（`evidence/tests/t013-fix13-*.log`）与亲自重跑结果逐项一致：pre-repro 的 base false-complete、post-cli 矩阵、验收计数、base flakes 均已独立复现验证。
