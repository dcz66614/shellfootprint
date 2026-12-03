# T013 审查员 A 原始报告（parser + 路径解析面）

审查对象：`~/workspace/projects/P036-shellfootprint-t013`，main `9a7a6e0`，分支 `t013`。
规格：`~/workspace/verify/p036/PROJECT_BOOK.md`（§4.3、§6.1、§6.3、§6.4、§6.6、§7.1）、`IMPLEMENTATION_PLAN.md` §6（T003/T004/T005 任务卡）、`METRICS_REPORT.md` §5。
方法：四文件全文通读 + 对照测试阅读 + 全部疑点亲自跑最小复现探针（CLI 真实 launcher；另有直接调用 `parseBash` / `parsePowershell` / `analyzeCommand` 的定位探针）。共约 170 条探针输入，全部只分析、不执行、无写入。
结论：发现 **5 条 P0（false-complete）**、**7 条 P1**、**16 条 P2**。

## 一、覆盖文件表

| 文件 | 行数 | 已读 | 关键源码行 |
|---|---|---|---|
| `src/parsers/bash.ts` | 741 | 全文 | `spanOf` L224、`sliceText` L242、`convertArgument` L240–360（`string`/`raw_string` 合并 L275–276；`command_substitution` L324；`default`→unknown L349）、`buildCommand` L368（命令名不下探 L375–385；`eval`/解释器检测 L400–460）、`buildRedirect` L500、`visit` L498–677（`default` 不递归 L659）、`collectParseErrors` L679、`parseBash` L702 |
| `src/parsers/powershell.ts` | 805 | 全文 | `KNOWN_PWSH_CMDLETS` L47、`CMDLET_ALIASES` L82（仅 `cd`、`iex`）、`toSpan` L250、`sliceText` L261、`classifyVariable` L268、`classifyCommand` L368、`walk` L442–690（未建模回落 L674）、`parsePowershell` L625（`isParseError` 判定 L700–725） |
| `src/paths/resolve.ts` | 613 | 全文 | `isGlobPattern` L116、`isTildePath` L143、`parseWindows` L185（裸 UNC 判 relative L193–198）、`normalizeLexicalPath` L238（裸 UNC 守卫 L252）、`joinAbsolute` L372、`resolvePath` L416（tilde 检查 L430/L458；相对分支走 `joinAbsolute` L490–500）、`applyCd` L543 |
| `src/paths/variables.ts` | 339 | 全文 | `parseVariableReferences` L142（quote-blind，文件头注释自认）、`containsDynamicConstruct` L227、`findUnsupportedBracedExpansion` L251、`expandVariables` L276（quote-blind 展开；特殊变量→dynamic L290） |

辅助只读（为确认分层责任，非审查对象）：`src/core/analyze.ts`、`src/rules/bash.ts`、`src/rules/powershell.ts` 片段。

## 二、发现清单

### P0 — false-complete

**P0-1 · 单引号内变量被错误展开，报出假的已知路径与假的 cwd 移动**
- 位置：`src/parsers/bash.ts:275-276`（`string` 与 `raw_string` 合并为同一种 `BashArgument{kind:"string"}`，不保留 verbatim 标志）+ `src/paths/variables.ts:276`（`expandVariables` quote-blind）+ 下游 `argText` 去引号后展开。规格依据：书 §6.4、§6.6 条件 3。
- 复现（`--var DIR=sub`，cwd `/tmp/ws`）：`cat '$DIR/x'` → `COMPLETE_WITHIN_SUBSET`，`READ "sub/x" file/exact/known`；`cd '$D'; cat ./x`（`--var D=sub`）→ cwd 被移至 `/tmp/ws/sub`，`READ "sub/x"`。真实 shell：单引号内 `$DIR` 不展开，应读字面文件 `$DIR/x`、cwd 应进字面目录 `$D`。真目标完全漏报，假目标报成 known/exact。
- 影响面：任何含单引号 `$` 路径的命令（常见写法）在变量已入快照时静默误报；`cd` 误移动会连锁污染之后全部相对路径。PowerShell 侧已正确处理（verbatim → `LITERAL_DOLLAR` UNKNOWN），双 shell 不一致。
- 建议修复任务：T005-FIX（parser 层）：`BashArgument` 增加 `verbatim` 标志；`expandVariables`/`resolvePath` 对 verbatim 文本不展开 `$`；`applyCd` 同理。登记的 F-11 文本低估了此问题。

