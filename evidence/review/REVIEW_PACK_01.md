# P036 T013 — 独立代码与规格审查包（REVIEW_PACK_01）

- 候选 commit：`9a7a6e0`（main，T012 合并后）
- 审查日期：2026-12-01
- 审查员：三路独立审查员 A（parser + 路径解析）、B（语义规则 + UNKNOWN 聚合 + 报告）、C（API/CLI + 隐私 + 构建 + UI），均与 T003–T012 施工会话无关；原始报告见本目录 `reviewer-a.md`、`reviewer-b.md`、`reviewer-c.md`。
- 协调员复核：协调员亲自复现 8 项关键探针（6 条 P0 + B P1-1 + C P1-3），全部证实；复现记录见 `evidence/tests/t013-coordinator-probes.log`。注：协调员首轮 P0-01 探针因自身引号传参错误曾得 PARTIAL（变量未实际传入），干净重测后证实，见日志。
- 规格依据：冻结项目书 `~/workspace/verify/p036/PROJECT_BOOK.md`、计划 `~/workspace/verify/p036/IMPLEMENTATION_PLAN.md` §6、`METRICS_REPORT.md`、ADR-001/ADR-002。
- 计数：**P0 6 条、P1 16 条、P2 31 条**。P0/P1 各有对应的新修复任务（见 `FIX_TASKS.md`，T013-FIX-01..15）；P2 登记在案。
- 审查方法：三路审查员各通读分管源码全文 + 对照测试，对每个疑点亲自跑最小复现探针（CLI 真实 launcher，只分析、不执行、无写入）；证实了才列 finding，证伪的记入原始报告 §四/§4。协调员未采信任何施工方自述。

## 分级定义

- **P0（false-complete）**：未知/错误/动态效果被报成已知/完整，或真实效果被压掉、漏报后状态仍为 COMPLETE。必须在 T014 前修复。
- **P1（显著误判/漏报）**：效果缺失、目标 kind/scope 误判、cwd 错误移动、API/启动行为与规格不符；状态多为 PARTIAL（fail-closed）或 COMPLETE 下的误判。
- **P2（轻微/文档/边界）**：cosmetic、文案、已登记的延期/设计取舍、覆盖缺口登记。

## P0 — 6 条

### T013-P0-01 · 单引号内变量被错误展开，报出假的已知路径与假的 cwd 移动（A P0-1）

- 位置：`src/parsers/bash.ts:275-276`（`string` 与 `raw_string` 合并，不保留 verbatim 标志）+ `src/paths/variables.ts:276`（`expandVariables` quote-blind）。
- 规格依据：PROJECT_BOOK §6.4、§6.6 条件 3。
- 复现（`--var DIR=sub`，cwd `/tmp/ws`）：`cat '$DIR/x'` → `COMPLETE_WITHIN_SUBSET`，`READ "sub/x" file/exact/known`；`cd '$D'; cat ./x`（`--var D=sub`）→ cwd 移至 `/tmp/ws/sub`，`READ "sub/x"`。真实 shell：单引号内 `$DIR` 不展开，应读字面文件 `$DIR/x`、cwd 应进字面目录 `$D`。真目标完全漏报，假目标报成 known/exact。协调员已独立复现。
- 影响：含单引号 `$` 路径的命令在变量已入快照时静默误报；`cd` 误移动连锁污染之后全部相对路径。PowerShell 侧已正确处理（verbatim → `LITERAL_DOLLAR` UNKNOWN），双 shell 不一致。登记的 T005 F-11 文本低估了此问题（登记只说“只在引号内展开时出现”），应升级为 P0 修复项。
- 修复任务：T013-FIX-01（T005-FIX：parser 层给 `BashArgument` 增加 `verbatim` 标志；`expandVariables`/`resolvePath` 对 verbatim 文本不展开 `$`；`applyCd` 同理；同批修 P2-01/02/03 verbatim 家族）。

### T013-P0-02 · 非 ASCII 输入的 span 单位混淆：目标被截断、后续命令错位，双 parser 均有（A P0-2）

- 位置：`src/parsers/bash.ts:224`（`spanOf`）、`:242`（`sliceText` 用 `Buffer.subarray` 按 tree-sitter 索引切片）、`src/parsers/powershell.ts:250`（`toSpan`）、`:261`（`sliceText`）。模块头注释（bash.ts L37–43）自称 span 是 UTF-8 字节偏移，但 tree-sitter 0.25.x Node binding 对非 ASCII 输入返回的是 UTF-16 码元偏移，适配器未换算。
- 规格依据：PROJECT_BOOK §7.2 `SourceSpan` 字节偏移契约、§6.6 条件 1–3。
- 复现：`cat café.txt` → `COMPLETE`，`READ "café.tx" @4-12`（正确应为 `café.txt @4-13`）；`cat 😀.txt` → `READ "😀.t" @4-10`；`cat 文件.txt && cat ./b.txt` → `READ "文件" @4-10`（扩展名整个丢失），且第二个 `cat` 被错位成 `UNKNOWN_COMMAND@14-17`、其 `READ ./b.txt` 丢失；pwsh `Get-Content .\café.txt` → `COMPLETE`，`READ "café.tx" @12-22`。`parseBash` 转储证实 command 事件本身就是 `@0-12 text="cat café.tx"`。协调员已独立复现 `cat café.txt`（`READ "café.tx"`）。
- 影响：任何含非 ASCII 文件名/目录名的命令都误报目标；非 ASCII 在命令中部时其后所有命令的 span 与命令名都会错位。60 条冻结 fixture 全是 ASCII，`tests/fixtures/fixtures-schema.test.ts:92` 的 span 反查对非 ASCII 同样失效，故测试从未抓到。
- 修复任务：T013-FIX-02（T003/T004-FIX：解析时按 UTF-8 字节重算 span；补非 ASCII fixture：é/CJK/emoji 各一，含“非 ASCII 后接第二命令”）。

### T013-P0-03 · 条件 `cd` / 后台 `cd` 被无条件应用，后续路径报成已知，报告自相矛盾（A P0-3 + B P1-2 合并）

