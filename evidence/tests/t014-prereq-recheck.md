# T014 冻结时复核 — REVIEW_REPORT.md 前置条件 1 与 4

- **日期：** 2026-12-01
- **冻结提交：** `6cc457d`（`6cc457dc0d8b8ab13725392e3f712a9df4db13f1`）
- **方法：** 全部从磁盘核实，不复述他人结论。合并提交以 `git log 9a7a6e0..6cc457d` 为准；每项的测试/源码文件数以 `git diff --name-only <merge>^1 <merge>` 分别对 `tests/**` 与 `src/**` 计数；审查记录以 `evidence/tests/t013-fix*-review.md` / `*-rereview.md` 文件为准，缺失时以合并提交正文的审查措辞 + 主聊在 main 上亲自重跑的验收为准（见下文“诚实说明”）。

## 前置条件 1：T013-FIX-01..15 全部完成并通过独立复审

15 项主任务 + 7 项审查跟进项，22 项全部已合并进 main，无一 open。

| 任务 | 关闭条目 | 合并提交 | 审查记录 |
|---|---|---|---|
| FIX-01 | P0-01 | ea51eb1 | 合并正文 "reviewed, fix-verified"（无独立 review.md，见诚实说明） |
| FIX-02 | P0-02 | 1b98460 | 合并正文 "reviewed PASS"（无独立 review.md，见诚实说明） |
| FIX-03 | P0-03 | 2c6d002 | t013-fix03-review.md + t013-fix03-rereview.md |
| FIX-04 | P0-04、P1-05 | f70b034 | t013-fix04-review.md |
| FIX-05 | P0-05 | 909d0fd | t013-fix05-review.md |
| FIX-06 | P0-06 | 6fae16b | 合并正文 "reviewed, fix-verified"（无独立 review.md，见诚实说明） |
| FIX-07 | P1-08、P1-14 | d75f7fc | t013-fix07-review.md |
| FIX-08 | P1-15 | 485448b | t013-fix08-review.md + t013-fix08-rereview.md |
| FIX-09 | P1-09..12 | f820518 | t013-fix09-review.md |
| FIX-10 | P1-13 | f153d80 | 合并正文 "reviewed, fix-verified"（无独立 review.md，见诚实说明） |
| FIX-11 | P1-01、P1-04 | 6b06d0a | t013-fix11-review.md + t013-fix11-rereview.md |
| FIX-12 | P1-02、P1-06 | 57f8645 | t013-fix12-review.md + t013-fix12-rereview.md（ADR-005） |
| FIX-13 | P1-03 | aaef918 | t013-fix13-review.md |
| FIX-14 | P1-07 | 00dc8a6 | t013-fix14-review.md |
| FIX-15 | P1-16 | b94d6d5 | 合并正文 "reviewed, fix-verified"（无独立 review.md，见诚实说明） |
| FIX-06-F01 | FIX-06 审查 F-01 | 878f2e4 | 合并正文 "reviewed, fix-verified"（无独立 review.md，见诚实说明） |
| FIX-09-F01 | FIX-09 审查 F-01 | 602595f | t013-fix09-f01-review.md |
| FIX-09-F01-F01 | FIX-09-F01 审查 F-01 | dc663c4 | t013-fix09-f01-f01-review.md |
| FIX-13-F01 | FIX-13 审查 F-01 | b24c25f | t013-fix13-f01-review.md + t013-fix13-f01-rereview.md |
| FIX-13-F01-F03 | FIX-13 审查 F-03 | a64e716 | t013-fix13-f01-f03-review.md |
| FIX-13-F02 | FIX-13 审查 F-02 | 0c6dcda | t013-fix13-f02-review.md |
| FIX-14-F01 | FIX-14 审查 F-01 | 8595ac4 | t013-fix14-f01-review.md |

## 前置条件 4：每条修复须有对应的测试用例与日志，不得只改文档

同一 22 项的磁盘计数（`tests/**` 与 `src/**` 文件数，`git diff <merge>^1 <merge>`）：