**P0-2 · 非 ASCII 输入的 span 单位混淆：目标被截断、后续命令错位，双 parser 均有**
- 位置：`src/parsers/bash.ts:224`（`spanOf`）、`:242`（`sliceText` 用 `Buffer.subarray` 按 tree-sitter 索引切片）与 `src/parsers/powershell.ts:250`（`toSpan`）、`:261`（`sliceText`）。模块头注释（bash.ts L37–43）自称 span 是 UTF-8 字节偏移，但 tree-sitter 0.25.x Node binding 对非 ASCII 输入返回的是 **UTF-16 码元偏移**，适配器未换算。规格依据：书 §7.2 `SourceSpan` 字节偏移契约、§6.6 条件 1–3。
- 复现：`cat café.txt` → `COMPLETE`，`READ "café.tx" @4-12`（正确应为 `café.txt @4-13`）；`cat 😀.txt` → `READ "😀.t" @4-10`；`cat 文件.txt && cat ./b.txt` → `READ "文件" @4-10`（扩展名 `.txt` 整个丢失），且第二个 `cat` 被错位成 `UNKNOWN_COMMAND@14-17`、其 `READ ./b.txt` 丢失；pwsh `Get-Content .\café.txt` → `COMPLETE`，`READ "café.tx" @12-22`。直接 `parseBash` 转储证实：`cat café.txt` 的 command 事件本身就是 `@0-12 text="cat café.tx"`。
- 影响面：任何含非 ASCII 文件名/目录名的命令都误报目标；非 ASCII 出现在命令中部时，其后所有命令的 span 与命令名都会错位。60 条冻结 fixture 全是 ASCII，`tests/fixtures/fixtures-schema.test.ts:92` 的 span 反查对非 ASCII 同样失效，故测试从未抓到。
- 建议修复任务：T003/T004-FIX：解析时按 UTF-8 字节重算 span，并补非 ASCII fixture（é/CJK/emoji 各一，含“非 ASCII 后接第二命令”）。

**P0-3 · 条件 `cd` / 后台 `cd` 被无条件应用，后续路径报成已知，报告自相矛盾**
- 位置：根在 `src/rules/bash.ts` 的引擎（`handleCd` 无条件 `applyCd`，仅 pipeline 有守卫），但与我面内的两处直接相关：`src/paths/resolve.ts:543` 的 `applyCd` 本身无“条件应用”概念；`src/core/analyze.ts` 的 final-cwd 推导已正确处理条件性（`&&`/`||`/`&` 后 `cd` → cwd null），两层结论打架。规格依据：书 §6.4、§6.6 条件 3。
- 复现（cwd `/tmp/ws`）：`cat ./a.txt && cd /tmp && cat ./b.txt` → `COMPLETE_WITHIN_SUBSET`，`READ "../b.txt"`（即 `/tmp/b.txt`，known/exact），但同一报告 `cwd=null`；`false && cd /tmp; cat ./x` 与 `false || cd /tmp; cat ./x` → `READ "../x"`（`/tmp/x`，真实应为 `/tmp/ws/x`）；`cd /tmp & cat ./x` → `READ "../x"`（`/tmp/x`），但报告 `cwd="/tmp/ws"`。对照正确行为：`cd /tmp | cat; cat ./x` → `READ "x"`（workspace，正确）且 `PIPELINE_CD`。
- 影响面：`&&` 链是 AI 代理命令最常见的写法，条件 `cd` 后所有相对路径都可能指向错误目录却被标 known。
- 建议修复任务：T006/T008-FIX：引擎复用 `analyze.ts` 的条件性规则（`&&`/`||`/`&` 后的 `cd` 只把 cwd 标 indeterminate、不解析后续相对路径为已知；后台 `cd` 不应用），或把条件性收进 `applyCd` 的调用契约并加回归样本。

