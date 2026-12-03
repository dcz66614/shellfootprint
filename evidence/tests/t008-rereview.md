# P036 T008 复审报告（rereview，独立会话，与施工员/修复员隔离）

- **审查对象：** `~/workspace/projects/P036-shellfootprint-t008`，分支 `t008`，base `562b1c3`，未提交
- **审查结论：NOT FIX VERIFIED** — F-01/F-02/F-03/F-05/F-06/F-07/F-08 共 7 项 VERIFIED；**F-04 仅部分修复（NOT FIXED）**，另有新发现 N-01（P2）、N-02（P2，与 F-04 残留同根因）、N-03（文档计数小错）
- **复审员验收命令（全部亲自在 worktree 内跑过，非修复员日志）：**
  - `npm run test:report` — **139/139 通过**（analyze.test.ts 76 + oracle.test.ts 63；R1 时 112，+27 为 FIX1 新增测试）
  - `npm run verify:oracle` — **1277 checks, 0 failures, PASS**（60 fixtures，37 COMPLETE / 21 PARTIAL / 2 PARSE_ERROR）
  - `npm run typecheck` — **exit 0**
  - `npm test`（全量回归）— **667/667 通过，15 文件**（R1 时 640/640；+27 全为 FIX1 新增，无回归）
- **临时探针说明：** 复审中为逐条核实，在 `tests/report/` 下建过 2 个临时 `_rereview_tmp*.test.ts`（共 46 个探针断言/打印），跑完即删；`git status` 已核对与复审前一致。探针结果见各条。

## 逐条核实

### F-01（P1，后台 cd）— VERIFIED

- 探针（亲自跑）：`cd ./sub & cat ./x` → cwd=输入值、status=PARTIAL_UNKNOWN；`cd ./sub &`（尾随）→ 输入 cwd；对照 `cd ./sub | cat ./x` → 输入 cwd；`cd ./sub; cat ./x` → 子目录、COMPLETE_WITHIN_SUBSET（对照正常）。
- 代码：`analyze.ts` 后置运算符循环加了 `nextIsBackground`，与 `|` 同等处理（`continue` 跳过、不应用、保持原值而非 null）。与审查修复方向一致。

### F-02（P1，pwsh 条件块 Set-Location）— VERIFIED

- 探针（亲自跑）：`if ($true) { Set-Location .\sub }`、`foreach ($x in 1) { … }`、`while ($true) { … }`、`function f { … }`、`& { … }`、`$(Set-Location .\sub)`、`if ($true) { Get-Content .\x; Set-Location .\sub }` 全部 → cwd null。顶层对照 `Set-Location .\sub` 与 `Set-Location .\sub; Get-Content .\x` 仍正确应用（未过度扩大）。
- 代码：`derivePwshFinalCwd` 的 `opaque` 已改为全部 `unmodeled || dynamic` 事件，不再是 `script-block`/`sub_expression` 白名单。

### F-03（P1，比对范围）— VERIFIED

- 测试名已改诚实：`describe("…pinned structural fields (60/60 via analyzeCommand)")`，用例名 `"fixture %s matches the frozen oracle (pinned fields)"`；头注释明写“NOT a full-field comparison”，列出 pin 字段并说明 reason/message 只断言非空。
- ADR-002（新增文件）如实披露：效果 reason **15/111**、未知 message **9/24**，含 SF-U-11（丢失“unclosed double quote”具体成因）与 SF-B-13 e2（stderr 说成 output redirection）；分项清单完整。
- **独立重算（亲自跑，全量 60 fixtures 逐项比对）：reason 15/111、message 9/24，与 ADR-002 总数完全一致**；逐条清单与 ADR-002 的分项一一对应（SF-B-04 e1、SF-B-06 e2/u0、SF-B-08 e1、SF-B-13 e1/e2、SF-B-14 e1、SF-B-15 e3、SF-B-16 e1、SF-B-20 e2、SF-U-04 e2/u0、SF-U-05 e2/u0、SF-U-07 u0、SF-U-08 e1/u0、SF-U-11 u0、SF-U-15 e2/e3/u0/u1、SF-U-16 e4/u0）。
- 引擎文案对齐记为后续 rules 任务待办（ADR-002 “Follow-up work” 5 项，按审查排序），未改 rules：`git diff` 确认 rules/parser/fixtures 零改动。

