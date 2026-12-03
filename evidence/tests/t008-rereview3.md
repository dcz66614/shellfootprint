# P036 T008 复审报告（rereview3，独立会话，与施工员/修复员隔离）

- **审查对象：** `~/workspace/projects/P036-shellfootprint-t008`，分支 `t008`，base `562b1c3`，未提交
- **审查结论：FIX VERIFIED** — N-04 前半与后半全部 VERIFIED；N-05 已登记为已知局限且未修（符合任务要求）；F-01～F-08、F-04 残留、N-01、N-02 回归全过；无新发现问题。
- **复审员验收命令（全部亲自在 worktree 内跑过，非修复员日志）：**
  - `npm run test:report` — **197/197 通过**（rereview2 时 181，+16 全为 FIX3 新增）
  - `npm run verify:oracle` — **1277 checks, 0 failures, PASS**（60 fixtures，37 COMPLETE / 21 PARTIAL / 2 PARSE_ERROR）
  - `npm run typecheck` — **exit 0**
  - `npm test`（全量回归）— **725/725 通过，15 文件**（rereview2 时 709/709；+16 全为 FIX3 新增，无回归）
- **临时探针说明：** 复审中为逐条核实，在 `tests/report/` 下建过 1 个临时 `_rereview3_tmp.test.ts`（**48 个探针断言，48/48 通过**），跑完即删；`git status` 已核对探针文件已删除，剩余改动与复审前一致（仅 `package.json`、`src/core/types.ts` 两处 tracked 修改，其余为 T008 自有新增文件）。

## 逐条核实

### N-04 前半（顶层 `time cd`）— VERIFIED

- 探针（亲自跑，10 例全部符合预期）：`time cd ./sub`、`time -p cd ./sub`、`time "cd" ./sub`、`time command cd ./sub`、`time cd -- ./sub` 全部 → `…/sub`；`time eval "cd ./sub"` → null；`time cd ./sub | cat ./x` 与 `time cd ./sub & cat ./x` → 输入 cwd（管道/后台走子 shell）；`time -- cd ./sub` → 输入 cwd（`time` 不接受 `--`，剥离被标志阻断）；`time cd ./sub; cd /abs` → `/abs`。
- 机制核对：`resolveBashCommandName` 现与片段扫描共用前缀剥离（`command`/`builtin`/`time`，仅 `-p` 可跳过，`--` 仅 `command`/`builtin` 可跳过，`time` 的 `--` 正确阻断）；`time cd -- ./sub` 的测试 pin 与实现一致——`--` 在 `resolveBashCommandName` 的 time 分支里不是可跳过项，`--` 被当作命令名候选（以 `-` 开头）而阻断剥离，`time` 本身不移动 cwd。

### N-04 后半（外部 `cd`）— VERIFIED

- 探针（亲自跑，5 例全部保持输入 cwd）：`/usr/bin/cd ./sub`、`/bin/cd ./sub`、`command /usr/bin/cd ./sub`、`time /usr/bin/cd ./sub`、`"/usr/bin/cd" ./sub`。
- 机制核对：命令词含 `/` 即判定为外部程序，永不归约为内建 `cd`（前缀剥离前与剥离后均检查 `includes("/")`）；`src/core/analyze.ts` 内已无 `baseName`，旧的误归约路径已删除。

### N-05（未调用函数定义仍判 null）— VERIFIED（已登记，未修，符合要求）

- 登记核实：`analyze.ts` 头部注释“Known limitations”中明确登记 N-05（定义文本可见、不查调用点、保持 indeterminate、fail-closed 方向、FIX3 明确 out of scope）；测试 pin `f() { cd ./sub; }` → null 已写入 `tests/report/analyze.test.ts` 的 FIX3 N-04 块并标注 “N-05 known limitation (fail-closed, NOT fixed)”。
- 探针（亲自跑）：`f() { cd ./sub; }` → null，与 pin 一致；未要求修复，复审不将其计为未通过。