**P0-4 · `/usr/bin/cd /tmp` 被当成 builtin `cd` 应用，COMPLETE 下报出假目标**
- 位置：根在 `src/rules/bash.ts` 的 `baseName(cmd.name)`（T006），但与我面内的对照直接相关：`src/core/analyze.ts` 的 `resolveBashCommandName` 已有 N-04 守卫（“含 `/` 的名字永不归约为 `cd`”），引擎没有。规格依据：书 §6.4。
- 复现：`/usr/bin/cd /tmp; cat ./x` → `COMPLETE_WITHIN_SUBSET`，`READ "../x"`（`/tmp/x`），`cwd="/tmp/ws"`。真实：外部程序不能改父 shell cwd，真实目标是 `/tmp/ws/x`。对照：`builtin cd /tmp`、`"cd" /tmp`、`\cd /tmp` 三者引擎不应用 `cd`（UNKNOWN_COMMAND）但 final-cwd 推导会移动 cwd 至 `/tmp`，`READ "x"`（workspace 解析）与 `cwd=/tmp` 自相矛盾（P1-5）。
- 建议修复任务：T006-FIX：引擎复用 `analyze.ts` 的 `resolveBashCommandName`（含 N-01 引号归一化与 N-04 斜杠守卫），统一两层对命令身份的判定。

**P0-5 · `&>` / `&>>` 重定向被标成 READ 而非 WRITE，COMPLETE**
- 位置：parser 事件正确（`src/parsers/bash.ts:500` 的 `buildRedirect` 得出 `operator="&>"`、`targetIsFd=false`，已用 `parseBash` 转储证实）；根在 `src/rules/bash.ts` 的 `processRedirect`（`isWrite = operator.startsWith(">")`，`"&>"` 不满足 → READ）。规格依据：书 §4.3、§6.5。
- 复现：`cat ./a.txt &> ./out.txt` → `COMPLETE`，`READ "out.txt" file/exact/known`；`cat ./a.txt &>> ./out.txt` 同样。真实：stdout+stderr 写文件，应为 WRITE。用户看到的“只读”标签会掩盖一次真实写入。
- 建议修复任务：T006-FIX：`processRedirect` 把 `&>`/`&>>` 判为 WRITE（`2>`/`2>>`/`>|` 已正确为 WRITE；`2>&1` 正确无 WRITE）。

### P1 — 显著的漏报/误判

**P1-1 · 续行拆词：`foo\<换行>bar.txt` 被拆成两个文件**
- 位置：`src/parsers/bash.ts:368`（`buildCommand` 直接采用 tree-sitter 的 word 切分，不合并仅由反斜杠换行分隔的相邻 word）。规格依据：书 §4.3、§6.6。
- 复现：`cat foo\<LF>bar.txt` → `COMPLETE`，`READ "foo" @4-7` + `READ "bar.txt" @9-16`。真实：一个文件 `foobar.txt`。`parseBash` 转储证实 args 为两个 word。
- 建议修复任务：T003-FIX：相邻 word 间仅隔 `\\\n` 时合并为一个逻辑词；补回归样本。

