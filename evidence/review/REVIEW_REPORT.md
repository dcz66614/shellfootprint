# P036 T013 — 独立代码与规格审查报告

- 候选 commit：`9a7a6e0`（main，T012 合并后）
- 审查日期：2026-12-01
- 审查员：A（parser + 路径解析）、B（语义规则 + UNKNOWN 聚合 + 报告）、C（API/CLI + 隐私 + 构建 + UI）；均与 T003–T012 施工会话无关。
- 规范包：`REVIEW_PACK_01.md`（P0 6 条、P1 16 条、P2 31 条）；索引：`REVIEW_INDEX.md`；修复任务：`FIX_TASKS.md`（T013-FIX-01..15）。

## 结论

**审查完成，候选 commit 不可直接进入 T014 发布。** 发现 6 条 P0 false-complete（未知/错误效果被报成已知/完整），均已复现，其中 4 条在 COMPLETE 状态下报出错误的已知目标或漏掉真实效果。另有 16 条 P1 与 31 条 P2。P0/P1 已全部建修复任务（FIX_TASKS.md），T014 须先完成这些修复任务的验收与回归，再冻结发布。

这不是对 T003–T012 工作的否定：聚合层（`report.ts` 状态推导与 UNKNOWN 镜像、`analyze.ts` 最终 cwd 的 fail-closed 方向）经约 240 条独立探针检验实现扎实；60 条 Oracle 全过（`verify:oracle` 1277 checks 0 failures，三路审查员与协调员各自重跑确认）；隐私/loopback/构建可重复性/指标数字经亲自重跑全部核实通过。缺口集中在规则层与 parser/paths 层的若干具体语义点上，且多为“同一根因、双 shell 不对称”的形态（pwsh 已 fail-closed 而 bash 没有，或反之）。

## 方法

1. 三路审查员各在全新会话中通读分管源码全文 + 对照测试 + 冻结规格相关章节。
2. 每个疑点亲自跑最小复现探针（CLI 真实 launcher，只分析、不执行、无写入；C 另起 loopback 服务探 API）；证实了才列 finding，证伪的记入原始报告。
3. 协调员亲自复现 8 项关键探针（6 条 P0 + B P1-1 + C P1-3），全部证实；复现记录见 `evidence/tests/t013-coordinator-probes.log`。
4. 协调员去重与定级：A 与 B 对条件 `cd` 的定级分歧（A P0 / B P1）裁定为 P0（理由见 REVIEW_PACK_01.md P0-03）；A P1-5 与 B P1-8 合并为 P1-05；A P2-15 与 C P2-6 合并为 P2-15。

## 最严重的 6 条 P0（摘要）

| 编号 | 问题 | 复现输入（例） |
|---|---|---|
| P0-01 | 单引号内变量被错误展开，假已知路径 + 假 cwd 移动 | `cat '$DIR/x'`（`--var DIR=sub`）→ `READ "sub/x"` COMPLETE |
| P0-02 | 非 ASCII 输入 span 单位混淆，目标截断、后续命令错位 | `cat café.txt` → `READ "café.tx"` COMPLETE |
| P0-03 | 条件/后台 `cd` 被无条件应用，报告自相矛盾 | `cat ./a.txt && cd /tmp && cat ./b.txt` → `READ "../b.txt"` known + `cwd=null` |
| P0-04 | `/usr/bin/cd /tmp` 被当成 builtin `cd` | `/usr/bin/cd /tmp; cat ./x` → `READ "../x"` COMPLETE |
| P0-05 | `&>`/`&>>` 重定向被标成 READ 而非 WRITE | `cat ./a.txt &> ./out.txt` → `READ "out.txt"` COMPLETE |
| P0-06 | pwsh 不可解析 `Set-Location` 静默吞掉，报 COMPLETE | `Set-Location $env:USERPROFILE` → `COMPLETE`，effects=[]，unknowns=[] |

## P1 摘要（16 条）

续行拆词（P1-01）、裸 UNC 当相对路径（P1-02）、splatting 当字面文件名（P1-03）、`! cd` 丢掉（P1-04）、命令名归一化不一致（P1-05）、快照值空格不词拆分（P1-06）、`git -C` 未建模（P1-07）、`rm -r` 目录标 file（P1-08）、`grep -f` 漏 READ（P1-09）、`curl --url` 漏 NETWORK（P1-10）、`-o -` 报文件 WRITE（P1-11）、悬空 `-o` 丢弃（P1-12）、pwsh `git clone` 目标标 file（P1-13）、F-03（P1-14）、F-09（P1-15）、`serve` 不构建 UI（P1-16）。

