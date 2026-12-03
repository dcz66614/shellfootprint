# P036 T013-FIX-14 独立审查记录（reviewer: 全新会话，只读审查）

- 审查对象：commit `7d098c8`（分支 `t013-fix14`），相对 base `e345a7c`
- 审查 worktree：`~/workspace/projects/P036-shellfootprint-t013-fix14-review`（从 `7d098c8` 新建 detached，只读；`node_modules` 为指向施工 worktree 的符号链接，仅供跑测试/CLI，审查结束时已删）
- 审查时间：2026-12-01 ~07:41–08:05 UTC
- 审查任务：T013-P1-07 —— `git -C /tmp status` 的 `-C` 未建模，读目标报成 workspace；任务卡（`evidence/review/FIX_TASKS.md` T013-FIX-14）：git 规则识别 `-C <dir>`（及 `--git-dir`）并据此解析后续路径，或遇 `-C` 标 UNKNOWN。根因文件 `src/rules/bash.ts`。

## 结论：FIX VERIFIED

P1-07 已关闭：全部验收要点亲自用 CLI 复现通过，15 个新测试真实覆盖所称行为（见下），禁改文件零改动，全量与 oracle 通过（仅 2 项既存失败，base 上同样失败）。

发现 1 条 P1 与 2 条 P2 + 1 条 nit，**均不是本 diff 引入的新 false-complete**：P1（F-01，`--` 分隔符）是 base 上已存在的 false-complete（已在 base `e345a7c` 上复现对照），FIX-14 只是把它从“读错目标” sharpen 成“读 /tmp”；P2 两条均为 fail-closed 方向的漏报（under-claim），不构成 false-complete。按 FIX-06 审查先例（先存 P1 → 登记 follow-up，不挡 VERIFIED），三条记为后续任务，不推翻本轮结论。

## 审查方法（亲自跑过）

- `git diff e345a7c..7d098c8` 逐行读过：`src/rules/bash.ts`（+261/-21，新增 `resolveGitDirectories`，`src/rules/bash.ts:2046`）、`tests/semantics/bash.test.ts`（15 个新 `it`，158 → 173）、7 份 `evidence/tests/t013-fix14-*.log`。
- CLI 探针：自写脚本 `/tmp/fix14-probes.py`（50 条：A01–A18 验收 + B01–B32 边界）与 `/tmp/fix14-probes2.py`（18 条：C01–C18 追问），每条均为 `node --no-warnings --experimental-transform-types bin/shellfootprint.js analyze --shell bash --command '<cmd>' --cwd /tmp/ws --format json`，只分析文本、绝不执行输入命令。A01–A18 与施工方 `t013-fix14-after-cli.log` 逐行一致。
- 真实 git 对照：用未被 shim 拦截的 `/usr/lib/git-core/git.real`（git 2.43.0）核对施工方声称的真实行为（见“真实 git 对照表”）。
- 对照 base：在 `e345a7c` 建临时 worktree（`P036-shellfootprint-t013-fix14-basecheck`，审查后已删），复现 `--` 与 2 项全量失败，确认其为先存问题。
- 验收命令：`npm run typecheck`（0）、`npx vitest run tests/semantics/bash.test.ts`（173/173）、`npm test`（1072 通过 / 2 失败）、`npm run verify:oracle`（1277 检查 0 失败）。

## 验收复现（A 组，CLI，cwd=/tmp/ws，全部通过）

