# P036 ShellFootprint — S0 报告（T001，Parser Spike）

- 报告日期：2026-12-01（UTC）
- 结论：**S0 PASS**——两种语法最小样本解析通过，版本已冻结，parser/grammar/license 记录齐备。
- 工作区：`/home/hatch/workspace/projects/P036-shellfootprint`
- 规范：PROJECT_BOOK.md 1.0.0 / IMPLEMENTATION_PLAN.md 1.0.0（`~/workspace/verify/p036/`）
- 备注：本次为重跑（2026-11-30 约 10:43 GMT 上一轮 S0 被停下，无产出、无 verdict）。重跑按小步执行、每步写盘；本报告只引证据文件路径，不复述被移除内容。

## S0 退出条件逐项核对（计划 §2）

| 条件 | 结果 |
|---|---|
| 两种语法最小样本解析通过 | 通过。Bash 5 条 + PowerShell 5 条，根节点均为 `program`，`hasError: false`；另各 1 条错误样本，`hasError: true` 且含 ERROR 节点 |
| Node/OS/依赖版本冻结在 `package-lock.json` | 通过。lockfile v3；见 `evidence/s0/TOOLCHAIN.md` 与 `evidence/s0/PARSER_APPROACH.md` |
| parser/grammar/license 记录齐备 | 通过。三包均为 MIT，LICENSE 文件均在 `node_modules/<pkg>/LICENSE` 核对过 |
| `S0_REPORT.md`、原始日志和 parser tree 输出归档 | 通过。本文件；日志 `evidence/s0/logs/`；树输出 `parser-smoke/` |

## 各步结果

| 步 | 内容 | 退出码 / 结果 |
|---|---|---|
| 1 | 环境探测 | 全部命令 exit 0。Node v24.22.1、npm 10.9.4、linux x64、git 2.43.0、Ubuntu 24.04.5 LTS、4 核、内存可用 831 MiB、磁盘可用 78G、Playwright 缓存 2.7G。证据：`evidence/s0/ENVIRONMENT.md` |
| 2 | 最小工程 | typecheck 0、build 0，dist/ 已生成。TS 5.9.3、Vite 7.3.8、Vitest 5.1.2、Playwright 1.65.1、React 19.3.1。证据：`evidence/s0/TOOLCHAIN.md`、`evidence/s0/logs/s0-typecheck.log`、`evidence/s0/logs/s0-build.log` |
| 3 | Bash parser | tree-sitter 0.25.1 + tree-sitter-bash 0.25.1（MIT，原生 prebuild）。smoke 2/2 通过。证据：`tests/parser-smoke/bash.test.ts`、`parser-smoke/bash-*.txt`、`evidence/s0/logs/s0-bash-smoke.log` |
| 4 | PowerShell parser | tree-sitter-pwsh 0.38.1（MIT，wharflab，原生 prebuild）。smoke 2/2 通过。证据：`tests/parser-smoke/powershell.test.ts`、`parser-smoke/pwsh-*.txt`、`evidence/s0/logs/s0-pwsh-smoke.log` |
| 5 | 冻结 | 方案、版本、许可、支持语法表、UNKNOWN 表、错误映射已冻结。证据：`evidence/s0/PARSER_APPROACH.md` |
| 6 | 验收 | `npm ci` 0、`npm run typecheck` 0、`npm run test:parser-smoke` 0（2 文件，4 测试）、`npm run build` 0。日志：`evidence/s0/logs/s0-npm-ci.log`、`s0-typecheck-final.log`、`s0-test-parser-smoke.log`、`s0-build-final.log` |

## 途中修正（均有据，非静默改动）

1. `@vitejs/plugin-react` 最新 6.x 要求 Vite ^8，与计划 Vite 7.x 冲突（npm ERESOLVE）；锁定 5.2.0。记录在 `evidence/s0/TOOLCHAIN.md`。
2. tsconfig project-references 写法报 TS6306/TS6310；改为双 tsconfig 各自 `--noEmit -p` 检查，build 先 typecheck 再 vite build。
3. tree-sitter 0.25.x 的 `isMissing` 是布尔属性不是方法；smoke 测试初版因此报错，已修正。
4. tsconfig `types` 只含 `vitest/globals` 时找不到 node 类型（TS2307/TS2591）；补 `"node"` 后通过。
5. `tree-sitter-pwsh` 绑定为 ESM（含顶层 await），`require()` 在 Node 24 上报 `ERR_REQUIRE_ASYNC_MODULE`；改用动态 `import()`，另有 DEP0151 警告（仅警告）。T004 须沿用此方式。

## Parser 方案要点

- 原生 NAPI prebuild 加载，无须编译；WASM 备选未启用（无 ADR，因未切换）。
- 错误映射：`hasError === true` 或树含 ERROR / MISSING 节点 → 该源码范围 UNKNOWN；命令边界无法恢复 → PARSE_ERROR。
- 全程只做静态解析，未执行任何测试命令字符串。

## 已知局限

- PowerShell grammar 把部分路径/参数解析为 `generic_token`（如 `.\README.md`），无专用路径节点；路径语义由 T004/T005 处理。
- `tree-sitter-pwsh` ESM-only 绑定与 DEP0151 警告（见上）。
- 本机内存紧张（可用约 831 MiB）。
- Windows 未验证（NOT_TESTED）。
