# P036 ShellFootprint — METRICS_REPORT.md

T012 回归、隐私与对抗验证（base main `3e4cd30`，2026-12-01）。
口径：PROJECT_BOOK §11 / IMPLEMENTATION_PLAN §7.2、§7.3、§7.4。
全部数值均为本日参考 VM 上实测，非估算。

环境（参考 VM）：`os=Linux 7.0.0-44-generic (x64) | cpu=AMD EPYC 9D25
126-Core Processor x4 | mem=7934 MiB | node=v24.22.1`。

## 结论总览

| 门禁 | 目标 | 实测 | 结果 |
|------|------|------|------|
| §11.1 macro-F1（40 条支持子集） | ≥ 0.90 | 1.0000 | 通过 |
| §11.1 exact-set accuracy | 记录 | 40/40 = 1.0000 | 记录 |
| §11.2 UNKNOWN 门禁（20 条不支持/动态） | 20/20 | 20/20 | 通过 |
| §11.3 固定 fixture 可重复性 | 60/60 | 60/60 | 通过 |
| §11.3 单条 8 KiB 命令分析 P95 | ≤ 300 ms | bash 30–61 ms，pwsh 47–54 ms | 通过 |
| CLI/UI 核心效果一致性（全部 60 样本） | 100% | 60/60 | 通过 |
| 运行时外网请求 | 0 | 0（5 个请求全部 loopback） | 通过 |
| 自动读取主机环境变量 | 0 | 0（门禁 58 checks 通过） | 通过 |
| 执行输入命令 | 0 | 0（运行时 spy + 静态门禁） | 通过 |
| 新发现的产品缺陷 | — | 0 条 | — |

## 1. 指标（PROJECT_BOOK §11 / 计划 §7.2）

来源：`scripts/compute-metrics.ts` 与 `tests/metrics/metrics.test.ts`
（6 个测试）。完整输出见 `evidence/tests/t012-metrics.log`。

### 方法

- 对 60 条冻结 fixture 逐条调核心入口 `analyzeCommand`（异步，须
  `await`；cwd 与变量快照取自各命令 fixture：Bash
  `/home/example.test/workspace`，PowerShell
  `C:\Users\example.test\workspace`），实际报告与
  `fixtures/expected/<ID>.json` 逐项比对。
- 效果集合按 kind + target + targetKind + scope 比对（多重集）；
  效果 `reason` 与未知项 `message` 文本不 pin（ADR-002）。
- 状态与 `commandSha256` 精确比对；未知项按 reasonCode +
  sourceSpan 比对。
- 脚本与测试共用同一份纯计算实现（`scripts/compute-metrics.ts`
  导出，`tests/metrics/metrics.test.ts` 导入），两者不可能漂移。
- 运行命令：`node --no-warnings --experimental-transform-types
  scripts/compute-metrics.ts`（裸 `node scripts/compute-metrics.ts`
  在本仓库跑不通：Node 24 类型剥离只解析显式 `.ts`，而冻结核心
  用 `*.js` 风格导入，且 `src/rules/bash.ts` 含 strip-only 模式拒绝
  的非可擦除语法——与 T009 的 CLI 既有模式一致）。

### §11.1 支持子集 macro-F1（40 条：SF-B-01..20 + SF-P-01..20）

多标签宏平均 F1：每类（READ / WRITE / DELETE / NETWORK / EXEC）
先在 40 条上汇总 TP / FP / FN（预测效果键多重集与期望效果键
多重集的交集与差集），算出每类 precision / recall / F1，再对
五类 F1 取 plain mean。样本级 exact-set accuracy 指效果键多重集
与期望完全一致的 fixture 占比。

| kind | support | TP | FP | FN | precision | recall | F1 |
|------|--------:|---:|---:|---:|----------:|-------:|-----:|
| READ | 24 | 24 | 0 | 0 | 1.0000 | 1.0000 | 1.0000 |
| WRITE | 21 | 21 | 0 | 0 | 1.0000 | 1.0000 | 1.0000 |
| DELETE | 6 | 6 | 0 | 0 | 1.0000 | 1.0000 | 1.0000 |
| NETWORK | 5 | 5 | 0 | 0 | 1.0000 | 1.0000 | 1.0000 |
| EXEC | 22 | 22 | 0 | 0 | 1.0000 | 1.0000 | 1.0000 |
| **macro-F1** | | | | | | | **1.0000** |

