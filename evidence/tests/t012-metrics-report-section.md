# 指标（PROJECT_BOOK §11 / 计划 §7.2）

> 来源：`scripts/compute-metrics.ts` 与 `tests/metrics/metrics.test.ts`
> （T012，base main `3e4cd30`）。完整输出见
> `evidence/tests/t012-metrics.log`。本节所有数值均为 2026-12-01
> 在参考 VM 上实测，非估算。

## 方法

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

## §11.1 支持子集 macro-F1（40 条：SF-B-01..20 + SF-P-01..20）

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

## §11.2 不支持 / 动态命令门禁（20 条：SF-U-01..20）

要求：100% 输出 UNKNOWN（PARTIAL_UNKNOWN）或 PARSE_ERROR，0 条
输出 COMPLETE_WITHIN_SUBSET；每个未知项必须有源码位置
（sourceSpan）与原因码（unknowns[] 的 reasonCode、UNKNOWN 效果
的 `unknown.*` ruleId）。

- **20/20 通过。** 18 条 PARTIAL_UNKNOWN（SF-U-01..10、
  SF-U-13..20），2 条 PARSE_ERROR（SF-U-11、SF-U-12）；0 条
  COMPLETE_WITHIN_SUBSET；全部 21 个 unknowns[] 条目与全部
  UNKNOWN 效果均带有合法 span 与原因码。

## §11.3 可重复性与延迟

环境（参考 VM）：`os=Linux 7.0.0-44-generic (x64) |
cpu=AMD EPYC 9D25 126-Core Processor x4 | mem=7934 MiB |
node=v24.22.1`。

- **固定 fixture 可重复性：60/60。** 同版本跑两次，60 条核心报告
  （状态、效果结构、未知项 reasonCode + span、cwd、limitations；
  reason/message 文本除外）逐字节一致。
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
  300 ms 门禁；均值稳定（bash ~15–18 ms，pwsh ~38 ms），P95 的波动
  来自单次长尾（max 41–73 ms），非系统性变慢。

## 结论

| 门禁 | 目标 | 实测 | 结果 |
|------|------|------|------|
| §11.1 macro-F1 | ≥ 0.90 | 1.0000 | 通过 |
| §11.1 exact-set accuracy | 记录 | 40/40 = 1.0000 | 记录 |
| §11.2 UNKNOWN 门禁 | 20/20 | 20/20 | 通过 |
| §11.3 可重复性 | 60/60 | 60/60 | 通过 |
| §11.3 8 KiB P95 | ≤ 300 ms | bash 30–61 ms，pwsh 47–54 ms | 通过 |

脚本退出码 0（`compute-metrics: PASS`）；vitest
`tests/metrics` 6/6 通过；`npm run typecheck` 0 错误。
发现缺陷：**0 条**。

## 已知局限

- F1 只在 40 条固定合成支持子集上解释，不代表真实任意 Shell
  命令的准确率（§11.1 原文限制）。
- 延迟探针是单一合成形状（多参数 `cat` / `Get-Content`）；P95
  在参考 VM 上测得，换机器、换负载数值会变；三次测量 P95 有
  30–61 ms 的波动，属单次长尾所致。
- 可重复性比对的是核心报告（reason/message 文本除外，ADR-002），
  非逐字节全报告比对。
- 运行命令说明：任务简报写的 `node scripts/compute-metrics.ts`
  在本仓库跑不通（Node 24 类型剥离只解析显式 `.ts`，而冻结核心
  用 `*.js` 风格导入，且 `src/rules/bash.ts` 含 strip-only 模式
  拒绝的非可擦除语法——`bin/shellfootprint.js` 有同样记载，系
  2026-12-01 已验证的事实）。实际运行命令为
  `node --no-warnings --experimental-transform-types scripts/compute-metrics.ts`，
  脚本内部沿用 T009 的既有模式（注册 `bin/ts-resolve-hooks.mjs`
  后动态导入核心）；未新增任何文件或改动任何业务代码。