**P1-2 · 裸 UNC 路径被悄悄当成相对路径：`\\server` → READ "server"**
- 位置：`src/paths/resolve.ts:416`（`resolvePath`）+ `:372`（`joinAbsolute`）。`parseWindows`（L185）把 `\\server`（不足两段）判为 relative；`normalizeLexicalPath` L252 的裸 UNC 守卫只在绝对路径分支走得到；相对分支进 `joinAbsolute`，`splitComponents` 滤掉空段，把前导反斜杠丢光，于是 `\\server` 与 `\\\server` 都变成相对 `server`。规格依据：书 §6.3。
- 复现：pwsh `Get-Content \\server` → `COMPLETE`，`READ "server" file/exact/known`；`Get-Content \\\server`（3 斜杠）同样。`parsePowershell` 转储证实 parser 事件文本正确，错在 resolve 层。对照正确：`\\server\share\file.txt` → READ 正确且 OUT；`C:x.txt`、`C:` → `INVALID_PATH` fail-closed。
- 建议修复任务：T005-FIX：`resolvePath` 在相对分支前先拒掉 `^\\+[^\\]*$` 形（无 share 段的 UNC 前缀）与任何前导反斜杠串，或让 `joinAbsolute` 复用 `normalizeLexicalPath` 的守卫。

**P1-3 · PowerShell splatting `@files` 被当成字面文件名**
- 位置：`src/parsers/powershell.ts:268`（`classifyVariable`：`@files` 无 `$` 前缀可剥，被归为 `variableKind:"plain"`、名 `"@files"`）。规格依据：书 §4.3、§6.4。
- 复现：`Get-Content @files` → `COMPLETE`，`READ "@files" file/exact/known`。真实：`@files` 是 splatting，展开 `$files` 数组作参数；`$files` 不在快照中，目标根本未知。
- 建议修复任务：T004-FIX：`classifyVariable`/walk 的 `variable` 分支把 `@` 开头识别为 splatting，标 dynamic/unmodeled。

**P1-4 · `! cd /tmp` 的 `cd` 被丢掉：后续路径按旧 cwd 报成已知**
- 位置：`src/parsers/bash.ts:659`（`visit` 的 `default`：`negated_command` 整体一个 unknown 事件，不递归，内层命令无事件）。规格依据：书 §6.4。
- 复现：`! cd /tmp; cat ./x` → `PARTIAL_UNKNOWN`（`UNSUPPORTED_OPERATOR@0-9`），但 `READ "x"`（workspace 解析）且报告 `cwd=null`。真实：`!` 只否定退出状态，`cd` 确实在当前 shell 执行，真实目标是 `/tmp/x`。`analyze.ts` 的片段扫描其实已认出其中有 `cd`（故 cwd 置 null），但引擎从未应用它，两层不一致。
- 建议修复任务：T003/T006-FIX：parser 对 `negated_command` 内层命令发事件（带否定标志）或引擎按“`!` 后 `cd` 照常移动 cwd”处理；至少保证 `READ` 目标与报告 cwd 不自相矛盾。

**P1-5 · `builtin cd` / `"cd"` / `\cd`：引擎与 final-cwd 推导对同一命令身份判定不一**
- 位置：对照 `src/core/analyze.ts` 的 `resolveBashCommandName`（N-01 归一化）与引擎的裸 `baseName`。规格依据：书 §6.4。
- 复现：`builtin cd /tmp; cat ./x`、`\"cd\" /tmp; cat ./x`、`\cd /tmp; cat ./x` → 均为 `PARTIAL_UNKNOWN`（`UNKNOWN_COMMAND@0-7/0-4/0-3`），但报告 `cwd="/tmp"` 而 `READ "x"` 却是按 workspace 解析的。真实目标是 `/tmp/x`。与 P0-4 同一根因的另一面。
- 建议修复任务：同 P0-4（T006-FIX，统一命令身份归一化）。

