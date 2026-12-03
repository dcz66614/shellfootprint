# ShellFootprint

静态 Shell 命令足迹分析：读一条 Bash 或 PowerShell 命令，报告它会产生哪些副作用——读文件、写文件、删文件、联网、执行进程，以及执行时的当前目录——**不执行这条命令**。

> **静态分析；命令尚未执行；不构成安全保证。**

## 状态

Release candidate，代码冻结于 commit `6cc457d`（`6cc457dc0d8b8ab13725392e3f712a9df4db13f1`），版本 0.1.0。独立审查（T013）发现的 6 条 P0 与 16 条 P1 全部修复并通过独立复审；发布门禁见 `release/RELEASE_MANIFEST.json`。

实测平台：Linux（Ubuntu 24.04，Node 24.22.1）。Windows、macOS：**NOT_TESTED**（未在真机上跑过）。

## 用法

```bash
npm ci
npm run build

# 分析一条命令（只分析，不执行）
node --no-warnings --experimental-transform-types bin/shellfootprint.js analyze \
  --shell bash --command 'cat ./a.txt' --cwd /tmp/ws --format json

# 本地 Web UI + API（只绑 127.0.0.1）
npm run serve
```

支持的命令子集：Bash 20 条、PowerShell 20 条固定 fixture（`fixtures/`），另有 20 条不支持/动态样本——后者一律报 `UNKNOWN` 或 `PARSE_ERROR`，绝不谎报完整。命令本身永远不会被执行；分析过程不读主机环境变量、不发外网请求。

## 数字（冻结版实测）

| 门禁 | 结果 |
|---|---:|
| 全量测试 | 1260/1260 |
| fixture | 72/72（60 条固定语料 + 模式检查） |
| 端到端（Playwright，真浏览器） | 7/7 |
| Oracle 核验 | 1277 检查，0 失败 |
| 隐私核验 | PASS（0 外网请求，0 命令执行） |
| 审查包核验 | 62/62 |
| 支持子集 macro-F1 | 1.0000（只在 60 条固定合成子集上解释，不得外推到任意真实命令） |
| 不支持/动态样本 UNKNOWN/PARSE_ERROR | 20/20 |
| 8 KiB 命令分析 P95 | ≤300 ms（参考 VM 实测，见 `METRICS_REPORT.md`） |

## 局限（诚实标注）

- 只覆盖冻结规格（PROJECT_BOOK 1.0.0）定义的 Bash/PowerShell 子集；`python -c`、`node -e`、`$(...)`、反引号、动态命令、未知函数/别名、未解析路径一律 UNKNOWN。
- Windows 真机未测；PowerShell 路径只做词法检查。
- 对抗样本未探查组合形状；第二台机器复现、真实工作负载评估未做。
- 审查包原文见 `evidence/review/`；已知 P2 登记见 `evidence/review/REVIEW_PACK_01.md` 与 `docs/ADR-00*.md`。

## 许可证

MIT，见 `LICENSE`。第三方声明见 `THIRD_PARTY_NOTICES.md`。
