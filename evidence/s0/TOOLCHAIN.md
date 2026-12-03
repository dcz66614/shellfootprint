# P036 ShellFootprint — T001 工具链版本（S0 第 2 步，2026-12-01）

最小工程 TypeScript + Vite + Vitest + Playwright 已建，`npm run typecheck` exit 0，`npm run build` exit 0（dist/ 已生成）。

| 组件 | 锁定版本 | 备注 |
|---|---|---|
| Node.js | v24.22.1 | 实测 |
| npm | 10.9.4 | 实测 |
| TypeScript | 5.9.3 | |
| Vite | 7.3.8 | 计划要求 7.x |
| Vitest | 5.1.2 | |
| @playwright/test | 1.65.1 | 浏览器缓存已有 chromium-1228/1248/1254/1255 |
| React | 19.3.1 | 计划要求 19.x |
| react-dom | 19.3.1 | |
| @vitejs/plugin-react | 5.2.0 | 注意：最新 6.x 要求 Vite ^8，与计划的 Vite 7.x 冲突，故锁定 5.x（见 npm ERESOLVE 记录） |
| @types/node | 26.6.11 | |
| @types/react | 19.3.3 | |
| @types/react-dom | 19.3.0 | |

修正记录：初版 tsconfig.json 的 project-references 写法导致 TS6306/TS6310（被引用工程须 composite 且不得 noEmit）；已改为双 tsconfig 各自 `--noEmit -p` 检查，build 脚本改为先 typecheck 再 vite build。
日志：`evidence/s0/logs/s0-typecheck.log`、`evidence/s0/logs/s0-build.log`。
