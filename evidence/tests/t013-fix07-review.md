# P036 T013-FIX-07 — 独立审查记录（review）

- 审查员：独立审查（全新会话，与施工员无关，只读审查；本文件是唯一写入）
- 审查对象：分支 `t013-fix07`，base `e345a7c`；施工 worktree `~/workspace/projects/P036-shellfootprint-t013-fix07`（改动未提交，全部在工作区）
- 审查依据原文：`evidence/review/FIX_TASKS.md` T013-FIX-07 行；`evidence/review/REVIEW_PACK_01.md` P1-08、P1-14、P2-22
- 审查方法：亲自读 `git diff HEAD` 全文；在 detached review worktree `~/workspace/projects/P036-shellfootprint-t013-fix07-review`（base `e345a7c` + 施工 diff 原样打入，`git diff --stat` 逐文件一致：5 文件，168 insertions / 63 deletions）上亲自跑 CLI 探针、typecheck、verify:oracle、靶向测试与全量测试。施工 worktree 未动。
- 审查时间：2026-12-01 ~07:35–08:05 UTC
- **Verdict：FIX VERIFIED**（无 P0/P1 finding；1 条 P2 观察，不阻塞）

## 1. Diff 审计（逐处核对，均在任务文件集内，无多余语义分支）

改动只涉及 5 个文件，全部在 FIX_TASKS 允许集内（`src/rules/bash.ts`、`src/rules/powershell.ts`、语义/对抗测试）：

- `src/rules/bash.ts` — `handleRm` 递归分支：删除旧 T006-FIX1 窄化（仅 `..` 目标强制 directory，其余走 `fileForm`）与 `rmdir` 的 `directory + resolvePath certainty` 分支，改为 pattern 除外一律 `{directory, directory, possible}`；`..` 单独分支不再需要（新规则已覆盖其取值）；非递归分支仍走 `fileForm`；`outsideWorkspace` 判定与越界 reason 子句（F-05/F-14）未动；`rmdir` reason 动词仍按实际命令命名。模块头 F-09 段落同步更新为新规则说明。无其他语义改动。
- `src/rules/powershell.ts` — `handleRemoveItem` 的 `-Recurse` 分支：尾段用既有 `basenameOf` + 与 Get-ChildItem 同款词法启发式（含 `.` 且非首字符 → file/exact/known，reason `Remove-Item -Recurse deletes <target>`；否则保留 directory/directory/possible + subtree reason）；pattern 分支与非递归分支的分类逻辑未动，非递归分支只加注释。模块头 fail-closed notes 新增 P2-22 登记 bullet。无其他语义改动。
- `tests/adversarial/adversarial.test.ts` — T011 F-03 pin 翻转（directory → file/exact/known，标题改为 FIXED）、ADV-P13 同步翻转、文件头 deferral 清单同步；新增 P1-08 pin（`rm -rf ./mydir` / `rm -r ./mydir`）。ADV-B09（SF-B-04）与 ADV-F09-rm（`rm -rf ..`）未动。
- `tests/semantics/bash.test.ts` — `rm -rf ./tmp` 测试翻转、新增三组递归回归 + 尾斜杠 + glob pattern 例外；`rmdir ./empty` certainty known→possible；`rm -rf sub/../tmp`（F-09 override）测试未动。
- `tests/semantics/powershell.test.ts` — 新增三条：`-Recurse` dotted 尾段 file/exact/known、`-Recurse .\mydir` directory/possible、无 `-Recurse` 的 `Remove-Item .\mydir` 仍 file/exact/known（P2-22 登记 pin）。
- 冻结文件零改动：`git status`/`git diff --stat` 核实 `fixtures/`、`package-lock.json`、`evidence/s0/`、`METRICS_REPORT.md` 均未动（仅上述 5 个修改 + 施工 `evidence/tests/t013-fix07-*.log` 未跟踪日志）。