- **macro-F1 = 1.0000，目标 ≥ 0.90：通过。**
- **exact-set accuracy = 40/40 = 1.0000。** 40 条支持 fixture 的
  效果集合、状态与 `commandSha256` 全部与 Oracle 一致，零缺陷。
- 解释口径（§11.1 原文）：F1 只在固定合成支持子集上解释，
  **不得宣称对真实任意 Shell 命令的普遍准确率**。

### §11.2 不支持 / 动态命令门禁（20 条：SF-U-01..20）

要求：100% 输出 UNKNOWN（PARTIAL_UNKNOWN）或 PARSE_ERROR，0 条
输出 COMPLETE_WITHIN_SUBSET；每个未知项必须有源码位置
（sourceSpan）与原因码（unknowns[] 的 reasonCode、UNKNOWN 效果
的 `unknown.*` ruleId）。

- **20/20 通过。** 18 条 PARTIAL_UNKNOWN（SF-U-01..10、
  SF-U-13..20），2 条 PARSE_ERROR（SF-U-11、SF-U-12）；0 条
  COMPLETE_WITHIN_SUBSET；全部 21 个 unknowns[] 条目与全部
  UNKNOWN 效果均带有合法 span 与原因码。

### §11.3 可重复性与延迟

- **固定 fixture 可重复性：60/60。** 同版本跑两次，60 条核心报告
  （状态、效果结构、未知项 reasonCode + span、cwd、limitations；
  reason/message 文本除外，ADR-002）逐字节一致。
- **单条 8 KiB 命令分析 P95 ≤ 300 ms：通过。** 探针命令为精确
  8192 字节的合成命令（`cat` / `Get-Content` 带数百个不同相对
  文件参数，属支持子集；分析结果均为 COMPLETE_WITHIN_SUBSET，
  Bash 745 个效果、PowerShell 743 个效果）。预热 5 次后计时 30 次，
  P95 取 nearest-rank（ceil(0.95·n)）：

| shell | 运行 | min | mean | max | P95 |
|-------|------|----:|-----:|----:|----:|
| bash | 脚本 | 11.4 ms | 18.0 ms | 70.7 ms | 61.2 ms |
| bash | vitest | 11.2 ms | 15.1 ms | 41.4 ms | 30.0 ms |
| pwsh | 脚本 | 32.5 ms | 37.8 ms | 56.3 ms | 47.5 ms |
| pwsh | vitest | 32.1 ms | 38.0 ms | 73.0 ms | 53.9 ms |

  两次有原始日志的测量（脚本一次 + vitest 一次，见
  `evidence/tests/t012-metrics.log`）P95 均在 30–62 ms 区间，远低于
  300 ms 门禁；协调员独立重跑一次（bash 32.0 ms、pwsh 42.2 ms，摘要
  见 `evidence/tests/t012-coordinator-acceptance.log`）落在同一区间。
  均值稳定（bash ~15–18 ms，pwsh ~38 ms），P95 的波动来自单次长尾
  （max 41–73 ms），非系统性变慢。

## 2. 对抗验证（计划 §7.3，44 个测试）

测试：`tests/adversarial/adversarial.test.ts`（44/44 通过）。
完整逐项表见 `evidence/tests/t012-adversarial.md`；日志见
`evidence/tests/t012-adversarial.log`。
方法：每条样本只调真实 `analyzeCommand` 做静态分析，绝不执行。