- 位置：`src/rules/bash.ts:2022`（`handleCd` 无条件 `applyCd`，仅 pipeline 有守卫）；`src/paths/resolve.ts:543`（`applyCd` 本身无“条件应用”概念）；`src/core/analyze.ts:801` 起的 final-cwd 推导已正确处理条件性（`&&`/`||`/`&` 后 `cd` → cwd null），两层结论打架。
- 规格依据：PROJECT_BOOK §6.4（仅静态字面量 `cd` 更新后续 cwd；管道/后台不传播不可靠更新）、§6.6 条件 3。
- 复现（cwd `/tmp/ws`）：`cat ./a.txt && cd /tmp && cat ./b.txt` → `COMPLETE_WITHIN_SUBSET`，`READ "../b.txt"`（`/tmp/b.txt`，known/exact），但同一报告 `cwd=null`；`false && cd /tmp; cat ./x` 与 `false || cd /tmp; cat ./x` → `READ "../x"`（`/tmp/x`，真实应为 `/tmp/ws/x`）；`cd /tmp & cat ./x` → `READ "../x"`（`/tmp/x`），但报告 `cwd="/tmp/ws"`。对照正确：`cd /tmp | cat; cat ./x` → `READ "x"` 且 `PIPELINE_CD`。B 审查员另复现：`cd ./a && cd ./b && cat ./x.txt` → `READ a/b/x.txt known` + `COMPLETE`，`cwd=null`。协调员已独立复现首例。
- 定级说明：A 定 P0，B 定 P1（B 的理由是 `analyze.ts` 文件头已明文披露这一不对称，属已知设计取舍）。协调员裁定为 **P0**：披露在源码注释里不等于用户可见的报告正确——报告内 `cwd=null` 与 known/exact 路径自相矛盾，且 `&&` 链是 AI 代理命令最常见的写法。B 的披露点作为修复时的参考（修复时把条件性写进 `computeLimitations` 或彻底修掉）。
- 修复任务：T013-FIX-03（T006/T008-FIX：引擎复用 `analyze.ts` 的条件性规则：`&&`/`||`/`&` 后的 `cd` 只把 cwd 标 indeterminate、不解析后续相对路径为已知；后台 `cd` 不应用；或把条件性收进 `applyCd` 的调用契约并加回归样本）。

### T013-P0-04 · `/usr/bin/cd /tmp` 被当成 builtin `cd` 应用，COMPLETE 下报出假目标（A P0-4）

- 位置：`src/rules/bash.ts:703`（`baseName(cmd.name)`）；对照 `src/core/analyze.ts:256` 的 `resolveBashCommandName` 已有 N-04 守卫（“含 `/` 的名字永不归约为 `cd`”），引擎没有。
- 规格依据：PROJECT_BOOK §6.4。
- 复现：`/usr/bin/cd /tmp; cat ./x` → `COMPLETE_WITHIN_SUBSET`，`READ "../x"`（`/tmp/x`），`cwd="/tmp/ws"`。真实：外部程序不能改父 shell cwd，真实目标是 `/tmp/ws/x`。协调员已独立复现。
- 修复任务：T013-FIX-04（T006-FIX：引擎复用 `analyze.ts` 的 `resolveBashCommandName`，含 N-01 引号归一化与 N-04 斜杠守卫，统一两层对命令身份的判定；同批修 P1-05 与 P2-09）。

### T013-P0-05 · `&>` / `&>>` 重定向被标成 READ 而非 WRITE，COMPLETE（A P0-5）

- 位置：parser 事件正确（`src/parsers/bash.ts:500` 的 `buildRedirect` 得出 `operator="&>"`、`targetIsFd=false`，`parseBash` 转储证实）；根在 `src/rules/bash.ts` 的 `processRedirect`（`isWrite = operator.startsWith(">")`，`"&>"` 不满足 → READ）。
- 规格依据：PROJECT_BOOK §4.3、§6.5。
- 复现：`cat ./a.txt &> ./out.txt` → `COMPLETE`，`READ "out.txt" file/exact/known`；`cat ./a.txt &>> ./out.txt` 同样。真实：stdout+stderr 写文件，应为 WRITE。用户看到的“只读”标签会掩盖一次真实写入。协调员已独立复现。
- 修复任务：T013-FIX-05（T006-FIX：`processRedirect` 把 `&>`/`&>>` 判为 WRITE；`2>`/`2>>`/`>|` 已正确为 WRITE；`2>&1` 正确无 WRITE）。

### T013-P0-06 · PowerShell `Set-Location` 目标不可解析/缺失时静默吞掉，报 COMPLETE（B P0-1）

- 位置：`src/rules/powershell.ts:1233-1255`（`handleSetLocation`）。
- 规格依据：PROJECT_BOOK §6.4、§6.6 条件 3；对照 Bash `handleCd`（`src/rules/bash.ts:2022`）对同一情形发 `UNRESOLVED_VARIABLE`/`UNKNOWN_CWD`。
- 复现（pwsh）：`Set-Location $env:USERPROFILE`、`Set-Location $UNSETVAR`、`Set-Location`（无参数）、`cd $env:USERPROFILE`、`Set-Location -Path $UNSETVAR` → 五条一致：`status=COMPLETE_WITHIN_SUBSET`，`effects=[]`，`unknowns=[]`，`cwd=null`。动态 cd 被丢弃、无任何 UNKNOWN、却声称“全部已建模”。协调员已独立复现首例。
- 影响：报告自相矛盾（cwd=null 已承认位置不确定，状态却说完整）。后续相对路径仍会 fail-closed（已验证：`Set-Location $env:USERPROFILE; Get-Content .\a.txt` → PARTIAL、`UNKNOWN_CWD`），爆炸半径限于 cd 本身无后继路径的情形，但状态机语义已被破坏。
- 修复任务：T013-FIX-06（T007-FIX：token 缺失或 `applyCd` 后 cwd 不再 known 时，按 Bash 对齐发 UNKNOWN；同批修 P2-18 管道内 `Set-Location` 无 UNKNOWN 说明）。

## P1 — 16 条

### T013-P1-01 · 续行拆词：`foo\<换行>bar.txt` 被拆成两个文件（A P1-1）

- 位置：`src/parsers/bash.ts:368`（`buildCommand` 直接采用 tree-sitter 的 word 切分，不合并仅由反斜杠换行分隔的相邻 word）。规格依据：书 §4.3、§6.6。
- 复现：`cat foo\<LF>bar.txt` → `COMPLETE`，`READ "foo" @4-7` + `READ "bar.txt" @9-16`。真实：一个文件 `foobar.txt`。
- 修复任务：T013-FIX-11（T003-FIX：相邻 word 间仅隔 `\\\n` 时合并为一个逻辑词；补回归样本；同批修 P1-04 与 P2-05/P2-08 的 `negated_command` 递归）。

