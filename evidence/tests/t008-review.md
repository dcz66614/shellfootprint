# P036 T008 独立审查报告（reviewer 独立会话，与施工员隔离）

- **审查对象：** `~/workspace/projects/P036-shellfootprint-t008`，分支 `t008`，base `562b1c3`，未提交
- **审查结论：FAIL**（2 × P1，cwd 推导 fail-open 方向错误；另 1 × P1 为 Oracle 比对口径放宽）
- **审查员验收命令（全部亲自在 worktree 内跑过，非施工员日志）：**
  - `npm run test:report` — **112/112 通过**（analyze.test.ts 49 + oracle.test.ts 63）
  - `npm run verify:oracle` — **1277 checks, 0 failures, PASS**（60 fixtures，37 COMPLETE / 21 PARTIAL / 2 PARSE_ERROR）
  - `npm run typecheck` — **exit 0**
  - `npm test`（全量回归）— **640/640 通过，15 文件**，无回归
- **临时探针说明：** 审查中为核对 reason/message 全量差异与 cwd 边界，在 `tests/report/` 下建过 4 个临时 `_review_tmp*.test.ts`，跑完即删；`git status` 已核对与审查前一致（仅 `package.json`、`src/core/types.ts` 两处修改，其余为新增文件）。

## 核对通过的项（简述）

- **Fail-closed 状态机：** `deriveStatus`（report.ts:157）严格 PARSE_ERROR > PARTIAL_UNKNOWN > COMPLETE；`enforceUnknownMirror`（report.ts:196）缺失 counterpart 只补不丢；60 条 Oracle 的 status/effects（kind/target/targetKind/scope/certainty/outsideWorkspace/ruleId/span）/unknowns（reasonCode/span）/commandSha256 全量逐项比对通过；效果 id 重编号 `e1..eN` 保序保内容（Oracle `<id>-e<n>` 归一化核对通过）；PARSE_ERROR 报告零效果。
- **SF-B-16 / SF-P-14 cwd 正确；** `&&`/`||` 后 cd、管道内 cd、动态目标、eval / Invoke-Expression、PARSE_ERROR 均判 null；绝对 cd 可重置（相对后、不可解析后均可）；`cd -` / `cd ~` / 裸 `cd` 判 null；`source`/`.` 判 null。
- **ADR-001 成立：** `parsePowershell`（parsers/powershell.ts:691）与 `analyzePowershell`（rules/powershell.ts:2689）确为 async，`loadParser`（parsers/powershell.ts:237）走动态 `import("tree-sitter-pwsh")`；`tree-sitter-pwsh` package.json `"type": "module"`；`package-lock.json` 中 `deasync` 0 命中，4 个备选否决理由属实；`types.ts` diff 只有 `AnalyzeCommand` 一行签名 + 注释（`Promise<AnalysisReport>`），未拓宽其他冻结类型；拟议修订文本与项目书 §7.3 原文一致；报告 schema 未动。
- **静态约束：** 新源码无 `child_process`/`spawn`/`process.env`/`eval(`/`fetch(`；唯一 `node:crypto` 是 SHA-256 哈希；`node:fs` 只在测试里读写 fixtures 与证据样本；无执行待分析命令。5 组稳健性探针（NUL 字节、2000 层嵌套、孤反斜杠、超大参数、Unicode）均不 reject，解析失败时返回 PARSE_ERROR。
- **确定性：** 同输入两次报告 `toEqual`（bash + pwsh 均有测试）；新代码无时间戳/随机数；`Set` 只用于 `.has`，无迭代顺序依赖。
- **limitations 基本如实：** Windows NOT_TESTED、F-09/F-10/F-11/F-12 触发时才写、Get-ChildItem 启发式均与 T005/T007 原文（rules/powershell.ts:38-52、bash.ts:47-58）一致；PARSE_ERROR 有“no effects”条目；POSIX 完整报告只有 1 条 standing disclaimer。
- **禁碰文件：** `git status`/`git diff` 确认只改 `package.json`（仅加 `test:report` 一行）与 `src/core/types.ts`；parser、paths、rules、fixtures、`evidence/s0/`、`package-lock.json` 零改动。
- **UNKNOWN 状态表完整：** 表中 code 覆盖引擎全部 39 个 `reasonCode:` 字面量 + 其余字符串参数形式产生的 code（如 `MISSING_PATH` 等）与 Oracle 全部 14 个 code，0 缺失。
- **样本报告：** `evidence/tests/t008-sample-report.json`（SF-B-05）内容与 Oracle 一致：PARTIAL_UNKNOWN，NETWORK + 2×EXEC + UNKNOWN，sha 与 Oracle 相同。