| # | 命令 | 实测（与任务验收一致） |
|---|---|---|
| A01 | `git -C /tmp status` | COMPLETE_WITHIN_SUBSET，READ `/tmp` directory/possible out=true，cwdAfter=/tmp/ws |
| A02 | `git -C sub status` | READ `sub` out=false |
| A03 | `git -C /tmp -C /var status` | READ `/var`（后胜出） |
| A04 | `git -C /tmp -C sub status` | READ `../sub`（链式；测试里为 `../../../tmp/sub`，只因测试 cwd 是 `/home/example.test/workspace`，显示目标相对 workspace 根，口径一致） |
| A05 | `git -C` | PARTIAL_UNKNOWN，MISSING_OPERAND 4-6，EXEC 保留 |
| A06/A07 | `git --git-dir=/tmp/repo/.git status`（`=` 与分开两种写法） | READ `/tmp/repo` |
| A08 | `git --git-dir=/tmp/bare.git status` | PARTIAL_UNKNOWN，GIT_WORKTREE 14-27，无 READ |
| A09 | `git --git-dir` | MISSING_OPERAND 4-13，EXEC 保留 |
| A10 | `git -C $D status`（无快照） | 仅 UNRESOLVED_VARIABLE 7-9，无 EXEC、无 READ |
| A11 | `git -C '$D' status` | 仅 LITERAL_DOLLAR 7-11 |
| A12 | `git -C /tmp clone ./local ./dest` | READ `../local` + WRITE `../dest`，out=true |
| A13 | `git -C /tmp diff HEAD` | 仅 GIT_SUBCOMMAND 12-16，无 READ |
| A14 | `git -C /tmp --git-dir=/tmp/repo/.git status` | READ `/tmp/repo`（--git-dir 后胜出） |
| A15 | `git --git-dir=/tmp/repo/.git -C /var status` | READ `/var`（-C 后胜出） |
| A16 | `git -C /tmp`（无子命令） | GIT_SUBCOMMAND 0-3 |
| A17 | `git status`（对照） | READ `.` out=false |
| A18 | `git status -C /tmp`（-C 在子命令之后） | READ `.`（不应用，符合真实 git 拒绝子命令后全局选项的行为） |

## 边界探针（B/C 组，CLI，cwd=/tmp/ws）

全部为亲自实测；除 F-01/F-02/F-03 外均符合预期，无新的 false-complete：

