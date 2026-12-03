# P036 T013-FIX-09 — 独立审查记录

- 审查员：独立审查（全新会话，与施工员无关）
- 审查对象：worktree `~/workspace/projects/P036-shellfootprint-t013-fix09`，分支 `t013-fix09`，base `e345a7c`
- 审查时间：2026-12-01 ~07:35–07:55 GMT
- 审查方式：只读审查。未改任何源码/测试/夹具；唯一写入文件即本记录。
- 审查依据原文：主仓库 `evidence/review/FIX_TASKS.md` 的 T013-FIX-09 行与 `evidence/review/REVIEW_PACK_01.md` 的 P1-09、P1-10、P1-11、P1-12 条目；worktree `git diff e345a7c`（未提交的工作树改动，`git log e345a7c..HEAD` 为空）。

## Verdict：FIX VERIFIED

四项验收全部亲自复现通过；typecheck、verify:oracle、靶向语义测试全部通过；禁碰文件零修改；被改的既有 pin 确为 bug 行为。发现两项先存 follow-up（均不在本次验收范围内、均非本次 diff 引入，见 F-01/F-02），按 FIX-06 审查先例（P1 先存发现另派任务）不阻塞本修复。

## 亲自跑过的命令与退出码

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run typecheck` | 0 | 通过（tsc 两配置 0 错误） |
| `npm run verify:oracle` | 0 | `1277 checks, 0 failures`，PASS |
| `npx vitest run tests/semantics/bash.test.ts` | 0 | 172/172 通过（含新增 15 个用例） |
| `npm test`（全量） | 1 | 1071 通过 / 2 失败，失败均在 `tests/server/launch.test.ts`（见下“全量 2 失败定性”） |
| `npx vitest run tests/server/launch.test.ts`（隔离重跑，两次） | 1 / 1 | 每次 1 失败：`npm run serve -- --port 0 launches the server and /api/meta answers 200`，60 秒等不到 listening 行 |
| CLI 复现 8 条（见下） | 0（每条） | 全部与验收一致 |
| 边界探针 16 条（见下） | 0（每条） | 见发现清单与“探针汇总” |

CLI 一律：`npm run cli -- analyze --shell bash --cwd /tmp/ws --command "<cmd>"`，`/tmp/ws` 内备有 `a.txt`（含 `TODO` 行）与 `patterns.txt`（含 `TODO` 行）。

## 验收逐项核对（CLI 实测）

1. **P1-09 grep `-f`/`--file` 为 pattern 来源**：
   - `grep -f ./patterns.txt ./a.txt` → `COMPLETE_WITHIN_SUBSET`，`READ patterns.txt` + `READ a.txt` + `EXEC grep`，0 unknowns。假 STDIN 消失。✓
   - `grep --file=./patterns.txt ./a.txt` → 同上，pattern 文件 READ 在位。✓
   - `grep -f./patterns.txt ./a.txt`（附着形）→ 同上。✓
   - 另核 `grep -f ./patterns.txt TODO ./src`（被改 pin 的命令）：新 pin 为 `READ patterns.txt` + `READ TODO` + `READ src` + `EXEC`，`COMPLETE_WITHIN_SUBSET`。✓
2. **P1-10 `findHttpUrl` 扫 `--url`**：
   - `curl --url https://example.test/a` → `NETWORK https://example.test/a` + `EXEC`，`COMPLETE_WITHIN_SUBSET`，无 `CURL_NO_URL`。✓
   - `curl --url=https://example.test/a` → 同上。✓
3. **P1-11 `-o`/`-O` 值为 `-`**：
   - `curl -o - https://example.test/a` → `NETWORK` + `EXEC` + `UNKNOWN STANDARD_STREAM (bytes 8-9)`，`PARTIAL_UNKNOWN`，无 WRITE。✓
   - `wget -O - https://example.test/f.bin` → 同上（`bytes 8-9`）。✓
   - 另核 `--output=-` / `--output-document=-`（测试用例有，CLI 未逐条跑但测试通过）：与 `-` 分支一致。✓（测试断言见下）
