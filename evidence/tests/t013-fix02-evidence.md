# P036 T013-FIX-02 证据日志（施工员）

- TASK_ID: P036-T013-FIX-02-BUILD
- 分支：`t013-fix02`，base main `6d2a267`
- 日期：2026-12-01 ~06:00–06:20 GMT
- 简报笔误更正已采纳：两 parser 本就各自**重复实现**了 toSpan/sliceText，所以换算 helper 各自放一份，不新开共享文件。

## 根因（协调员已探明，本任务只实现）

tree-sitter 0.25.x Node binding 返回的 `startIndex`/`endIndex` 与
point `column` 全部是 UTF-16 码元偏移，不是 UTF-8 字节偏移；旧代码原样
照搬，导致非 ASCII 后文本被截断、后续命令错位。

## 修复做法

- 每个 parse 调用内，对源字符串建一次 UTF-16 码元→UTF-8 字节映射表
  （`buildUtf16ToByteMap`，bash.ts 与 powershell.ts 各一份，互相注明；
  代理对中间的码元映到该对起始字节偏移，并注明 tree-sitter 永远不会
  在代理对内部切分；孤立代理对按 3 字节计，与 `Buffer.from` 的 U+FFFD
  替换一致）。
- 列换算：`utf16ToByte[行首 UTF-16 下标 + 列] - utf16ToByte[行首]`（多行
  行首表 `lineStartsUtf16`）。
- bash.ts：`spanOf(node, state)` 索引与列都换算；保留字节版 `sliceText`
  （L514/L551 的 eval / interpreter-code 文本仍传已换算的 span 字节，
  未二次换算）；新增 `sliceNodeText(state, node)`（内部换算后调字节版），
  全部传 `node.startIndex/endIndex` 的调用点改走它；头注释 L37-43 已改
  写换算经过（“span 是字节偏移”这句话现在是真的）。
- powershell.ts：`toSpan(node, ctx)` 同理（映射表挂在 `WalkContext` 上）；
  `sliceText(ctx, node)` 在内部换算；`redirectionOperator` 里
  `ctx.source.slice(child.startIndex, child.endIndex)` **未改**——JS 字符串
  本就是 UTF-16 索引，与 tree-sitter 单位一致，注释已更正说法（旧注释
  误称“按字节偏移切片”）。
- `src/rules/bash.ts:1352` 的 `startIndex` 是 positionals 数组下标，与
  字节无关，未动。
- `tests/fixtures/fixtures-schema.test.ts` 与 `scripts/verify-oracle.ts`：
  `isWholeWord` 原用字节偏移索引 JS 字符串（`command[start-1]` /
  `command[end]`），已修成字节口径（新增 `byteToUtf16` 换算；右边界改
  与 `Buffer.byteLength(command)` 比较）。排查过两文件的其余 helper：
  `sliceOf` 已是 Buffer 切片（对的）；`pathSliceOk` / `unknownSliceOk`
  只操作已切片的字符串；`headsOf` 是字符串级 split——无同类问题。

## 验收逐项（复现输入与实际输出）

### 1. `cat café.txt` → `READ "café.txt" @4-13`（CLI 实测）

修前复现：`READ "café.tx" @4-12`。
修后（`npm run cli -- analyze --shell bash --command "cat café.txt" --format json`）：

```
COMPLETE_WITHIN_SUBSET
READ 'café.txt' @4-13 cols 4-13
EXEC 'cat' @0-3 cols 0-3
```

### 2. emoji 与 CJK + 第二命令（CLI 实测）

```
[bash] 'cat 😀.txt' -> COMPLETE_WITHIN_SUBSET
  READ '😀.txt' @4-12 cols 4-12
[bash] 'cat 文件.txt && cat ./b.txt' -> COMPLETE_WITHIN_SUBSET
  READ '文件.txt' @4-14 cols 4-14
  READ 'b.txt' @22-29 cols 22-29
  EXEC 'cat' @18-21 cols 18-21
```

与简报预期逐项一致。注：第二条 READ 的 target 显示为 `b.txt`
而非 `"./b.txt"`——这是 rules 层既有的 `./` 前缀归一化，span
`@22-29` 覆盖的正是 `./b.txt` 完整 token（parser 测试断言了
`second.args[0].text === "./b.txt"`）。