| 任务 | 测试文件数 | 源码文件数 | 验收日志 |
|---|---:|---:|---|
| FIX-01 | 7 | 6 | t013-fix01-*.log（9 个） |
| FIX-02 | 3 | 2 | t013-fix02-*.log + t013-fix02-evidence.md |
| FIX-03 | 2 | 2 | t013-fix03-*.log |
| FIX-04 | 1 | 3 | t013-fix04-*.log |
| FIX-05 | 1 | 1 | t013-fix05-acceptance.log |
| FIX-06 | 2 | 1 | t013-fix06-*.log |
| FIX-07 | 3 | 2 | t013-fix07-*.log |
| FIX-08 | 2 | 1 | t013-fix08-*.log |
| FIX-09 | 1 | 1 | t013-fix09-*.log |
| FIX-10 | 1 | 1 | t013-fix10-*.log |
| FIX-11 | 4 | 3 | t013-fix11-*.log |
| FIX-12 | 4 | 1 | t013-fix12-*.log |
| FIX-13 | 2 | 1 | t013-fix13-*.log |
| FIX-14 | 1 | 1 | t013-fix14-*.log |
| FIX-15 | 1 | 1 | t013-fix15-*.log |
| FIX-06-F01 | 1 | 1 | t013-fix06-f01-*.log |
| FIX-09-F01 | 1 | 1 | t013-fix09-f01-*.log |
| FIX-09-F01-F01 | 1 | 1 | t013-fix09-f01-f01-*.log |
| FIX-13-F01 | 2 | 1 | t013-fix13-f01-*.log |
| FIX-13-F01-F03 | 1 | 1 | t013-fix13-f01-f03-*.log |
| FIX-13-F02 | 2 | 1 | t013-fix13-f02-*.log + post-merge-acceptance.log.md |
| FIX-14-F01 | 1 | 1 | t013-fix14-f01-*.log |

**结论：22 项每一项都改了 ≥1 个测试文件与 ≥1 个源码文件，无一只是改文档。**`evidence/tests/` 下 t013-fix* 证据共 195 个文件。冻结版全量门禁（T014 终验）：typecheck 0、全量测试 1260/1260、fixtures 72/72、e2e 7/7、verify:privacy PASS、verify:oracle 1277 检查 0 失败、verify:review-pack 62/62，日志见 `evidence/tests/t014-*.log`。

## 诚实说明（不粉饰）

- **6 项没有独立的 `*-review.md` 文件**：FIX-01、FIX-02、FIX-06、FIX-10、FIX-15、FIX-06-F01。它们的审查结论只记录在合并提交正文（"reviewed, fix-verified" / FIX-02 为 "reviewed PASS"）以及主聊在 main 上亲自重跑的验收（每项的 post-merge acceptance log：typecheck 0、oracle 1277/0、全量通过、CLI 复现正确）里。本复核不为它们补造 review 文件；前置条件 1 对这 6 项的依据就是上述两处记录。
- **FIX-01 的复审带 findings**（FIX VERIFIED WITH FINDINGS）：审查新发现的 P1（`derivePwshFinalCwd` 截断 headline cwd）已另派任务，即 FIX-06-F01，已落袋。FIX-03 审查登记的两项 parser 层 follow-up（if/for 组内 cd、`|&` 管道 cd）仍为已登记未修项；FIX-09-F01-F01 审查的两个 P2（`curl -v=O` 假 COMPLETE、`-J` 未建模）与 FIX-13-F01 复审的 P2（R-01：多余第三位置参数仍占 destination 位）同样先存，留待 P2 批处理。以上均不挡发布。
- 前置条件 2、3 已在 T013-PRECOND（合并 `e9b4a93`，ADR-003/ADR-004、P2-2 废止、esbuild 声明）闭合，记录在 `evidence/review/REVIEW_REPORT.md` 的闭合记录一节；本文件只复核条件 1、4。