**P1-6 · 快照值含空格时不做词拆分：`cat $V`（V=`"a b"`）报成单个文件**
- 位置：`src/paths/variables.ts:276`（`expandVariables` 按字面替换，文件头注释自认“纯文本展开”）与 `src/paths/resolve.ts:416`（不检查展开后空白）。规格依据：书 §6.3/§6.4（未提词拆分，需规格裁决）。
- 复现：`cat $V`（`--var V="a b"`）→ `COMPLETE`，`READ "a b" file/exact/known`；V=`"a b c"` 同样报单个 `"a b c"`。真实：未加引号的 `$V` 会词拆分成 `a`、`b`（`c`）三个参数。对照正确：`cat $V`（V=`"*.txt"`，未加引号）→ pattern/possible，符合真实 glob 展开。
- 建议修复任务：T005-FIX + 规格裁决：未加引号的展开值含 IFS 空白时，拆成多目标或标 UNKNOWN（至少不把 `"a b"` 报成单个 known 文件）。

**P1-7 · `git -C /tmp status` 的 `-C` 未建模，读目标报成 workspace**
- 位置：根在 `src/rules/bash.ts` 的 git 处理（T006）；路径层本身正确（按给定 cwd 解析）。规格依据：书 §6.5。
- 复现：`git -C /tmp status` → `COMPLETE`，`READ "." directory/directory/possible`（workspace）。真实：git 先切到 `/tmp` 再 status，读的是 `/tmp` 仓库。
- 建议修复任务：T006-FIX：git 规则识别 `-C <dir>`（及 `--git-dir`）并据此解析后续路径，或遇 `-C` 标 UNKNOWN。

### P2 — 轻微/文档/边界

