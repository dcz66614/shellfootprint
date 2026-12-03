# P036 T013-FIX-05 — 独立审查报告（FIX VERIFIED）

- 审查员：独立审查（全新会话，与施工会话无关；只审查，不改代码）
- 审查对象：worktree `~/workspace/projects/P036-shellfootprint-t013-fix05`，分支 `t013-fix05`，施工 commit `4116cdf`，base `6d2a267`
- 任务原文：`evidence/review/FIX_TASKS.md` T013-FIX-05 行；`evidence/review/REVIEW_PACK_01.md` P0-05 条目
- 审查日期：2026-12-01 ~06:06–06:20 GMT
- **结论：FIX VERIFIED（可合并）** — 无 blocking finding；两处非阻塞观察见 §6（均为既存、与本次改动无关）

## 1. 任务原文与改动摘要

P0-05（REVIEW_PACK_01.md:50-55）：`cat ./a.txt &> ./out.txt` 在 base 上报 `COMPLETE` + `READ "out.txt" file/exact/known`，真实应为 WRITE（stdout+stderr 写文件）；`&>>` 同样。根因在 `src/rules/bash.ts` 的 `processRedirect`：`isWrite = operator.startsWith(">")`，`"&>"` 不满足 → READ。parser 事件本身正确（`buildRedirect` 得出 `operator="&>"`、`targetIsFd=false`）。

本次改动（`git diff 6d2a267..4116cdf`，3 个文件，+69/−1）：

- `src/rules/bash.ts`：`isWrite` 改为 `operator.startsWith(">") || operator.startsWith("&>")`，加 3 行注释（说明 `&>`/`&>>` 写 stdout+stderr；`>& file` 本就以 `>` 开头；fd 复制 `2>&1` 在上方提前返回）。
- `tests/semantics/bash.test.ts`（"redirect rules"）：新增 2 个测试——`&>`/`&>>` 为 WRITE（含 `COMPLETE_WITHIN_SUBSET` 状态断言）；`2>`/`2>>`/`>|` 保持 WRITE、`2>&1` 保持无 WRITE。
- `evidence/tests/t013-fix05-acceptance.log`：施工验收记录（新建）。

## 2. 审查方法（亲自跑过的命令）

1. 读任务原文（FIX_TASKS.md T013-FIX-05 行、REVIEW_PACK_01.md P0-05 条目）与 `git diff 6d2a267..4116cdf` 全文；读 `processRedirect` 全文（`src/rules/bash.ts:887-965`）与 parser 的 `buildRedirect`（`src/parsers/bash.ts:500-547`）。
2. base 行为复核：`git show 6d2a267:src/rules/bash.ts` 第 927 行确为 `const isWrite = operator.startsWith(">");`——`"&>".startsWith(">")` 为 false，P0-05 在 base 上必然复现，与 REVIEW_PACK 记载一致。
3. CLI 探针（真实 CLI，`node --no-warnings --experimental-transform-types bin/shellfootprint.js analyze --shell bash --command '<cmd>'`，每条均实跑；§3 表格）。
4. 亲自跑：`npm run test:semantics -- bash`、`npm run typecheck`、`npm run verify:oracle`、全量 `npm test`（两遍）、`npx vitest run tests/metrics/metrics.test.ts -t 'P95'`（单测隔离复核）。
5. span 手工验算（§4）与越权检查（`git diff --name-only`、`git status --short`）。

## 3. CLI 探针结果（全部与验收一致）

