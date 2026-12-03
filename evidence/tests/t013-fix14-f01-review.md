# P036 T013-FIX-14-F01 独立审查记录（reviewer: 全新会话，只读审查）

- 审查对象：commit `ff540fc`（分支 `t013-fix14-f01`），相对 base `6c63f77`
- 审查 worktree：`~/workspace/projects/P036-shellfootprint-t013-fix14-f01-review`（从 `ff540fc` 新建 detached——分支已被施工 worktree 占用，故用 `--detach`；`node_modules` 为指向主仓库的符号链接，仅供跑测试/CLI；审查全程未改施工 worktree 与主仓库）
- 对照 base worktree：`~/workspace/projects/P036-shellfootprint-t013-fix14-f01-basecheck`（detached `6c63f77`，仅供全量与 CLI 对照）
- 审查时间：2026-12-01 ~08:33–08:50 UTC
- 审查任务：T013-FIX-14 的 F-01（P1，先存 false-complete）——`git -C /tmp -- status` 报 COMPLETE + READ /tmp，真实 git exit 129（`unknown option: --`）。登记原文见 `evidence/tests/t013-fix14-review.md` F-01。

## 结论：FIX VERIFIED

F-01 已关闭：子命令前的 `--` 现一律报 PARTIAL_UNKNOWN + UNKNOWN `GIT_OPTION`（`unknown.git-option`，EXEC 保留），无 READ；子命令后的 `--`（pathspec 分隔）不受影响，仍 COMPLETE + 正确 READ；共享 `classifyArgs` 未动（diff 零删除）；两条新测试的断言与 span 逐条与 CLI 实测一致；禁改文件零改动；全量与 oracle 通过（仅 2 项既存失败，base 上同样失败）。

新发现 2 条 P2，均为 fail-closed 方向或既存设计家族，不构成 false-complete，不挡 VERIFIED：F-01（`-C` 把 `--` 吃掉作值，沿用“不校验路径存在”的既存设计）；F-02（引用的 `"--"` 报 GIT_SUBCOMMAND 而非 GIT_OPTION，仍为 PARTIAL_UNKNOWN、无 READ）。

## 审查方法（亲自跑过）

- `git diff 6c63f77..ff540fc` 逐行读过：`src/rules/bash.ts`（+23/-0：头部注释、`resolveGitDirectories` 文档注释、`text === "--"` 分支各一处）、`tests/semantics/bash.test.ts`（+26，2 个新 `it`）、6 份 `evidence/tests/t013-fix14-f01-*.log`。
- CLI 探针：自写脚本 `/tmp/f01-review-probes.py`（23 条：A01–A07 验收 + B01–B07 边界 + C01–C16 追问），每条均为 `node --no-warnings --experimental-transform-types bin/shellfootprint.js analyze --shell bash --command '<cmd>' --cwd /tmp/ws --format json`，只分析文本、绝不执行输入命令；另对 6 条关键命令逐条核对了 JSON 里的 `sourceSpan` 字节 span。
- 真实 git 对照：用未被 shim 拦截的 `/usr/lib/git-core/git.real`（git 2.43.0）核对 10 项真实行为（含 `git clone -- <url>`，目标 URL 为 `https://example.test/r.git`，仅触发一次解析失败的连接尝试，未落盘——`ls` 确认无目标目录）。
- 对照 base：在 `6c63f77` 的 basecheck worktree 上复现 F-01 原状（两条 `--` 命令均 COMPLETE + READ）与全量 2 失败，确认修复翻转的正是该行为、失败为先存 flake。
- 验收命令：`npm run typecheck`（exit 0）、`npm run verify:oracle`（1277 检查 0 失败）、`npx vitest run tests/semantics/bash.test.ts`（192/192）、`npm test` 全量（1115 通过 / 2 失败）。

## Diff 核对

- `src/rules/bash.ts` +23/-0：唯一行为改动是 `resolveGitDirectories` 循环里新增的 `text === "--"` 分支（`src/rules/bash.ts:2211`），遇子命令前的 `--` 即 `return failWithExec("unknown.git-option", "GIT_OPTION", arg.span, …)`；其余两处是注释。循环上界是 `i < subIndex`（`subIndex` 为首个 positional，即子命令位置），所以子命令后的 `--` 不在循环范围内，不受影响——探针 A06/A07/C02/C07 证实。
- 该分支能命中，依赖的是 FIX-14 已有的共享行为：`classifyArgs`（`:369`）把 `--` 标为 `isFlag` 并置 `flagsDone`，使 `--` 之后的 `status` 仍成为首个 positional。`classifyArgs` 本身在 diff 里零改动（`git diff` 无该处 hunk；全文件零删除），施工“共享 classifyArgs 未动”的声称属实。
- 分支位置在 `-C` 分支之后、`-C<dir>`/`--git-dir` 分支之前；按参数顺序迭代，所以 `--git-dir=<bare>` 在 `--` 之前时先报 `GIT_WORKTREE`（C05），`--` 在 `-C` 之前时先报 `GIT_OPTION`——两者均为 PARTIAL_UNKNOWN、无 READ，方向正确，只是先报哪一个的区别，不构成问题。
- 全 diff 仅 8 个文件：`src/rules/bash.ts`、`tests/semantics/bash.test.ts`、6 份 `evidence/tests/t013-fix14-f01-*.log`。