- B01 `git --git-dir=$D status`（未解析）：EXEC + GIT_SUBCOMMAND 4-16 + UNRESOLVED_VARIABLE 4-16，无 READ（fail-closed；与施工日志一致）。
- B02 `git --git-dir $D status`（未解析，分开写法）：仅 UNRESOLVED_VARIABLE 14-16，无 EXEC。
- B03 `git -C $D status` + `--var D=/tmp`：READ `/tmp`（快照解析通）。
- B04 `git --git-dir=.git status`：READ `.`。B05 `--git-dir=./repo/.git`：READ `repo`。
- B06/B07 两个 `--git-dir`（`=` / 分开）：后胜出，READ `/tmp/b`。
- B08 `git -C /tmp --git-dir=/tmp/bare.git status`：GIT_WORKTREE 22-35。B09 `--git-dir=/tmp/bare.git -C /tmp status`：GIT_WORKTREE 14-27（真实 git 亦失败，见对照表）。
- B10 `git -C /tmp -C $D status`：仅 UNRESOLVED_VARIABLE 15-17，无 READ/EXEC（第二个 -C 失败即全失败，正确：真实 git 在第二次 chdir 处死，status 不跑）。
- B11 `git -C -C /tmp status`：PARTIAL_UNKNOWN，GIT_SUBCOMMAND 10-14（第一个 -C 把第二个 `-C` 当值吃掉，`/tmp` 成子命令），无 READ。fail-closed；与 `git -C /nonexistent status` 仍报 READ 的“不校验存在”设计一致（C03 对照）。
- B12 `git -C '' status`：INVALID_PATH 7-9，无 EXEC —— 见 F-03（P2）。
- B13 `git --git-dir= status`：INVALID_PATH 14-14（零宽 span，见 N-01），无 EXEC；真实 git 亦 fatal，方向正确。
- B14/B15 `-c core.x=y` 插在 -C 前/后：均 READ `/tmp`。
- B16 `git -C /tmp status -- file.txt`：READ `/tmp`（pathspec 未建模，先存 P2-12，超出本任务范围）。
- B17 `git -C /tmp clone`：MISSING_OPERAND 0-17。B18 `clone ./only`：READ `../only` + GIT_CLONE_TARGET。B19 `clone https://example.com/r.git`：NETWORK + GIT_CLONE_TARGET。
- B20 `git -C .. status`：READ `..`。B21 `../..`：READ `../..`。
- B22 `git -C /tmp status; cat README.md`：后续 cat 仍解析在 `/tmp/ws` 下（README.md out=false），cwdAfter=/tmp/ws —— **shell cwd 未被 -C 移动**。B23 `--git-dir` 版同理。B31 `...; cd /tmp; cat x`：cwdAfter=/tmp、cat 得 `../x`（真正的 `cd` 仍移动 cwd）。B32 第二个 `git status` 读回 `.`。
- B24 管道 `git -C /tmp status | cat`：READ `/tmp` + 裸 cat 的 STDIN UNKNOWN（先存管道行为）。
- B25 三连 `-C /tmp -C sub -C sub2`：READ `../sub/sub2`。C13 `/tmp /var sub`：READ `../../var/sub`。
- B26 `git -C /tmp --git-dir=sub/.git status`：READ `../sub`（相对 --git-dir 按 -C 后的 cwd 解析，正确）。
- B27 `git --git-dir=/tmp/repo/.git clone ./local ./dest`：READ `../repo/local` + WRITE `../repo/dest`（clone 操作数按 work tree 重定位，正确）。
- B28 绝对路径 clone 操作数不受 -C 影响。B29 `--git-dir=... -C sub`：READ `sub`（-C 相对 shell cwd，不相对 work tree，符合真实 git：--git-dir 不 chdir）。C14 `--git-dir ... -C sub -C sub2`：READ `sub/sub2`。C15 `-C /tmp --git-dir sub/.git -C other`：READ `../other`（-C 相对 /tmp，不相对 work tree，正确）。
- B30 `git -C /tmp -C`：MISSING_OPERAND 12-14。C07 `--git-dir=...` 无子命令：GIT_SUBCOMMAND。C08 clone 带 `--depth 1`：操作数正确重定位。C09 `status --short`：READ `/tmp`。C10 同一 -C 两次：READ `/tmp`。C11 `--git-dir=/tmp/repo/.git/`（尾斜杠）：READ `/tmp/repo`。C12 `git -C ~/x status`：UNRESOLVED_TILDE（既存 tilde 立场）。C16 clone 多余操作数、C17 status 多余位置参数：均忽略（先存行为）。C18 `-C /tmp -C /var clone ...`：按最后的 -C 重定位。
- C01/C02：见 F-02。C03 `git -C /nonexistent status`：READ `/nonexistent` COMPLETE（不校验路径存在，先存设计；B11 的判定以此为准）。C04 `--git-dir "$D"` 未解析：仅 UNRESOLVED_VARIABLE。C05 `-C "$D"` + 快照：READ `/tmp`。C06：见 F-01。

## 真实 git 对照（/usr/lib/git-core/git.real，git 2.43.0；/usr/bin/git 在本 VM 是 hatch-git shim，会拦截，须用 git.real）

| 行为 | 真实 git 2.43 | 分析器 | 结论 |
|---|---|---|---|
| `git -C/tmp status` | `unknown option: -C/tmp`，exit 129 | GIT_OPTION，EXEC 保留 | 一致；施工注释的说法逐字证实 |
| `git -C /tmp -C sub status`（sub 存在） | chdir 链式生效（报错为“not a git repository”，即已切到 /tmp/sub） | 链式解析 | 一致 |
| `--git-dir` 两次 | 后胜出（exit 0） | 后胜出 | 一致 |
| `git --git-dir=<bare> -C /tmp status` | `fatal: this operation must be run in a work tree`，exit 128 | GIT_WORKTREE | 方向一致（均失败） |
| `git -C /tmp -- status` | `unknown option: --`，exit 129 | READ `/tmp` + COMPLETE | **不一致，见 F-01** |
| `git -C '' status` | exit 0（空 -C 为 no-op，status 正常跑） | INVALID_PATH，无 EXEC | **不一致，见 F-03（漏报方向）** |
| `git --git-dir= status` | `fatal: not a git repository: ''` | INVALID_PATH，无 EXEC | 方向一致（均失败） |

## Findings

### F-01 · P1（先存，FIX-14  sharpen，非本 diff 引入）：`git -C /tmp -- status` 报 COMPLETE + READ /tmp，真实 git exit 129