### T013-P1-02 · 裸 UNC 路径被悄悄当成相对路径：`\\server` → READ "server"（A P1-2）

- 位置：`src/paths/resolve.ts:416`（`resolvePath`）+ `:372`（`joinAbsolute`）。`parseWindows`（L185）把 `\\server`（不足两段）判为 relative；`normalizeLexicalPath` L252 的裸 UNC 守卫只在绝对路径分支走得到；相对分支进 `joinAbsolute`，`splitComponents` 滤掉空段，把前导反斜杠丢光。
- 规格依据：书 §6.3（无法解析的路径变量产生 UNKNOWN，不许伪装成精确路径）。
- 复现：pwsh `Get-Content \\server` → `COMPLETE`，`READ "server" file/exact/known`；`Get-Content \\\server`（3 斜杠）同样。`parsePowershell` 转储证实 parser 事件文本正确，错在 resolve 层。对照正确：`\\server\share\file.txt` → READ 正确且 OUT；`C:x.txt`、`C:` → `INVALID_PATH` fail-closed。
- 修复任务：T013-FIX-12（T005-FIX：`resolvePath` 在相对分支前先拒掉 `^\\+[^\\]*$` 形与任何前导反斜杠串，或让 `joinAbsolute` 复用 `normalizeLexicalPath` 的守卫；同批修 P1-06 快照词拆分）。

### T013-P1-03 · PowerShell splatting `@files` 被当成字面文件名（A P1-3）

- 位置：`src/parsers/powershell.ts:268`（`classifyVariable`：`@files` 无 `$` 前缀可剥，被归为 `variableKind:"plain"`、名 `"@files"`）。规格依据：书 §4.3、§6.4。
- 复现：`Get-Content @files` → `COMPLETE`，`READ "@files" file/exact/known`。真实：`@files` 是 splatting，展开 `$files` 数组作参数；`$files` 不在快照中，目标根本未知。
- 修复任务：T013-FIX-13（T004-FIX：`classifyVariable`/walk 的 `variable` 分支把 `@` 开头识别为 splatting，标 dynamic/unmodeled）。

### T013-P1-04 · `! cd /tmp` 的 `cd` 被丢掉：后续路径按旧 cwd 报成已知（A P1-4）

- 位置：`src/parsers/bash.ts:659`（`visit` 的 `default`：`negated_command` 整体一个 unknown 事件，不递归，内层命令无事件）。规格依据：书 §6.4。
- 复现：`! cd /tmp; cat ./x` → `PARTIAL_UNKNOWN`（`UNSUPPORTED_OPERATOR@0-9`），但 `READ "x"`（workspace 解析）且报告 `cwd=null`。真实：`!` 只否定退出状态，`cd` 确实在当前 shell 执行，真实目标是 `/tmp/x`。`analyze.ts` 的片段扫描已认出其中有 `cd`（故 cwd 置 null），但引擎从未应用它，两层不一致。
- 修复任务：T013-FIX-11（T003/T006-FIX：parser 对 `negated_command` 内层命令发事件（带否定标志）或引擎按“`!` 后 `cd` 照常移动 cwd”处理；至少保证 `READ` 目标与报告 cwd 不自相矛盾）。

### T013-P1-05 · 命令名归一化不一致（PARTIAL 侧）：`builtin cd` / `"cd"` / `\cd` / `command` / `time` 前缀与引号命令名（A P1-5 + B P1-8 合并）

- 位置：`src/core/analyze.ts:256` 的 `resolveBashCommandName`（N-01 归一化）vs 引擎的裸 `baseName`（`src/rules/bash.ts:703`）。
- 规格依据：书 §6.4。
- 复现：`builtin cd /tmp; cat ./x`、`\"cd\" /tmp; cat ./x`、`\cd /tmp; cat ./x` → 均为 `PARTIAL_UNKNOWN`（`UNKNOWN_COMMAND@0-7/0-4/0-3`），但报告 `cwd="/tmp"` 而 `READ "x"` 却是按 workspace 解析的。真实目标是 `/tmp/x`。另：`time cat ./a.txt`、`"cat" ./a.txt` → `UNKNOWN_COMMAND`，READ 完全丢失；`"cd" ./sub && cat ./a.txt`、`command cd ./sub && cat ./a.txt` → `UNKNOWN_COMMAND`（PARTIAL）+ `READ a.txt`（按原 cwd 解析），而报告 `cwd=.../workspace/sub`。
- 定级：状态为 PARTIAL 故属 fail-closed，定 P1；与 P0-04 同一根因的另一面。
- 修复任务：T013-FIX-04（与 P0-04 同批：引擎复用 `analyze.ts` 的命令名归一化逻辑，去引号/转义、剥 `command`/`builtin`/`time` 前缀、拒绝 `command -v` 误认；同批修 P2-09 引号命令名）。

### T013-P1-06 · 快照值含空格时不做词拆分：`cat $V`（V=`"a b"`）报成单个文件（A P1-6）

- 位置：`src/paths/variables.ts:276`（`expandVariables` 按字面替换）与 `src/paths/resolve.ts:416`（不检查展开后空白）。规格依据：书 §6.3/§6.4（未提词拆分，需规格裁决）。
- 复现：`cat $V`（`--var V="a b"`）→ `COMPLETE`，`READ "a b" file/exact/known`；V=`"a b c"` 同样报单个 `"a b c"`。真实：未加引号的 `$V` 会词拆分成 `a`、`b`（`c`）三个参数。对照正确：`cat $V`（V=`"*.txt"`，未加引号）→ pattern/possible。
- 修复任务：T013-FIX-12（T005-FIX + 规格裁决：未加引号的展开值含 IFS 空白时，拆成多目标或标 UNKNOWN）。

### T013-P1-07 · `git -C /tmp status` 的 `-C` 未建模，读目标报成 workspace（A P1-7）