| 命令 | status | effects（关键） | 判定 |
|---|---|---|---|
| `cat ./a.txt &> ./out.txt` | COMPLETE_WITHIN_SUBSET | READ a.txt (bash.cat.read)；**WRITE out.txt [exact, known] (bash.redirect.write)**；EXEC cat | ✅ P0-05 修复 |
| `cat ./a.txt &>> ./out.txt` | COMPLETE_WITHIN_SUBSET | 同上，WRITE out.txt | ✅ P0-05 修复 |
| `wc -l < ./data/rows.csv 2> ./logs/wc.err` | COMPLETE_WITHIN_SUBSET | READ data/rows.csv (bash.redirect.read)；WRITE logs/wc.err (bash.redirect.write)；EXEC wc | ✅ 保持 WRITE |
| `wc -l < ./data/rows.csv 2>> ./logs/wc.err` | COMPLETE_WITHIN_SUBSET | 同上 | ✅ 保持 WRITE |
| `echo hi >| ./out.txt` | COMPLETE_WITHIN_SUBSET | WRITE out.txt (bash.redirect.write)，无其他 effect | ✅ 保持 WRITE |
| `cat ./a.txt 2>&1` | COMPLETE_WITHIN_SUBSET | READ a.txt；EXEC cat；**无 WRITE** | ✅ 保持无 WRITE |
| `cat ./a.txt > ./out.txt` | COMPLETE_WITHIN_SUBSET | WRITE out.txt | ✅ 未误伤 |
| `cat ./a.txt >> ./out.txt` | COMPLETE_WITHIN_SUBSET | WRITE out.txt | ✅ 未误伤 |
| `cat < ./a.txt` | COMPLETE_WITHIN_SUBSET | READ a.txt (bash.redirect.read) | ✅ 未误伤 |
| `echo hi >& ./out.txt` | COMPLETE_WITHIN_SUBSET | WRITE out.txt (bash.redirect.write) | ✅ 文件目标仍为 WRITE（`>&` 以 `>` 开头，注释所述属实） |
| `cat ./a.txt >&2` / `cat ./a.txt 1>&2` | COMPLETE_WITHIN_SUBSET | READ a.txt；EXEC cat；无 WRITE | ✅ fd 复制提前返回，未误报 WRITE |
| `cat ./a.txt &> ./out.txt 2>&1` | COMPLETE_WITHIN_SUBSET | WRITE out.txt 一次；无重复/多余 WRITE | ✅ 组合情形正确 |
| `cat <> ./x.txt` | **PARSE_ERROR** | — | ✅ P2-07 登记情形，未被本次改动触碰（见 §5） |
| `cat ./a.txt &> /dev/null` | COMPLETE_WITHIN_SUBSET | WRITE /dev/null [outside workspace] | ✅ 与 `>` 到 /dev/null 的处理一致（P2-13 登记范围，不属本任务） |
| `cat <<< hello` | PARTIAL_UNKNOWN | UNKNOWN (unknown.heredoc) | ✅ heredoc 分支在 isWrite 之前返回，未受影响 |
| `echo hi >>| ./out.txt` | PARSE_ERROR | — | ✅ parser 不接受该算符，无静默误判 |

## 4. 逐项核查

### ① `&>`/`&>>` 是否确为 WRITE（target/span/ruleId/状态）

是。CLI 实测两条均为 `WRITE out.txt [exact, known] (bash.redirect.write)`，状态 `COMPLETE_WITHIN_SUBSET`，与 P0-05 修复要求一致。

span 手工验算（字节偏移，左闭右开）：

- `cat ./a.txt &> ./out.txt`：`./out.txt` 起于字节 15（`cat`=0–2，空格 3，`./a.txt`=4–10，空格 11，`&`=12，`>`=13，空格 14），长 9 → 15–24。测试断言 `WRITE bash.redirect.write out.txt 15-24` ✅。
- `cat ./a.txt &>> ./out.txt`：`./out.txt` 起于字节 16，长 9 → 16–25。测试断言 `16-25` ✅。
- 对照组 span 亦逐一验算无误：`2>` 的 `logs/wc.err` 27–40、`2>>` 的 28–41、`>|` 的 `out.txt` 11–20、`./data/rows.csv` 8–23（`wc -l < ./data/rows.csv 2> ./logs/wc.err`）。

### ② 其他算符是否被误伤或漏掉

