# T013 审查员 B 原始报告（语义规则 + UNKNOWN 聚合 + 报告面）

审查对象：`~/workspace/projects/P036-shellfootprint-t013`，main `9a7a6e0`，分支 `t013`。只读审查，未写、未改任何业务文件（`git status` 干净；为跑探针先执行了一次 `npm ci`，因 worktree 内原本无 `node_modules`，属未追踪依赖安装，不改源码）。
方法：先通读规格与全部指定源码，再读对照测试与 `fixtures/ORACLE_INDEX.md`，随后用任务指定的 CLI 探针命令亲自复现每个疑点（共约 70 条探针，bash cwd `/home/example.test/workspace`，pwsh cwd `C:\Users\example.test\workspace`）。证实了才列为 finding，证伪的记在文末。另重跑 `npm run verify:oracle`：1277 checks，0 failures。

## 1. 覆盖文件表

| 文件 | 行数 | 已读 | 关键源码行 |
|---|---|---|---|
| `src/rules/bash.ts` | 2100 | 全文 | 引擎 dispatch `baseName` :703；`handleGrep` :~1180–1230（`hasPatternFlag` :1203，`pathIndices` :1214）；`findHttpUrl` :1672，`handleCurl` :1693，`handleWget` :~1755；`handleGit` :~1830；`handleRm` `..` 覆写 :1447–1470；`handleCd` :2022 |
| `src/rules/powershell.ts` | 3183 | 全文 | `isDotDotTarget` :263；`resolveOrUnknown` :~850；`handleGetChildItem` :1123；`handleSetLocation` :1233–1255；`handleRemoveItem` :1375（`-Recurse` 分支 :~1400）；`handleGit` :1863（clone :~1930–1990）；`handleStartProcess` :1733；`previewGate` :~2500；`scanDynamicEvents` :~2650 |
| `src/core/analyze.ts` | 1218 | 全文 | `resolveBashCommandName` :256；`deriveBashFinalCwd` :801（`&&`/`||` 后 cd 不可靠 :~870）；`derivePwshFinalCwd` :944 |
| `src/core/report.ts` | 518 | 全文 | `deriveStatus` :167（PARSE_ERROR > PARTIAL_UNKNOWN > COMPLETE）；`enforceUnknownMirror` :213；`buildReport` :365（PARSE_ERROR 报告零 effects）；`validateReport` :~430；`computeLimitations` :~300 |
| `src/core/types.ts` | 130 | 全文 | 状态/效果闭集、ADR-001 异步签名 |
| `src/core/limits.ts` | 50 | 全文 | 64 KiB、32 变量、loopback |
| 规格/证据 | — | 相关章节 | `PROJECT_BOOK.md` §6.5/§6.6/§7.2/§7.3/§3.3；`IMPLEMENTATION_PLAN.md` §6 T006/T007/T008；`METRICS_REPORT.md` §5/§11；`docs/ADR-001`、`docs/ADR-002`；`fixtures/ORACLE_INDEX.md`；`tests/adversarial/adversarial.test.ts`（F-03/F-09 pin 行 :365、:378、:433）；`fixtures/expected/SF-B-04.json`、`SF-P-16.json` 抽查 |

未覆盖（不在本次任务文件清单内，仅通过探针行为侧写）：`src/parsers/` 两实现、`src/paths/`（T005）、`src/ui/`、`src/cli/`、`src/server/` —— 其中 P2-1（pwsh `--` 致 PARSE_ERROR）根因在 parser，仍列出但标注归属。

## 2. 发现清单

### P0 — 1 条