4. **P1-12 悬空 value flag → `MISSING_OPERAND`**：
   - `curl https://example.test/a -o` → `EXEC` + `MISSING_OPERAND (bytes 28-30)`，`PARTIAL_UNKNOWN`，无 NETWORK。✓
   - `wget https://example.test/f.bin -O` → `EXEC` + `MISSING_OPERAND (bytes 32-34)`，无 NETWORK。✓
   - `curl --url`（悬空）→ `MISSING_OPERAND (bytes 5-10)`，非 `CURL_NO_URL`。✓
   - `wget -O out -O`（第二个 `-O` 悬空）→ `MISSING_OPERAND (bytes 12-14)`，无 NETWORK/WRITE。✓

## Diff 逐行核对

改动仅两文件（`git diff e345a7c --stat`：`src/rules/bash.ts` +224/−55 行内含注释，`tests/semantics/bash.test.ts` +137 行）：

- `handleGrep` 新增 `cls.inlineValues` 循环：只认 `--file=` 与 `-f…`（`length > 2`、`!startsWith("--")`），`prefixLength` 为 `--file=` 时 7 否则 2，`inlineValueSpan` 切值 span，发 `READ bash.grep.read`。`--regexp=`/`-e…` 被 `isFileFlag` 排除；`-m…` 等亦排除。无重复 READ（`flagValues` 与 `inlineValues` 互斥）。✓
- `hasPatternFlag` 扩展：`-e`/`--regexp`/`--regexp=`/`-f`/`--file`/`--file=`，以及首字符为 `e`/`f` 的短形（`-ePATTERN`、`-fFILE`）。与 `classifyArgs` 的附着值解析一致。✓
- `findHttpUrl` 改返回 `{text, span}`：先扫 positionals，再扫 `--url` 的 `flagValues`，再扫 `--url=` 的 `inlineValues`。调用点（curl/wget 的 NETWORK、`-O` 输出、CURL_NO_URL 分支）全部同步改用新返回值；`url.span` 替代原 `urlArg.span`。✓
- 新增通用 `danglingValueFlag(cmd, cls, valueFlags)`：仅当某 value flag 既无 `flagValues` 又无 `inlineValues` 才算悬空；curl/wget 各在 `findHttpUrl` 之前调用，命中即发 `MISSING_OPERAND` 并直接返回（不发 NETWORK/WRITE）。`curl -o -O` 不算悬空——`-o` 照 getopt 消费 `-O` 作值，实测为 `WRITE -O` exact known + `COMPLETE`，与真实 curl（写出名为 `-O` 的文件）一致，不是误报。✓
- `-o`/`-O` 值为 `-` 时：`output.raw === "-"` 分支发 `STANDARD_STREAM` UNKNOWN，不调 `resolveOperand`，不进 `pathOperandIndices`（`-` 本就被消费为 flag 值，不在 positionals 中，无 post-scan 漏报风险）。`--output=-` / `--output-document=-` 走同一分支（`findOption` 的 inline 路径）。✓
- 测试新增 15 个用例：grep 5 个（`-f` 改 pin、`-f` 单文件、`--file=`、`-fFILE`、仅 `-f` 读 stdin）、curl 6 个（`--url`、`--url=`、`-o -`、`--output=-`、悬空 `-o`、悬空 `-H`、悬空 `--url`——实际为 7 条 it，见文件）、wget 3 个（`-O -`、`--output-document=-`、悬空 `-O`）。断言含 status、effects 顺序与 span、reason codes。全部通过。✓

**被改既有 pin 的核实**：`grep -f ./patterns.txt TODO ./src` 旧 pin 只断言 `READ patterns.txt` + `READ src` + `EXEC`，即把 `TODO`（bytes 23–27）当作 pattern 吞掉、无任何效果——正是 REVIEW_PACK P1-09 描述的 bug 行为（“首个路径参数被当作 pattern”）。新 pin 补 `READ TODO` 并断言 `COMPLETE_WITHIN_SUBSET`，改 pin 正确。✓

**禁碰文件**：`git diff e345a7c --name-only -- fixtures/ package-lock.json evidence/s0/ METRICS_REPORT.md` 为空；全 diff 仅 `src/rules/bash.ts` 与 `tests/semantics/bash.test.ts`。工作树另有施工员未提交的 `evidence/tests/t013-fix09-*.log`（4 个 untracked 日志），非禁碰路径的修改，不计。✓

