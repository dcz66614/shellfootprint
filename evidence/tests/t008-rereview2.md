# P036 T008 复审报告（rereview2，独立会话，与施工员/修复员隔离）

- **审查对象：** `~/workspace/projects/P036-shellfootprint-t008`，分支 `t008`，base `562b1c3`，未提交
- **审查结论：FIX VERIFIED** — F-04 残留、N-01、N-02、N-03 全部 VERIFIED；F-01/F-02/F-03/F-05/F-06/F-07/F-08 回归全过。新发现 N-04（P2，残留 fail-open，已披露）、N-05（备注，fail-closed 方向，已披露），均不推翻本轮结论，建议 FIX3 跟进。
- **复审员验收命令（全部亲自在 worktree 内跑过，非修复员日志）：**
  - `npm run test:report` — **181/181 通过**（rereview 时 139，+42 全为 FIX2 新增）
  - `npm run verify:oracle` — **1277 checks, 0 failures, PASS**（60 fixtures，37 COMPLETE / 21 PARTIAL / 2 PARSE_ERROR）
  - `npm run typecheck` — **exit 0**
  - `npm test`（全量回归）— **709/709 通过，15 文件**（rereview 时 667/667；+42 全为 FIX2 新增，无回归）
- **临时探针说明：** 复审中为逐条核实，在 `tests/report/` 下建过 1 个临时 `_rereview2_tmp.test.ts`（**82 个探针断言，82/82 通过**），跑完即删；`git status` 已核对与复审前一致（仅 `package.json`、`src/core/types.ts` 两处 tracked 修改，其余为 T008 自有新增文件）。

## 逐条核实

### F-04 残留 + N-02（P2，未建模结构内伪装 cd）— VERIFIED

- 探针（亲自跑，29 例正例全部 → null）：`if true; then "cd" ./sub; fi`、`… \cd …`、`… eval "cd ./sub"; fi`、`… command cd …`、`… builtin cd …`、`'cd'`、`$'cd'`、`command -- cd`、`source`、`.`、`eval cd`、`time cd`、cd 作 if 条件、elif、嵌套 if、while/until/for/select 引号 cd、case（含 `(y)` 括号模式）、brace-group、函数引号 cd、`! cd`、`x=1 cd`、`$(echo hi)` 作语句、裸 `cd`、绝对 `cd` 全部 → null。
- 误报已消除（亲自跑，22 例反例全部保持输入 cwd）：`if true; then echo cd; fi`（FIX1 的误报已修）、`echo "cd ./sub"`、注释里的 cd、for-list 里的 `cd`、case 模式里的 `cd`、`x=cd` 赋值、`(cd ./sub)`、`echo $(cd ./sub)`、`command -v cd`、`coproc cd`、heredoc 体内 cd、无 cd 的 if/while/for/case/brace-group/函数全部保持输入 cwd；`(cd ./sub)` 与 `echo $(cd ./sub)` 顶层对照仍正确；`cd ./sub; if…echo hi…` 仍得 sub；`if…cd…; fi; cd /abs` 仍重置为 `/abs`。
- **对“两层做法”偏离的判定：成立。** FIX2 未按复审字面建议做纯 nodeType“一律判 null”（那会与“无 cd 的 if 保持原 cwd”这一必过探针冲突），而是 nodeType 定性（仅 `if_statement`/`function_definition`/`while_statement`/`for_statement`/`case_statement`/`compound_statement`/`negated_command` 进入候选；subshell/command/process substitution 排除）+ 归一化命令位置扫描定量。扫描不再是 FIX1 的“去引号段后裸词匹配”：它是命令位置感知的（`echo cd`、注释、for-list、case 模式、heredoc 体、子 shell/替换体内均不计数），且命令名经同一归一化（去引号/反斜杠、`command`/`builtin`/`time` 前缀剥离、`-v` 类标志阻断剥离）。探针证明它既满足“不要再靠词法扫描找 cd 这个词”的实质要求，又保住了全部无 cd 用例。无漏报/误报反例（本轮探针范围内；残留见 N-04）。

### N-01（P2，顶层伪装 cd）— VERIFIED

- 探针（亲自跑，18 例）：`"cd" ./sub`、`\cd ./sub`、`command cd ./sub`、`builtin cd ./sub`、`command "cd"`、`command -p cd`、`command -- cd`、`builtin -p cd`、`'cd' ./sub` 全部 → `…/sub`；`"eval"`/`\eval`/`command eval`（`"cd ./sub"` 作参数）→ null；`"."`/`command source` → null；`command cd`（裸）→ null；`command -v`/`command -V`/`CD` 全部保持输入 cwd。`resolveBashCommandName` 的剥离逻辑与片段扫描共用同一归一化，顶层与结构内行为一致（除 N-04 的 `time` 顶层例外）。

### N-03（备注，ADR-002 小标题计数）— VERIFIED