## Findings

### F-01（P1）— 后台 `cd` 被错误应用：`cd ./sub & cat ./x` 的报告 cwd 错标为 subdir

- **位置：** `src/core/analyze.ts:213-225`（`deriveBashFinalCwd`）
- **问题：** 该函数只防“前置运算符是 `&&`/`||`/`&`”和“后置运算符是 `|`”，不检查后置 `&`。`cd` 在 `&` 之前时 `lastOperator` 为 null、`nextIsPipe` 为 false，于是 `applyCd` 被执行，报告 `cwd` 变为 `/home/example.test/workspace/sub`。
- **为什么错：** Bash 里 `cmd &` 是异步列表，在子 shell 中执行，后台化的 `cd` 不改变父 shell 的 cwd。项目书 §6.4 明文：管道、子 Shell、函数、循环、条件分支等无法确定父 Shell 状态时，不传播不可靠的 cwd 更新。报告的 `cwd` 字段是后续路径解析的依据，错标会连带误导消费者；状态虽仍是 PARTIAL_UNKNOWN（`UNSUPPORTED_OPERATOR`），但 cwd  claim 本身是 fail-open 方向。
- **复现/证据：** 审查探针（临时测试，已删）：`analyzeCommand({shell:"bash", command:"cd ./sub & cat ./x", ...})` → `cwd="/home/example.test/workspace/sub"`，`status=PARTIAL_UNKNOWN`。对照 `cd ./sub | cat ./x` 正确返回输入 cwd。另核对 `parseBash` 事件：`cd` 命令事件（0–8）→ operator `&`（9–10）→ `cat` 事件，`&` 在事件流里可见，聚合层只是没看。
- **修复方向：** 在 `nextIsPipe` 的同段循环里加 `nextIsBackground`（后置 `&`），与管道同等处理：`continue` 跳过、不应用（后台 cd 可证明不移动父 cwd，故应保持原值而非标 null）。

### F-02（P1）— PowerShell 条件块内的 `Set-Location` 被当成无条件执行

- **位置：** `src/core/analyze.ts:287-293`（`derivePwshFinalCwd` 的 `opaque` 构造）
- **问题：** `opaque` 只收 `script-block` 与 `sub_expression` 类事件。`if` 语句块在解析器事件流里是 `kind: "unmodeled"` 事件（span 11–33），不在 `opaque` 内；块内的 `Set-Location` 命令组（span 13–31）通过 `strictlyInsideAny` 检查后被当成顶层无条件命令应用。
- **为什么错：** 条件分支里的 `Set-Location` 可能执行也可能不执行，最终 cwd 不可证明；项目书 §6.4 要求条件分支不传播 cwd 更新，T005 口径对条件分支是 `markCwdUnreliable`（null）。与 Bash 侧对 `&&` 后 cd 判 null 的处理也不一致。
- **复现/证据：** 审查探针：`analyzeCommand({shell:"pwsh", command:"if ($true) { Set-Location .\\sub }", ...})` → `cwd="C:\\Users\\example.test\\workspace\\sub"`，`status=PARTIAL_UNKNOWN`（`UNMODELLED_NODE`）。事件流核对：`unmodeled` 事件 span 11–33 严格包含 `Set-Location` 命令 span 13–31。注意 `& { Set-Location .\sub }`（script-block）已正确判 null，说明只是 `opaque` 的 kind 白名单太窄。
- **修复方向：** 把 `opaque` 扩大为所有 `unmodeled=true` 的事件（或至少所有非 `script-block` 的未建模容器事件），使任何未建模块内的 `Set-Location` 走 `markCwdUnreliable`；补回归测试覆盖 `if`/`foreach`/`while`/`function` 体内的 `Set-Location`。

