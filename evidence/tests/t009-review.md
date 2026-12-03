# P036 T009 独立审查记录 (TASK_ID: P036-T009-REVIEW)

- 审查员：独立会话，与施工员隔离；只审查，不改代码、不合并。
- 对象：worktree `~/workspace/projects/P036-shellfootprint-t009`，分支 `t009`，施工提交 `9d92a0c`（base main `41672bd`）。
- 任务卡：`~/workspace/verify/p036/IMPLEMENTATION_PLAN.md` §6 T009；项目书 `~/workspace/verify/p036/PROJECT_BOOK.md` §4、§6.3/§6.4、FR-11/FR-12。
- 环境：Node v24.22.1，npm 10.9.4。审查员全部命令亲自重跑，非复述施工员日志。

## 亲自重跑结果（逐条）

| # | 命令 | 退出码 | 结果 |
|---|---|---|---|
| 1 | `npm run test:cli` | 0 | 57/57 通过（args 25、format 8、run 17、e2e 7；run 的 17 由 11 个 `it(` + 1 个 `it.each` 6 例构成） |
| 2 | `npm run typecheck` | 0 | 0 错误 |
| 3 | `npm test` 全量 | 0 | 782/782，19 个文件全部通过 |
| 4 | `npm run cli -- analyze --shell bash --cwd "$PWD" --command "find ./tmp -type f -delete" --format json` | 0 | 见 F-01：stdout 含 npm banner（237 字节），整份 JSON.parse 失败；从首个 `{` 起解析成功，status COMPLETE_WITHIN_SUBSET，commandSha256 与 `sha256("find ./tmp -type f -delete")=b396d407…` 一致，报告内无原始命令 |
| 5 | `node --no-warnings --experimental-transform-types bin/shellfootprint.js analyze --shell bash --cwd "$PWD" --command "find ./tmp -type f -delete" --format json` | 0 | stdout 为纯一份 JSON，整份解析成功；schema `shellfootprint.report/v1`，status COMPLETE_WITHIN_SUBSET，effects READ tmp/ + DELETE tmp/ + EXEC find，unknowns 0；stderr 仅 cwd 来源标注 |
| 6 | `npm run cli --silent -- analyze … --format json` | 0 | stdout 整份 JSON 可解析，status COMPLETE_WITHIN_SUBSET（F-01 的修复方向验证） |
| 7 | 文本默认格式：`… analyze --shell bash --command "rm -rf /tmp/x"`（无 --format/--cwd） | 0 | 默认 text；cwd 来源标注为 `default: startup working directory (process.cwd())`；无原始命令全文，只有 sha256 |
| 8 | 用法错误：缺 `--shell`、非法 `--format yaml`、未知子命令 | 均为 2 | 错误在 stderr，不含命令文本 |
| 9 | `--help` / `--version` | 均为 0 | `shellfootprint 0.1.0` |
| 10 | `--var SECRET=topsecret-value-123`（JSON 与 text） | 0 | stdout/stderr 中 `topsecret` 出现 0 次；用法错误也不回显 `--var` 值 |
| 11 | pwsh 默认 cwd（Linux 路径）`Get-Content ./notes.txt` | 0 | PARTIAL_UNKNOWN，UNKNOWN_CWD，cwd null（见裁决 3） |
| 12 | pwsh 显式 Windows cwd `C:\Users\sam\work`，同一命令 | 0 | COMPLETE_WITHIN_SUBSET，READ notes.txt（`pwsh.get-content.read`） |
| 13 | pwsh 显式 Linux cwd `$PWD`，同一命令 | 0 | 与 11 完全相同（PARTIAL_UNKNOWN / UNKNOWN_CWD）——对照实验证明是核心行为 |
| 14 | 去掉 `--experimental-transform-types` 跑 CLI | 1 | `SyntaxError [ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX]: TypeScript parameter property is not supported in strip-only mode`（见裁决 1） |
| 15 | `git status --short`（全部 CLI 运行后） | — | 干净：CLI 运行未在 worktree 内新建任何文件 |

## diff 核对