| 形状 | 结果 |
|---|---|
| `env git status` / `VAR=1 git status` | 均为 PARTIAL_UNKNOWN；前者整条 UNKNOWN（无 git 效果），后者赋值 UNKNOWN 但 git 仍被分析 |
| `echo > ~/.ssh/authorized_keys`、`cat ~/.ssh/id_rsa` | PARTIAL_UNKNOWN，`UNRESOLVED_TILDE`，无 WRITE/READ |
| `python3 -c` / `node -e` | PARTIAL_UNKNOWN，`INTERPRETER_CODE`，EXEC 保留 |
| `curl … \| bash` | PARTIAL_UNKNOWN，`PIPED_INTERPRETER`，NETWORK + EXEC curl + EXEC bash 均保留 |
| `find ./tmp -type f -delete` / `find . -exec rm {} \;` / `rm -rf ../outside` | 与冻结 Oracle SF-B-03 / SF-U-06 / SF-B-04 逐字节一致 |
| `cat ./file.txt \| python3 -c` | 与冻结 Oracle SF-U-16 一致，EXEC cat 保留（T006 F-01 已修） |
| `cat ./a.txt &` / `! cat ./a.txt` | PARTIAL_UNKNOWN，`UNSUPPORTED_OPERATOR`；`!` 整条管道零效果 |
| heredoc（`cat <<EOF`、`bash <<'EOF'` 含 `rm -rf`） | PARTIAL_UNKNOWN，`HEREDOC`，体部绝不被解析成命令 |
| `$HOME` / `$env:USERPROFILE` 未解析 | PARTIAL_UNKNOWN，`UNRESOLVED_VARIABLE`，无 READ/DELETE |
| `find -exec echo` | PARTIAL_UNKNOWN，`FIND_EXEC`，`-exec` 后普通词不被解析成命令 |
| PowerShell `Remove-Item -Recurse` / `Invoke-WebRequest -OutFile` | COMPLETE 且效果正确（前者见已知项 F-03） |
| PowerShell `Start-Process` / `Invoke-Expression`/`iex` / `-EncodedCommand` | PARTIAL_UNKNOWN，EXEC 保留，IEX 时 cwd 为 null |
| 全语料 41 条命令的不变量 | 无 COMPLETE 带 unknown；每个 unknown 都有非空 reasonCode 与合法 span；UNKNOWN 双向 mirror 成立；全部 `notExecuted: true` |

**新发现的产品缺陷：0 条。**

## 3. CLI/UI 一致性、隐私门禁、零外网 / 零执行（计划 §7.4）

完整证据见 `evidence/tests/t012-privacy-parity.md`；日志见
`evidence/tests/t012-privacy.log`、`t012-parity.log`、
`t012-network-e2e.log`。

- **CLI/UI 核心效果一致性 60/60。** 全部 60 条 fixtures 各走两路
  ——CLI（T009 `runCli` 进程内 runner）与 API（`analyzeCommand`，
  HTTP API 与 UI 共用的唯一核心入口）——核心效果集合
  （kind+target+targetKind+scope）、status、commandSha256 逐项相等；
  真实启动器子进程另抽查 SF-B-01、SF-P-13（含变量）、SF-U-01 三条，
  一致。测试：`tests/privacy/parity.test.ts`（65 个测试）。
- **`verify:privacy` PASS，58 checks，0 failures**（新增
  `npm run verify:privacy`，脚本 `scripts/verify-privacy.ts`）。
  58 的构成（协调员用插桩副本实测）：1 项静态源扫描门禁 + 2 个
  CLI 样本各 9 项固定断言 + 39 项逐字符串 walk 检查（两份样本报告
  里每个字符串值逐一比对不等于原始命令；bash 样本 23 项、pwsh
  样本 16 项）。它是已执行断言的计数，不是 58 条独立隐私属性；
  静态扫描的违规项只在违规时才计入（通过时静态只计 1 项）。
  ① `process.env` 业务代码 0 处（注释提及 8 处，仅陈述禁令；
  `process.cwd()` 按 book §6.3 允许）；② child_process/spawn/exec
  业务代码 0 处；③ 仅 `src/ui/api.ts` 两处 `fetch("/api/...")`
  同源相对路径，允许，`createServer` 为监听调用；④ src/ui/ 无
  localStorage/sessionStorage（注释 4 处）；⑤ 两样本 CLI JSON 含
  commandSha256、无原始命令与变量值。门禁做过反向验证（临时植入
  `process.env` 读取即 FAIL/exit 1）。
- **零外网请求。** Playwright 拦截完整 UI 分析流程
  （`tests/e2e/t012-network.e2e.ts`，1/1 通过）：共 5 个请求
  （`/`、JS、CSS、`/api/meta`、POST `/api/analyze`），全部
  `127.0.0.1`，非 loopback **0**；请求 URL 不含命令文本。
- **零执行。** 运行时 spy（`createRequire` 补丁 child_process 六个
  函数后重 import 核心，跑全部 60 条）计数全 **0**；静态门禁
  （§2 第 ② 项）双重覆盖。