**P0-1：PowerShell `Set-Location` 目标不可解析/缺失时静默吞掉，报 COMPLETE（false-complete）**
- 位置：`src/rules/powershell.ts:1233-1255`（`handleSetLocation`）
- 规格依据：PROJECT_BOOK §6.4（`cd` 参数含未解析变量时后续相对路径 UNKNOWN，cd 本身即不可确定）、§6.6 条件 3；对照 Bash `handleCd`（`src/rules/bash.ts:2022`）对同一情形发 `UNRESOLVED_VARIABLE`/`UNKNOWN_CWD`。
- 复现输入（pwsh）：`Set-Location $env:USERPROFILE`、`Set-Location $UNSETVAR`、`Set-Location`（无参数）、`cd $env:USERPROFILE`、`Set-Location -Path $UNSETVAR`
- 实际输出（五条一致）：`status=COMPLETE_WITHIN_SUBSET`，`effects=[]`，`unknowns=[]`，`cwd=null`。即：动态 cd 被丢弃、无任何 UNKNOWN、却声称“全部已建模”。
- 影响面：报告自相矛盾（cwd=null 已承认位置不确定，状态却说完整）；凡是“不可解析的 cd 为唯一/最后一个动作”的命令都会误标完整。后续相对路径仍会 fail-closed（已验证：`Set-Location $env:USERPROFILE; Get-Content .\a.txt` → PARTIAL、`UNKNOWN_CWD`），所以爆炸半径限于 cd 本身无后继路径的情形，但状态机语义已被破坏。
- 建议修复任务：FIX `src/rules/powershell.ts` 的 `handleSetLocation`：token 缺失或 `applyCd` 后 cwd 不再 known 时，按 Bash 对齐发 UNKNOWN（`UNKNOWN_CWD`，变量未解析时 `UNRESOLVED_VARIABLE`，span 取 token/命令段）；并翻转/新增 `tests/semantics/powershell.test.ts` 与对抗测试用例。

### P1 — 8 条

**P1-1：Bash `rm -r` 删除无尾斜杠的目录路径时标为 file/exact/known 且 COMPLETE**
- 位置：`src/rules/bash.ts:1447-1470`（`handleRm`；`..` 覆写只看 `argText` 含 `..`，其余走 `fileForm`）
- 规格依据：§6.5 `rm` DELETE；`-r` 语义即删除目录树。Oracle SF-B-04 只把 `..` 目标 pin 为 directory/directory/possible，普通目录路径不在覆写范围内。
- 复现：`rm -rf ./mydir`、`rm -rf ./mydir/sub`、`rm -r ./mydir` → 均为 `DELETE mydir file exact known` + `COMPLETE_WITHIN_SUBSET`。对照：`rm -rf ./dir/`（尾斜杠）正确为 directory/directory；`rmdir` 正确强制 directory。
- 影响：删除 blast radius 被低估为单个文件，而实际是一整棵树；与已登记的 T011 F-03（pwsh `-Recurse`）同根因不同壳。
- 修复：递归 `rm`/`rmdir` 目标一律 directory/directory/possible（pattern 除外），与 pwsh `-Recurse` 分支对齐；补语义测试。

**P1-2：条件链后的 `cd` 被引擎当作无条件传播，但报告 cwd=null——同一报告自相矛盾**
- 位置：`src/rules/bash.ts:2022`（`handleCd` 无条件 `applyCd`）vs `src/core/analyze.ts:801` 起（`&&`/`||` 后的 cd 使最终 cwd 不可靠）
- 规格依据：§6.4“条件分支等无法确定父 Shell 状态时，不传播不可靠的 cwd 更新”。
- 复现：`cd ./a && cd ./b && cat ./x.txt` → `READ a/b/x.txt known` + `COMPLETE`，但 `cwd=null`；`cat ./a.txt || cd ./sub; cat ./b.txt` → `READ sub/b.txt known` + `COMPLETE`，`cwd=null`。对照：`cd ./subdir && cat ./notes.txt`（SF-B-16，首个 cd 无条件）正确。
- 影响：路径的正确性依赖于前置命令成功，报告却以 known/COMPLETE 呈现；用户无法从报告内调和“cwd 未知”与“该 cwd 下的精确 READ”。注：`analyze.ts` 文件头已明文披露这一不对称（属已知设计取舍），但用户可见的报告仍是矛盾的，故列为 P1 而非 P0。
- 修复：引擎侧对 `&&`/`||`/`;` 后的 cd 按条件处理（后继路径按 cd 前 cwd 解析 + UNKNOWN，或 certainty 降为 possible）；或至少在 `computeLimitations` 中披露。