### 3. pwsh `Get-Content .\café.txt` → 目标完整，span 12-23

审查报告引的 @12-22 是修前错误 span，未照抄。`.\café.txt` 是 11 字节。

```
[bash] 实际 CLI（--cwd C:\ws --platform windows）:
  COMPLETE_WITHIN_SUBSET
  READ 'café.txt' @12-23 cols 12-23
```

不带 `--cwd` 时为 `PARTIAL_UNKNOWN / UNKNOWN @12-23`
（ruleId `unknown.unknown-cwd`）：CLI 默认 cwd 是 POSIX 路径，对 pwsh
相对路径解析无效——这是既有 CLI 行为，与本次修复无关；span 本身已是
正确的 12-23。`sliceOf("Get-Content .\\café.txt", 12-23) === ".\\café.txt"`，
parser 测试亦断言 `expectSpansSlice`（全部事件 span 切回自身文本）。

其余 pwsh CLI 实测：`Get-Content .\😀.txt` → 参数 span 12-22；
`Get-Content .\文件.txt; Get-Content .\b.txt` → 参数 span 12-24 与
38-45，第二命令 span 26-45（同为默认 cwd 下的 UNKNOWN_CWD 效应，
span 正确）。

### 4. 测试补全

- parser 测试：bash（é / CJK+第二命令 / emoji / 多行列换算）与 pwsh
  （é / CJK+第二命令 / emoji），各断言目标文本完整 + span 字节值正确
  + 第二命令不错位；另含多行用例验证第二行列是该行字节列。
- fixtures-schema 测试：新增非 ASCII span 反查用例（含“词在串尾”情形
  `cat café.txt` READ span 4-13；旧 `isWholeWord` 在该情形下因
  `command[13]` 越界得 undefined 而误判为假），另含修前错误 span 4-12
  切出 `"café.tx"` 且 `isWholeWord` 为假的 pin。
- **未新增 SF-* Oracle fixture 文件**（决定）：60 条冻结 Oracle 是 T002
  冻结物，T012 的 METRICS_REPORT.md（macro-F1 40/40、可重复性 60/60）
  按 60 条算且该文件禁止碰；新增 SF fixture 会让 metrics 口径与报告
  脱节。非 ASCII 用例只放在 parser 测试与 fixtures-schema 测试里。
- 既有 60 条 fixture 全是 ASCII（字节 == UTF-16），修完 span 不得变：
  `verify:oracle` 0 失败即证明（见下）。