### F-03（P1）— Oracle 比对放宽：reason / message 未比，实测与冻结 Oracle 有 24 处不符

- **位置：** `tests/report/oracle.test.ts:13-18`（头注释自述排除）与 `:154`（effects 只 `toMatchObject` 结构字段）、`:168-171`（unknowns 只比 reasonCode + span + message 非空）
- **问题：** 测试名为 “fixture %s matches the frozen oracle”，实际排除了 Oracle 冻结的两个字段。审查员用临时测试全量逐项比对 reason/message 的结果：**效果 reason 15/111 不符，未知 message 9/24 不符**，其余结构字段全部一致。
- **为什么错（举例，均为文本措辞差异、无语义分歧）：**
  - SF-U-11（PARSE_ERROR）：Oracle message 是具体原因 `unclosed double quote; the command boundary cannot be recovered`，报告是通用句 `the command could not be parsed; …`——具体成因丢失，用户侧无法得知错在哪里。
  - SF-B-13 e2：Oracle reason `stderr redirection writes wc.err`，报告 `output redirection creates or truncates logs/wc.err`——把 stderr 重定向说成 output redirection，措辞误导（目标路径本身是对的）。
  - SF-B-04 e1：Oracle `rm -rf removes …`，报告 `rm -r removes …`（丢了 `-f`）；SF-B-06/SF-U-04/SF-U-05/SF-U-15/SF-U-16：Oracle 点名解释器（`python3 -c runs inline code…`），报告一律泛化为 `interpreter inline code runs here…`。
  - 其余多为“泛化 vs 具体”（如 SF-B-16 Oracle `after cd ./subdir, notes.txt resolves under subdir/` vs 报告 `cat reads the file argument`）。
- **责任归属说明：** 措辞分歧的源头在 T006/T007 引擎（T006 自己的 `tests/semantics/bash.test.ts:262-263` 就把 `rm -r removes tmp` pin 成了与 Oracle 相反的文本），T008 无权改 rules；且 `scripts/verify-oracle.ts`（1277 检查）与 `tests/fixtures/fixtures-schema.test.ts` 同样只查 reason/message 非空、从未 pin 文本。但 T008 的 fault 在于：以“全量比对”之名交付了排除两个冻结字段的子集比对，且头注释的理由（“T006 只 pin reasonCode+span”）只对 SF-U-11 一例成立，不能覆盖其余 23 处。
- **修复方向（二选一，需 ADR/任务卡定夺，不属 T008 本轮）：**（a）另派 rules 跟进任务把引擎 reason/message 文本对齐 Oracle，T008 测试改为全字段比对；或（b）正式收窄 Oracle 的 pin 字段（reason/message 声明为非 pin 自由文本），以 ADR 记录并同步 `fixtures/expected` 的文档。无论哪种，测试名与头注释须与实际比对范围一致。**本项单独不足以 FAIL，但按任务要求记 P1。**

### F-04（P2）— Bash 的 if / 函数定义内 `cd` 对 cwd 推导不可见，报告默认 cwd 未变

- **位置：** `src/core/analyze.ts:179-184`（`deriveBashFinalCwd` 只走 `command` 事件；`unknown` 事件被忽略）
- **问题：** `parseBash` 把 `if true; then cd ./sub; fi`、`f() { cd ./sub; }; f`、` (cd ./sub)` 整个打成一个 `unknown` 事件，内层 `cd` 不产生 command 事件。于是 `if`/`function` 两种情况报告 `cwd` = 输入 cwd（断言 cd 一定没跑），而真实最终 cwd 不可判定（函数调用与 if 分支都在当前 shell 执行）。
- **证据：** 探针：`if true; then cd ./sub; fi` 与 `f() { cd ./sub; }; f` 均返回输入 cwd，状态 PARTIAL_UNKNOWN（`UNMODELLED_NODE`）；`parseBash` 事件 dump 确认内层无 command 事件。注：`(cd ./sub)` 与 `echo $(cd ./sub)` 返回输入 cwd 是**正确**的（子 shell 可证明不移动父 cwd），不要一并“修复”。
- **修复方向：** 解析器层面暴露复合结构内的命令事件，或聚合层把 `nodeType` 为 `if_statement` / `function_definition` 等可在当前 shell 执行的未建模节点视为 cwd 不可靠（null）。因状态已是 PARTIAL_UNKNOWN 且 T006 引擎的 intra-command 路径解析同样看不到内层 cd（报告内自洽），记 P2；修复很可能超出 T008 文件归属，需协调员定夺。