- `git diff --name-only 41672bd..9d92a0c` = 14 文件：`bin/shellfootprint.js`、`bin/ts-resolve-hooks.mjs`、`src/cli/{args,format,main,run}.ts`、`tests/cli/{args,format,run,e2e}.test.ts`、`evidence/tests/t009-{cli-acceptance,test-cli,typecheck}.log`、`package.json`。
- 禁改文件零触碰：`src/core|src/rules|src/parser|src/paths|src/ui|fixtures|evidence/s0|package-lock.json` 无命中。
- `package.json`（单行 JSON）：与 base 逐键比对，仅 scripts 增加两行——`test:cli: vitest run tests/cli`、`cli: node --no-warnings --experimental-transform-types bin/shellfootprint.js`；其余键无变化。
- 静态约束 grep（`src/cli/` + `bin/`）：`child_process|spawn|execSync|process.env|eval(|fetch(|writeFile|createWriteStream|fs.` 全部命中仅为注释中提及（`args.ts:4`、`run.ts:8`、`main.ts:5` 的“no process.env / no filesystem”说明），无真实调用；`src/cli/` 内无 `process.env`、`node:fs`、`node:child_process` 调用。唯一真实 FS 调用是 hook 的 `existsSync`（见裁决 1）。

## 三点裁决

### 裁决 1：`bin/ts-resolve-hooks.mjs` 可接受（两层障碍均已最小复现证实）

- 障碍 A（导入重映射）：最小复现 `/tmp/t009-review/repro1/`——`dep.ts` 存在时，`import "./dep.js"` 与 extensionless `import "./dep"` 在 plain `node` 下均 `ERR_MODULE_NOT_FOUND`（exit 1，Node v24.22.1）。证实 Node 24 类型剥离不做 `.js`→`.ts` 重映射。
- 障碍 B（参数属性）：最小复现 `param.ts`（`constructor(private readonly n: number)`）在 strip-only 下 `SyntaxError [ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX]`（exit 1），`--experimental-transform-types` 下输出 `3`（exit 0）。`src/rules/bash.ts:362` 确有 `constructor(private readonly parse: BashParseResult, …)`，故 `--experimental-transform-types` 必需；无该 flag 时 CLI 本体亦 exit 1（重跑 14）。
- `existsSync` 裁决：项目书 §6.3.5“不调用 realpath、stat 或目录枚举”与 §6.4“不读取 process.env”针对的是**分析行为**（被分析命令的路径解析与变量来源），任务卡 §Day 5 同文。hook 的 `existsSync`（`bin/ts-resolve-hooks.mjs:17-20`）只在**模块加载时**对相对导入的候选同名 `.ts` 做存在检查，不读取被分析命令的路径、变量或用户文件；且 Node 模块加载本身必然访问文件系统。hook 仅处理 `./`/`../` 开头、仅当同名 `.ts` 存在时短路，其余一律落回默认解析。结论：**不违反任务卡与项目书原文，可接受**。见 F-02（仅 `run.ts` 注释措辞过宽）。

### 裁决 2：`npm run cli` 的 stdout 不是纯 JSON——验收口径需修正，但不是 CLI 的缺陷

- 实测：npm stdout 前 237 字节为 banner（`> shellfootprint@0.1.0 cli` + 完整 argv 回显，**其中含有原始命令文本** `find ./tmp -type f -delete`）；整份 `JSON.parse` 失败（`Expecting value: line 2 column 1`），从首个 `{` 切片后解析成功且报告正确。CLI 自身 stdout（直接 node 调用，重跑 5）是纯 JSON。
- 任务卡验收命令原文是 `npm run cli -- … --format json`，预期证据写“stdout JSON”。按字面理解，该验收口径**未满足**——`npm run cli` 的 stdout 不是可直接管道进 JSON 解析器的 JSON，且 banner 回显还会把原始命令写进 stdout（若用户重定向到文件，即变相持久化命令，见 F-01）。
- 但这是 npm 的行为，不是 CLI 的缺陷：CLI 已做到“JSON 模式 stdout 只有一份报告”（stderr 承载 cwd 标注），e2e 测试（`tests/cli/e2e.test.ts:93-135`）也已明确写出 banner 并从 `{` 起解析。结论：**CLI 通过 FR-11；验收口径应修正为直接 node 调用或 `npm run cli --silent`**（`--silent` 已验证整份可解析，exit 0）。见 F-01（P2 文档项）。

### 裁决 3：pwsh 默认 cwd 下 PARTIAL_UNKNOWN（UNKNOWN_CWD）是 T008 核心行为，不是 CLI 传参错误

- 三次对照：默认 Linux cwd → PARTIAL_UNKNOWN/UNKNOWN_CWD/cwd null（重跑 11）；显式 Windows cwd → COMPLETE_WITHIN_SUBSET + READ（重跑 12）；显式 Linux cwd → 与默认完全相同（重跑 13）。CLI 只是原样传 cwd 并在 stderr 正确标注来源（`default: startup working directory` vs `explicit --cwd`），未改写、未猜测。
- 根因在核心（T009 未触碰）：`src/paths/resolve.ts:475,487`（UNKNOWN_CWD）、`src/core/report.ts:311`（T005 F-10：非法初始 cwd 致 workspace root 未知）。结论：**核心行为已证实，CLI 无责**。附带：`report.ts:311` 的 limitation 文案称“The initial cwd is not an absolute path”，而实测 cwd 是绝对 POSIX 路径、只是与 windows 平台 flavour 不匹配——措辞不准，属既有核心文案问题，见 F-03（T009 依任务卡禁改核心，不作 T009 缺陷）。