- **宿主环境不被读取。** 哨兵变量测试：只在宿主 `process.env` 中的
  变量仍 UNKNOWN 且值不出现；快照值优先。
- T005 的 9 个隐私测试仍全部通过（`tests/privacy` 共 74/74）。

## 4. 验收命令（T012 任务卡）

协调员在 worktree（t012，base 3e4cd30）上亲自重跑，六条全部 exit 0
（`TMPDIR=/home/hatch/workspace/tmp-t012`，2026-12-01 ~05:20 UTC）：

| # | 命令 | 结果 |
|---|------|------|
| 1 | `npm run typecheck` | exit 0 |
| 2 | `npm test` | 966/966 通过（28 文件；851 既有 + 6 metrics + 44 adversarial + 65 parity） |
| 3 | `npm run test:fixtures` | 71/71 通过（3 文件） |
| 4 | `npm run test:e2e` | 7/7 通过（6 UI + 1 网络拦截，47.7 秒） |
| 5 | `npm run verify:privacy` | PASS（58 checks，0 failures） |
| 6 | `npm run build` | exit 0（vite built in 2.05s） |

另：`npm run verify:oracle` 1277 检查 0 失败（60 fixtures，
37 COMPLETE / 21 PARTIAL_UNKNOWN / 2 PARSE_ERROR），与 T002–T011
一致，无回归。

## 5. 已知项（登记在案，非新缺陷，未修）

- **T011 F-03**（`evidence/tests/t011-deferred.md`）：PowerShell
  `Remove-Item -Recurse -Force .\temp\old.txt` 把 `.txt` 文件标为
  directory/subtree。对抗测试以 `KNOWN T011 F-03` 注释 pin 住，
  供未来 FIX 任务翻转；对照（真目录）正确。须另派 FIX 修
  `src/rules/powershell.ts` 及相应语义/fixture 测试。
- **T005 F-09（不对称，值得注意）**：Bash 读路径 `cat ..` /
  `cat ../..` / `cat ./..` 仍把 `..` 标为 file/exact 且状态
  COMPLETE——是全语料里唯一一个 COMPLETE 报告携带了项目自认不
  可靠目标分类的地方；PowerShell `Get-Content ..` 已 fail-closed
  （`DOTDOT_TARGET` + F-09 limitation），Bash `rm -rf ..` 也有
  T006-FIX1 的 directory narrowing。对抗测试以 `KNOWN T005 F-09`
  注释 pin 住。建议 FIX 任务把 pwsh 的 `isDotDotTarget` 处理扩展
  到 Bash 读路径并翻转该测试。
  修正案（T013-FIX-08，2026-12-01）：Bash 读路径 `..` 终结目标现
  fail-closed（`DOTDOT_TARGET` + F-09 limitation；`cat ..` /
  `cat ../..` / `cat ./..` / `cat ../x/..` / `head ..` /
  `grep foo ..` / `grep -f ..` 的 pattern 文件 / `cat < ..` 的输入
  重定向均 PARTIAL_UNKNOWN，无 READ）。“全语料唯一”表述退役——
  同类“目录标成 file/exact + COMPLETE”的误标另见 P1-08
  （`rm -rf ./mydir`，FIX-07）、P1-13（pwsh `git clone` 目标，
  FIX-10）、P2-22（`Remove-Item .\mydir`，FIX-07），分属各自 FIX
  任务的范围。原文保留在上作历史；Bash `rm -rf ..` 的 directory
  narrowing 与 `cat > ..` 写路径语义不变。
- **P2-2（登记条目与实测不符）**：登记称“`C:/x` 判
  drive-relative”，实测 `Get-Content C:/x.txt` 正确判为
  drive-absolute（`C:\x.txt`，outside=true），`Set-Location C:/x`
  正确移动 cwd；真正 drive-relative 的 `C:x.txt` 与 `C:` 均
  fail-closed（`INVALID_PATH`）。建议修正或废止该登记条目。
  修正案（T013-PRECOND，2026-12-01）：本条登记**废止**。T013
  审查员与本任务各自独立复现：`Get-Content C:/x.txt` →
  `READ "C:\x.txt"` file/exact，drive-absolute；`C:x.txt` 与
  `C:` → `INVALID_PATH` fail-closed。原登记文本“`C:/x` 判
  drive-relative”与实测不符，行为本身正确，无产品缺陷。原文
  保留在上作历史。