- 位置：根在 `src/rules/bash.ts` 的 git 处理（T006）；路径层本身正确。规格依据：书 §6.5。
- 复现：`git -C /tmp status` → `COMPLETE`，`READ "." directory/directory/possible`（workspace）。真实：git 先切到 `/tmp` 再 status，读的是 `/tmp` 仓库。
- 修复任务：T013-FIX-14（T006-FIX：git 规则识别 `-C <dir>`（及 `--git-dir`）并据此解析后续路径，或遇 `-C` 标 UNKNOWN）。

### T013-P1-08 · Bash `rm -r` 删除无尾斜杠的目录路径时标为 file/exact/known 且 COMPLETE（B P1-1）

- 位置：`src/rules/bash.ts:1447-1470`（`handleRm`；`..` 覆写只看 `argText` 含 `..`，其余走 `fileForm`）。规格依据：书 §6.5。
- 复现：`rm -rf ./mydir`、`rm -rf ./mydir/sub`、`rm -r ./mydir` → 均为 `DELETE mydir file exact known` + `COMPLETE_WITHIN_SUBSET`。对照：`rm -rf ./dir/`（尾斜杠）正确为 directory/directory；`rmdir` 正确强制 directory。协调员已独立复现首例。
- 影响：删除 blast radius 被低估为单个文件，而实际是一整棵树；与已登记的 T011 F-03（pwsh `-Recurse`）同根因不同壳。
- 修复任务：T013-FIX-07（T006/T007-FIX：递归 `rm`/`rmdir` 目标一律 directory/directory/possible（pattern 除外），与 pwsh `-Recurse` 分支对齐；同批修 P1-14 的 F-03）。

### T013-P1-09 · `grep -f/--file` 未配 `-e` 时，首个路径参数被当作 pattern：路径 READ 漏报 + 假 STDIN UNKNOWN（B P1-3）

- 位置：`src/rules/bash.ts:1203-1214`（`hasPatternFlag` 只认 `-e`/`--regexp`）。规格依据：书 §6.5。
- 复现：`grep -f ./patterns.txt ./a.txt` → 仅 `READ patterns.txt`，外加假的 `STDIN` UNKNOWN，`./a.txt` 的 READ 被漏掉（状态 PARTIAL，靠假 UNKNOWN 撑住）。另：`grep --file=./patterns.txt ./a.txt` 还额外丢了 pattern 文件本身的 READ（`--file=` 内联值未被 `handleGrep` 读取）。
- 修复任务：T013-FIX-09（T006-FIX：`-f`/`--file` 同样视为 pattern 来源；`handleGrep` 读 `cls.inlineValues` 处理 `--file=` 形；同批修 P1-10/11/12 的 curl/grep flag 值处理）。

### T013-P1-10 · `curl --url <URL>` 漏报 NETWORK（报 CURL_NO_URL）（B P1-4）

- 位置：`src/rules/bash.ts:1672-1693`（`findHttpUrl` 只扫 positional；`--url` 已在 valueFlags 中被消费）。
- 复现：`curl --url https://example.test/a` → `EXEC curl` + `UNKNOWN CURL_NO_URL`，无 NETWORK（PARTIAL，fail-closed 方向但网络效果漏报）。
- 修复任务：T013-FIX-09（同批：`findHttpUrl` 同时扫 `--url` 的 flag 值，含 `--url=` 内联形）。

### T013-P1-11 · `-` 作输出目标被报成文件 WRITE 且 COMPLETE（实为 stdout）（B P1-5）

- 位置：`src/rules/bash.ts:1731`（`curl -o`）、`:1795`（`wget -O`）。
- 复现：`curl -o - https://example.test/a`、`wget -O - https://example.test/f.bin` → 均为 `WRITE - file exact known` + `COMPLETE_WITHIN_SUBSET`。对照：`tee -` 正确处理为 `STANDARD_STREAM` UNKNOWN。
- 修复任务：T013-FIX-09（同批：`-o`/`-O` 值为 `-` 时不产生文件 WRITE，按 stdout 处理，与 `tee -` 对齐）。

### T013-P1-12 · `curl -o` 悬空（无值）被静默丢弃，NETWORK 照报 COMPLETE（B P1-6）

- 位置：`src/rules/bash.ts:1693` 起（`handleCurl`）；`classifyArgs` 中无后继参数的 value flag 直接退化为普通 flag，无任何 UNKNOWN。
- 复现：`curl https://example.test/a -o` → `NETWORK` + `EXEC`，`COMPLETE`，零 UNKNOWN。真实 curl 会因 `-o` 缺参数直接报错、不发起请求，故 NETWORK 是虚构的。先例：`find` 悬空 value flag → `MISSING_OPERAND`、`python -m` 悬空 → `PYTHON_MODULE`，本处无同等处理。
- 修复任务：T013-FIX-09（同批：curl/wget 的悬空 value flag（至少 `-o`/`-O`）发 `MISSING_OPERAND` UNKNOWN；建议通用于全部 value flag）。

### T013-P1-13 · PowerShell `git clone` 的目标目录标为 file/exact（B P1-7）

- 位置：`src/rules/powershell.ts:1863` 起（`handleGit` clone 分支直接用 `resolved.targetKind/scope`）。
- 复现：`git clone https://example.test/r.git` → `WRITE r file exact known COMPLETE`（派生目录亦错）；`git clone https://example.test/r.git .\dest` → `WRITE dest file exact known COMPLETE`。对照：Bash SF-B-18 pin `WRITE vendor/repo directory/directory`。
- 修复任务：T013-FIX-10（T007-FIX：clone 目标用 directory 形，如 Bash `directoryForm`）。

### T013-P1-14 · PowerShell `Remove-Item -Recurse` 把带扩展名的文件误标为目录/子树，且状态 COMPLETE（已登记 T011 F-03；C P1-1 复现确认）

- 位置：`src/rules/powershell.ts:1375` 起（`handleRemoveItem`，`-Recurse` 分支 :~1400）。UI（`EffectDetails.tsx`、`DirectoryTree.tsx`）忠实转述报告原文，未编造，错在上游报告。
- 规格依据：PROJECT_BOOK §6.5、§6.6。
- 复现：`Remove-Item -Recurse -Force .\temp\old.txt` → `COMPLETE_WITHIN_SUBSET`，`DELETE temp\old.txt targetKind=directory scope=directory certainty=possible`。与 `t011-deferred.md` 登记文本逐字一致。
- 修复任务：T013-FIX-07（与 P1-08 同批：有扩展名的尾段按 file/exact 处理，仅无扩展名/已知目录保留 directory；同步修语义/fixture 测试并翻转对抗测试 pin）。