**P1-3：`grep -f/--file` 未配 `-e` 时，首个路径参数被当作 pattern：路径 READ 漏报 + 假 STDIN UNKNOWN**
- 位置：`src/rules/bash.ts:1203-1214`（`hasPatternFlag` 只认 `-e`/`--regexp`）
- 规格依据：§6.5 `grep` READ 文件参数；`-f` 的 pattern 来自文件，全部 positional 都是路径。
- 复现：`grep -f ./patterns.txt ./a.txt` → 仅 `READ patterns.txt`，外加假的 `STDIN` UNKNOWN，`./a.txt` 的 READ 被漏掉（状态 PARTIAL，靠假 UNKNOWN 撑住）。另：`grep --file=./patterns.txt ./a.txt` 还额外丢了 pattern 文件本身的 READ（`--file=` 内联值未被 `handleGrep` 读取）。
- 修复：`-f`/`--file` 同样视为 pattern 来源；`handleGrep` 读 `cls.inlineValues` 处理 `--file=` 形。

**P1-4：`curl --url <URL>` 漏报 NETWORK（报 CURL_NO_URL）**
- 位置：`src/rules/bash.ts:1672-1693`（`findHttpUrl` 只扫 positional；`--url` 已在 valueFlags 中被消费）
- 复现：`curl --url https://example.test/a` → `EXEC curl` + `UNKNOWN CURL_NO_URL`，无 NETWORK（PARTIAL，fail-closed 方向但网络效果漏报）。
- 修复：`findHttpUrl` 同时扫 `--url` 的 flag 值（含 `--url=` 内联形）。

**P1-5：`-` 作输出目标被报成文件 WRITE 且 COMPLETE（实为 stdout）**
- 位置：`src/rules/bash.ts:1731`（`curl -o`）、`:1795`（`wget -O`）
- 复现：`curl -o - https://example.test/a`、`wget -O - https://example.test/f.bin` → 均为 `WRITE - file exact known` + `COMPLETE_WITHIN_SUBSET`。对照：`tee -` 正确处理为 `STANDARD_STREAM` UNKNOWN。
- 修复：`-o`/`-O` 值为 `-` 时不产生文件 WRITE（按 stdout 处理，与 `tee -` 对齐）。

**P1-6：`curl -o` 悬空（无值）被静默丢弃，NETWORK 照报 COMPLETE**
- 位置：`src/rules/bash.ts:1693` 起（`handleCurl`）；`classifyArgs` 中无后继参数的 value flag 直接退化为普通 flag，无任何 UNKNOWN。
- 复现：`curl https://example.test/a -o` → `NETWORK` + `EXEC`，`COMPLETE`，零 UNKNOWN。真实 curl 会因 `-o` 缺参数直接报错、不发起请求，故 NETWORK 是虚构的。先例：`find` 悬空 value flag → `MISSING_OPERAND`（F-03）、`python -m` 悬空 → `PYTHON_MODULE`（F-02），本处无同等处理。
- 修复：curl/wget 的悬空 value flag（至少 `-o`/`-O`）发 `MISSING_OPERAND` UNKNOWN；建议通用于全部 value flag。

**P1-7：PowerShell `git clone` 的目标目录标为 file/exact**
- 位置：`src/rules/powershell.ts:1863` 起（`handleGit` clone 分支直接用 `resolved.targetKind/scope`）
- 复现：`git clone https://example.test/r.git` → `WRITE r file exact known COMPLETE`（派生目录亦错）；`git clone https://example.test/r.git .\dest` → `WRITE dest file exact known COMPLETE`。对照：Bash SF-B-18 pin `WRITE vendor/repo directory/directory`。
- 修复：clone 目标用 directory 形（如 Bash `directoryForm`）。另注跨 Shell 不对称：Bash 无目标 clone → `GIT_CLONE_TARGET` UNKNOWN，pwsh 从 URL 派生目录名后报 COMPLETE；派生本身符合 git 确定性行为，可接受，但 kind 标签错误须修。