## 验收复现（A 组，CLI，cwd=/tmp/ws，全部通过）

| # | 命令 | 实测（与施工声称一致） |
|---|---|---|
| A01 | `git -C /tmp -- status` | PARTIAL_UNKNOWN，EXEC + UNKNOWN `unknown.git-option` 12-14，GIT_OPTION 12-14，无 READ |
| A02 | `git -- status` | PARTIAL_UNKNOWN，GIT_OPTION 4-6，EXEC 保留，无 READ |
| A03 | `git --git-dir=/tmp/repo/.git -- status` | PARTIAL_UNKNOWN，GIT_OPTION 29-31，无 READ |
| A04 | `git --` | PARTIAL_UNKNOWN，GIT_OPTION 4-6（真实 git 同为 exit 129，见对照表——报 GIT_OPTION 而非 GIT_SUBCOMMAND 是对的） |
| A05 | `git -c core.x=y -- status` | PARTIAL_UNKNOWN，GIT_OPTION 16-18，无 READ |
| A06 | `git -C /tmp status -- file.txt` | COMPLETE_WITHIN_SUBSET，READ `/tmp` + EXEC，无 unknowns |
| A07 | `git status -- file.txt` | COMPLETE_WITHIN_SUBSET，READ `.` + EXEC，无 unknowns |
| 对照 | `git -C /tmp status` | COMPLETE_WITHIN_SUBSET，READ `/tmp` + EXEC（与施工 cli-repro log 的第 8 行一致） |

## 边界探针（B/C 组，CLI，cwd=/tmp/ws）

全部为亲自实测；除 F-01/F-02 外均符合预期，无新的 false-complete：

- B01 `git -C -- status`：COMPLETE_WITHIN_SUBSET，READ `--` + EXEC —— 见 F-01（P2）。
- B02 `git "--" status`：PARTIAL_UNKNOWN，EXEC + GIT_SUBCOMMAND，无 READ —— 见 F-02（P2）。
- B03 `git clone -- https://example.test/r.git`：PARTIAL_UNKNOWN，NETWORK + EXEC + GIT_CLONE_TARGET。真实 git 确实会发起 clone（见对照表，exit 128 于 TLS/DNS 失败），NETWORK 声称属实；目标目录未建模是先存的 clone 处理（FIX-14 B19 同款），fail-closed。
- B04 `rm -- -f`：COMPLETE，DELETE `-f` + EXEC。B05 `grep -- pat file`：COMPLETE，READ `file` + EXEC。B06 `cat -- x`：COMPLETE，READ `x` + EXEC。B07 `cp -- a b`：COMPLETE，READ `a` + WRITE `b` + EXEC。——其他命令的 `--` 均不受影响，无回归。
- C01 `git -C /tmp -- -- status`：GIT_OPTION（首个 `--` 即触发）。C02 `git -C /tmp status -- -- file.txt`：COMPLETE + READ `/tmp`。C03 `git -- status -- file.txt`：GIT_OPTION。C04 `git -c -- status`：COMPLETE + READ `.`——**不是 finding**：真实 git 对 `-c --` 不报 unknown option（`-c` 把 `--` 吃掉作值），在 /tmp/ws 下走到仓库发现才 fatal（exit 128，见对照表），即真实 git 也会跑 status；分析器 COMPLETE 与之方向一致。
- C05 `git --git-dir=/tmp/bare.git -- status`：GIT_WORKTREE（--git-dir 先处理），PARTIAL_UNKNOWN，无 READ。C06 `git -C /tmp -C /var -- status`：GIT_OPTION。C07 `git status --`：COMPLETE + READ `.`（尾随 `--` 无 pathspec，真实 git 亦接受）。C08 `git clone --depth 1 -- https://example.test/r.git`：NETWORK + GIT_CLONE_TARGET，同 B03。
- C09 `git -C /tmp diff HEAD -- file.txt`：GIT_SUBCOMMAND（diff 未建模，先存）。C10 `git --git-dir /tmp/repo/.git -- status`（分开写法）：GIT_OPTION。C11 `git -C /tmp -- status; cat README.md`：git 部分 GIT_OPTION，cat 仍正常 READ `README.md`（无跨命令污染）。C12 `git -C /tmp log --oneline -- file.txt`：GIT_SUBCOMMAND（log 未建模，先存）。C13 `git --work-tree=/tmp -- status`：GIT_OPTION（真实 git 同为 exit 129；`--work-tree` 本身未建模是先存缺口，此处被 `--` 拒绝掩盖，方向正确）。C14 `git -C /tmp --git-dir=/tmp/repo/.git -- status`：GIT_OPTION。C15 `git diff -- file.txt`：GIT_SUBCOMMAND（先存）。C16 `git -C /tmp -- status -- file.txt`：GIT_OPTION。