### F-05（P2）— `validateReport` 对 PARTIAL_UNKNOWN 的检查弱于镜像不变量

- **位置：** `src/core/report.ts:421-425`
- **问题：** `PARTIAL_UNKNOWN` 只要求“有 UNKNOWN 效果 **或** 有 unknowns 条目”，而 `buildReport` 强制的镜像不变量要求两者同时存在且 span 一一对应。`validateReport` 会放过单边报告（如只有 unknowns、无 UNKNOWN 效果）。
- **证据：** 代码阅读；`buildReport` 自身总会先 `enforceUnknownMirror`，故当前无真实违规报告。风险在 T009/T010/T012 复用它作独立门禁时。
- **修复方向：** PARTIAL 分支改为同时要求 `hasUnknownEffect && unknowns.length > 0`（并复用第 443–472 行已有的逐项 span 对照，而非只在非 PARSE_ERROR 分支做）。

### F-06（P2）— `deriveStatus` 不查 `UNKNOWN_REASON_STATUS_TABLE`，表是死文档

- **位置：** `src/core/report.ts:145-172`（`statusForUnknownReason` 只在测试里用；`deriveStatus` 只看 `isParseError` 标志）
- **问题：** 若某条 unknowns 的 `reasonCode` 是 `PARSE_ERROR` 但 `isParseError` 标志为 false，状态会是 PARTIAL_UNKNOWN，与表宣称的映射矛盾。现引擎各路径均正确设置标志，未发现可达反例。
- **修复方向：** `deriveStatus` 增加“任一 unknown 的 reasonCode 为 PARSE_ERROR → PARSE_ERROR”，或删除该表、改为注释说明状态只由标志推导。

### F-07（P2）— F-11 limitation 触发过宽：无引号展开时也写“quote-blind”

- **位置：** `src/core/report.ts:298`
- **问题：** `UNRESOLVED_VARIABLE` 单独即可触发 F-11 文本（“expansion inside quotes is treated the same as an unquoted one”），即使该未知项根本不涉及引号内的展开（如 `cat $UNSET_VAR/file.txt`）。与模块自身“nothing is written when its trigger is absent”的证据驱动承诺不符。注：`tests/report/analyze.test.ts` 把该行为 pin 住了（`Remove-Item $env:USERPROFILE\…` 期望 F-11），改触发条件需同步改测试。
- **修复方向：** 仅当 `DYNAMIC_EXPRESSION` 或其 span 覆盖引号段时写 F-11；或改写文本为“未解析变量时不区分引号上下文”并以该含义为准。

### F-08（P2）— `wholeCommandSpan` 的 endColumn 按字节数，非字符数

- **位置：** `src/core/report.ts:44-60`（`endColumn += 1` 按字节循环）
- **问题：** 非 ASCII 命令（如 `echo héllo`）的 `endColumn` 会大于真实列数。仅用于超长命令 PARSE_ERROR 的整命令 span；60 条 fixtures 全 ASCII，无现实影响。
- **修复方向：** 按字符（或 UTF-16 码元，与 tree-sitter 列口径一致）计数。

## 未发现问题（抽查结论）

- 无 P0：未发现漏报效果/未知、误标 COMPLETE、违背冻结契约、执行命令、联网或读环境变量的行为。
- `enforceUnknownMirror` 的 span 匹配只比字节起止：60 条 Oracle 中无重复 unknown span、无重复 UNKNOWN 效果 span，现状无歧义；多未知同 span 的边界情况未在语料中出现。
- pwsh 路径为 cwd 做了第二次解析（`analyzePowershell` 内一次 + `analyze.ts` 内一次）：同输入确定性已验证，无行为分歧；仅为性能小浪费，不记 finding。