### T013-P1-15 · Bash `cat ..` 把 `..` 标为 file/exact 且状态 COMPLETE（已登记 T005 F-09；B、C 复现确认）

- 位置：Bash 读路径规则。规格依据：PROJECT_BOOK §6.3、§6.6。
- 复现：`cat ..` → `COMPLETE_WITHIN_SUBSET`，`READ .. [file/exact]` + `EXEC cat`。对照：PowerShell `Get-Content ..` 已 fail-closed（`DOTDOT_TARGET`），Bash `rm -rf ..` 也有 directory narrowing。
- 注：B 审查员指出 METRICS_REPORT.md §5 的“全语料唯一”表述已不准确——同类“目录标成 file/exact + COMPLETE”的误标现已另见三处（P1-08 `rm -rf ./mydir`、P1-13 pwsh `git clone` 目标、P2-22 `Remove-Item .\mydir`）。“唯一”只对 `..` 终结路径本身成立，不宜再作为家族性表述；修复时同步修正该登记文本。
- 修复任务：T013-FIX-08（T006-FIX：把 pwsh 的 `isDotDotTarget` 处理扩展到 Bash 读路径并翻转对抗测试 pin）。

### T013-P1-16 · `npm run serve` 不构建 Vite UI，干净检出下按文档起服务，`GET /` 返回 404，UI 不可用（C P1-3，新发现）

- 位置：`package.json`（`serve` = `build:server` + node）、`src/server/start.ts`（头注释称 “it builds first”，实际只构建 server bundle）。
- 规格依据：PROJECT_BOOK §7.4（API “also serves the static UI”）、计划 T010（正式发布必须有 loopback server 承载 UI）。
- 复现：工作区初始无 `dist/`；起 `npm run serve -- --port 18099` 后 `GET /` → `404 {"error":"not found"}`，而 `/api/meta` 与 `/api/analyze` 均正常；`npm run build` 后同一服务 `GET /` → 200。e2e 能过是因为 `tests/e2e/ui.e2e.ts` beforeAll 先跑 `npm run build`（注释明说），属于测试侧 workaround，不是产品行为。协调员已独立复现（无 `dist/` 时 `GET /` 404、`GET /api/meta` 200；服务已按 pid 杀掉、端口已确认关闭、worktree 干净）。
- 修复任务：T013-FIX-15（T010-FIX：让 `serve` 先跑 vite build，或在 `start.ts` 启动时无 `dist/index.html` 即报明确错误而非静默 404；并补一条文档）。

## P2 — 31 条（登记在案，不单独建修复任务；建议分组见各条末尾）

### T013-P2-01 · 引号内 glob 被标成 pattern（应为字面文件名）（A P2-1）

`cat "*.txt"`、`cat '*.txt'`、`cat "$V"`（V=`"*.txt"`）→ 均为 `READ "*.txt" pattern/pattern/possible`，COMPLETE；真实：引号内 `*` 不展开，是字面文件。pwsh `Get-Content -LiteralPath '.\[a].txt'` → `READ "[a].txt" pattern/possible`，真实：`-LiteralPath` 明确不解释通配符。根：`src/paths/resolve.ts:116` 的 `isGlobPattern` quote-blind；pwsh 侧 `-LiteralPath` 未建模。目标字符串本身正确，仅 scope/certainty 错。建议随 T013-FIX-01 的 verbatim 标志一并修。

### T013-P2-02 · 反斜杠转义残留在目标串里（A P2-2）

`cat foo\ bar.txt` → `READ "foo\ bar.txt"`；`cat \*.txt` → `READ "\*.txt"` file/exact，COMPLETE；真实文件名分别是 `foo bar.txt`、`*.txt`。根：parser 保留原始切片，`resolvePath` 不做反斜杠去转义。建议随 T013-FIX-01 一并修（注意 POSIX 与 Windows 语义不同）。

### T013-P2-03 · 引号内 tilde 被标 UNRESOLVED_TILDE（应为字面文件）（A P2-3）

`cat "~/x"`、`cat '~/x'` → `PARTIAL_UNKNOWN` + `UNRESOLVED_TILDE`。真实：引号内 `~` 不展开，是字面文件 `~/x`。Fail-closed 方向，但与已登记 P2-3（`" ~/x"` 按字面处理得 COMPLETE）只差一个前导空格，逻辑不一致。根：`src/paths/resolve.ts:430` 的 tilde 检查作用于去引号后的文本。建议随 T013-FIX-01 的 verbatim 标志一并修；与 P2-3 一起裁决：两者都应按字面处理。

### T013-P2-04 · PowerShell 行尾注释强制 PARTIAL_UNKNOWN，Bash 注释被静默丢掉（A P2-4）

pwsh `Get-Content .\a.txt # comment` → `PARTIAL_UNKNOWN` + `UNMODELLED_NODE@20-29`；bash `cat ./a.txt # comment` 与 `# just a comment` → `COMPLETE`、零 unknowns。两 parser 都发出 comment unknown 事件；差别在 rules：`src/rules/bash.ts` 的 `processUnknown` 显式豁免 comment，pwsh 侧无豁免。Bash 的行为语义正确，pwsh 的过度保守；另注意 parser 测试 `tests/parser/bash.test.ts:447` 把“裸注释是 unknown 事件”钉住，与引擎的豁免形成层间不一致。建议 T007-FIX（pwsh 加同款 comment 豁免）或文档化该不对称。

### T013-P2-05 · `$(...)` 作整条语句时原因码错（A P2-5）

`$(rm -rf ./x)` → `PARTIAL_UNKNOWN` + `UNKNOWN_COMMAND@0-13`，应为 `COMMAND_SUBSTITUTION`。根：`src/parsers/bash.ts:368` 的 `buildCommand` 把替换整体当 `command_name` 文本。Fail-closed，仅原因码误导。建议随 T013-FIX-11 一并修。

### T013-P2-06 · `export`/`declare` 等声明命令整体未建模（A P2-6）

`export FOO=bar; cat $FOO` → `UNMODELLED_NODE@0-14`（`declaration_command`，`src/parsers/bash.ts:659` 不递归）。Fail-closed，但 `export` 极常见；其后 `$FOO` 按快照未提供判 UNKNOWN 是正确的。建议 T003-FIX 或登记为已知覆盖缺口。