### 回归确认：F-01～F-08、F-04 残留、N-01、N-02 — 全部 VERIFIED

- 套件内既有 pin 全过：test:report 197/197（含 F-01～F-08、N-01、N-02 的全部既有 pin），全量 725/725 无回归。
- 探针抽查（亲自跑，13 例全过）：F-01 `cd ./sub & cat ./x` → 输入 cwd、`cd ./sub; cat ./x` → sub；F-04 `if true; then "cd" ./sub; fi` → null、`echo cd` → 输入 cwd、`(cd ./sub)` → 输入 cwd；N-01 `command cd ./sub` → sub、`command -v cd` → 输入 cwd；N-02 `if true; then time cd ./sub; fi` → null、`if true; then /usr/bin/cd ./sub; fi` → 输入 cwd；另 `true && cd ./sub` → null、`cd ./sub | cat ./x` → 输入 cwd、`eval "cd ./sub"` → null。
- `baseName` 删除的影响：`analyze.ts` 内已无 `baseName`（仅注释提及旧行为一次）；`src/parsers/bash.ts:219` 与 `src/rules/bash.ts:171` 的同名函数仍在原位，`git diff 562b1c3 --name-only` 仍只列 `package.json` 与 `src/core/types.ts`，且 parser/rules 文件 mtime（2026-12-01 03:20:46）早于 FIX3 窗口（04:00 左右），未受影响。

## 另查

- **新 fail-open / 新误报：** 未发现。额外探针（亲自跑，19 例全过）：`time time cd`、`command time cd`、`time builtin cd` 均 → sub；`time command -v cd`、`time -v cd` 均保持输入 cwd（标志阻断剥离）；`./cd`、`foo/cd`、`/usr/bin/time cd` 均保持输入 cwd（带 `/` 即外部）；`time cd`（裸）与裸 `cd` 同为 null（HOME 未知，一致）；`true && time cd` → null；`time source ./x.sh` → null；`time cd ./sub; cd ./deep` → `…/sub/deep`；`/bin/cd ./sub; cd ./real` → `…/real`；`time cd -L ./sub` → sub；`"time" cd`、`\time cd` → sub。
- **FIX3 自述已知局限，逐项核实属实：** 仅自述 N-05 未修（见上）；N-04 两半均已修且探针通过；无其他自述局限需要核对。
- **静态约束：** 新/改文件（`src/core/analyze.ts`、`tests/report/analyze.test.ts`）无 `child_process`/`spawn`/`process.env`/`eval(`/`fetch(` 调用与 fs 读取/网络调用；`process.env` 只在 analyze.ts 头注释中提及一次（“never reads `process.env`”），属注释提及除外；`src/core` 无 `node:fs`。
- **禁碰文件：** `git diff 562b1c3 --name-only` 仍只列 `package.json`（仅加 `test:report` 一行）与 `src/core/types.ts`（仅 ADR-001 的 async 签名），与 T008 施工轮一致；parser、paths、rules、fixtures、`evidence/s0/`、`package-lock.json` 零改动（mtime 均为 FIX3 窗口之前）。`report.ts`（03:44:35）、ADR-001（03:27:55）、ADR-002（03:55:15）mtime 均早于 FIX3 改动窗口（analyze.ts 04:00:30、analyze.test.ts 04:00:41），未被 FIX3 轮改动；ADR-002 小标题仍为 Interpreter (10)、Redirection (4)、Unresolved-variable (3)，与 rereview2 核对一致。FIX3 改动的文件均在 T008 自有范围内（`src/core/analyze.ts`、tests/report/analyze.test.ts）。

## 新发现的问题

无。

## 复审结论

**FIX VERIFIED。** N-04 前半与后半全部 VERIFIED（15 个任务指定探针 + 19 个额外边缘探针全过）；N-05 已登记为已知局限且测试 pin 已锁定，未修符合要求；F-01～F-08、F-04 残留、N-01、N-02 回归无破坏；四项验收全绿（test:report 197/197、verify:oracle 1277/0、typecheck exit 0、全量 725/725）。