- **P2-1 · 引号内 glob 被标成 pattern（应为字面文件名）**：`cat "*.txt"`、`cat '*.txt'`、`cat "$V"`（V=`"*.txt"`）→ 均为 `READ "*.txt" pattern/pattern/possible`，COMPLETE；真实：引号内 `*` 不展开，是字面文件。pwsh `Get-Content -LiteralPath '.\[a].txt'` → `READ "[a].txt" pattern/possible`，真实：`-LiteralPath` 明确不解释通配符。根：`src/paths/resolve.ts:116` 的 `isGlobPattern` quote-blind；pwsh 侧 `-LiteralPath` 未建模。目标字符串本身正确，仅 scope/certainty 错。建议：T005-FIX + T007（`-LiteralPath` 按字面处理）。
- **P2-2 · 反斜杠转义残留在目标串里**：`cat foo\ bar.txt` → `READ "foo\ bar.txt"`；`cat \*.txt` → `READ "\*.txt"` file/exact，COMPLETE；真实文件名分别是 `foo bar.txt`、`*.txt`。根：parser 保留原始切片，`resolvePath` 不做反斜杠去转义。建议：T005-FIX。
- **P2-3 · 引号内 tilde 被标 UNRESOLVED_TILDE（应为字面文件）**：`cat "~/x"`、`cat '~/x'` → `PARTIAL_UNKNOWN` + `UNRESOLVED_TILDE`。真实：引号内 `~` 不展开，是字面文件 `~/x`。Fail-closed 方向，但与 P2-3（`" ~/x"` 按字面处理得 COMPLETE）只差一个前导空格，逻辑不一致。根：`src/paths/resolve.ts:430` 的 tilde 检查作用于去引号后的文本，不知引号。建议：同 P0-1 的 verbatim 标志一并修。
- **P2-4 · PowerShell 行尾注释强制 PARTIAL_UNKNOWN，Bash 注释被静默丢掉**：pwsh `Get-Content .\a.txt # comment` → `PARTIAL_UNKNOWN` + `UNMODELLED_NODE@20-29`；bash `cat ./a.txt # comment` 与 `# just a comment` → `COMPLETE`、零 unknowns。转储证实两 parser 都发出 comment unknown 事件；差别在 rules：`src/rules/bash.ts` 的 `processUnknown` 显式豁免 comment，pwsh 侧无豁免。Bash 的行为语义正确，pwsh 的过度保守；另注意 parser 测试 `tests/parser/bash.test.ts:447` 把“裸注释是 unknown 事件”钉住，与引擎的豁免形成层间不一致。建议：T007-FIX（pwsh 加同款 comment 豁免）或文档化该不对称。
- **P2-5 · `$(...)` 作整条语句时原因码错**：`$(rm -rf ./x)` → `PARTIAL_UNKNOWN` + `UNKNOWN_COMMAND@0-13`，应为 `COMMAND_SUBSTITUTION`。根：`src/parsers/bash.ts:368` 的 `buildCommand` 把替换整体当 `command_name` 文本，不下探子节点。Fail-closed，仅原因码误导。建议：T003-FIX。
- **P2-6 · `export`/`declare` 等声明命令整体未建模**：`export FOO=bar; cat $FOO` → `UNMODELLED_NODE@0-14`（`declaration_command`，`src/parsers/bash.ts:659` 不递归）。Fail-closed，但 `export` 极常见；且其后 `$FOO` 按快照未提供判 UNKNOWN 是正确的。建议：T003-FIX 或登记为已知覆盖缺口。
- **P2-7 · `<>` 读写重定向导致整条命令 PARSE_ERROR**：`cat <> ./data.txt` → `PARSE_ERROR`，零效果。转储证实 tree-sitter-bash 在 `>` 处产生 ERROR 节点。Fail-closed；规格 §4.3 子集本就不含 `<>`，但“合法语法 → 全命令零效果”值得登记。建议：T003 登记或支持 `<>` 为 READ+WRITE。
- **P2-8 · `! cat ./a.txt` 丢失内层命令的全部效果**：→ `PARTIAL_UNKNOWN` + 仅 `UNSUPPORTED_OPERATOR@0-13`，零 READ/EXEC。真实：`cat` 照常读文件。Fail-closed，但与 pwsh `if` 体内命令仍被分析形成反差。建议：T003-FIX（同 P1-4）。
- **P2-9 · 引号包裹的命令名不被识别**：`"cat" ./a.txt` → `UNKNOWN_COMMAND@0-5`（span 含引号），零 READ。真实：读 `a.txt`。Fail-closed。建议：T006-FIX（复用 `analyze.ts` 的命令名归一化）。
- **P2-10 · 目录目标的显示格式双 shell 不一致**：pwsh `Get-ChildItem .\sub -Recurse` → `READ "sub/"`，`Get-ChildItem .` → `READ "./"`；bash `cat ./dir/` → `READ "dir"`，`Get-Location` → `READ "."`。同一概念四种写法。建议：T008-FIX（`displayTarget` 对目录目标统一去尾部分隔符或统一保留）。
- **P2-11 · `cp --target-directory=/tmp ./a.txt` 的 WRITE 目标错**：→ `WRITE "/tmp" file/exact`，COMPLETE；真实写入 `/tmp/a.txt`。根在 rules 的 cp 处理（T006）。建议：T006-FIX。
- **P2-12 · `git status ./sub` 忽略 pathspec**：→ `READ "." directory/possible`，COMPLETE；真实只读 `./sub`。过度近似（安全方向），但丢失精度。根在 rules 的 git 处理。建议：T006-FIX 或登记。
- **P2-13 · `/dev/null` 被当成普通文件目标**：`cat ./a.txt > /dev/null` → `WRITE "/dev/null" file/exact OUT`；`cat > /dev/null` 同样。技术上为真，但属于设备噪声。建议：T006 登记（或把 `/dev/null`、`NUL` 标为特殊目标）。
- **P2-14 · 常见别名/包装命令零分析**：pwsh `gc .\a.txt`、`sl C:\x`、`echo hi > .\out.txt`（`echo` 为 `Write-Output` 别名）→ `UNKNOWN_COMMAND`；bash `time cat`、`command cat`、`sudo cat`、`nice cat`、`nohup cat`、`coproc cat` → `UNKNOWN_COMMAND`。Fail-closed，且规格 §4.3 明文“未知函数/别名一律 UNKNOWN”，属规格内行为，仅作覆盖缺口登记。`echo` 的 WRITE 重定向仍被正确捕获。
- **P2-15 · 空命令报 COMPLETE**：`""` 与 `"   "` → `COMPLETE_WITHIN_SUBSET`、零效果、零 unknowns。语义上无效果即无未知，可接受；但与“空输入是否应为 COMPLETE”无规格条文，登记即可。
- **P2-16 · `cat ./a.txt | tee ./b.txt | wc -l` 的 `STDIN` 未知项与 `cat ./a.txt | cat` 同理**：第二段 `cat`/`wc` 读管道 stdin 被标 `STDIN` UNKNOWN——方向正确（管道内容未知），仅记录为已核实行为，非缺陷。