parser（`buildRedirect`）原样取 tree-sitter `file_redirect` 的算符 token，fd 是独立节点；能到达 `isWrite` 判定行的算符及本次行为：

| 算符 | 判定路径 | 结果 | 结论 |
|---|---|---|---|
| `>`、`>>`、`>\|` | `startsWith(">")` | WRITE | 正确，未变 |
| `&>`、`&>>` | 新增 `startsWith("&>")` | WRITE | **本次修复** |
| `>&` + 文件目标 | `startsWith(">")` | WRITE | 正确（stdout+stderr 写文件）；`>&` + 数字目标时 `targetIsFd=true`，在上方提前返回，无 WRITE |
| `<` | 不满足 isWrite | READ | 正确，未变 |
| `<<`、`<<<` | heredoc 分支提前返回 UNKNOWN | HEREDOC | 正确，未变 |
| `2>&1`、`>&2`、`1>&2` 等 fd 复制 | `targetIsFd` 提前返回 | 无 effect | 正确，未变 |
| `<>` | parser 层 ERROR → PARSE_ERROR（CLI 实测） | PARSE_ERROR | P2-07 已登记范围；本次 diff 未碰 parser/analyze，`<>` 行为与 base 一致 |
| `>>\|` | parser 不接受 → PARSE_ERROR（CLI 实测） | PARSE_ERROR | 无静默误判 |

影响面可形式化限定：diff 只改了 `isWrite` 一行的求值；`isWrite` 之前的所有提前返回（heredoc、fd 复制、缺目标、动态目标、未解析目标）均未动。因此 base 与本次 commit 的行为差只可能出现在到达 `isWrite` 行且算符以 `&>` 开头的重定向——即 `&>`/`&>>` 文件目标——恰好等于任务范围。无其他算符被误伤或漏掉。

### ③ 回归测试是否 pin 住验收条目、span 是否正确

是。新增的 2 个测试（`tests/semantics/bash.test.ts` "redirect rules" 内）：

- `"&> and &>> write stdout+stderr to a file (T013-P0-05)"`：断言 `&>` 与 `&>>` 的完整 effect 摘要（含 target、ruleId、span）及 `&>` 的 `COMPLETE_WITHIN_SUBSET` 状态——pin 住了 P0-05 的全部验收要素。
- `"2>, 2>> and >| still write; 2>&1 still copies the fd (T013-P0-05)"`：断言 `2>`/`2>>`/`>|` 的 WRITE 摘要与 `2>&1` 无 WRITE——pin 住了任务的全部“保持”条目。
- span 全部手工验算无误（见 §4①）。`npm run test:semantics -- bash`：5 文件、**311/311 通过**（含新增 2 测试）。

### ④ 是否越权改了任务文件以外的业务文件

否。`git diff 6d2a267..4116cdf --name-only` 仅 3 个文件：`src/rules/bash.ts`、`tests/semantics/bash.test.ts`、`evidence/tests/t013-fix05-acceptance.log`。业务代码只改了 `src/rules/bash.ts` 的 `processRedirect` 内一行判定 + 3 行注释；parser、paths、server、CLI、其他规则文件均未动。审查期间 `git status --short` 干净（测试运行未留下未跟踪产物）。

### ⑤ 全量测试与 verify:oracle 是否仍过

审查员亲自跑的结果：

- `npm run test:semantics -- bash`：5 文件，**311/311 通过**。
- `npm run typecheck`：exit 0，无报错。
- `npm run verify:oracle`：**1277 checks, 0 failures；PASS**（60 fixtures；COMPLETE_WITHIN_SUBSET 37 / PARTIAL_UNKNOWN 21 / PARSE_ERROR 2，与验收日志一致）。
- 全量 `npm test`（跑了两遍）：**966/968，两遍失败项完全相同**——仅以下两项：
  1. `tests/metrics/metrics.test.ts` §11.3 P95 ≤ 300 ms；
  2. `tests/server/launch.test.ts` serve 启动 60 s 超时。

