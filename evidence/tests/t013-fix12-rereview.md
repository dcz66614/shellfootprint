# P036 T013-FIX-12 FIX1 独立复审记录

> 本记录由协调员根据独立复审员（全新会话）交回的复审报告整理；复审员本人只读工作，未写盘。复审对象 commit `87271c0`（分支 `t013-fix12`，前一 commit `080cf03` 已通过独立审查，结论 FIX VERIFIED，仅 P2-1 待修）。复审 worktree：`~/workspace/projects/P036-shellfootprint-t013-fix12-rereview`（detached HEAD `87271c0`，`git status` 干净，全程只读；node_modules 为 symlink，未跑 `npm ci`）。

**结论：FIX VERIFIED** — commit `87271c0` 可合并。P2-1 已真修，未发现须修的新问题（P0/P1 零条）；其余 3 项 P2 仍为已登记状态，行为与 base 逐字一致。

## 1. diff 范围核对 — 通过

`git diff 080cf03..87271c0 --stat` / `--name-only`，共 5 个文件：

- `src/paths/resolve.ts`（+46/−6 行内改动）
- `tests/paths/resolve.test.ts`（+30 行，2 个新回归测试）
- `evidence/tests/t013-fix12-fix1-acceptance.log`、`t013-fix12-fix1-base-flake-control.log`、`t013-fix12-fix1-tests.log`

`fixtures/`、`package-lock.json`、`evidence/s0/`、`METRICS_REPORT.md`、`docs/ADR-005-word-splitting.md` 零改动（grep 核对无命中）。

## 2. P2-1 已真修 — CLI 亲自复现（全部 exit 0）

命令形：`node --no-warnings --experimental-transform-types bin/shellfootprint.js analyze --shell bash --command '<cmd>' --cwd /tmp/ws --var ... --format json`

- **A** `cat $V$W`，`V=a b`，`W=c` → `PARTIAL_UNKNOWN`，无 READ，unknown 唯一：
  > `the unquoted expansion of $V contains whitespace, so the shell would split it into multiple words and this single path cannot be resolved; the read target cannot be resolved`
  只含 `$V`，不含 `$W`，不含值 `a b`。✓
- **B** `cat $V$W`，`V=a`，`W=b c` → 同上结构，文案只含 `$W`，不含 `$V`，不含 `b c`。✓
- **C** `cat $V`，`V=a b` → `PARTIAL_UNKNOWN` + `UNQUOTED_WORD_SPLIT`，文案含 `$V`。✓
- **D** `cat "$V"`，`V=a b` → `COMPLETE_WITHIN_SUBSET`，单条 `READ 'a b'`（`bash.cat.read`），无 unknown。✓

## 3. 亲自跑过的命令与退出码（均在复审 worktree 内）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run typecheck` | 0 | 通过 |
| `npm run verify:oracle` | 0 | 1277 检查，0 失败，PASS |
| `npx vitest run tests/paths tests/semantics` | 0 | 5 文件，407/407 通过 |

（施工员声称的全量 1086/1088、2 项既存 flake 未重跑——任务只要求上述三项，靶向数 407 与其声称一致。）

## 4. 新问题排查 — 无新 fail-open 或回归

为做差分对照，复审员另建了临时 base worktree（`080cf03`，已用 `git worktree remove --force` 删掉），同一探针脚本（13 组 CLI）在两边各跑一遍。**diff 结果：除文案外，status / effects / ruleId / reasonCode 在 13 组中全部相同**，文案差异只出现在 5 组、且全是预期内的：

- A/B：base 误写 `$V, $W` → FIX1 只写真正含空白的变量（P2-1 修复本身）。
- M1 `cat "a "$V` / M2 `cat 'a '$V`（`V=b`）：base 错怪 `$V` → FIX1 用通用文案 `the unquoted expansion contains whitespace, …`，不点名任何变量。字面空白通用分支合理且 fail-closed（仍报 UNKNOWN）。
- T2 `cat $V$V`（`V=a b`）：base 写 `$V, $V` 重复 → FIX1 去重为 `$V`（附带修正，正确）。

逐项核过修法细节：

- **归因正则与分词一致**：`applyUnquotedWordSplit` 用 `/[ \t\n]/` 测快照值，`splitShellFields` 用 `/[ \t\n]+/` 分词，同一集合；值仅用于测试、永不进文案（探针中无任何值泄露）。
- **applyCd 第二调用点行为不变**：`cd $V$W`（`V=a b`）与 `cd $V` 在 FIX1 与 base 下均为 `PARTIAL_UNKNOWN` + `UNKNOWN_CWD`（`unknown.unknown-cwd`），逐字相同；FIX1 只改签名，`applyCd` 仍只用 `status`。
- **去重正确**：`names.includes(name)` 守卫，顺序保持展开顺序（G 组 `V=a b, W=c d` 两边均正确写 `$V, $W`）。
- **无 fail-open**：split/single 判定逻辑未动；`lookupVariable(...) ?? ""` 查不到时退化为通用文案、仍报 UNKNOWN；pwsh 分支在触值前即返回 single。

## 5. 其余 3 项 P2 — 仍为已登记、未被触碰

- **cd 原因码**：`cd` 词拆分仍报 `UNKNOWN_CWD`（非 `UNQUOTED_WORD_SPLIT`），H/H2 与 base 逐字相同。
- **ruleId 回退**：所有探针的 ruleId（`unknown.unresolved-path` / `unknown.unknown-cwd`）与 base 相同。
- **混合引号过判**：M1/M2/M3 的 verdict 与 base 相同。**遗留观察（先存 P2，非新发现、不阻塞本次合并）**：`cat "a "$V`（`V=b`）在真实 bash 里是一个单词 `a b`（空白来自引号部分，`$V` 本身无空白，不会拆分），引擎仍报 `UNQUOTED_WORD_SPLIT` + `PARTIAL_UNKNOWN`；FIX1 只修了文案不再错怪 `$V`，未修 verdict 本身——与 base 完全一致，属于该 P2 的原有范围。

**诚实说明一点**：复审员在磁盘上没找到 FIX-12 的独立审查记录 .md（查过 `P036-shellfootprint-t013-fix12/`、`-review/` 两个 worktree 及主仓 `evidence/`；只有施工员的 `t013-fix12-cli-probes.log` 与 FIX1 acceptance log 提及 FIX-12，后者写明 “Review P2-2..P2-4 … untouched”）。因此其余 3 项 P2 的“已登记”状态取自信函简报与该 acceptance log，未能从审查文件原文再核对一次；但行为证据（13 组差分探针 + diff 仅 5 文件）已证明它们未被本次改动触碰。——协调员注：本文件与 `t013-fix12-review.md` 即为补记的审查记录，上述缺失现已补齐。

## 附：命令清单

- `git worktree add --detach ~/workspace/projects/P036-shellfootprint-t013-fix12-rereview 87271c0` — exit 0
- `git diff 080cf03..87271c0 --stat` / `--name-only` — 5 文件（见 §1）
- `npm run typecheck` — exit 0；`npm run verify:oracle` — exit 0（1277/0）；`npx vitest run tests/paths tests/semantics` — exit 0（407/407）
- CLI 复现 A/B/C/D 及差分探针 E–H、M1–M3、T1–T2、L1（base 与 FIX1 各 13 组，`python3 /tmp/rereview-probe.py`）— 全部 exit 0，差异仅 §4 所列 5 组文案
