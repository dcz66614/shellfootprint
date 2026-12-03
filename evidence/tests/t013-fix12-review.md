# P036 T013-FIX-12 独立审查记录

> 本记录由协调员根据独立审查员（全新会话）交回的审查报告整理；审查员本人只读工作，未写盘。审查对象 commit `080cf03`（分支 `t013-fix12`，base `e345a7c`）。审查 worktree：`~/workspace/projects/P036-shellfootprint-t013-fix12-review`（detached HEAD `080cf03`，全程只读，`git status` 干净；main 仓库未动）。审查 worktree 初建时无 `node_modules`，CLI 报 `Cannot find module 'tree-sitter'`；审查员以 symlink 指向主仓的 `node_modules`（gitignored、非仓库文件）解决，未跑 `npm ci`、未改任何跟踪文件。探针脚本在 `/tmp/fix12_review_probes.py`，输出在 `/tmp/fix12_review_out.txt`。

## 结论：FIX VERIFIED

P1-02 与 P1-06 均已按 REVIEW_PACK_01.md 原文与 ADR-005（b）分支正确修复；验收测试全绿；未发现 P0/P1。仅 4 项 P2（其中 3 项是施工员已登记的已知局限、经核实属实；1 项是新发现的文案小问题），均 fail-closed、不阻塞合并。

## 1. diff 范围核对 — 通过

`git diff e345a7c..080cf03 --stat`：7 个文件，598 增 / 23 删，全部在允许集内：

- `src/paths/resolve.ts`（+184/−23，唯一源码改动）、`tests/paths/resolve.test.ts`、`tests/paths/cwd.test.ts`、`tests/semantics/bash.test.ts`、`tests/semantics/powershell.test.ts`、`evidence/tests/t013-fix12-cli-probes.log`、`docs/ADR-005-word-splitting.md`
- 禁碰文件零改动：`fixtures/commands`、`fixtures/expected`、`fixtures/ORACLE_INDEX.md`、`package-lock.json`、`evidence/s0/`、`METRICS_REPORT.md` 均不在 diff 中
- `src/paths/variables.ts` 确实未改（不在 `--name-only` 中），与施工员自述一致

## 2. P1-02 裸 UNC — 亲自 CLI 复现，全部通过

启动方式：`node --no-warnings --experimental-transform-types bin/shellfootprint.js analyze --shell pwsh --command <cmd> --cwd 'C:\Users\example.test\workspace' --platform windows --format json`。

| 命令 | 实测结果 | 预期 |
|---|---|---|
| `Get-Content \\server` | `PARTIAL_UNKNOWN` + `INVALID_PATH`，无 READ | ✔ |
| `Get-Content \\\server` | `PARTIAL_UNKNOWN` + `INVALID_PATH` | ✔ |
| `Get-Content \\server\share\file.txt` | `COMPLETE_WITHIN_SUBSET` + `READ \\server\share\file.txt` file/exact/known，OUT | ✔ |
| `Get-Content \\server\share`（仅两段） | `COMPLETE` + `READ \\server\share` | ✔（可用 UNC） |
| `Get-Content \\server\\share\file.txt`（空段） | `COMPLETE` + `READ \\server\share\file.txt`（空段被滤掉） | ✔ |
| `Get-Content \\server\share\a\b\c.txt`（三段以上） | `COMPLETE` + 正确 READ | ✔ |
| `Get-Content //server/share/file.txt`（正斜杠 UNC） | `COMPLETE` + `READ \\server\share\file.txt` | ✔ 未误伤 |
| `Get-Content //server` | `PARTIAL_UNKNOWN` + `INVALID_PATH` | ✔ |
| `Get-Content \\\server\share\file.txt`（三斜杠有效 UNC） | `COMPLETE` + 正确 READ | ✔ |
| `Get-Content \foo.txt` | `COMPLETE` + `READ C:\foo.txt`（单斜杠仍为 drive-rooted） | ✔ |
| `Get-Content C:x.txt`、`Get-Content C:` | 均为 `PARTIAL_UNKNOWN` + `INVALID_PATH`（drive-relative 文案） | ✔ |
| `Get-Content \\`（仅双斜杠） | `PARTIAL_UNKNOWN` + `INVALID_PATH` | ✔ |
| `Set-Location \\server` | `PARTIAL_UNKNOWN`、cwd=null、`UNKNOWN_CWD` | ✔ |

## 3. P1-06 词拆分 — 亲自 CLI 复现，全部通过

Bash cwd `/tmp/ws`，`--var V=...`。

