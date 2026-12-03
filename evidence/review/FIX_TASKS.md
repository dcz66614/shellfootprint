# P036 T013 — P0/P1 新修复任务记录（FIX_TASKS）

候选 commit：`9a7a6e0`。本文件只建任务、不修代码。每个任务须走“施工 → 独立审查 → 修复 → 复审 → 重跑验收 → 合并”的流程（与 T003–T012 相同）；修复后须重跑全量测试 + `npm run verify:oracle` + 对抗测试，翻转相关 pin。T014 须先完成全部 15 个任务的验收与回归，再冻结发布。

| 任务 | 严重度 | 包条目 | 根因文件 | 验收要点 |
|---|---|---|---|---|
| T013-FIX-01 | P0 | P0-01（+P2-01/02/03 verbatim 家族） | `src/parsers/bash.ts`、`src/paths/variables.ts`、`src/paths/resolve.ts` | `cat '$DIR/x'`（`--var DIR=sub`）不再报 `READ "sub/x"`；`cd '$D'` 不移动 cwd；引号内 glob/tilde/转义按字面处理；pwsh 的 `LITERAL_DOLLAR` 行为对齐；补回归样本 |
| T013-FIX-02 | P0 | P0-02 | `src/parsers/bash.ts`、`src/parsers/powershell.ts` | span 按 UTF-8 字节重算；`cat café.txt` → `READ "café.txt" @4-13`；补非 ASCII fixture（é/CJK/emoji 各一，含“非 ASCII 后接第二命令”）；`fixtures-schema` 的 span 反查对非 ASCII 生效 |
| T013-FIX-03 | P0 | P0-03 | `src/rules/bash.ts`、`src/core/analyze.ts`、`src/paths/resolve.ts` | `&&`/`||`/`&` 后的 `cd` 不解析后续相对路径为已知；后台 `cd` 不应用；报告不再出现 known 路径 + `cwd=null` 的自相矛盾；补回归样本 |
| T013-FIX-04 | P0 + P1 | P0-04、P1-05（+P2-09） | `src/rules/bash.ts` | 引擎复用 `analyze.ts` 的 `resolveBashCommandName`（N-01 引号归一化 + N-04 斜杠守卫）；`/usr/bin/cd` 不应用；`builtin`/`"cd"`/`\cd`/`command`/`time` 前缀与引号命令名两层判定一致 |
| T013-FIX-05 | P0 | P0-05 | `src/rules/bash.ts` | `&>`/`&>>` 判为 WRITE；`2>`/`2>>`/`>|` 保持 WRITE；`2>&1` 保持无 WRITE；补回归样本 |
| T013-FIX-06 | P0 | P0-06（+P2-18） | `src/rules/powershell.ts` | token 缺失或 `applyCd` 后 cwd 不再 known 时发 UNKNOWN（`UNKNOWN_CWD`，变量未解析时 `UNRESOLVED_VARIABLE`）；管道内 `Set-Location` 发与 Bash 对齐的管道 cd UNKNOWN；补语义 + 对抗测试 |
| T013-FIX-07 | P1 | P1-08、P1-14（F-03）（+P2-22 同家族） | `src/rules/bash.ts`、`src/rules/powershell.ts` | 递归 `rm`/`rmdir` 目标一律 directory/directory/possible（pattern 除外）；pwsh `Remove-Item -Recurse` 有扩展名的尾段按 file/exact；翻转对抗测试 pin；同步修语义/fixture 测试 |
| T013-FIX-08 | P1 | P1-15（F-09） | `src/rules/bash.ts` | 把 pwsh 的 `isDotDotTarget` 处理扩展到 Bash 读路径；`cat ..` 不再报 `READ .. file/exact` + COMPLETE；翻转对抗测试 pin；同步修正 METRICS_REPORT.md §5 的“全语料唯一”表述 |
| T013-FIX-09 | P1 | P1-09、P1-10、P1-11、P1-12 | `src/rules/bash.ts` | `grep -f/--file` 视为 pattern 来源（含 `--file=` 内联形）；`findHttpUrl` 扫 `--url`（含 `--url=`）；`-o`/`-O` 值为 `-` 时不产生文件 WRITE；悬空 value flag 发 `MISSING_OPERAND` UNKNOWN |
| T013-FIX-10 | P1 | P1-13 | `src/rules/powershell.ts` | pwsh `git clone` 目标用 directory 形（与 Bash SF-B-18 对齐） |
| T013-FIX-11 | P1 | P1-01、P1-04（+P2-05、P2-08） | `src/parsers/bash.ts` | 相邻 word 间仅隔 `\\\n` 时合并为一个逻辑词；`negated_command` 内层命令发事件（带否定标志）或引擎按“`!` 后 `cd` 照常移动 cwd”处理；`$(...)` 作整条语句时原因码为 `COMMAND_SUBSTITUTION` |
| T013-FIX-12 | P1 | P1-02、P1-06 | `src/paths/resolve.ts`、`src/paths/variables.ts` | 裸 UNC（`^\\+[^\\]*$` 形）与前导反斜杠串不再当成相对路径；未加引号的展开值含 IFS 空白时拆成多目标或标 UNKNOWN（需规格裁决，二选一并记录） |
| T013-FIX-13 | P1 | P1-03 | `src/parsers/powershell.ts` | `@` 开头的变量识别为 splatting，标 dynamic/unmodeled |
| T013-FIX-14 | P1 | P1-07 | `src/rules/bash.ts` | git 规则识别 `-C <dir>`（及 `--git-dir`）并据此解析后续路径，或遇 `-C` 标 UNKNOWN |
| T013-FIX-15 | P1 | P1-16 | `package.json`、`src/server/start.ts` | `serve` 先跑 vite build，或启动时无 `dist/index.html` 即报明确错误而非静默 404；并补一条文档 |