**P1-8：Bash 引号/前缀修饰的命令名完全不建模，且引擎与最终 cwd 互相矛盾**
- 位置：`src/rules/bash.ts:703`（`baseName(cmd.name)`，不去引号/前缀）vs `src/core/analyze.ts:256`（`resolveBashCommandName` 会归一化）
- 复现：`"cd" ./sub && cat ./a.txt`、`command cd ./sub && cat ./a.txt`、`\cd ./sub && cat ./a.txt`、`builtin cd ./sub && cat ./a.txt` → 均为 `UNKNOWN_COMMAND`（PARTIAL）+ `READ a.txt`（按原 cwd 解析），而报告 `cwd=.../workspace/sub`。另：`time cat ./a.txt`、`"cat" ./a.txt` → `UNKNOWN_COMMAND`，READ 完全丢失。真实 shell 都会执行这些写法。
- 影响：状态为 PARTIAL 故属 fail-closed，但效果丢失 + 同一报告内 cwd 与效果目标互相矛盾（cwd 说已进 sub，READ 说还在原目录）。
- 修复：引擎复用 `analyze.ts` 的命令名归一化逻辑（去引号/转义、剥 `command`/`builtin`/`time` 前缀、拒绝 `command -v` 误认），至少覆盖 `cd` 与常用读命令。

### P2 — 7 条

**P2-1：PowerShell `--`（end-of-parameters）导致整条命令 PARSE_ERROR，全部效果丢失**
- 位置：parser（`src/parsers/powershell.ts`，本次未列入审查文件，以行为定性）。
- 复现（pwsh）：`git status --`、`Get-Content .\a.txt --`、`git diff HEAD -- .\src` → 均为 `PARSE_ERROR` 0–N、零 effects。Bash 对照：`cat -- ./a.txt` 正常 COMPLETE。
- 依据：§6.6 中 PARSE_ERROR 保留给“命令边界无法可靠恢复”的情形；`--` 是合法且可恢复的语法。方向是 fail-closed，但属于解析器过度严格。
- 修复：T004 parser 侧支持 `--` token；或规则侧降级为 PARTIAL。

**P2-2：PowerShell 管道中的 `Set-Location` 静默致 cwd=null，无 UNKNOWN 说明原因**
- 位置：`src/rules/powershell.ts:1233-1255`（`inPipeline` 分支只 `markCwdUnreliable`，不发 UNKNOWN）。对照 Bash 管道 cd 发 `PIPELINE_CD`（`bash.ts:handleCd`）。
- 复现：`Get-Content .\a.txt | Set-Location .\sub` → `COMPLETE`、`cwd=null`、`unknowns=[]`。用户只看到 cwd 为空，无从知道为什么。
- 修复：发与 Bash 对齐的管道 cd UNKNOWN。

**P2-3：`source` / `.` 未建模，所读脚本文件连 READ 都没有**
- 位置：`src/rules/bash.ts:703` 起 switch 无 `source`/`.` 分支 → `UNKNOWN_COMMAND`。
- 复现：`source ./setup.sh`、`. ./setup.sh` → PARTIAL，仅 UNKNOWN，`setup.sh` 无 READ，`cwd=null`（`analyze.ts` 对 `source`/`.` 倒是正确地把 cwd 标不可靠）。
- 修复：按脚本文件处理：READ 脚本 + UNKNOWN（其内容不分析），与 `bash script.py` 的 `SCRIPT_FILE` 模式对齐。

**P2-4：Bash 在未建模结构内丢弃静态可知的内部效果，pwsh 则保留——跨 Shell 不一致**
- 复现：Bash `if true; then cat ./a.txt; fi` → 仅 `UNMODELLED_NODE`，READ 丢失；pwsh `if ($true) { Get-Content .\a.txt }` → `READ a.txt` + `UNMODELLED_NODE`。两者均为 PARTIAL，但 Bash 少报。根因在 T003 parser（未建模节点不递归出命令事件）。
- 修复：parser 递归未建模节点内的命令事件，或在文档中登记此不对称。