| 命令 | 实测结果 | 预期 |
|---|---|---|
| `cat $V`，V=`a b` | `PARTIAL_UNKNOWN` + `UNQUOTED_WORD_SPLIT`，无 READ；ruleId 为 `unknown.unresolved-path`（见 P2-3），unknowns[] 带精确 code 与文案 | ✔ |
| `cat $V`，V=`a b c` | 同上 | ✔ |
| `cat $V`，V=`*.txt` | `COMPLETE` + `READ *.txt` pattern/pattern/possible | ✔ |
| `cat $V`，V=`*.txt *.log` | `UNQUOTED_WORD_SPLIT` | ✔ |
| `cat "$V"`，V=`a b` | `COMPLETE` + 单个 `READ "a b"` | ✔ |
| `cat $V`，V=`a ` | `COMPLETE` + `READ "a"`（尾空白脱落） | ✔ |
| `cat $V`，V=`   ` | `PARTIAL_UNKNOWN` + `INVALID_PATH`（empty path） | ✔ |
| V=`a<TAB>b`、V=`a<LF>b` | 均为 `UNQUOTED_WORD_SPLIT` | ✔ |
| `cat $V`，V=`sub/x` | `COMPLETE` + `READ sub/x` | ✔ |
| `cat $V/x`，V=`a b` | `UNQUOTED_WORD_SPLIT` | ✔ |
| `cat pre$V`，V=` b` | `UNQUOTED_WORD_SPLIT` | ✔（与真实 shell 一致：`pre` 与 `b` 两词） |
| `cat "$V"x`，V=`a b` | `UNQUOTED_WORD_SPLIT`（过判、fail-closed，已登记，见 P2-4） | ✔ 如所述 |
| `cat $V $W`，V=`a b`、W=`c` | `PARTIAL_UNKNOWN`：`READ c` + `$V` 的 UNKNOWN（逐参数处理） | ✔ |
| `cd $V; cat ./x`，V=`a b` | `PARTIAL_UNKNOWN`、cwd=null，两条 `UNKNOWN_CWD` | ✔ |
| `cd "$V"; cat ./x`，V=`a b` | `COMPLETE`、cwd=`/tmp/ws/a b`、`READ a b/x` | ✔ |
| `cd $V; cat ./x`，V=`a ` | `COMPLETE`、cwd=`/tmp/ws/a` | ✔ |
| `cat $UNDEF`（对照） | `UNRESOLVED_VARIABLE` | ✔ |
| `cat 'a b'`、`cat a\ b`（对照） | 均 `COMPLETE` + 单个 `READ "a b"`（转义空格 sentinel 保护有效） | ✔ |
| pwsh `Get-Content $V`，V=`a b` / `a b c` | 均 `COMPLETE` + 单个 READ（pwsh 不拆分） | ✔ |

**无变量值泄露**：`cat $V`（V=`SECRETVALUE a b`）的完整 JSON 输出中不含 `SECRETVALUE`，文案只出现 `$V`。

## 4. 亲自跑的测试 — 全部符合施工员自述

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run typecheck` | 0 | 通过 |
| `npm run verify:oracle` | 0 | `1277 checks, 0 failures`，PASS |
| `npx vitest run tests/paths tests/semantics` | 0 | 5 文件，**405 passed / 0 failed** |
| `npm test` 全量 | 1 | **1084 passed / 2 failed**，失败恰为施工员所称的两项：`tests/metrics/metrics.test.ts` §11.3 P95 ≤ 300ms、`tests/server/launch.test.ts`（60s 超时） |

**flake 对照（审查员亲自在干净 base 上复现）**：新建临时 worktree 检出 `e345a7c`，跑上述两个文件，同样 2 失败（P95 与 launch 超时），随后已删除该对照 worktree。两项确为既存负载敏感 flake，与 FIX-12 无关。

## 5. 判定边界核查（新问题排查）

- **`isBareUncPath` 边界正确**：`parseWindows` 先把 `/` 归一为 `\`，故 `//server/share/...` 判为有效 UNC、`//server` 判为裸 UNC；`\foo`（单斜杠）为 rooted、不触发；`C:\x` 不以 `\\` 开头、不触发。`\\server\`（空 share）判裸 UNC。
- **POSIX 反斜杠文件名未误伤**（曾怀疑 `joinAbsolute` 的守卫未按 flavor 设防，读代码后排除）：守卫位于 `joinAbsolute` 的 `flavor === "posix"` 提前返回之后，只走 Windows 分支。实测：Bash `cat '\\server'`（单引号字面 `\\server`）→ `COMPLETE` + `READ \\server`；`cat \\server`（转义）→ `READ \server`；`cat //server` → `READ /server`。均正确。
- **词拆分触发条件正确**：`applyUnquotedWordSplit` 仅当 `shell === "bash"`、非 verbatim、非 quoted、且确有变量解析（`resolvedNames.length > 0`）时才检查；引号内 `"$V"` 绝不拆；pwsh 绝不拆；字面参数不受影响。
- **ADR-005 裁决核对**：选 (b) 标 UNKNOWN 的理由成立——路径 API 一参数至多一解析、规则层各调用点均假设一操作数一效果，多目标需新 API + 各调用点扇出，超出 FIX-12 允许文件集（`src/paths/resolve.ts` + `variables.ts` + 测试）；(a) 拆多目标确实超出文件范围；理由、后果（少报而非多报、fail-closed）、替代方案（(a)/(b)/(c) 三项）与 `cd` 不对称性均已写清；pwsh 泛化 ruleId 推导（`src/rules/powershell.ts:879` 由 reasonCode 派生 `unknown.unquoted-word-split`）与 ADR 所述一致。
- **已知局限 1–3 核实属实、均已记入 ADR-005**：
  1. 混合引号 `"$V"x` 过判为 `UNQUOTED_WORD_SPLIT`——实测属实，fail-closed，ADR 有专节；
  2. `cd` 词拆分只 surfacing 为通用 `UNKNOWN_CWD`（文案“the cd target cannot be resolved to a known directory”，未提词拆分）——实测属实，ADR Decision 节已登记；
  3. Bash ruleId 回退 `unknown.unresolved-path`（`UNKNOWN_RULE_BY_REASON` 无此码，`src/rules/bash.ts:644` 回退）——完整 JSON 核实属实，精确 code 与文案仍保留在 `unknowns[]` 中，ADR Consequences 节已登记。