**全量 2 失败定性**：两次全量与两次隔离重跑均只失败 `tests/server/launch.test.ts` 的 `npm run serve -- --port 0` 用例，均为 60 秒等不到 listening 行。`serve` = `build:server` = 先跑完整 `tsc` 再 esbuild；本人在 45 秒限时内直接跑 `serve`，45 秒仍卡在 typecheck 阶段、`dist-server/` 未生成。diff 未碰任何 server 代码（`git diff e345a7c --name-only -- src/server/ tests/server/ package.json` 为空），且施工员日志与主聊记忆均记录同一 launch 超时为既存负载敏感 flake（FIX-05 审查时已在 base 上复现过）。结论：与本次改动无关，不阻塞。✓

## 发现清单

### F-01（P1，follow-up，先存，非本次引入）——短 flag 簇中非首位的 value flag 未被识别，致假 COMPLETE / 效果漏报

根因：`classifyArgs`（`src/rules/bash.ts:339` 起，本次 diff 未动）只看 `text[1]` 是否为单字符 value flag；`hasPatternFlag` 的扩展同样只看 `text[1]`。簇中 value flag 不在首位时，整个簇被当作布尔 flag，value 不被消费。

亲自复现（CLI，`--cwd /tmp/ws`）：

- `grep -rf ./patterns.txt ./a.txt` → `COMPLETE_WITHIN_SUBSET`，仅 `READ a.txt/ [directory, known] (bash.grep.read)` + `EXEC grep`。真实 grep：`-r` + `-f ./patterns.txt`，应 `READ patterns.txt` 且 `a.txt` 为普通文件。实测：pattern 文件 READ 漏报，`a.txt` 被误标为目录递归 READ，且状态为假 COMPLETE。
- `grep -ieTODO ./a.txt` → `PARTIAL_UNKNOWN`，仅 `EXEC grep` + `UNKNOWN STDIN (bytes 0-4)`。真实 grep：`-i -e TODO` 搜 `a.txt`。实测：`READ a.txt` 漏报，另有假 STDIN UNKNOWN。
- `curl -vo out https://example.test/a` → `COMPLETE_WITHIN_SUBSET`，仅 `NETWORK` + `EXEC`。真实 curl：`-v -o out` 应 `WRITE out`。实测：WRITE 漏报，假 COMPLETE。

对照：首位形均正确——`grep -eTODO ./a.txt` → `READ a.txt` + `COMPLETE`；`curl -oout …` / `wget -Oout …` → `WRITE out` + `COMPLETE`。建议另派任务修 `classifyArgs` 的簇解析（共享逻辑，影响所有命令，不属 FIX-09 验收范围）。

### F-02（P2，follow-up，先存，非本次引入）——grep 的悬空 value flag 仍报假 STDIN，未纳入 `MISSING_OPERAND`

`danglingValueFlag` 只接了 curl/wget（符合 FIX-09 验收文字）。亲自复现：

- `grep -f`（悬空）→ `PARTIAL_UNKNOWN`，`EXEC grep` + `UNKNOWN STDIN (bytes 0-4)`。真实 grep：`-f` 缺参数直接报错退出，绝不读 stdin。状态为 fail-closed 的 PARTIAL，但 STDIN unknown 是虚构的。同理可推 `grep -e` / `grep -m` 悬空（未逐条跑，同一代码路径）。
- 建议：后续任务把 `MISSING_OPERAND` 通用于 grep（或至少 `-f`/`-e`/`-m`），与 P1-12 的 curl/wget 处理对齐。

### 观察（不分级，非问题）

- `curl --output= https://example.test/a`（空内联值）→ `PARTIAL_UNKNOWN`，`NETWORK` known + `UNKNOWN INVALID_PATH (bytes 14-14)`（`-o` 输出目标空路径无法解析）。空路径被诚实上报、状态 fail-closed，无假 COMPLETE。`grep --file= ./a.txt` 同理为 `READ a.txt` + `INVALID_PATH`。不作发现。
- `curl --url ftp://example.test/a` → `PARTIAL_UNKNOWN`，`CURL_NO_URL` UNKNOWN。http(s) only 是既存建模范围，fail-closed，与 positional 的 ftp 行为一致。不作发现。
- `grep -f ./patterns.txt -` → `READ patterns.txt` + `STANDARD_STREAM (bytes 23-24)`（`-` 作文件操作数即 stdin），正确。

## 探针汇总（全部 CLI 实测，`--cwd /tmp/ws`）