## 已核实通过的面（抽查结论）

- UNKNOWN 镜像：约 240 条探针中无 COMPLETE 带 unknown、无 PARTIAL 缺 unknown；`deriveStatus` 与 `enforceUnknownMirror` 实现与行为一致。
- 隐私：原始命令/变量值在 CLI stdout/stderr 中 0 命中；服务端日志仅方法/路径/状态/耗时；无 CORS；无 `process.env`/localStorage/sessionStorage/child_process/spawn/eval 真实调用；`verify:privacy` 58 checks PASS（重跑一致）。
- Loopback：`0.0.0.0`、`localhost`、`::1`、`192.168.1.1`、`127.0.0.2` 构造时全部抛 `TypeError`；仅 `127.0.0.1` 通过；`start.ts` 无 `--host` 选项。
- 指标：macro-F1 1.0000、exact-set 40/40、UNKNOWN 20/20、可重复性 60/60、`verify:oracle` 1277/0 均重跑一致；P95 重跑值高于报告（bash 102.9 / pwsh 187.0 ms vs 报告 30–61 / 47–54 ms），仍 ≤300 ms 门禁，数值差异为负载相关，不构成造假。
- 构建：`npm run build` 两次，`dist/` 全部文件 SHA-256 相同；`npm run build:server` 与 `npm run build` 均成功（esbuild 未声明的风险只在未来 vite 升级）。

## T014 前置条件

1. T013-FIX-01..15 全部完成并通过独立复审（每任务的验收见 FIX_TASKS.md；修复后须重跑全量测试 + `verify:oracle` + 对抗测试，翻转相关 pin）。
2. P2-21 的 ADR 缺口（二选一：补 ADR 说明 npm install/git 的 §6.5 偏差理由，或对齐实现）须在 T014 前闭合，不得继续无记录。
3. P2-2 登记条目（`C:/x`）修正或废止；P2-3（`" ~/x"`）与 P2-03（`"~/x"`）留待规格方裁决，两者宜统一按字面处理。
4. T014 冻结时重新核对本包的 P0/P1 清单：每条修复须有对应的测试用例与日志，不得只改文档。

## 前置条件闭合记录（T013-PRECOND，2026-12-01）

- **前置条件 2（P2-21 ADR 缺口）：已闭合。** 取“补 ADR”分支：`docs/ADR-003-section-6-5-deviations.md` 记录了包安装 EXEC + UNKNOWN 与 Bash `git` 仅建模 status/clone 这两处 §6.5 偏差的理由（均 fail-closed 方向）；对齐实现记为后续规则任务，不在本任务内。
- **前置条件 3（P2-2 / P2-3 / P2-03）：已闭合。** P2-2 登记废止（修正案见 `METRICS_REPORT.md` §5 与 `REVIEW_PACK_01.md` 的修正案一节，原文保留作历史）；tilde 已裁决（`docs/ADR-004-quoted-tilde-is-literal.md`：引号内波浪号一律按字面处理），实现改动属 T013-FIX-01。
- **另记（P2-26 esbuild，未列入上节前置条件，属 T010 延期）：已闭合。** esbuild 0.28.2 已声明进 `devDependencies`，`package-lock.json` 已更新（diff 仅 esbuild 相关条目），全量测试 + build 通过；`evidence/tests/t010-deferred.md` 的 N-02 已同步记为闭合。
- **仍 open（不在本任务内）：前置条件 1（T013-FIX-01..15 的完成与独立复审）、前置条件 4（T014 冻结时重核 P0/P1 清单）。**

## 已知局限

- 审查覆盖的是候选 commit `9a7a6e0` 的静态实现与探针行为；Windows 真机未测（NOT_TESTED）；对抗样本未探查组合形状。
- P95 数值在参考 VM 上测得，换机器、换负载数值会变；可重复性比对的是核心报告（reason/message 文本除外，ADR-002），非逐字节全报告。
- 三路审查员的探针约 240 条，未穷举全部命令形态；未发现更多 P0 不等于不存在。