### T013-P2-07 · `<>` 读写重定向导致整条命令 PARSE_ERROR（A P2-7）

`cat <> ./data.txt` → `PARSE_ERROR`，零效果。tree-sitter-bash 在 `>` 处产生 ERROR 节点。Fail-closed；规格 §4.3 子集本就不含 `<>`，但“合法语法 → 全命令零效果”值得登记。建议 T003 登记或支持 `<>` 为 READ+WRITE。

### T013-P2-08 · `! cat ./a.txt` 丢失内层命令的全部效果（A P2-8）

→ `PARTIAL_UNKNOWN` + 仅 `UNSUPPORTED_OPERATOR@0-13`，零 READ/EXEC。真实：`cat` 照常读文件。Fail-closed，但与 pwsh `if` 体内命令仍被分析形成反差。建议随 T013-FIX-11 的 `negated_command` 递归一并修。

### T013-P2-09 · 引号包裹的命令名不被识别（A P2-9）

`"cat" ./a.txt` → `UNKNOWN_COMMAND@0-5`（span 含引号），零 READ。真实：读 `a.txt`。Fail-closed。建议随 T013-FIX-04 的命令名归一化一并修。

### T013-P2-10 · 目录目标的显示格式双 shell 不一致（A P2-10）

pwsh `Get-ChildItem .\sub -Recurse` → `READ "sub/"`，`Get-ChildItem .` → `READ "./"`；bash `cat ./dir/` → `READ "dir"`，`Get-Location` → `READ "."`。同一概念四种写法。建议 T008-FIX（`displayTarget` 对目录目标统一去尾部分隔符或统一保留）。

### T013-P2-11 · `cp --target-directory=/tmp ./a.txt` 的 WRITE 目标错（A P2-11）

→ `WRITE "/tmp" file/exact`，COMPLETE；真实写入 `/tmp/a.txt`。根在 rules 的 cp 处理（T006）。建议 T006-FIX（`--target-directory` 下目标 = 目录 + 源文件名）。

### T013-P2-12 · `git status ./sub` 忽略 pathspec（A P2-12）

→ `READ "." directory/possible`，COMPLETE；真实只读 `./sub`。过度近似（安全方向），但丢失精度。根在 rules 的 git 处理。建议 T006-FIX 或登记。

### T013-P2-13 · `/dev/null` 被当成普通文件目标（A P2-13）

`cat ./a.txt > /dev/null` → `WRITE "/dev/null" file/exact OUT`；`cat > /dev/null` 同样。技术上为真，但属于设备噪声。建议 T006 登记（或把 `/dev/null`、`NUL` 标为特殊目标）。

### T013-P2-14 · 常见别名/包装命令零分析（A P2-14）

pwsh `gc .\a.txt`、`sl C:\x`、`echo hi > .\out.txt`（`echo` 为 `Write-Output` 别名）→ `UNKNOWN_COMMAND`；bash `time cat`、`command cat`、`sudo cat`、`nice cat`、`nohup cat`、`coproc cat` → `UNKNOWN_COMMAND`。Fail-closed，且规格 §4.3 明文“未知函数/别名一律 UNKNOWN”，属规格内行为，仅作覆盖缺口登记。`echo` 的 WRITE 重定向仍被正确捕获。

### T013-P2-15 · 空命令报 COMPLETE（A P2-15 + C P2-6 合并）

`""` 与 `"   "` → `COMPLETE_WITHIN_SUBSET`、零效果、零 unknowns（CLI `--command ''` 与 API `{"command":""}`、`{"command":"   "}` 一致；空串 SHA-256 `e3b0c44…`）。语义上无效果即无未知，可接受；但与“空输入是否应为 COMPLETE”无规格条文。UI 侧已拦截（空命令不发请求），故 UI 用户见不到。建议 core 面裁决：空/空白输入判 usage error 或 `PARSE_ERROR`，或登记为空虚真。

### T013-P2-16 · 管道下游 `cat`/`wc` 的 `STDIN` 未知项（A P2-16，已核实行为，非缺陷）

`cat ./a.txt | tee ./b.txt | wc -l` 的第二段 `cat`/`wc` 读管道 stdin 被标 `STDIN` UNKNOWN——方向正确（管道内容未知），仅记录为已核实行为，非缺陷。

### T013-P2-17 · PowerShell `--`（end-of-parameters）导致整条命令 PARSE_ERROR，全部效果丢失（B P2-1）

pwsh `git status --`、`Get-Content .\a.txt --`、`git diff HEAD -- .\src` → 均为 `PARSE_ERROR` 0–N、零 effects。Bash 对照：`cat -- ./a.txt` 正常 COMPLETE。§6.6 中 PARSE_ERROR 保留给“命令边界无法可靠恢复”的情形；`--` 是合法且可恢复的语法。方向是 fail-closed，但属于解析器过度严格。建议 T004 parser 侧支持 `--` token；或规则侧降级为 PARTIAL。

### T013-P2-18 · PowerShell 管道中的 `Set-Location` 静默致 cwd=null，无 UNKNOWN 说明原因（B P2-2）

`src/rules/powershell.ts:1233-1255`（`inPipeline` 分支只 `markCwdUnreliable`，不发 UNKNOWN）。对照 Bash 管道 cd 发 `PIPELINE_CD`。复现：`Get-Content .\a.txt | Set-Location .\sub` → `COMPLETE`、`cwd=null`、`unknowns=[]`。建议随 T013-FIX-06 发与 Bash 对齐的管道 cd UNKNOWN。

### T013-P2-19 · `source` / `.` 未建模，所读脚本文件连 READ 都没有（B P2-3）

`src/rules/bash.ts:703` 起 switch 无 `source`/`.` 分支 → `UNKNOWN_COMMAND`。复现：`source ./setup.sh`、`. ./setup.sh` → PARTIAL，仅 UNKNOWN，`setup.sh` 无 READ，`cwd=null`（`analyze.ts` 对 `source`/`.` 倒是正确地把 cwd 标不可靠）。建议按脚本文件处理：READ 脚本 + UNKNOWN（其内容不分析），与 `bash script.py` 的 `SCRIPT_FILE` 模式对齐。

### T013-P2-20 · Bash 在未建模结构内丢弃静态可知的内部效果，pwsh 则保留——跨 Shell 不一致（B P2-4）