**P2-5：与 §6.5 的两处偏差未立 ADR（方向均为 fail-closed，但规格符合性有缺口）**
- (a) 包安装：`npm install foo`（bash 与 pwsh 一致）→ 仅 `EXEC` + `UNKNOWN PACKAGE_INSTALL`/`NPM_COMMAND`；书 §6.5 写 install 为 NETWORK + WRITE。`bash.ts` 文件头自承此偏差并写“to be recorded in an ADR at T008”，但 `docs/` 中只有 ADR-001/002，无此 ADR。
- (b) git：Bash 仅建模 `status`/`clone`，`git diff`/`log`/`show`/`fetch`/`pull`/`push` 一律 `GIT_SUBCOMMAND` UNKNOWN；书 §6.5 写 diff/log/show 为 READ、fetch/pull/push 为 NETWORK；pwsh `handleGit` 恰恰建模了这些（`git diff HEAD` → READ `.` + EXEC，COMPLETE）。同一命令跨 Shell 结论不同。
- 修复：补 ADR（说明偏差理由）或对齐实现（二选一，不得继续无记录）。

**P2-6：`Get-ChildItem` 扩展名启发式误标（已披露，非新发现）与 `Remove-Item` 无 `-Recurse` 点状名歧义**
- 复现：`Get-ChildItem .\my.dir` → `READ my.dir file/exact/known COMPLETE`；`Get-ChildItem .\README` → `READ README/ directory`；`Get-ChildItem .\.gitignore` → `READ .gitignore/ directory`。三者全 COMPLETE。已披露：`powershell.ts` 文件头 + 报告 `limitations` 文本（已验证 `Get-ChildItem .\my.dir` 的报告确含该条 limitation），故不升级。
- 同根：`Remove-Item .\mydir`（无 `-Recurse`）→ `DELETE mydir file/exact/known COMPLETE`。点状名无从分辨文件/目录，属词法解析器固有限制；与 P1-1 的区别是此处无 `-r` 语义可强制 directory，故列 P2、建议与 F-03 家族合并登记。

**P2-7：文案/小不一致（ADR-002 后续项仍 open，另有三处新发现）**
- `curl ftp://example.test/x` → `CURL_NO_URL`（“no http(s) URL”）：URL 明明给了，只是非 http(s) scheme，原因码文案误导。
- SF-U-11 解析错误具体原因丢失（ADR-002 后续项 1，仍未修）；`rm -rf` 的 reason 写成 “rm -r”（丢 `-f`，ADR-002 已登记）。
- `Start-Process -FilePath .\setup.exe -ArgumentList '/S'` 的 EXEC target 保留原始 `.\setup.exe`，未归一化。
- `pwd`：Bash → COMPLETE 零效果；pwsh `Get-Location` → `READ .`（SF-P-18）；pwsh `pwd` 别名本身 → `UNKNOWN_COMMAND`（不在 `KNOWN_PWSH_CMDLETS` 别名表内）。跨 Shell 不一致。

## 3. 已知登记项核对表

| 登记项 | 结论 | 复现证据 |
|---|---|---|
| T011 F-03：pwsh `Remove-Item -Recurse` 把有扩展名的 `.txt` 标为 directory/subtree | **属实，仍在** | `Remove-Item -Recurse -Force .\temp\old.txt` → `COMPLETE`，`DELETE temp\old.txt directory/directory/possible`。去 `-Force`、改 `-LiteralPath` 均同。登记文本与实测一致；对抗测试 `:378` 有 pin。 |
| T005 F-09 不对称：Bash 读路径 `cat ..` 仍标 file/exact 且 COMPLETE，全语料唯一 | **属实，仍在；但“唯一”表述已不准确** | `cat ..`、`cat ../..`、`cat ./..` → 均为 `COMPLETE`，`READ .. file/exact/known`。pwsh 对照 `Get-Content ..` → `PARTIAL` + `DOTDOT_TARGET`。但同类“目录标成 file/exact + COMPLETE”的误标现已另见三处（P1-1 `rm -rf ./mydir`、P1-7 pwsh `git clone` 目标、P2-6 `Remove-Item .\mydir`），“全语料唯一”只对 `..` 终结路径本身成立，不宜再作为家族性表述。 |
| SF-U-16 的 EXEC cat（T006 F-01 修复后） | **已修复，属实** | `cat ./file.txt \| python3 -c "import sys"` → `READ file.txt` + `EXEC cat` + `EXEC python3` + `UNKNOWN INTERPRETER_CODE`，`PARTIAL_UNKNOWN`。 |