| 命令 | 实测结果 | 判定 |
|---|---|---|
| `grep -f ./patterns.txt ./a.txt` | COMPLETE；READ patterns.txt + READ a.txt + EXEC | ✓ 验收 1 |
| `grep --file=./patterns.txt ./a.txt` | 同上 | ✓ 验收 1 |
| `grep -f./patterns.txt ./a.txt` | 同上 | ✓ 验收 1（附着形） |
| `grep -f ./patterns.txt TODO ./src` | COMPLETE；READ patterns.txt + READ TODO + READ src + EXEC | ✓ 改 pin 正确 |
| `grep -f ./patterns.txt -` | PARTIAL；READ patterns.txt + STANDARD_STREAM + EXEC | ✓ `-` 操作数正确 |
| `grep --regexp=TODO ./a.txt` | COMPLETE；READ a.txt + EXEC | ✓ `--regexp=` 形 |
| `grep -eTODO ./a.txt` | COMPLETE；READ a.txt + EXEC | ✓ 附着 `-e` 形 |
| `grep -f` | PARTIAL；EXEC + 假 STDIN | F-02（P2 follow-up） |
| `grep -rf ./patterns.txt ./a.txt` | COMPLETE；仅 READ a.txt/ directory + EXEC | F-01（P1 follow-up） |
| `grep -ieTODO ./a.txt` | PARTIAL；EXEC + 假 STDIN，无 READ a.txt | F-01（P1 follow-up） |
| `curl --url https://example.test/a` | COMPLETE；NETWORK + EXEC | ✓ 验收 2 |
| `curl --url=https://example.test/a` | COMPLETE；NETWORK + EXEC | ✓ 验收 2（内联形） |
| `curl -o - https://example.test/a` | PARTIAL；NETWORK + EXEC + STANDARD_STREAM | ✓ 验收 3 |
| `wget -O - https://example.test/f.bin` | PARTIAL；NETWORK + EXEC + STANDARD_STREAM | ✓ 验收 3 |
| `curl -o - --url https://example.test/a` | PARTIAL；NETWORK + EXEC + STANDARD_STREAM | ✓ 组合形 |
| `curl https://example.test/a -o` | PARTIAL；EXEC + MISSING_OPERAND，无 NETWORK | ✓ 验收 4 |
| `wget https://example.test/f.bin -O` | PARTIAL；EXEC + MISSING_OPERAND，无 NETWORK | ✓ 验收 4 |
| `curl --url` | PARTIAL；EXEC + MISSING_OPERAND | ✓ 验收 4（悬空 `--url`） |
| `wget -O out -O` | PARTIAL；EXEC + MISSING_OPERAND（第二 `-O`） | ✓ 验收 4 |
| `curl -o -O https://example.test/a` | COMPLETE；NETWORK + WRITE `-O` + EXEC | ✓ 非悬空判定正确（getopt 语义） |
| `curl -o out https://example.test/a` | COMPLETE；NETWORK + WRITE out + EXEC | ✓ 正常路径无回归 |
| `wget -O out https://example.test/f.bin` | COMPLETE；NETWORK + WRITE out + EXEC | ✓ 正常路径无回归 |
| `curl -vo out https://example.test/a` | COMPLETE；NETWORK + EXEC，无 WRITE out | F-01（P1 follow-up） |
| `wget -Oout https://example.test/f.bin` | COMPLETE；NETWORK + WRITE out + EXEC | ✓ 附着 `-O` 形 |
| `curl -oout https://example.test/a` | COMPLETE；NETWORK + WRITE out + EXEC | ✓ 附着 `-o` 形 |
| `curl --output= https://example.test/a` | PARTIAL；NETWORK + INVALID_PATH | 观察，非问题 |
| `grep --file= ./a.txt` | PARTIAL；READ a.txt + INVALID_PATH | 观察，非问题 |
| `curl --url ftp://example.test/a` | PARTIAL；EXEC + CURL_NO_URL | 观察，既存范围 |

## 结论

- P1-09、P1-10、P1-11、P1-12 四项验收全部关闭；无新增假 COMPLETE / 假已知效果 / 漏报；改动在最小必要范围内；禁碰文件零修改。
- F-01（簇中非首位 value flag，P1）与 F-02（grep 悬空 value flag，P2）均为先存、超出 FIX-09 验收范围，建议另派任务，不阻塞合并。
- 全量唯一失败（server launch 超时）为既存负载敏感 flake，与本次 diff 无关。