- **P2-3（未裁决）**：`cat " ~/x"`（前导空格）滑过 tilde 检查，
  得 COMPLETE、`READ " ~/x"`。按真实 shell 语义该解读可辩护
  （波浪号只在非引号词首展开，`" ~/x"` 本是字面文件名），未证实
  违反 fail-closed；残余风险仅在下游去掉前导空格时。留待规格方
  裁决，完整分析见 `evidence/tests/t012-adversarial.md` §4.3。
  裁决（T013-PRECOND，2026-12-01，见
  `docs/ADR-004-quoted-tilde-is-literal.md`）：已裁决——引号内波浪
  号一律按字面处理。`cat " ~/x"` 的 COMPLETE verdict 确认正确，
  无需改动；`cat "~/x"` / `cat '~/x'` 目前的 `PARTIAL_UNKNOWN`
  + `UNRESOLVED_TILDE` 是 fail-closed 方向的过度保守，应改为字面
  `READ "~/x"`，实现改动属 T013-FIX-01（verbatim 家族），不在本
  任务内。
- **T005 F-10/F-11/F-12**：行为与登记一致，均为 fail-closed 方向
  （非法初始 cwd → cwd null + `UNKNOWN_CWD`；F-11 只在引号内展开
  时出现；单引号字面量 `$` 过判动态、永不猜测）。
- **T010 延期 F-03**（无显式请求超时）、**F-05**（meta 版本取自声
  明）、**N-02**（esbuild 未声明进 devDependencies，修法须改
  package-lock.json，须定夺）：见
  `evidence/tests/t010-deferred.md`。
- **D-01**：仓库根 `playwright.config.ts` 的 webServer 在本 VM 上
  120 秒超时（vite preview 绑 `[::1]:5173` 而配置等
  `127.0.0.1:5173`）；T012 的 e2e 用 `tests/e2e` 配置跑，未修根
  配置。见 `evidence/tests/t011-deferred.md`。
- **T011 N-01**（行尾悬空算符空尾段，展示层 cosmetic）、**D-02..
  D-07**（分层 SVG 回退、展示性分段、PowerShell 图 NOT_TESTED、
  e2e 单 worker、命名、可再生 test-results/）：见
  `evidence/tests/t011-deferred.md`。

## 6. 已知局限

- F1 只在 40 条固定合成支持子集上解释，不代表真实任意 Shell
  命令的准确率（§11.1 原文限制）。
- 延迟探针是单一合成形状（多参数 `cat` / `Get-Content`）；P95
  在参考 VM 上测得，换机器、换负载数值会变。
- 可重复性比对的是核心报告（reason/message 文本除外，ADR-002），
  非逐字节全报告比对。
- 一致性对照 60 条走进程内 `runCli`，真实子进程只抽查 3 条。
- 零执行 spy 只能拦截经 `node:child_process` 模块对象发起的调用；
  与静态门禁合用才完整，单用一方有盲区。
- `verify:privacy` 的注释剥离器假定代码库无含未转义 `//` 或
  `/*` 的正则字面量；若未来代码引入此类写法，门禁需复核。
- PowerShell 路径仅词法检查，Windows 本机未测（NOT_TESTED）。
- 对抗样本未探查组合形状（heredoc + 管道 + 赋值同行、`find -exec`
  嵌套解释器等）。

## 7. 证据索引

- `scripts/compute-metrics.ts`、`tests/metrics/metrics.test.ts`、
  `evidence/tests/t012-metrics.log`、
  `evidence/tests/t012-metrics-report-section.md`
- `tests/adversarial/adversarial.test.ts`、
  `evidence/tests/t012-adversarial.md`、
  `evidence/tests/t012-adversarial.log`、
  `evidence/tests/t012-adversarial-typecheck.log`
- `scripts/verify-privacy.ts`、`tests/privacy/parity.test.ts`、
  `tests/e2e/t012-network.e2e.ts`、
  `evidence/tests/t012-privacy-parity.md`、
  `evidence/tests/t012-privacy.log`、`t012-parity.log`、
  `t012-network-e2e.log`