## 2. CLI 探针（真实 launcher，亲自跑，review worktree）

Bash（`--cwd /tmp/ws`）；pwsh（`--cwd C:\Users\example.test\workspace`；注：初版探针误用 POSIX cwd 致全部 pwsh 报 `UNKNOWN_CWD`，属探针调用错误，已纠正重跑——非产品问题）。

| 命令 | status | DELETE 效果 | 结论 |
|---|---|---|---|
| `rm -rf ./mydir` | COMPLETE_WITHIN_SUBSET | mydir directory/directory/possible | ✓ P1-08 |
| `rm -rf ./mydir/sub` | COMPLETE_WITHIN_SUBSET | mydir/sub directory/directory/possible | ✓ P1-08 |
| `rm -r ./mydir` | COMPLETE_WITHIN_SUBSET | mydir directory/directory/possible | ✓ P1-08 |
| `rm -rf ./dir/` | COMPLETE_WITHIN_SUBSET | dir directory/directory/possible | ✓ 尾斜杠未破坏 |
| `rmdir ./mydir` | COMPLETE_WITHIN_SUBSET | mydir directory/directory/possible | ✓ 见 §5 裁决 |
| `rm -rf ./*.txt` | COMPLETE_WITHIN_SUBSET | *.txt pattern/pattern/possible | ✓ pattern 例外 |
| `Remove-Item -Recurse -Force .\temp\old.txt` | COMPLETE_WITHIN_SUBSET | temp\old.txt file/exact/known | ✓ P1-14 / F-03 已修 |
| `Remove-Item -Recurse .\mydir` | COMPLETE_WITHIN_SUBSET | mydir directory/directory/possible | ✓ |
| `Remove-Item .\mydir` | COMPLETE_WITHIN_SUBSET | mydir file/exact/known | ✓ P2-22 分类未改 |

### 边界探针（亲自跑）

| 命令 | 实际行为 | 判断 |
|---|---|---|
| `rm -rf ..` | `..` directory/directory/possible，`outsideWorkspace=true`，reason 含 “resolves outside the workspace” | ✓ `..` 覆写效果保留（新规则覆盖旧分支取值），F-14 越界判定完好 |
| `rm -rf ./a/b/c` | a/b/c directory/directory/possible | ✓ |
| `rm -rf ./my.dir` | my.dir directory/directory/possible | ✓ 递归 rm 不走扩展名启发式，符合“ 一律” |
| `rm -rf ./file.txt` | file.txt directory/directory/possible | 符合任务字面要求（见 §4 已知后果，非缺陷） |
| `rm ./mydir`（非递归） | mydir file/exact/known | ✓ 非递归仍走 fileForm |
| `Remove-Item -Recurse .\my.dir` | my.dir file/exact/known | 已知词法局限（与 Get-ChildItem 同源，代码注释 + 模块头已披露；任务简报明确不作新缺陷） |
| `Remove-Item -Recurse .\README` | README directory/directory/possible | 同上（无扩展名文件误判目录，GCI 同款局限） |
| `Remove-Item -Recurse -Force .\a\b.txt` | a\b.txt file/exact/known | ✓ 深层 dotted 尾段亦修 |
| `Remove-Item -Recurse .\mydir\sub` | mydir\sub directory/directory/possible | ✓ |
| `Remove-Item -Recurse .\.gitignore` | .gitignore directory/directory/possible | ✓ 首字符 `.` 不判 file，与 GCI 启发式一致 |