## Findings

- **F-01（P2）：验收口径与文档未区分“npm run cli 的输出”与“CLI 自身的 stdout”。** 证据：重跑 4（npm stdout 前 237 字节 banner + argv 回显含原始命令，整份 JSON.parse 失败）vs 重跑 5（直接 node，纯 JSON）；`src/cli/args.ts` USAGE 称“JSON output is exactly one shellfootprint.report/v1 report on stdout”，`bin/shellfootprint.js:27` 称“Run it as `npm run cli -- analyze ...`”，两处均未说明 npm 包装会污染 stdout。e2e 测试虽已处理 banner（`tests/cli/e2e.test.ts:127-135`），但用户文档层面无此区分。修复方向：任选其一并写进 USAGE/bin 注释与任务卡验收说明——(a) 机器可读调用改用直接 node 形式；(b) 验收命令改用 `npm run cli --silent -- …`（已验证整份可解析）；并注明 npm banner 回显含原始命令文本，重定向 npm stdout 到文件不等于 CLI 持久化。非 CLI 缺陷，不阻塞 PASS。
- **F-02（P2）：`src/cli/run.ts:8` 头注释措辞过宽。** 称 runner“never touches the real filesystem”，但启动链 `bin/ts-resolve-hooks.mjs:17-20` 在加载时调 `existsSync`。该调用本身可接受（见裁决 1），只是注释与事实不符。修复方向：将注释收窄为分析行为（不 stat/realpath/枚举被分析路径、不读 process.env），并注明“模块加载时的 import 解析除外”。不阻塞 PASS。
- **F-03（P2，既有核心文案，T009 范围外）：`src/core/report.ts:311` 的 limitation 文案不准。** pwsh + 绝对 POSIX cwd 时文案仍称“The initial cwd is not an absolute path”，实际原因是 flavour 不匹配（T005 F-10）。状态与 effects 均正确，仅文案误导。修复方向：由核心后续任务改写为 flavour 不匹配表述；T009 依任务卡禁改核心，不得顺手改。不阻塞 PASS。
- **F-04（P2）：退出码 1（内部错误）分支零测试覆盖。** `src/cli/run.ts` 定义了 0/1/2 映射，但 `tests/cli/` 全文无 `EXIT_INTERNAL`、`toBe(1)` 或 `internal error` 命中；0 与 2 均有直接调用覆盖（重跑 5/7/8/11-13）。该分支在实践中几乎不可达（需 `analyzeCommand` 抛非 TypeError/RangeError 或 `validateReport` 失败），但作为 CLI 契约的一部分应有覆盖或书面说明不可达原因。修复方向：为 `runCli` 注入可替换的分析函数（或构造可触发的输入）补一个 exit-1 测试；若认定不可达，则在 `run.ts` 注释中写明并记入测试说明。不阻塞 PASS。

## 观察（非 findings）

- O-01：CLI 依赖两项 Node 实验特性（类型剥离 + `--experimental-transform-types`），`--no-warnings` 压掉了实验警告。Node 24.22.1 上已验证可用；若 Node 变更实验 flag，CLI 将失效。冻结/发布时可考虑构建步骤，但超出 T009 范围。
- O-02：自定约定逐项核对均通过——默认格式 text、默认平台 bash→posix/pwsh→windows、退出码 0（含 PARTIAL_UNKNOWN）/2（用法错误）/1（内部错误，代码层面）、cwd 来源标注（JSON 模式走 stderr、text 模式走 stdout）、`--var` 值不回显（stdout/stderr 均为 0 命中）、默认不持久化原始命令（全部运行后 `git status` 干净）。

## 结论

**PASS**——施工员自述全部复核属实（test:cli 57/57、全量 782/782、typecheck 0、验收 exit 0、commandSha256 一致）；diff 仅限允许文件；三点裁决均已证实（hook 可接受、npm banner 非 CLI 缺陷、pwsh UNKNOWN_CWD 属核心行为）。4 项 findings 均为 P2 文档/测试覆盖项，无 P0/P1，建议按 F-01~F-04 修复方向在后续任务（T012/T013 或 T009 跟进）中处理，不阻塞合并。