- 复现：`git -C /tmp -- status` → `status=COMPLETE_WITHIN_SUBSET cwdAfter=/tmp/ws effects=[READ native.git.read '/tmp' 0-3; EXEC native.git.exec 'git'] unknowns=[]`；`git -- status` 同理报 READ `.` COMPLETE。
- 真实：`/usr/lib/git-core/git.real -C /tmp -- status` → `unknown option: --`，exit 129，什么都不读。
- 根因：`src/rules/bash.ts:363-369`（`classifyArgs`）把 `--` 当作 flags 结束符，之后 `status` 仍成为首个 positional（子命令）；`resolveGitDirectories`（`:2046`）循环里 `--` 无任何分支，静默跳过。FIX-14 之前已是如此——已在 base `e345a7c` 上对照复现：`git -- status` → READ `.` COMPLETE；`git -C /tmp -- status` → READ `.` COMPLETE（当时还是 P1-07 的错目标）。即：先存的 false-complete，FIX-14 把错误目标从 `.` 改成了更具体的 `/tmp`，未引入新类别。
- 建议后续任务：`--` 出现在子命令之前时按真实 git 拒绝（UNKNOWN `GIT_OPTION`，与已处理的 attached `-C<dir>` 同一类，复用 `unknown.git-option`）；或至少让 `resolveGitDirectories` 遇 `--` 即停。注意 `status` 后的 `--`（pathspec 分隔，如 `git status -- file`，B16 已验证 READ /tmp）是另一位置，不应同等处理。
- 不挡本轮 VERIFIED 的理由：根因在 FIX-14 之前已存在（base 对照为证），且超出任务卡字面范围（任务卡只要求 `-C`/`--git-dir`）；与 FIX-06 审查把先存 P1（F-01）登记为 follow-up 的先例一致。

### F-02 · P2（fail-closed 漏报）：内联 `--git-dir=<含变量的值>` 快照可解时仍不识别，READ 漏报

- 复现：`git --git-dir=$D status` + `--var D=/tmp/repo/.git` → `status=PARTIAL_UNKNOWN effects=[EXEC; UNKNOWN unknown.git-subcommand 4-16] unknowns=[GIT_SUBCOMMAND 4-16]`，无 READ；`git --git-dir=/tmp/$D/.git status` + `--var D=repo` 同理（GIT_SUBCOMMAND 4-26）。对照：分开写法 `git --git-dir $D status` + 同一快照可正确 READ `/tmp/repo`（测试已覆盖）。
- 根因：parser 把 `--git-dir=$D` 解析为 concatenation（非 `word`），`classifyArgs`（`src/rules/bash.ts:363` 的 `arg.kind === "word"` 门）不把它认作 flag，于是它成了首个 positional（子命令）；`resolveGitDirectories` 里内联值的处理（`:2137` 的 `cls.inlineValues.get(i)`）对动态值不可达。未解析变量时仍有 UNRESOLVED_VARIABLE 兜底（B01），不构成 false-complete；只有快照可解时才静默漏掉 READ。
- 建议后续任务：让 git 全局选项的 `--opt=value` 在含变量时也能走内联值解析（或在 subcommand 位置遇到 `--git-dir=*` 时按 git-dir 处理），并补快照测试；与 P1-06 词拆分裁决（FIX-12）可能相关。

### F-03 · P2（fail-closed 漏报）：`git -C '' status` 报 INVALID_PATH、无 EXEC，真实 git 视空 -C 为 no-op 且正常跑 status

- 复现：`git -C '' status` → `status=PARTIAL_UNKNOWN effects=[UNKNOWN unknown.invalid-path 7-9] unknowns=[INVALID_PATH 7-9]`。
- 真实：`git.real -C '' status` → exit 0，status 正常输出。
- 根因：空串进 `resolveOperand`/`resolvePath` 得 INVALID_PATH（与 `--git-dir=` 空值同款处理）。`--git-dir=` 空值时 INVALID_PATH 方向是对的（真实 git fatal），但 `-C ''` 真实行为是 no-op，二者被同一分支处理。影响极小（空 -C 是病态输入），且方向是漏报不是误报。
- 建议后续任务：`-C ''` 按 no-op 处理（等同无 -C），或在注释里登记该偏差；顺带确认 `git --git-dir ''`（分开空值）的行为是否与内联一致。

