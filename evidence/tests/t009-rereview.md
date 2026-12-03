# P036 T009 独立复审记录（TASK_ID: P036-T009-REREVIEW）

- 复审员：全新会话，与施工员、修复员隔离；只复审，不改代码、不合并。
- 对象：worktree `~/workspace/projects/P036-shellfootprint-t009`，分支 `t009`，施工提交 `9d92a0c`，修复提交 `d09d494`（base main `41672bd`）。
- 审查记录：`evidence/tests/t009-review.md`（结论 PASS，4 项 P2：F-01/F-02/F-03/F-04）。
- 环境：Node v24.22.1（`node --version` 复审时与审查记录一致）。本记录全部命令由复审员亲自重跑，非复述修复员日志。

## 亲自重跑结果（逐条）

| # | 命令 | 退出码 | 结果 |
|---|---|---|---|
| 1 | `npm run test:cli` | 0 | 59/59 通过（4 文件；审查时 57/57，+2 即 F-04 的两个新测试） |
| 2 | `npm run typecheck` | 0 | 0 错误 |
| 3 | `npm test` 全量 | 0 | 784/784，19 文件全部通过（审查时 782/782，+2） |
| 4 | `npm run cli --silent -- analyze --shell bash --cwd "$PWD" --command "find ./tmp -type f -delete" --format json` | 0 | 整份 stdout 可 JSON 解析（1875 字节）；schema `shellfootprint.report/v1`，status `COMPLETE_WITHIN_SUBSET`，commandSha256 `b396d407…` 与 `sha256("find ./tmp -type f -delete")` 一致；stdout 内无原始命令文本；stderr 仅 cwd 来源标注 |
| 5 | `node --no-warnings --experimental-transform-types bin/shellfootprint.js analyze --shell bash --cwd "$PWD" --command "find ./tmp -type f -delete" --format json` | 0 | 整份 stdout 可 JSON 解析，字节数、schema、status、sha 均与重跑 4 完全相同（`cmp` 一致）；stdout 内无原始命令文本 |
| 6 | 对照：`npm run cli -- analyze … --format json`（plain，不加 `--silent`） | 0 | stdout 首行仍为 npm banner（含完整 argv 回显），整份 `JSON.parse` 失败（`Expecting value: line 2 column 1`）——与新版 USAGE/bin 注释所述一致，属于已披露的 npm 行为，非 CLI 缺陷 |
| 7 | `npm run cli --silent -- --help` | 0 | 含新文案：npm banner 说明、直接 node 形式与 `--silent` 形式两条机器可读调用路径 |
| 8 | `git status --short`（全部 CLI 运行后） | — | 干净（除复审前已存在的未跟踪文件 `evidence/tests/t009-review.md` 外无新增；CLI 运行未新建文件） |

## 逐项结论

### F-01（P2，验收口径与文档）— FIX VERIFIED

- `src/cli/args.ts` USAGE 现写明：JSON 是“CLI 自身 stdout 上恰好一份报告”；npm 会 prepend banner（含完整 argv 回显、即原始命令文本），故 plain `npm run cli` stdout 不是纯 JSON；机器可读调用给直接 node 形式与 `npm run cli --silent -- …` 两条路径。
- `bin/shellfootprint.js` 头注释同步改写，推荐直接 node 或 `--silent`，注明 banner 含原始命令。
- 准确性亲自验证：重跑 5 的直接 node 命令与注释所写逐字一致且真实可用；重跑 4 的 `--silent` 真实去 banner，stdout 与直接 node 形式 `cmp` 完全相同；重跑 6 的对照证实 plain npm 仍污染 stdout，与新文档所述一致，无夸大、无遗漏。

### F-02（P2，run.ts:8 注释过宽）— FIX VERIFIED