## 亲自跑的命令与退出码

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run typecheck` | 0 | 通过 |
| `npm run test:parser` | 0 | 151/151（4 文件；新增 7 个非 ASCII 用例） |
| `npm run test:fixtures` | 0 | 72/72（3 文件） |
| `npm run test:fixtures-schema` | 0 | 72/72（与 test:fixtures 同套件，package.json 两脚本均指 tests/fixtures） |
| `npm run verify:oracle` | 0 | **1277 checks, 0 failures**；60 fixtures（Bash 20, PowerShell 20, unsupported 20）；检查数未变 |
| `npm test`（全量，两次） | 1 | 972/974；仅 2 个失败，均与本次改动无关（见“已知局限”） |
| CLI 验收（上面 1–3 条） | 0 | 全部符合预期 |

各命令完整输出见同目录日志：

- `evidence/tests/t013-fix02-typecheck.log`
- `evidence/tests/t013-fix02-test-parser.log`
- `evidence/tests/t013-fix02-test-fixtures.log`
- `evidence/tests/t013-fix02-test-fixtures-schema.log`
- `evidence/tests/t013-fix02-verify-oracle.log`
- `evidence/tests/t013-fix02-test-full.log`（两次全量均是同一 2 失败）
- `evidence/tests/t013-fix02-cli-acceptance.log`

## 改动文件清单（未合并）

- `src/parsers/bash.ts`（换算 map + spanOf/sliceNodeText + 头注释）
- `src/parsers/powershell.ts`（同上 + redirectionOperator 注释更正）
- `scripts/verify-oracle.ts`（`isWholeWord` 字节口径 + `byteToUtf16`；校验规则本身未改）
- `tests/fixtures/fixtures-schema.test.ts`（同上 + 非 ASCII 反查用例）
- `tests/parser/bash.test.ts`（4 个非 ASCII 用例）
- `tests/parser/powershell.test.ts`（3 个非 ASCII 用例）
- `evidence/tests/t013-fix02-*.log`（7 份日志）+ 本文件

未碰：`src/core`、`src/rules`、`src/paths`、`src/cli`、`src/server`、
`src/ui`、`fixtures/`、`package-lock.json`、`evidence/s0/`、
`METRICS_REPORT.md`。

## 已知局限

1. **全量 `npm test` 两次均为 972/974**，失败的 2 项与本次改动无关，
   均已用 base 对照核实为环境问题：
   - `tests/metrics/metrics.test.ts` §11.3：8 KiB 单命令 P95 门限 300ms。
     本轮三次实测 pwsh P95 在 459–800ms 间大幅摆动、bash P95 在
     190–597ms 间摆动；**base（`git stash` 去掉本次改动后）单独跑同样
     失败**（bash P95=597.1ms）。本 VM 当前极慢（单次 typecheck 就要
     51–92 秒，共享 1.5 CPU），属负载抖动；本次新增的每 parse 一次
     O(n) `charCodeAt` 扫描（8 KiB 约 8k 次操作）相对数百毫秒的解析
     耗时可忽略，且 base 对照已排除回归。
   - `tests/server/launch.test.ts`：60 秒内未打印 listening 行，输出停在
     `npm run build:server` → `tsc` 阶段——测试在构建步骤就超时，服务
     器代码根本没跑到；同样是本 VM 上 tsc 过慢所致，与 parser 改动无关
     （server 代码未碰，typecheck 本身 exit 0）。
   - 建议协调员在负载较低时重跑全量复核这两项；本任务的验收命令
     （typecheck / parser / fixtures / fixtures-schema / verify:oracle /
     CLI）全部 exit 0。
2. 施工中我自己的三处测试笔误已当场修正并记下：pwsh emoji 的 UTF-16
   长是 20 不是 21；bash CJK 串 UTF-16 长是 25 不是 27；两次 `muse.edit`
   漏接/多接了 describe 块的闭合括号（当场按括号平衡核对修复，
   typecheck 0 证实）。实现代码本身未受影响。
3. `byteToUtf16`（测试与 verify-oracle 脚本内）每次调用解码一次字节
   前缀，是 O(n) 的简易实现——仅用于测试/校验脚本，非生产路径。
4. 孤立代理对（lone surrogate）按 3 字节计，与 `Buffer.from` 的 U+FFFD
   替换一致；真实命令中几乎不出现，未单独立测试。

## 独立审查结论（协调员补记，2026-12-01）

- 审查 VERDICT: PASS，可合并。审查员亲自复现 4 项 CLI 验收、逐行核对两份换算表（diff 一致）、grep 全量调用点、25 个 bash + 11 个 pwsh 探针 0 mismatch；全量本轮 974/974；两项环境失败已在干净 base 上逐一复现为既有问题（metrics P95 在 base 上 pwsh 405.7ms 失败；launch 测试在 base 上同样 60 秒超时停在 tsc 阶段）。
- P2-1（byteToUtf16 无边界断言）与 P2-2（spanOf/toSpan 的 `?? 0` 兜底）：接受现状，不返工——两处均不可达（调用点只传 parser 生成的边界上 span；tree-sitter 索引恒在范围内），后续有需要再加断言。
- P2-3（措辞口径，闭合）：FIX_TASKS.md 的 T013-FIX-02 行写“补非 ASCII fixture”，实际覆盖落在 parser 单测（bash 4 + pwsh 3 个用例）与 fixtures-schema 测试（span 反查 pin），SF-* 冻结集（60 条）不动。原因见“决定”一节：verify-oracle.ts 硬性检查 commands.size === 60，METRICS_REPORT.md §11 按 60 条算，新增 SF-* 会同时打破数量检查与 metrics 口径，需另行冻结流程，超出 P0 修复任务范围。此处“fixture”指测试覆盖。