### N-01 · nit（ cosmetic）：`git --git-dir= status` 的 INVALID_PATH span 为零宽 14-14

- 复现：B13 → `UNKNOWN unknown.invalid-path 14-14`。空内联值经 `inlineValueSpan` 得零宽 span。行为本身正确（fail-closed，真实 git fatal），仅 span 不指向任何字符。建议后续顺带修（空值 span 指向整个 `--git-dir=` 参数）。

## 新测试核实

- 数量：`tests/semantics/bash.test.ts` 的 `it("` 计数 158（base）→ 173（本 commit），新增 15 个，与 diff 的 `+ it(` 15 行一致；`npx vitest run tests/semantics/bash.test.ts` 173/173 通过。
- 覆盖真实性：逐条读过 15 个新测试的断言（不只看名字），并用 CLI 独立复现了每条的核心断言——包括链式 `-C` 的显示目标（测试 `../../../tmp/sub` vs CLI `../sub` 只是 cwd 不同导致的相对显示差异，绝对目标同为 `/tmp/sub`）、快照变量、bare repo、attached `-C`、clone 重定位、跨 `-C`/`--git-dir` 后胜出。无“只测名字不测行为”的测试。
- 未覆盖（测试与探针均未覆盖，建议后续补）：F-01 的 `--` 分隔符、F-02 的内联含变量 `--git-dir` 快照、F-03 的空 `-C`；另 `git -C` 后的 `-c` 值含 `=` 的边界（B14/B15 只覆盖了简单值）未深究。

## 禁改文件核对

`git diff --name-only e345a7c..7d098c8 -- fixtures/commands fixtures/expected fixtures/ORACLE_INDEX.md package-lock.json evidence/s0/ METRICS_REPORT.md` → 空输出，**零改动**。全 diff 仅 9 个文件：`src/rules/bash.ts`、`tests/semantics/bash.test.ts`、7 份 `evidence/tests/t013-fix14-*.log`。另核对：`verify:review-pack` 未跑（其门禁锚定旧候选 commit，P0 波合并后结构性 FAIL 已登记在 MEMORY 中，与本任务无关）。

## 全量与 oracle

- `npm run typecheck`：exit 0。
- `npm run verify:oracle`：1277 检查 0 失败，PASS（60 fixtures；与施工日志一致）。
- `npm test`（全量）：1072 通过 / 2 失败 —— `tests/metrics/metrics.test.ts` §11.3 P95 ≤300ms、`tests/server/launch.test.ts`（serve 启动 60s 超时）。两者与 FIX-14 无关（metrics 性能门禁、server 启动；本 diff 只改 git 规则 + 其测试），且**在 base `e345a7c` 上重跑同样 2 失败**（2 failed / 5 passed），确为既存负载敏感 flake（与 FIX-05 合并记录里登记的两项一致）；隔离重跑本轮仍失败，不影响结论。
- 施工方 7 份 evidence log 与本审查的复现一致（after-cli 23 行逐行对过；base-flakes log 的存在与上述 base 复现相符）。

## 查过的范围与未覆盖的边界

- 查过：P1-07 全部验收点；相对/多 -C/链式/悬空/attached/`--git-dir` 两种写法/bare/变量（未解析、字面、快照）/clone 操作数重定位/跨选项后胜出/子命令后 -C/无子命令；cwd 不被移动（B22/B23/B31/B32）；真实 git 2.43 对照 7 项；base 对照（`--`、2 项全量失败）；禁改文件；新测试逐条。
- 未覆盖：pwsh 侧（任务为 Bash only，`git -C` 的 pwsh 等价物不在本任务范围）；`--work-tree`（真实 git 另有该选项，任务卡未要求）；`git -C` 与 `GIT_DIR`/`GIT_WORK_TREE` 环境变量联用；`-C` 指向含空格/Unicode 的路径（span 口径属 FIX-02 已修范围）；`verify:review-pack`（见上）。