## 3. 验收命令（亲自跑，review worktree）

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run verify:oracle` | exit 0，**1277 checks, 0 failures**；60 fixtures；与冻结期望一致：SF-B-04（`rm -rf ../outside` directory/directory/possible）、SF-P-16（`Remove-Item .\cache -Recurse` directory/directory/possible）、SF-P-02（pattern）均未冲突 |
| `npx vitest run tests/semantics/bash.test.ts tests/semantics/powershell.test.ts tests/adversarial/adversarial.test.ts` | exit 0，**311/311** |
| `npm test` 全量 | exit 1，**1064/1066**，仅 2 失败（见 §4） |

## 4. 全量仅有的 2 失败 — 与本次改动无关（已核实）

1. `tests/metrics/metrics.test.ts` §11.3 P95：本轮 P95=509.8ms（gate ≤300ms），属负载敏感计时门禁；施工 base 对照（`/tmp/fix07-base` 干净 e345a7c 隔离跑）在 base 上同样失败（P95=404.3ms），对照日志 `t013-fix07-test-flaky-base-control.log` 已读，确为同一 2 个文件失败。
2. `tests/server/launch.test.ts`：60 秒内未打印 listening 行，输出停在 `build:server` 的 typecheck 阶段；base 对照同样 60s 超时。两者均不触及 rm/Remove-Item 代码路径（其一为计时门禁，其二为服务端启动超时）。

## 5. rmdir certainty 裁决：possible 可接受，不改回 known

- FIX_TASKS 验收句原文是“递归 `rm`/`rmdir` 目标一律 directory/directory/possible（pattern 除外）”，REVIEW_PACK P1-08 修复任务句相同。possible 是任务的字面要求；改回 known 将直接违反验收句。
- POSIX 论据（rmdir 只能删目录）成立，但它只证明 targetKind=directory，不证明 certainty=known：本引擎从不验证目标真实存在，`known` 原先来自 `resolvePath` 对精确路径的解析 certainty，并非“磁盘上确为目录”的断言；对递归 rm 统一用 possible 保持了同一命令族的一致形状，也与冻结 oracle SF-B-04 的 directory/directory/possible 一致。
- 结论：**保留 possible；语义测试 `rmdir ./empty` 翻转为 possible 是正确的同步修改，无需再动。**

## 6. Findings

### P2-1（观察，不阻塞）：P2-22 的 `Remove-Item` 半边未进报告 `limitations` 文本

- 事实：`Remove-Item .\mydir`（无 `-Recurse`）的 file/exact/known 分类未改，登记落在 `powershell.ts` 模块头 fail-closed notes + 非递归分支注释 + 语义测试 pin 三处；报告 `limitations` 文本中无此条。REVIEW_PACK P2-22 对 Get-ChildItem 半边的披露标准是“文件头 + 报告 limitations 文本”，本处只做到文件头一侧。
- 判定：不阻塞。FIX_TASKS 只要求 P2-22“随 FIX-07 合并登记”，未指定登记落点；施工在验收日志中已说明原因（`Remove-Item` 有/无 `-Recurse` 共用同一 ruleId，报告 limitations 是证据驱动按 effect/unknown 触发，无法不改报告结构而区分）。建议 T014 或后续整理时再评估是否值得为此拆 ruleId，不必在本任务返工。

## 7. 已知后果（非缺陷，记录在案）

- `rm -rf ./file.txt` 这类递归删单文件路径现报 directory/directory/possible：这是 FIX_TASKS“ 一律”句的直接后果（blast-radius 保守方向的高估），不是施工擅自扩大；如需区分“递归删文件”与“递归删目录”，须由规格方另行裁决，不属本次任务。
- pwsh `-Recurse` 的 file/directory 判定仍是词法启发式：`.\my.dir`（目录）判 file、`.\README`（文件）判 directory、`.\.gitignore` 判 directory——与 Get-ChildItem 同源的已披露局限，P1-14 修复任务原文只要求“有扩展名的尾段按 file/exact”，未要求消除该局限。

## 8. 施工自报核实

- typecheck 0 ✓、verify:oracle 1277/0 ✓、靶向 311/311 ✓、全量 1064/1066（仅 P95 + launch 两项既存 flake，base 对照已核）✓；9 组任务探针 + 6 组边界探针全部亲自复现，与施工 `t013-fix07-cli-repro.log` 一致。施工自报属实，无夸大。
