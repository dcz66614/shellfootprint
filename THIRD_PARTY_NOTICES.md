# Third-Party Notices

ShellFootprint 0.1.0 直接依赖的第三方包（版本以 `package-lock.json` 冻结为准；完整传递闭包的许可证见各包 `node_modules/<包名>/package.json` 的 `license` 字段）。

## 运行时依赖（随源码分发，UI 构建产物包含 react / react-dom / tree-sitter）

| 包 | 版本 | 许可证 |
|---|---:|---|
| react | 19.3.1 | MIT |
| react-dom | 19.3.1 | MIT |
| tree-sitter | 0.25.1 | MIT |
| tree-sitter-bash | 0.25.1 | MIT |
| tree-sitter-pwsh | 0.38.1 | MIT |

## 构建与测试依赖（构建/测试时使用，不进入运行时产物）

| 包 | 版本 | 许可证 |
|---|---:|---|
| @playwright/test | 1.65.1 | Apache-2.0 |
| @types/node | 26.6.11 | MIT |
| @types/react | 19.3.3 | MIT |
| @types/react-dom | 19.3.0 | MIT |
| @vitejs/plugin-react | 5.2.0 | MIT |
| esbuild | 0.28.2 | MIT |
| typescript | 5.9.3 | Apache-2.0 |
| vite | 7.3.8 | MIT |
| vitest | 5.1.2 | MIT |

本项目本身以 MIT 许可证发布（见 `LICENSE`）。以上包的完整许可证文本见各自发布包内的 `LICENSE` 文件。