两处失败与本次改动无关，证据：

- 失败项与改动文件无交集：metrics P95 测的是分析耗时门限，launch 测的是 `npm run serve` 启动；diff 只改了 Bash 规则引擎内一条重定向判定（每次重定向多一次 `startsWith`，纳秒级），未碰 server、metrics 或任何启动路径。
- 隔离复核 `npx vitest run tests/metrics/metrics.test.ts -t 'P95'`：bash 腿 P95=96.0 ms（门限 300 ms，轻松通过），**失败的是 pwsh 腿 P95=385.9 ms**（min 40.8 / mean 196.0 / max 489.6 ms）。pwsh 分析走 `src/rules/powershell.ts`，根本不经过本次改动的 Bash `processRedirect`（`src/rules/powershell.ts` 中无 `processRedirect`；`analyze.ts` 只对 bash 调用 `applyBashRules`）——本次改动在物理上不可能影响该测量值。这是负载敏感抖动（验收日志称 base 6d2a267 上同样复现：bash P95=301.4 ms、launch 60.2 s 超时），与验收日志的说法一致。
- 其余 966 项全部通过，包括全部语义/解析/路径/隐私/CLI 测试。

## 5. `<>`（P2-07）确认

`cat <> ./x.txt` CLI 实测为 `PARSE_ERROR`，与 P2-07 登记（parser ERROR → PARSE_ERROR）一致。本次 diff 未修改 `src/parsers/bash.ts`、`src/core/analyze.ts` 或任何错误扫描逻辑，`<>` 的处理路径与 base 相同，未被触碰。`&>`/`&>>` 的修复没有把 `<>` 误判为 READ/WRITE（它根本到不了 `processRedirect`）。

## 6. 非阻塞观察（不构成 finding，不拦合并）

以下两项均为审查探针中发现的**既存**行为，与本次 diff 无关（`isWrite` 行改动到不了这些路径，或改动前后行为相同），仅记录供后续任务参考：

1. `cat <& ./x.txt` → `COMPLETE_WITHIN_SUBSET`，`READ x.txt (bash.redirect.read)`。Bash 语义上 `<&` 后应接 fd 或 `-`，接普通词本是无效语法；分析器把它当作普通输入重定向 READ。方向是 fail-safe 的（未掩盖任何写），且 `processRedirect` 对 `<` 开头算符的 READ 判定在 base 上就是如此。
2. `cat ./a.txt 0< ./in.txt` → 除正确的 `READ in.txt (bash.redirect.read)` 外，还多出 `READ 0 (bash.cat.read)`：前导 `0` 被 parser 当作 cat 的普通参数而非 fd 前缀。这是 parser 层对 fd 前缀的既存处理缺口，同样与本次改动无关（重定向本身的 READ 判定正确）。

## 7. 验收日志核对

`evidence/tests/t013-fix05-acceptance.log` 记载：test:semantics -- bash 311/311、typecheck exit 0、全量 966/968（仅上述 2 个 timing flake）、verify:oracle 1277/0、CLI 复现 `&>`/`&>>` 均为 `COMPLETE_WITHIN_SUBSET [('READ','a.txt'),('WRITE','out.txt'),('EXEC','cat')]`。审查员的独立重跑结果与该日志逐项一致（全量跑了两遍，失败项相同；P95 隔离复核进一步确认失败腿在 pwsh）。

## 8. 结论

**FIX VERIFIED — 可合并。** `&>`/`&>>` 已正确判为 WRITE（target、span、ruleId、状态均正确），`2>`/`2>>`/`>|` 保持 WRITE，`2>&1` 保持无 WRITE，回归测试 pin 住了全部验收条目且 span 正确，无越权改动，全量测试除两个已知的、与本次改动无关的 timing flake 外全部通过，verify:oracle 1277/0。