Bash `if true; then cat ./a.txt; fi` → 仅 `UNMODELLED_NODE`，READ 丢失；pwsh `if ($true) { Get-Content .\a.txt }` → `READ a.txt` + `UNMODELLED_NODE`。两者均为 PARTIAL，但 Bash 少报。根因在 T003 parser（未建模节点不递归出命令事件）。建议 parser 递归未建模节点内的命令事件，或在文档中登记此不对称。

### T013-P2-21 · 与 §6.5 的两处偏差未立 ADR（方向均为 fail-closed，但规格符合性有缺口）（B P2-5）

(a) 包安装：`npm install foo`（bash 与 pwsh 一致）→ 仅 `EXEC` + `UNKNOWN PACKAGE_INSTALL`/`NPM_COMMAND`；书 §6.5 写 install 为 NETWORK + WRITE。`bash.ts` 文件头自承此偏差并写“to be recorded in an ADR at T008”，但 `docs/` 中只有 ADR-001/002，无此 ADR。
(b) git：Bash 仅建模 `status`/`clone`，`git diff`/`log`/`show`/`fetch`/`pull`/`push` 一律 `GIT_SUBCOMMAND` UNKNOWN；书 §6.5 写 diff/log/show 为 READ、fetch/pull/push 为 NETWORK；pwsh `handleGit` 恰恰建模了这些（`git diff HEAD` → READ `.` + EXEC，COMPLETE）。同一命令跨 Shell 结论不同。
建议：补 ADR（说明偏差理由）或对齐实现（二选一，不得继续无记录）。

### T013-P2-22 · `Get-ChildItem` 扩展名启发式误标（已披露）与 `Remove-Item` 无 `-Recurse` 点状名歧义（B P2-6）

`Get-ChildItem .\my.dir` → `READ my.dir file/exact/known COMPLETE`；`Get-ChildItem .\README` → `READ README/ directory`；`Get-ChildItem .\.gitignore` → `READ .gitignore/ directory`。三者全 COMPLETE。已披露：`powershell.ts` 文件头 + 报告 `limitations` 文本（已验证 `Get-ChildItem .\my.dir` 的报告确含该条 limitation），故不升级。同根：`Remove-Item .\mydir`（无 `-Recurse`）→ `DELETE mydir file/exact/known COMPLETE`。点状名无从分辨文件/目录，属词法解析器固有限制；与 P1-08 的区别是此处无 `-r` 语义可强制 directory，故列 P2、建议与 F-03 家族合并登记（随 T013-FIX-07）。

### T013-P2-23 · 文案/小不一致（B P2-7；ADR-002 后续项仍 open，另有三处新发现）

- `curl ftp://example.test/x` → `CURL_NO_URL`（“no http(s) URL”）：URL 明明给了，只是非 http(s) scheme，原因码文案误导。
- SF-U-11 解析错误具体原因丢失（ADR-002 后续项 1，仍未修）；`rm -rf` 的 reason 写成 “rm -r”（丢 `-f`，ADR-002 已登记）。
- `Start-Process -FilePath .\setup.exe -ArgumentList '/S'` 的 EXEC target 保留原始 `.\setup.exe`，未归一化。
- `pwd`：Bash → COMPLETE 零效果；pwsh `Get-Location` → `READ .`（SF-P-18）；pwsh `pwd` 别名本身 → `UNKNOWN_COMMAND`（不在 `KNOWN_PWSH_CMDLETS` 别名表内）。跨 Shell 不一致。

### T013-P2-24 · 服务端无显式请求超时（已登记 T010 F-03；C P2-1 复现确认）

`src/server/server.ts` 全文无任何 timeout 设置。复现：socket 发半截 body（`Content-Length: 100`，只发 `{"shell":"bash",`），静置 12 秒后连接仍开、可继续写（Node 默认 ~300s 才关）。计划 §5.3 与 PROJECT_BOOK §7.4 均未要求超时，属 hardening，非验收项。建议后续任务加 `server.requestTimeout`/`headersTimeout`。

### T013-P2-25 · `/api/meta` 解析器版本取自 package.json 声明而非已安装版本（已登记 T010 F-05；C P2-2 核实“当前准确”）

`src/server/server.ts:65` `buildMeta` 读 `pkg.dependencies`。实测：`GET /api/meta` 返回 `tree-sitter 0.25.1 / bash 0.25.1 / pwsh 0.38.1`，与 `package-lock.json` 已安装版本逐一相同——登记文本“目前准确”属实。风险只在未来声明改成范围号时出现。建议后续任务改为运行时读已安装包版本。

### T013-P2-26 · `esbuild` 未声明进 devDependencies（已登记 T010 N-02；C P2-3 核实属实）

`package.json` devDependencies 无 esbuild；lockfile 中 esbuild 0.28.2 仅为 vite 7.3.8 的传递依赖（vite 声明 `^0.27.0 || ^0.28.0`）。实测 `npm run build:server` 当前正常（打出 `dist-server/server/start.js` 215.9kb）。正确修法须改 lockfile，超出 T010 文件集，等主聊定夺。

### T013-P2-27 · 根 `playwright.config.ts` 的 webServer 在本 VM 上 120 秒超时（已登记 D-01；C P2-4 复现确认）

复现：`npx vite preview --port 5173 --strictPort`，`curl http://127.0.0.1:5173/` → 000，`curl http://[::1]:5173/` → 200（preview 只绑 `[::1]`，Node 先解析 localhost 到 ::1）。根配置 `playwright.config.ts:8–14` 等的是 `http://127.0.0.1:5173`。`tests/e2e/playwright.config.ts` 的无 webServer 绕法完好，e2e 本轮 7/7 通过。建议 FIX：在 `preview` 脚本加 `--host 127.0.0.1` 或把 webServer url 改成 localhost。

### T013-P2-28 · 行尾悬空算符产生空尾段（已登记 T011 N-01；C P2-5 复现确认）

`src/ui/segments.ts:86` `pushSegment` 与 `:258` 末尾无条件 push。复现（直接调 `splitCommandSegments`）：`"cmd &"`→`["cmd",""]`，`"a &&"`/`"a ;"`/`"a |"` 同样。仅命令序列栏多一个空段，效果与状态均来自报告、不受影响。另注意：`tests/ui/segments.test.ts` 中无此情形的 pin，只有延期文件记录。建议 FIX：丢弃空尾段并补测试。