## 真实 git 对照（/usr/lib/git-core/git.real，git 2.43.0；cwd=/tmp/ws）

| 行为 | 真实 git 2.43 | 分析器（本 commit） | 结论 |
|---|---|---|---|
| `git -C /tmp -- status` | `unknown option: --`，exit 129 | GIT_OPTION 12-14，PARTIAL_UNKNOWN，无 READ | 一致，F-01 已修 |
| `git -- status` | `unknown option: --`，exit 129 | GIT_OPTION 4-6 | 一致 |
| `git --` | `unknown option: --`，exit 129 | GIT_OPTION 4-6 | 一致 |
| `git -c core.x=y -- status` | `unknown option: --`，exit 129 | GIT_OPTION 16-18 | 一致 |
| `git -c -- status` | exit 128，`fatal: not a git repository`（选项解析通过，`-c` 吃掉 `--` 作值） | COMPLETE + READ `.` | 方向一致（见 C04 说明），非 finding |
| `git "--" status` | `unknown option: --`，exit 129 | GIT_SUBCOMMAND，PARTIAL_UNKNOWN，无 READ | 方向一致、原因码不同，见 F-02 |
| `git -C -- status` | `fatal: cannot change to '--'`，exit 128（无此目录时） | COMPLETE + READ `--` | 见 F-01（P2，既存不校验存在设计） |
| `git --git-dir=/tmp/repo/.git -- status` | `unknown option: --`，exit 129 | GIT_OPTION 29-31 | 一致 |
| `git --work-tree=/tmp -- status` | `unknown option: --`，exit 129 | GIT_OPTION | 一致 |
| `git clone -- https://example.test/r.git` | 尝试 clone，exit 128（TLS/DNS 失败），未落盘 | NETWORK + GIT_CLONE_TARGET | NETWORK 属实，目标 fail-closed，一致 |

## Findings

### F-01 · P2（既存设计家族，非本 diff 引入）：`git -C -- status` 报 COMPLETE + READ `--`

- 复现：`git -C -- status` → `status=COMPLETE_WITHIN_SUBSET effects=[READ native.git.read '--', EXEC native.git.exec git] unknowns=[]`。
- 真实：`/usr/lib/git-core/git.real -C -- status` → `fatal: cannot change to '--': No such file or directory`，exit 128（/tmp/ws 下无名为 `--` 的目录）。
- 根因：`-C` 是 value flag，`classifyArgs` 把紧随的 `--` 当作它的值消费掉（`flagValues`），`--` 从不到达 `resolveGitDirectories` 的新分支；`-C` 的值按普通路径解析。分析器不校验路径存在——与 FIX-14 审查已登记的设计一致（`git -C /nonexistent status` 同样报 READ COMPLETE，见 t013-fix14-review.md C03）。若真存在名为 `--` 的目录，真实 git 也会 chdir 进去跑 status，所以该声称是条件成立的，与 `/nonexistent` 同类。
- 建议后续任务：与 FIX-14 C03 的“不校验存在”设计一并登记；若将来引入存在性校验，`--` 作 `-C` 值时应随之 fail-closed。不是本 diff 的回归（base 上 `git -C -- status` 的行为与此相同——`-C` 消费 `--` 的机制在 FIX-14 已存在），不挡 VERIFIED。

### F-02 · P2（fail-closed，原因码偏差）：引用的 `"--"` 报 GIT_SUBCOMMAND 而非 GIT_OPTION