### F-04（P2，if/函数内 cd）— NOT FIXED（部分修复）

- 通过的部分（亲自跑）：`if true; then cd ./sub; fi`、`f() { cd ./sub; }; f`、`while …; do cd ./sub; done`、`for …; do cd ./sub; done`、`case …) cd ./sub;; esac`、`{ cd ./sub; }`、`if…else…` 全部 → null。审查员要求不改的两处保持正确：`(cd ./sub)` 与 `echo $(cd ./sub)` → 输入 cwd；无 cd 的对照（`if true; then echo hi; fi`、`for…echo hi`、`while…echo hi`、`case…echo hi`、`{ echo hi; }`、`echo abcd`）全部保持输入 cwd，无过度扩大。
- **未修的残留（见新发现 N-02）：** 修复用的是词法扫描（`unknownMayContainCurrentShellCd`：去引号段后按空白/`;|&(){}` 分词找 `cd`），而非审查建议的“nodeType 为可在当前 shell 执行的未建模节点即判 null”。伪装写法的 `cd` 会漏网（探针证据见 N-02），同类缺陷未闭合。

### F-05（P2，validateReport）— VERIFIED

- 代码：PARTIAL 分支已改为 `!hasUnknownEffect || unknowns.length === 0` 即报错（两者缺一不可），且下方的逐项 span 镜像检查对全部非 PARSE_ERROR 状态运行。
- 探针（亲自跑，手工构造单边报告）：只有 unknowns、无 UNKNOWN 效果 → 违规 >0；只有 UNKNOWN 效果、无 unknowns → 违规 >0；`buildReport` 自身镜像后仍 `validateReport == []`。

### F-06（P2，状态表）— VERIFIED

- 代码：`deriveStatus` 先查 `statusForUnknownReason`（查 `UNKNOWN_REASON_STATUS_TABLE`），PARSE_ERROR 原因码无标志位时仍出 PARSE_ERROR；`buildReport` 的 `isParseErrorReport` 同样按原因码判定，避免带效果的 PARSE_ERROR 报告。
- 探针（亲自跑）：`deriveStatus({isParseError:false, unknowns:[{reasonCode:"PARSE_ERROR"}]})` → PARSE_ERROR；未列入表的 `NOPE_XYZ` → PARTIAL_UNKNOWN（fail-closed 默认）。

### F-07（P2，F-11 触发）— VERIFIED

- 探针（亲自跑）：`cat $UNSET_VAR/file.txt`（无引号）→ limitations 只有 standing disclaimer，无“quote-blind”；`cat "$UNSET_VAR/file.txt"`（有引号）→ F-11 文本出现。代码：仅当 `DYNAMIC_EXPRESSION` 或展开类 unknown 的 span 覆盖引号字符时写 F-11，与审查修复方向一致。

### F-08（P2，span 列）— VERIFIED

- 探针（亲自跑）：`wholeCommandSpan("echo héllo")` → endByte 11、endColumn 10；`"echo 😀"` → endByte 9、endColumn 6（按码点计）；多行 `"echo héllo\necho wörld"` → endRow 1、endColumn 10。endByte 仍为字节数。代码改为 `for (const ch of command)` 按码点循环。

## 新发现的问题

### N-01（P2）— 顶层伪装写法的 `cd` 不被识别，cwd 错标为输入值（fail-open）

- **位置：** `src/core/analyze.ts`（`deriveBashFinalCwd` 的命令名比较：`baseName(event.name)` 后直接比 `"cd"`，不去引号/反斜杠、不拆 `command`/`builtin` 前缀）
- **证据（亲自跑的探针，cwd 均为输入值 `/home/example.test/workspace`，应为 `…/sub`）：**
  - `"cd" ./sub` → cwd 输入值，status PARTIAL_UNKNOWN
  - `\cd ./sub` → cwd 输入值，status PARTIAL_UNKNOWN
  - `command cd ./sub` → cwd 输入值，status PARTIAL_UNKNOWN
  - 对照：`eval "cd ./sub"`（顶层）→ null，正确。
- **为什么错：** Bash 里引号/反斜杠包裹的命令名与 `command` 前缀仍执行内建 `cd`，确实移动父 shell cwd；报告却声称 cwd 未变。状态已是 PARTIAL_UNKNOWN，但 cwd claim 本身是 fail-open 方向。属施工轮既有缺口（非修复轮引入），在“新 fail-open”排查中发现。
- **修复方向：** 命令名比较前归一化：去一层引号/反斜杠转义，并剥离 `command`/`builtin` 前缀后再比对 `cd`/`eval`/`source`/`.`。