## 4. 证伪的疑点清单（亲自探针后排除）

- `cd /tmp && cat ./a.txt` 报 `READ ../../../tmp/a.txt`：非错，是约定的 displayTarget。
- `python3 -c`（无代码参数）：非 COMPLETE，parser 发动态事件 → `INTERPRETER_CODE` + PARTIAL。`bash -c`、`eval`（裸）同理 PARTIAL。
- Heredoc 体部被解析成命令：否。`bash <<'EOF'` + `rm -rf ./tmp` 体部 → 仅 `EXEC bash` + `INTERACTIVE_SHELL` + `HEREDOC`，无 DELETE。
- 子 Shell 内 `cd` 泄漏到父级：否。`echo $(cd ./sub)`、`x=$(cd ./sub); cat ./a.txt` 均按原 cwd 解析，cwd 不变；`(cd ./sub; cat ./b.txt)` 内层效果被整体 UNKNOWN 覆盖。
- `curl | bash` / `eval` / `powershell -EncodedCommand` / `-Command` / `-File` / `Invoke-Expression` 漏 UNKNOWN：否，全部 PARTIAL 且 EXEC 保留。
- UNKNOWN 镜像破裂：未发现。约 70 条探针中，每个 PARTIAL 都有 ≥1 UNKNOWN effect 与 ≥1 unknowns 条目；无 COMPLETE 带 unknown；两个 PARSE_ERROR 均零 effects。`deriveStatus`（`report.ts:167`）与 `enforceUnknownMirror`（`:213`）实现与行为一致。
- 效果去重丢效果：未发现。`cat ./a.txt ./a.txt` 保留两个 READ；`cat ./a.txt; cat ./a.txt` 保留两个 READ + 两个 EXEC。
- reason/message 被 UI/CLI 当精确文本误用（ADR-002）：未发现。
- 空命令/空白命令报 COMPLETE：属实但可辩护（零效果、无未知成分），不列 finding。
- `grep -f ./p.txt`（无路径）：`STDIN` UNKNOWN 正确；`cat ./a.txt | grep -f ./p.txt` 的 STDIN UNKNOWN 亦正确——P1-3 的缺陷只在带路径参数时触发。
- `rm -rf /`：正确标 directory/directory。

## 5. 独立性声明

我是 T013-B 独立审查员，与 T003–T012 的全部施工会话无关；本次审查首次阅读上述文件。审查全程只读：未写、未改任何源码、测试、fixture 或文档；唯一写盘的是 `/tmp` 下的探针脚本与探针输入，以及 `npm ci` 安装的未追踪依赖。全部 finding 均有本轮亲自跑出的 CLI 复现输出为证，未采信任何施工方自述。

**总评：** 聚合层（`report.ts` 状态推导与 UNKNOWN 镜像、`analyze.ts` 最终 cwd 的 fail-closed 方向）实现扎实，60 条 Oracle 全过（`verify:oracle` 1277 checks 0 failures，本轮重跑确认）。真正的缺口集中在规则层：1 条 P0（pwsh 不可解析 `Set-Location` 误标 COMPLETE）必须修；8 条 P1 均已复现，建议 T014 前至少修 P0 与 P1-1/P1-2/P1-7（均为 COMPLETE 状态下的效果误判，最贴近 false-complete 定义）。