## 三、已知登记项核对表

| 登记项 | 结论 | 复现证据 |
|---|---|---|
| T005 F-09：Bash 读路径 `cat ..` 标 file/exact 且 COMPLETE；pwsh `Get-Content ..` 已 fail-closed | **属实，仍在** | `cat ..` → `COMPLETE`，`READ ".." file/exact/known OUT`；`cat ../..`、`cat ./..` 同样；`cat ../`（带尾斜杠）正确为 directory。pwsh `Get-Content ..` → `PARTIAL_UNKNOWN` + `DOTDOT_TARGET@12-14`。对抗测试 `ADV-F09`/`KNOWN T005 F-09` 的 pin 与实测一致。 |
| P2-2：登记称“`C:/x` 判 drive-relative” | **登记文本不符，行为正确** | `Get-Content C:/x.txt` → `COMPLETE`，`READ "C:\x.txt" file/exact OUT`；`Set-Location C:/x` → cwd 正确移至 `C:\x`。真正 drive-relative 的 `C:x.txt`、`C:` → `PARTIAL_UNKNOWN` + `INVALID_PATH` fail-closed。登记条目应修正或废止。 |
| P2-3：`cat " ~/x"` 前导空格滑过 tilde 检查 | **属实；解读可辩护，未证实违反 fail-closed** | `cat " ~/x"` → `COMPLETE`，`READ " ~/x" file/exact/known`。真实 shell：引号内且非词首的 `~` 本就是字面文件名。但注意相邻不一致：`cat "~/x"`（无前导空格）→ `UNRESOLVED_TILDE`（P2-3）。留待规格方裁决，倾向：两者都应按字面处理。 |
| T005 F-10：非法初始 cwd | **属实** | API 级：cwd=`"relative/cwd"`、`""`、`"."` → 报告 `cwd=null` + `UNKNOWN_CWD@4-11` + limitations 含 `T005 F-10` 文本，`PARTIAL_UNKNOWN`；pwsh 相对 cwd 同样。CLI 层对相对 `--cwd` 直接报 usage error exit 2。 |
| T005 F-11：变量展开引号盲区 | **属实，但登记低估——实测为 P0 级 false-complete** | 登记只说“只在引号内展开时出现”。实测：双引号未解析变量正确 fail-closed（`cat "$UNSET_VAR/file.txt"` → `PARTIAL_UNKNOWN`）；但**单引号且变量已入快照时报出假的已知目标**：`cat '$DIR/x'`（DIR=sub）→ `READ "sub/x"` COMPLETE；`cd '$D'` → cwd 误移。pwsh 侧单引号 `$` 已正确 fail-closed。建议把 F-11 从“局限说明”升级为 P0 修复项（见 P0-1）。 |
| T005 F-12：字面量 `$` 过判动态 | **属实，fail-closed 方向，仍在** | `cat 'a$b.txt'` → `PARTIAL_UNKNOWN` + `UNRESOLVED_VARIABLE`；`cat 'a$$b'` → `DYNAMIC_EXPRESSION`；对照正确：`cat 'a$'`、`cat 'price$'` → `READ "a$"` / `"price$"` COMPLETE。 |

## 四、证伪的疑点清单（亲自探针后排除）