- 复现：`git "--" status` → `status=PARTIAL_UNKNOWN effects=[EXEC native.git.exec git, UNKNOWN unknown.git-subcommand] unknowns=[GIT_SUBCOMMAND]`，无 READ。
- 真实：`/usr/lib/git-core/git.real "--" status` → `unknown option: --`，exit 129（shell 去引号后与裸 `--` 相同）。
- 根因：`classifyArgs`（`src/rules/bash.ts:369`）只把 `kind === "word"` 的参数认作 flag；引用的 `"--"` 不是 `word`，成了首个 positional（子命令），`handleGit` 按未知子命令处理。方向是 fail-closed（无 READ、EXEC 保留），仅原因码与真实错误不符。
- 建议后续任务：让 git 全局选项识别覆盖引用形 `--`（与 FIX-14 审查 F-02“非 word 参数不认作 flag”同家族——内联含变量 `--git-dir` 的漏报亦属此类），并补测试。不挡 VERIFIED。

## 新测试核实

- 数量：`tests/semantics/bash.test.ts` 的 `it("` 计数 190（base）→ 192（本 commit），新增 2 个，与 diff 的 `+ it(` 2 行一致；`npx vitest run tests/semantics/bash.test.ts` 192/192 通过。
- 断言真实性：逐条读过 2 个新测试，并用 CLI 独立复现了每条的核心断言与 span（JSON `sourceSpan` 字节值）：
  - 测试 1（`--` 在子命令前）：5 条输入的 GIT_OPTION span 与 CLI 实测逐字节一致——`git -C /tmp -- status` 12-14、`git -- status` 4-6、`git --git-dir=/tmp/repo/.git -- status` 29-31、`git --` 4-6、`git -c core.x=y -- status` 16-18；5 条均为 PARTIAL_UNKNOWN + EXEC 保留 + 无 READ（测试只对首条断言了 `status`，其余 4 条的 `status` 由 CLI 补核，均为 PARTIAL_UNKNOWN）。
  - 测试 2（`--` 在子命令后）：`git -C /tmp status -- file.txt` 与 `git status -- file.txt` 的 effects 与 CLI 一致（READ `/tmp` / `.` + EXEC），`status` 均为 COMPLETE_WITHIN_SUBSET（测试只对首条断言了 `status`，第二条由 CLI 补核）。
- 未覆盖（建议后续补）：F-01 的 `-C --`、F-02 的引用 `"--"`；另 `git -- -C /tmp status`（`--` 先于 `-C`）未单独立测试，但 C01/C03 已覆盖同类顺序，行为由同一分支决定。

## 禁改文件核对

`git diff --name-only 6c63f77..ff540fc -- fixtures/ package-lock.json evidence/s0/ METRICS_REPORT.md` → 空输出，**零改动**。全 diff 仅 8 个文件（见上）。另核对：`verify:review-pack` 未跑（其门禁锚定旧候选 commit，P0 波合并后结构性 FAIL 已登记在 MEMORY 中，与本任务无关）。

## 全量与 oracle

- `npm run typecheck`：exit 0（review worktree 亲自跑过）。
- `npm run verify:oracle`：1277 检查 0 失败，PASS（60 fixtures；与施工日志一致）。
- `npm test`（全量，review worktree）：1115 通过 / 2 失败 —— `tests/metrics/metrics.test.ts` §11.3 P95 ≤300ms（本轮 P95=725.1ms，负载敏感）、`tests/server/launch.test.ts`（serve 启动 60s 超时）。两者与本 diff 无关（只改 git 规则 + 其测试），且**在 base `6c63f77` 上重跑同样 2 失败**（1113 通过 / 2 失败，同一两项），确为既存负载敏感 flake；全量增量恰为 +2（新测试），无其他变化。
- 施工方 6 份 evidence log 与本审查的复现一致（cli-repro 8 行逐行对过；test-full 1115/2 与本轮一致；base-flakes log 的两项与上述 base 复现相符；typecheck / verify-oracle / semantics 日志与本轮结果一致）。

## 查过的范围与未覆盖的边界

- 查过：F-01 全部验收点；`--` 在 `-C`/`--git-dir`/`-c` 之后、裸 `--`、双 `--`、子命令后 pathspec `--`（含尾随 `--` 与双 `--`）；`-C` 吃掉 `--` 作值、引用 `"--"`、`clone -- <url>`、其他命令的 `--`（rm/grep/cat/cp 各一）；真实 git 2.43 对照 10 项；base 对照（F-01 原状 + 全量 2 失败）；禁改文件；新测试逐条（含 span 字节核对）。
- 未覆盖：pwsh 侧（任务为 Bash only）；`--work-tree` 本身的建模（先存缺口，C13 只覆盖了它与 `--` 联用的拒绝方向）；`GIT_DIR`/`GIT_WORK_TREE` 环境变量联用；`-C` 指向含空格/Unicode 的路径；`verify:review-pack`（见上）。