### N-02（P2）— F-04 残留：未建模结构内的伪装 `cd` 仍漏网（fail-open）；词法扫描同时存在反向过度触发

- **位置：** `src/core/analyze.ts`（`unknownMayContainCurrentShellCd`）
- **证据（亲自跑的探针，cwd 均为输入值，应为 null）：**
  - `if true; then "cd" ./sub; fi` → 输入 cwd（引号段被扫描的去引号正则整段删掉）
  - `if true; then \cd ./sub; fi` → 输入 cwd（`\cd` 分词后 ≠ `cd`）
  - `if true; then eval "cd ./sub"; fi` → 输入 cwd（`cd` 在引号内被删；内层 eval 也不可见）
  - 对照：`if true; then command cd ./sub; fi` → null（`command` 与 `cd` 都是裸 token，扫得到）。
- **反向过度触发（fail-closed 方向，可接受，仅作记录）：** `if true; then echo cd; fi` → null——`cd` 只是 `echo` 的裸参数，根本不移动 cwd，仍被判 null。说明词法扫描既漏报又误报，不可靠。
- **修复方向（即审查 R1 原建议）：** 不再依赖词法扫描，改为按 `nodeType` 判定：`if_statement`/`function_definition`/`while`/`for`/`case`/`brace-group` 等可在当前 shell 执行的未建模节点一律判 cwd null（除已排除的 subshell / command_substitution / process_substitution）；与 N-01 的命令名归一化一并做。

### N-03（备注，文档小错）— ADR-002 分组小标题计数与所列条目不符

- “Interpreter name generalised (8)”实际列出 10 项（SF-B-06/SF-U-04/SF-U-05/SF-U-15/SF-U-16 各 e+u）；“Redirection wording (3)”实际列出 4 项（SF-B-13 e1/e2、SF-B-14 e1、SF-B-15 e3）；“Unresolved-variable message wording (2)”正文覆盖 3 项（SF-U-07 u0、SF-U-08 u0、SF-U-08 e1）。条目清单本身完整，总数 15/111 与 9/24 已独立重算无误，仅小标题数字需订正。另：命令替换分组引文排版有残缺括号（“dynamic( and …”），不影响内容。

## 另查

- **新 fail-open：** 除 N-01/N-02（cwd 错标）外未发现漏报效果/未知、误标 COMPLETE 的情况；60 条 Oracle 全量结构比对仍通过。
- **回归：** `npm test` 667/667（R1 时 640/640，+27 全为 FIX1 新增测试）；`verify:oracle` 1277/0；`typecheck` exit 0。
- **静态约束：** 新/改文件（`src/core/analyze.ts`、`src/core/report.ts`、`tests/report/*.ts`、ADR-002）无 `child_process`/`spawn`/`process.env`（仅 analyze.ts 头注释提及一次）/`eval(`/`fetch(` 调用；`src/core` 无 `node:fs`（仅测试读 fixtures）；唯一 `node:crypto` 为 SHA-256。
- **禁碰文件：** `git diff 562b1c3 --name-only` 与工作区 `git diff --name-only` 均只列 `package.json`（仅加 `test:report` 一行）与 `src/core/types.ts`（仅 ADR-001 的 async 签名），与施工轮一致；parser、paths、rules、fixtures、`evidence/s0/`、`package-lock.json` 零改动。修复轮新增/改动的文件均在 T008 自有范围内（`src/core/analyze.ts`、`src/core/report.ts`、`tests/report/`、`docs/ADR-002-*`）。

## 复审结论

**NOT FIX VERIFIED。** F-01、F-02、F-03、F-05、F-06、F-07、F-08 全部 VERIFIED（均有亲自跑的探针/重算证据）；**F-04 仅部分修复**——字面用例全过，但词法扫描机制漏掉伪装写法的 `cd`（N-02），未达到审查建议的 nodeType 判定；另新发现顶层同类缺口 N-01（P2）。建议 FIX2：按 N-01/N-02 修复方向做命令名归一化 + 未建模节点按 nodeType 判 null，并订正 ADR-002 的三个分组计数（N-03），再复审。