- heredoc 体被解析成命令：否。`cat <<EOF` / `<<-EOF` / `bash <<'EOF'`（体内含 `rm -rf ./x`）→ `HEREDOC` UNKNOWN，体部绝不解析；`<<<` herestring 同样。
- 命令替换/反引号/进程替换漏网：否。`$(...)`、反引号、`<()`、`>()` 在参数位与语句位均产生 dynamic/UNKNOWN；`echo $((1+2))` → `UNMODELLED_NODE`。
- `${VAR:-def}`、`${VAR#pre}`、`${#VAR}` 被当成简单变量：否。均 → `DYNAMIC_EXPRESSION`。
- 特殊变量 `$?`/`$$`/`$@`/`$0`：否。均 → `DYNAMIC_EXPRESSION`。
- 解析错误被静默丢弃：否。未闭合引号、行尾 `&&`、行首 `;`、缺失重定向目标 → `PARSE_ERROR`，零效果。
- 管道/子 shell 内 `cd` 误移动 cwd：否。`cd /tmp | cat` → `PIPELINE_CD`、后续路径按原 cwd；`(cd /tmp); cat ./x` → cwd 不变；`if…cd…; cat` → cwd null。
- `cd -` / `cd --` / `cd -P` / 变量 `cd` / 空值 `cd` / 绝对重置：均正确。
- `eval` / `source` / `.` 后 cwd：正确置 null。
- `2>&1` 被当成文件写入：否。`2>&1`、`2>&1 > out`、`> out 2>&1` 均正确；pwsh `2>&1` 同样，`2>`/`*>` 正确为 WRITE。
- `find -exec` 被解析成命令：否。`find . -exec echo {} \;` → `FIND_EXEC` UNKNOWN；`-delete` 正确。
- 解释器 `-c`/`-e` 漏检：否。`python3 -u -c`、`/usr/bin/python3 -c`、`bash -c`、`sh -c`、`node -e` 均 → `INTERPRETER_CODE`；`eval` 无参数 → `EVAL`。
- `$V` 含 glob 时未展开：否。未加引号 `cat $V`（V=`*.txt`）→ pattern/possible。
- pwsh `env:` 解析：正确。`$env:USERPROFILE`、`$ENV:` 大小写不敏感、`${env:…}`、`$env:HOME` 回退查找、`$v` vs 快照 `V` 大小写敏感均正确。
- pwsh `Set-Location -Path` / 管道内 `Set-Location` / `-WhatIf`：正确。
- UNC/盘符/根路径：基本正确。`\\server\share\file.txt`、`\\server\share\`、`\Windows\file.txt`、`C:\`、`D:\x.txt` 均正确；唯一例外是裸 `\\server`（P1-2）。
- CRLF/Tab span（ASCII）：正确。
- `isInsideWorkspace` 的 `||`/`&&` 优先级：检查过 `resolve.ts:306-313`，括号语义正确，无缺陷。

## 五、独立性声明

我与 T003–T012 的任何施工会话无关，本次审查首次阅读 `src/parsers/bash.ts`、`src/parsers/powershell.ts`、`src/paths/resolve.ts`、`src/paths/variables.ts` 四文件（及为确认分层责任而只读的 `analyze.ts`、`rules/bash.ts`、`rules/powershell.ts` 片段）。未写、未改任何工作区文件；探针脚本只放在 `/tmp`；唯一的环境改动是 `npm ci` 安装依赖（`git status` 干净）。所有发现均有复现输入与实际输出为证，未凭代码阅读推断定级。

**建议的修复分派（按根因）**：P0-1、P1-2、P1-6 → T005-FIX；P0-2 → T003/T004-FIX；P0-3、P0-4、P0-5、P1-7 → T006/T008-FIX；P1-1、P1-4、P2-5、P2-7、P2-8 → T003-FIX；P1-3、P2-4 → T004/T007-FIX；P2-1、P2-2、P2-3 与 P0-1 同批修。