- 小标题已订正为 Interpreter **(10)**、Redirection **(4)**、Unresolved-variable **(3)**，与实际清单逐项核对一致：Interpreter 5 个 fixture × e+u = 10 项；Redirection SF-B-13 e1/e2、SF-B-14 e1、SF-B-15 e3 = 4 项；Unresolved-variable SF-U-07 u0、SF-U-08 u0、SF-U-08 e1 = 3 项。分项合计 10+4+4+3+2+1 = 24，与 15/111 + 9/24 总数一致。
- 残留小瑕疵（不记 finding）：命令替换分组引文的残缺括号仍在（“dynamic( and …”，ADR-002 第 55 行），rereview 已指出，本轮未修；仅排版，不影响内容。

### 回归确认：F-01、F-02、F-03、F-05、F-06、F-07、F-08 — 全部 VERIFIED

- **F-01：** 探针 `cd ./sub & cat ./x`、`cd ./sub &` → 输入 cwd；`cd ./sub; cat ./x` → sub。套件内原 pin 仍在。
- **F-02：** 探针 pwsh `if ($true) { Set-Location .\sub }` → null；顶层 `Set-Location .\sub` 仍正确应用。
- **F-03：** ADR-002 计数已独立复核（见 N-03）；`oracle.test.ts` 仍为 pinned 结构字段比对，全量 60 fixtures 通过（verify:oracle 1277/0）。
- **F-05：** 探针：手工剥离镜像 counterpart 的单边 PARTIAL 报告 → `validateReport` 违规 > 0；`buildReport` 自身镜像后 `validateReport == []`。
- **F-06：** 探针：`deriveStatus({isParseError:false, unknowns:[{reasonCode:"PARSE_ERROR"}], effects:[]})` → PARSE_ERROR；未列入表的 `NOPE_XYZ` → PARTIAL_UNKNOWN。
- **F-07：** 探针：`cat $UNSET_VAR/file.txt`（无引号）→ limitations 无 F-11；`cat "$UNSET_VAR/file.txt"`（有引号）→ F-11 出现。
- **F-08：** 探针：`wholeCommandSpan("echo héllo")` → endColumn 10；`"echo 😀"` → endColumn 6。
- 全量回归 709/709（+42 全为 FIX2 新增测试）无破坏。

## 另查

- **新 fail-open / 新误报：** 除 N-04（已披露的残留）外未发现漏报效果/未知、误标 COMPLETE 或新的不应 null 判 null；60 条 Oracle 全量结构比对仍通过。
- **FIX2 自述已知局限，逐项核实属实：**
  - 顶层 `time cd ./sub` 未动 → 亲自跑：cwd = 输入值（见 N-04）。
  - 顶层 `/usr/bin/cd ./sub` 未动 → 亲自跑：cwd = `…/sub`（沿用旧 `baseName` 行为；见 N-04）。
  - 未调用的函数定义仍判 null → 亲自跑：`f() { cd ./sub; }`（无 `; f`）→ null（见 N-05）。
  - `coproc cd` 不判 null → 亲自跑：顶层与 if 内均为输入 cwd。
- **静态约束：** 新/改文件（`src/core/analyze.ts`、`tests/report/analyze.test.ts`、ADR-002）无 `child_process`/`spawn`/`process.env`（仅 analyze.ts 头注释提及一次）/`eval(`/`fetch(` 调用；`https://example.test` 只出现在测试命令字符串内（被分析文本，非请求）；`src/core` 无 `node:fs`。
- **禁碰文件：** `git diff 562b1c3 --name-only` 仍只列 `package.json`（仅加 `test:report` 一行）与 `src/core/types.ts`（仅 ADR-001 的 async 签名），与 T008 施工轮一致；parser、paths、rules、fixtures、`evidence/s0/`、`package-lock.json` 零改动。FIX2 改动的文件均在 T008 自有范围内（`src/core/analyze.ts`、tests/report、ADR-002 小标题）。

## 新发现的问题

### N-04（P2）— 残留：顶层 `time cd` 与 `/usr/bin/cd` 的 cwd 推导仍错，与结构内行为不对称（FIX2 已自述“未动”，非新漏网）

- **证据（亲自跑）：**
  - `time cd ./sub`（顶层）→ 输入 cwd，应为 `…/sub`：`time` 是 shell 关键字，`cd` 确在当前 shell 执行。结构内同一写法 `if true; then time cd ./sub; fi` → null（片段扫描会剥 `time` 前缀），顶层 `resolveBashCommandName` 不剥 `time`，故漏网。属 N-01 同类 fail-open，但范围窄于 N-01（仅 `time` 前缀一种），且 FIX2 已在自述局限中披露。
  - `/usr/bin/cd ./sub`（顶层）→ `…/sub`，应为输入 cwd：外部 `cd` 在子进程执行，不可能移动父 shell cwd；旧 `baseName` 把路径剥掉后误认内建。结构内 `if true; then /usr/bin/cd ./sub; fi` → 输入 cwd（片段扫描只认裸 `cd`），与顶层不对称。属施工轮既有行为（R1 代码已有 `baseName`），FIX2 未动且已披露。
- **修复方向（建议 FIX3）：** 顶层命令名解析与片段扫描共用前缀剥离（含 `time`）；`cd` 的身份判定应在 `baseName` 之前区分内建路径——带 `/` 的命令词不是内建 `cd`（除非词本身就是 `cd`），或至少 `/usr/bin/cd` 不应用。

### N-05（备注）— 未调用的函数定义仍判 null：fail-closed 方向的过度保守（FIX2 已自述）

- **证据（亲自跑）：** `f() { cd ./sub; }`（定义后无调用）→ null；真实最终 cwd 可证明是输入值。`unknownMayContainCurrentShellCd` 只看定义文本，不看定义后有无调用。方向是 fail-closed（宁可报不确定也不错标），且定义后调用是常见写法，接受为已知局限；若 FIX3 要修，需扫描定义后同级作用域内有无同名调用事件。

## 复审结论

**FIX VERIFIED。** F-04 残留、N-01、N-02、N-03 全部 VERIFIED（82 个独立探针全过 + 四项验收全绿）；F-01/F-02/F-03/F-05/F-06/F-07/F-08 回归无破坏。两层做法（nodeType 定性 + 归一化命令位置扫描定量）对复审建议的偏离成立。N-04/N-05 为已披露的残留局限，建议 FIX3 跟进，不阻塞本轮合并。