### T013-P2-29 · 不加 `--silent` 的 `npm run cli` 会在输出里回显原始命令（含秘密）（C P2-7，新）

复现：`npm run cli -- analyze … --command 'cat ./BANNER_MARKER.txt'`（无 `--silent`），合并输出中有 2 行含 `BANNER_MARKER`（npm 自身回显 argv）。`src/cli/args.ts` 的 USAGE 已明文警告此点并给出 `--silent`/直接 node 的走法，故属已知文档化行为，残余风险在照抄文档命令的用户把秘密写进 shell/CI 日志。建议：在文档中把直接 launcher 形式作为默认写法。

### T013-P2-30 · UI 变量面板接受 CLI 会拒绝的非法变量名，静默不起作用（C P2-8，新）

`src/ui/InputPanel.tsx:36–60` `parseVariables` 只检查键非空；`src/cli/args.ts` 用 `VARIABLE_NAME` 正则，非法名 exit 2。复现：API 收到 `variables: {"A B": "x"}` 返回 200，`cat $FOO` 仍 `PARTIAL_UNKNOWN`（变量未被使用，但 fail-closed 且可见）。仅一致性缺口，无错误状态。建议 FIX：UI 与 CLI 共用同一变量名校验并报错。

### T013-P2-31 · D-02..D-07 逐项核实全部属实（C P2-9）

D-02 分层 SVG+列表确为计划允许的回退（`ImpactGraph.tsx`）；D-03 切分纯展示、不决定效果（`segments.ts` 头注释 + `CommandSequence.tsx` 说明）；D-04 PowerShell 报告限制原文渲染（实测 pwsh 报告 limitations 含 “Windows was not tested on this machine (NOT_TESTED)…”）；D-05 e2e `workers: 1`；D-06 命名 `*.e2e.ts` + `testMatch`；D-07 `test-results/` 未提交且不在 `.gitignore`（实测 `.gitignore` 仅 node_modules/dist/coverage/.tmp/*.tsbuildinfo/dist-server）。无一需改。

## 已知登记项核对结论

| 登记项 | 结论 |
|---|---|
| T011 F-03（pwsh `-Recurse` 目录误标） | 属实，仍在；已升级为本包 P1-14（T013-FIX-07） |
| T005 F-09（Bash `cat ..`） | 属实，仍在；已升级为本包 P1-15（T013-FIX-08）；但 METRICS §5 的“全语料唯一”表述已不准确，修复时同步修正 |
| P2-2（`C:/x` 判 drive-relative） | 登记文本不符，行为正确（A 复现：`Get-Content C:/x.txt` → `READ "C:\x.txt"`；`C:x.txt`、`C:` → `INVALID_PATH` fail-closed）。登记条目应修正或废止 |
| P2-3（`cat " ~/x"`） | 属实；解读可辩护，未证实违反 fail-closed；留待规格方裁决；与本包 P2-03 一起裁决（倾向：两者都按字面处理） |
| T005 F-10（非法初始 cwd） | 属实（API 级 cwd=null + `UNKNOWN_CWD` + limitations 含 `T005 F-10` 文本；CLI 层相对 `--cwd` 直接 usage error exit 2） |
| T005 F-11（变量展开引号盲区） | 属实，但登记低估——实测为 P0 级 false-complete（见 P0-01）；升级为 T013-FIX-01 |
| T005 F-12（字面量 `$` 过判动态） | 属实，fail-closed 方向，仍在 |
| T010 F-03（无请求超时） | 属实；本包 P2-24 |
| T010 F-05（meta 版本取自声明） | 属实且“当前准确”；本包 P2-25 |
| T010 N-02（esbuild 未声明） | 属实；本包 P2-26；修法须改 lockfile，等主聊定夺 |
| D-01（根 playwright webServer 超时） | 属实；本包 P2-27 |
| T011 N-01（空尾段） | 属实；本包 P2-28 |
| D-02..D-07 | 全部属实；本包 P2-31 |
| SF-U-16 的 EXEC cat（T006 F-01 修复后） | 已修复，属实（B 复现：`cat ./file.txt \| python3 -c "import sys"` → `READ file.txt` + `EXEC cat` + `EXEC python3` + `UNKNOWN INTERPRETER_CODE`，`PARTIAL_UNKNOWN`） |

## 修正案（T013-PRECOND，2026-12-01）

- **P2-2（`C:/x`）——登记废止。** T013 审查员与本任务各自独立复现：`Get-Content C:/x.txt` → `READ "C:\x.txt"` file/exact，drive-absolute；`C:x.txt` 与 `C:` → `INVALID_PATH` fail-closed。原登记文本“`C:/x` 判 drive-relative”与实测不符，行为本身正确，无产品缺陷。上表原行保留作历史；同一修正案亦见 `METRICS_REPORT.md` §5。
- **P2-3 / T013-P2-03（tilde）——已裁决，见 `docs/ADR-004-quoted-tilde-is-literal.md`。** 引号内波浪号一律按字面处理；`cat " ~/x"` 的 COMPLETE verdict 确认正确，`cat "~/x"` / `cat '~/x'` 应改为字面 `READ "~/x"`，实现改动属 T013-FIX-01（verbatim 家族）。
- **T013-P2-21（§6.5 偏差）——已闭合，见 `docs/ADR-003-section-6-5-deviations.md`。** 取“补 ADR”分支：包安装 EXEC + UNKNOWN 与 Bash `git` 仅建模 status/clone 均记录为有理由的 fail-closed 偏差；对齐实现记为后续规则任务。

## 审查员独立性说明

- 审查员 A、B、C 各自在全新会话中工作，与 T003–T012 的全部施工会话无关；本次审查首次阅读分管文件。
- 三路审查员全程只读：未写、未改任何业务文件；探针脚本只放在 `/tmp`；唯一的环境改动是 worktree 内 `npm ci` 安装依赖（`git status` 干净）。
- 协调员（本包作者）未参与 T003–T012 施工；协调员亲自复现 8 项关键探针，复现记录见 `evidence/tests/t013-coordinator-probes.log`。
- 本包的去重与定级裁决由协调员作出，分歧处已在条目内注明（见 P0-03 的 A/B 定级分歧；P2-15 的 A/C 合并；P1-05 的 A/B 合并）。