- `src/cli/run.ts:8-17` 现收窄为：分析本身不 stat/realpath/枚举被分析路径（book §6.3.5），模块加载除外；hook（`bin/ts-resolve-hooks.mjs`）仅在加载时对相对导入检查同名 `.ts` 是否存在，Node 模块加载本身必然读文件；该检查不触碰被分析命令的路径。
- 与 hook 源码逐项比对属实：hook 只处理 `./`/`../` 开头 specifier，候选仅 `.js`→`.ts` 与无扩展名→`.ts`/`/index.ts`，`existsSync` 只查候选文件存在性，不读取被分析命令的任何路径、变量或用户文件。注释措辞与事实一致。

### F-04（P2，退出码 1 零测试覆盖）— FIX VERIFIED

- `src/cli/run.ts` 新增 `CliDeps`（`analyze?: typeof analyzeCommand`），`runCli(argv, io, deps = {})`，默认仍为核心 `analyzeCommand`；既有调用方（`main.ts`）未改签名，typecheck 0 证实兼容。
- `tests/cli/run.test.ts` 新增 `describe("runCli — internal errors (exit 1, stderr only)")`，两个测试均严格：
  - 注入抛 `Error("simulated core failure")` 的 analyze：断言 `code === EXIT_INTERNAL`（1）、stdout 为空、stderr 含 `shellfootprint: internal error:`、stderr 不含原始命令 `find ./tmp -type f -delete`。
  - 注入返回 `{...real, schema: "not-a-report"}` 的 analyze：断言 exit 1、stdout 为空、stderr 含 `shellfootprint: internal error: produced report failed validation`、stderr 不含原始命令。
- 注入有效性：若注入被忽略，测试 1 将走真实分析得 exit 0 而失败；两测试均在 59/59 内通过，且分别覆盖 throw 分支与 `validateReport` 失败分支（run.ts 的两个 exit-1 返回点）。
- 计数：test:cli 57→59、全量 782→784，增量恰为这两个测试，无其他测试变动。

### F-03（P2，核心文案，T009 范围外）— 未碰确认

- `git diff --name-only 9d92a0c..d09d494` 共 8 文件：`bin/shellfootprint.js`、`src/cli/args.ts`、`src/cli/run.ts`、`tests/cli/run.test.ts` 及 4 份修复证据日志；无 `src/core` 文件。
- `src/core/report.ts:311` 文案仍为原文 `The initial cwd is not an absolute path, so relative paths could not be resolved (T005 F-10: …)`，未改动。
- 修复员“已记入已知局限”属实：`evidence/tests/t009-fix1-cli-acceptance-silent.log:109-112` 明确记录 F-03 未修、原因（flavour 不匹配）与后续归属（later core task），core 未触碰。

## 禁改文件与静态约束（复审员亲自核对）

- 禁改文件零触碰（修复 diff 范围）：`src/core`、`src/rules`、`src/parser`、`src/paths`、`src/ui`、`fixtures/`、`evidence/s0/`、`package-lock.json` 均无命中；`package.json` 在修复 diff 中无变化（base→修复的唯一改动仍是 T009 施工已审过的两条 scripts：`test:cli` 与 `cli`）。
- 静态约束：`src/cli/` + `bin/` 内 `child_process|spawn|execSync|process.env|eval(|fetch(|writeFile|createWriteStream` 的命中仅为三处文档注释（`args.ts:4`、`run.ts:8`、`main.ts:5` 的“no process.env / no filesystem”说明），无真实调用；`src/cli/` 内无 `process.env`、`node:fs`、`node:child_process` 真实调用。hook 的 `existsSync` 为 T009 施工既有、审查裁决 1 已接受，修复未碰该文件。

## 新发现

无。逐项复审未发现新的 P0/P1/P2 问题。

## 结论

**FIX VERIFIED**——F-01、F-02、F-04 均已修复且经复审员亲自重跑证实；F-03 确认未碰 core 且已在修复证据日志中记为已知局限。修复员自述全部属实（test:cli 59/59、全量 784/784、typecheck 0、--silent 与直接 node 验收 exit 0 且整份 stdout 可 JSON 解析、schema 与 commandSha256 一致、报告内无原始命令）。