## 不单独建任务的 P2 登记（建议分组，供 T014 或后续任务顺带处理）

- 随 FIX-01：P2-01、P2-02、P2-03（verbatim 家族）。
- 随 FIX-04：P2-09（引号命令名）。
- 随 FIX-06：P2-18（管道内 `Set-Location`）。
- 随 FIX-07：P2-22 的 `Remove-Item .\mydir` 部分（与 F-03 家族合并登记）。
- 随 FIX-11：P2-05、P2-08（`negated_command`）。
- 独立小项（可打包成一个 P2 批任务）：P2-04（pwsh 注释豁免）、P2-06（`export`/`declare` 登记）、P2-07（`<>` 登记或支持）、P2-10（目录 `displayTarget` 格式统一）、P2-11（`cp --target-directory`）、P2-12（`git status` pathspec）、P2-13（`/dev/null` 登记）、P2-14（别名覆盖缺口登记）、P2-15（空命令裁决）、P2-17（pwsh `--`）、P2-19（`source`/`.`）、P2-20（未建模节点递归）、P2-23（文案：`CURL_NO_URL`、SF-U-11、`rm -r` reason、`Start-Process` 归一化、`pwd` 跨 shell）、P2-24（请求超时）、P2-25（meta 运行时版本）、P2-27（根 playwright 配置 `--host 127.0.0.1`）、P2-28（空尾段）、P2-29（npm banner 文档）、P2-30（UI 变量名校验）。
- 须主聊/Sam 定夺：P2-26（esbuild 声明进 devDependencies，须改 lockfile）。
- 须规格方裁决：P2-21 的 ADR 缺口（补 ADR 或对齐实现，二选一，不得继续无记录；T014 前闭合）；P2-2 登记条目修正或废止；P2-3 与 P2-03 的 tilde 裁决（倾向：两者都按字面处理）；P1-06 的词拆分裁决（见 FIX-12）。
- 无需修：P2-16（已核实行为）、P2-31（D-02..D-07 全部属实）。