## 6. 须修的发现（按分级；无 P0/P1）

**P2-1（新发现，未登记）：多变量同词时文案把无辜变量也点名。**
复现：`cat $V$W`（`--var 'V=a b' --var 'W=c'`）→ `PARTIAL_UNKNOWN` + `UNQUOTED_WORD_SPLIT`，文案为 “the unquoted expansion of $V, $W contains whitespace, …”。实际只有 `$V` 含空白，`$W`（=`c`）无辜。原因：`resolvePath` 把 `expansion.resolvedNames` 全量拼进文案。结果正确、fail-closed、无泄露，仅文案不精确。建议：文案只列实际贡献空白的变量名（或改为不点名单个变量）。

**P2-2（已登记的局限 2）：`cd` 词拆分的 UNKNOWN 记录不说明原因。**
复现：`cd $V; cat ./x`（V=`a b`）→ 两条 `UNKNOWN_CWD`，文案均为通用句，未提 `UNQUOTED_WORD_SPLIT`。结果正确（cwd=null、PARTIAL），只是诊断精度丢失；修法需 `handleCd` 区分原因，属规则层改动，超出 FIX-12 权属，建议后续任务跟进。

**P2-3（已登记的局限 3）：Bash 的 `UNQUOTED_WORD_SPLIT` effect ruleId 为通用 `unknown.unresolved-path`。**
复现：`cat $V`（V=`a b`）完整 JSON 中 effect `ruleId: "unknown.unresolved-path"`，而 `unknowns[0].reasonCode` 为精确的 `UNQUOTED_WORD_SPLIT`。精确信息未丢（在 unknowns 数组里），只是 effect 层 ruleId 不精确；修法需在 `UNKNOWN_RULE_BY_REASON` 加一项，属规则层改动，建议后续任务顺带加。

**P2-4（已登记的局限 1）：混合引号 `"$V"x` 过判。**
复现：`cat "$V"x`（V=`a b`）→ `UNQUOTED_WORD_SPLIT`，而真实 shell 读单个词 `a bx`。方向为 fail-closed（少报），与 ADR 所述完全一致；修法需逐段引号信息进 `ResolveOptions`，属规则层改动，建议后续任务处理。

**观察（不分级、无需修）**：V=`a,b` 在默认 IFS 下判单个 `READ "a,b"`——ADR 已明确只按默认 IFS（空格/Tab/换行）分词，自定义 IFS 全引擎未建模，非本任务缺口；V 为空/`   ` 时 `cat $V` 报 `INVALID_PATH`（真实 shell 会以零参数读 stdin）是 FIX-12 之前就存在的空路径处理，非本次回归；`\\server\share`（两段 UNC 根）报 file/exact 也是既存分类，非本次改动。

## 7. 施工员自述核对

CLI 日志 `evidence/tests/t013-fix12-cli-probes.log` 的 §1 基线（base 上两问题复现）与 §2 修复后结果，审查员逐项重跑后全部吻合；验收命令的数字（typecheck 0、oracle 1277/0、靶向 405、全量 1084+2 flake）与实测一致；其关于 verify:review-pack check 7 结构性失败的说明未在本轮重跑（不在本次审查验收命令内），不影响本结论。
