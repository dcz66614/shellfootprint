# P036 ShellFootprint — S0 Parser 方案冻结（T001 第 5 步，2026-12-01）

## 方案决定

- Parser 路径：**tree-sitter Node 原生绑定（NAPI prebuild）**，两种 grammar 均用其 npm 包自带的 linux-x64 prebuild 直接加载，安装过程无须编译。
- WASM 备选：**未启用**。两种 grammar 包内虽自带 `.wasm` 文件（`tree-sitter-bash.wasm`、`tree-sitter-powershell.wasm`），但原生绑定已可稳定工作，按计划 §2 第 5 条，只有原生依赖安装失败时才验证 WASM 备选并记 ADR；本次不需要切换，故无 ADR。
- 加载方式差异（实测）：
  - Bash：`require("tree-sitter-bash")`（CJS）直接可用，`parser.setLanguage(Bash)`。
  - PowerShell：`tree-sitter-pwsh` 0.38.1 的 Node 绑定是 ESM（`bindings/node/index.js` 用顶层 await），`require()` 在 Node 24 上报 `ERR_REQUIRE_ASYNC_MODULE`；必须用动态 `import()` 取 `.default`。另有 DEP0151 弃用警告（包 `main` 字段缺扩展名），仅为警告，不影响运行。T004 须沿用动态 import 方式。

## 版本与许可（均已冻结进 package-lock.json v3）

| 组件 | 版本 | 许可 | 来源仓库 |
|---|---|---|---|
| tree-sitter（Node binding / runtime） | 0.25.1 | MIT | github.com/tree-sitter/node-tree-sitter |
| tree-sitter-bash | 0.25.1 | MIT | github.com/tree-sitter/tree-sitter-bash |
| tree-sitter-pwsh | 0.38.1 | MIT | github.com/wharflab/tree-sitter-powershell（LICENSE 版权：Airbus CERT, 2023） |
| Node.js | v24.22.1 | — | 实测，linux x64 |
| TypeScript / Vite / Vitest / Playwright | 5.9.3 / 7.3.8 / 5.1.2 / 1.65.1 | 见 TOOLCHAIN.md | — |

三份 LICENSE 文件均已核对存在于 `node_modules/<pkg>/LICENSE`。兼容性：runtime 0.25.1 + 两种 grammar 在 Node v24.22.1 / linux-x64 上实测解析通过（各 5 条样本 + 1 条错误样本，见 `parser-smoke/`）。

## 冻结支持语法表（S0 范围，依据 PROJECT_BOOK §4.3 MVP 子集）

Bash：简单命令、命令列表、`;`、`&&`、`||`、管道 `|`；重定向 `>`、`>>`、`<`、`2>`、`2>>`、`2>&1`；静态字面量路径、简单 `$VAR`/`${VAR}`、前缀赋值；字面量参数识别的 `cd`、`pwd`、`cat`、`head`、`tail`、`grep`、`wc`、`find`、`rm`、`rmdir`、`mkdir`、`touch`、`cp`、`mv`、`tee`、`curl`、`wget`、`git`、`npm`、`pnpm`、`yarn`、`pip`；`find -delete` 可识别。

PowerShell：简单命令、管道、`&&`/`||`（仅所选版本语法支持时）、`>`、`>>`、`2>&1`；静态字面量路径、简单 `$var`/`$env:NAME`（仅显式变量快照）；`Set-Location`/`cd`、`Get-Location`、`Get-Content`、`Get-ChildItem`、`Test-Path`、`Set-Content`、`Add-Content`、`Out-File`、`Remove-Item`、`Copy-Item`、`Move-Item`、`New-Item`、`Invoke-WebRequest`、`Invoke-RestMethod`、`Start-Process`。

## UNKNOWN 表（fail-closed，依据计划 §5.5 与项目书 §4.3）

| 构造 | 处理 |
|---|---|
| `python -c`、`node -e`、`bash -c`、`sh -c`、`eval`、反引号、`$()`、进程替换、动态 glob 结果、未知命令 | UNKNOWN（EXEC + UNKNOWN，不解析内部代码） |
| `find -exec`、`-execdir` 及复杂 find 表达式 | UNKNOWN |
| 动态 ScriptBlock、`Invoke-Expression`、`-EncodedCommand`、动态调用、未知函数/别名、未解析变量 | UNKNOWN |
| 无法解析的路径变量、cwd 不确定时的相对路径 | UNKNOWN 目标 |
| AST 出现未建模节点 | 对应源码范围 UNKNOWN，不得忽略节点继续给“完整”状态 |
| 无法恢复命令边界（解析失败） | 整条命令 PARSE_ERROR |

状态规则：只有全部影响相关节点、命令、变量、路径都在明确规则覆盖内时才可输出 `COMPLETE_WITHIN_SUBSET`；任一动态/未建模部分 → `PARTIAL_UNKNOWN`；无法恢复命令边界 → `PARSE_ERROR`。禁止输出 `SAFE` 或等价安全结论。

## 错误节点映射（实测）

- Bash 错误样本 `echo "unclosed`：`hasError: true`，ERROR 节点 bytes 5–14（`parser-smoke/bash-error-01.txt`）。
- PowerShell 错误样本 `Get-ChildItem | Where-Object { $_.Name -eq "x"`（未闭合 `{`）：`hasError: true`，ERROR 节点 bytes 0–46（`parser-smoke/pwsh-error-01.txt`）。
- 映射：`hasError === true` 或树中存在 ERROR / MISSING 节点 → 该源码范围 UNKNOWN；命令边界无法恢复时整条 PARSE_ERROR。MISSING 节点在 tree-sitter 0.25.x 是 `isMissing` 布尔属性（不是方法，初版 smoke 测试因此报错已修正）。

## 已知局限（S0 阶段）

- PowerShell grammar 把部分路径/参数解析为 `generic_token`（如 `.\README.md`），无专用路径节点类型；路径语义由 T004/T005 在 AST 之上处理，不影响 S0。
- `tree-sitter-pwsh` 的 ESM-only 绑定与 DEP0151 警告见上；T004 须用动态 import。
- 本机内存紧张（可用约 831 MiB），构建与测试峰值需注意；与 parser 方案无关。
- Windows 未验证（NOT_TESTED）。
