# P036 T010 独立审查报告

- TASK_ID: P036-T010-REVIEW
- 审查对象：`~/workspace/projects/P036-shellfootprint-t010`，分支 `t010`，HEAD `939d335`（base main `41672bd`）
- 审查员：全新会话独立审查，与施工隔离；只审查，不改任何文件、不合并
- 审查依据：`IMPLEMENTATION_PLAN.md` §6 T010 任务卡、`PROJECT_BOOK.md` §7.4、`src/core/limits.ts`（逐字核对）
- 环境：Node v24.22.1，npm 10.9.4，Linux VM
- 结论：**FAIL** — 必须修 F-01、F-02 后才能合并；P2 可登记延期

## 亲自跑的验收（退出码）

| 命令 | 结果 |
|---|---|
| `npm run test:server` | 19/19 通过，exit 0（与施工员 `evidence/tests/t010-test-server.log` 一致） |
| `npm run test:privacy` | 9/9 通过，exit 0（与 `t010-test-privacy.log` 一致） |
| `npm run typecheck` | exit 0（与 `t010-typecheck.log` 一致） |
| 施工员全量日志核对 | `t010-test-full.log` 744 通过；`t010-verify-oracle.log` 1277 检查 0 失败 — 与亲自跑的单项结果一致，未发现日志与实测不符 |

文件归属核对：`git diff 41672bd..HEAD --name-only` 仅含 `package.json`（只加 `test:server` 一行）、`src/server/{server,static,start}.ts`、`tests/server/server.test.ts`、`evidence/tests/t010-*.log`；core、parser、CLI 零修改。`git status` 干净。

## 活体探针（审查员自写脚本 `/tmp/t010-review-probe.mjs`，服务器用审查员侧 loader 启动，见 F-01）

探针结果 40/43 通过；3 项失败即 F-02（×2）与外部连接探针假象（已用对照排除，见“已验证通过”）。

## Findings

### F-01（P1，阻断）：文档记载的启动命令无法运行，服务器没有可交付的启动路径
- 文件：`src/server/start.ts:6`（注释称 `node src/server/start.ts --port 8080`，且称 "TypeScript type-stripping is on by default"）；`package.json`（`build` 只做 `typecheck && vite build`，不产出 server JS；两份 tsconfig 均为 `noEmit`）
- 复现（Node v24.22.1，本机实测）：
  - `node src/server/start.ts --port 18742 --static-dir /tmp/sf-review-static` → `Error [ERR_MODULE_NOT_FOUND]: Cannot find module '.../src/server/server.js'`，exit 1
  - `node --experimental-strip-types src/server/start.ts ...` → 同样 `ERR_MODULE_NOT_FOUND`
  - 最小对照 `/tmp/strip-test`（`a.ts` import `./b.js`，`b.ts` 存在）同样失败，证明这台 Node 上 `.js`→`.ts` 映射根本不发生，不是本项目个例
  - `--experimental-transform-types` 能走更远，但随后在 `src/rules/` 的参数属性（parameter properties）上 `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`（strip-only 模式不支持）；且 `src/` 内还混有无扩展名导入（如 `../paths/variables`），同样需额外解析
  - 测试套件没有任何用例真正拉起 `start.ts`（只在进程内调 `startServer()`），所以该缺陷未被测试发现
- 影响：T010 的产出在 vitest 之外无法启动；T011 的 UI 依赖此服务。不是测试失败，是交付物缺启动路径。
- 建议修法：给 server 加真实构建/启动路径（二选一）：(a) `tsc`/esbuild 把 `src/server` 编译出 JS 并加 `npm run serve` 脚本；(b) 引入 `tsx` 之类运行时并在文档/脚本中写明。并补一个测试：按文档命令拉起进程，`GET /api/meta` 返回 200 后再杀掉。

### F-02（P1，阻断）：静态服务可经符号链接越出目录，读到目录外任意文件
- 文件：`src/server/static.ts:resolveStaticPath`（仅词法 `resolve(join(root, cleaned))` + 前缀检查；全 `src/server/` 内 `realpath`/`lstat` 零命中，grep 已核）
- 复现（活体探针，静态目录为全新 `mkdtemp` 目录，目录外有 `secret.txt` 内容 `TOPSECRET-T010-REVIEW-MARKER-9z8q7w`）：
  - 静态目录内 `link-secret.txt -> <目录外>/secret.txt`，`GET /link-secret.txt` → **200，正文即 `TOPSECRET-T010-REVIEW-MARKER-9z8q7w`**
  - 静态目录内 `linkdir -> <目录外目录>`，`GET /linkdir/secret.txt` → **200，同样内容**
- 说明：`static.ts` 头注释称 "Only files strictly inside `staticDir` are ever served"，该保证被符号链接打破。利用条件是攻击者能在静态目录内置入符号链接（如经受污染的构建产物）；服务器本身仅绑定 loopback、无远程利用路径，故定 P1 而非 P0。
- 建议修法：`serveStatic` 内对解析后路径做 `realpath()`（同时对 `staticDir` 做 `realpath()`），再校验 containment；或 `lstat` 拒绝任何符号链接（文件与目录均拒）并补测试用例。

### F-03（P2）：请求体无显式超时，慢速未完成请求可长期占住连接
- 文件：`src/server/server.ts`（`createHttpServer` 未设 `requestTimeout`/`headersTimeout`/`timeout`）
- 复现：分块发送 `{"shell":"bash","command":"echo hi"` 后停住，10 秒后连接仍开（`stillOpenAfter10s: true`）；Node 默认约 300 秒后才超时。loopback-only，本地攻击者才能利用，影响低。
- 建议修法：设 `server.requestTimeout`（如 30 秒）并补测试。

### F-04（P2）：访问日志逐字记录原始请求路径
- 文件：`src/server/server.ts`（`res.on("finish")` 记录 `${method} ${urlPath} ...`，`urlPath` 为原始编码路径）
- 复现：`GET /T010-REVIEW-MARKER-9z8q7w-path` 后，该 marker 出现在服务器 stdout 日志中。请求正文/cwd/变量值经探针确认均未进日志（marker 探针通过），且任务卡只禁正文/cwd/变量值进日志，故本项在规格内，仅作纵深防御建议。
- 建议修法：日志只记路由模板或对路径做脱敏；或在文档中明确路径原样进日志。

### F-05（P2）：`/api/meta` 的解析器版本取自 package.json 的依赖声明而非已安装版本
- 文件：`src/server/server.ts:buildMeta`（读 `pkg.dependencies[name]`）
- 核对：当前声明均为精确 pin，与已安装版本一致（`tree-sitter 0.25.1`、`tree-sitter-bash 0.25.1`、`tree-sitter-pwsh 0.38.1`，`app 0.1.0` 与 package.json 一致；`spec`/`rules` 硬编码 `1.0.0` 与冻结 SPEC_VERSION 一致），故当前返回值真实；一旦某依赖声明改为范围（如 `^0.25.1`），meta 将报告范围而非真实版本。
- 建议修法：改为读 `node_modules/<pkg>/package.json` 的 `version`。

### F-06（P2，建议）：两处小合规点
- `HEAD` 静态请求返回 `Content-Length: 0`（`static.ts` 以空 body 回复），而非文件实际大小。
- `POST /api/analyze` 不校验 `Content-Type`，任意类型只要是合法 JSON 均接受。规格未要求，可按现状接受或显式要求 `application/json`。

## 已验证通过（每项均有探针或命令输出为证）

- **仅绑定 127.0.0.1**：`ss -tln` 显示 `LISTEN 127.0.0.1:18746`；`server.address()` 为 `127.0.0.1`（测试亦断言）；`curl` 外部 IP 返回 000。探针初版对外部 IP 的 raw TCP 曾报 "CONNECTED"，对照实验证明是沙箱网络拦截假象——对无任何监听的 `198.19.0.2:19999` 同样 "CONNECTED"，与服务器无关。
- **无 CORS**：`Access-Control-Allow-Origin` 在 200（meta/analyze）、400、404、405 及 `OPTIONS` 预处理上均缺席；代码 grep 确认除注释/测试外从未设置该头。
- **请求体上限全路径生效**：正好 64 KiB（65536 字节）→ 200；65537 字节 → 413；70 KiB → 413；分块慢速滴灌 70 KiB（每 30 ms 一块）→ 413。
- **错误不回显**：畸形 JSON、非法 shell（`zsh`）、非法 platform、数组正文、33 个变量（超 `MAX_VARIABLES` 32）均返回 400 固定文案，正文/响应中不含 marker 与非法值；核心 `validateInput` 抛出的含请求内容的 `TypeError` 被服务端固定文案掩盖（已核）。
- **静态穿越（除符号链接外）**：`/../`、`/%2e%2e/`、`..%2f`、`%252e%252e`（双重编码）、`....//`、`%c0%ae`（overlong UTF-8）、`/foo/../index.html`、`..\`、`%2e%2e%5c`、大小写变体、NUL 编码路径 → 全部 404；`GET /` 与 `/app.js` 正常服务；`HEAD` 200 空 body；`POST` 静态路径 404。
- **日志与持久化**：含 marker 的正文/cwd/变量值请求后，服务器 stdout 日志中无 marker；请求后静态目录文件清单不变、目录外文件未动。
- **无禁调用**：`src/server/` 内 `child_process`/`spawn(`/`exec(`/`fetch(`/`process.env` 零命中（grep）；测试亦断言 `server.ts`/`static.ts` 无此类调用（注：测试未覆盖 `start.ts`，审查员已人工核对：`start.ts` 只用 `process.argv`/`process.exit`，无上述调用）。
- **meta 真实**：`{"app":"0.1.0","spec":"1.0.0","rules":"1.0.0","parsers":{"tree-sitter":"0.25.1","tree-sitter-bash":"0.25.1","tree-sitter-pwsh":"0.38.1"}}`，与 package.json 与 node_modules 已安装版本逐项一致。
- **变量值说明**：变量值若解析为路径目标，会作为报告 `target` 出现（如 `cat $F` → `data.csv`），这是 Oracle 既定行为（测试内有注释说明），不属本审查的回显问题；非目标变量值（如 `echo $SECRET`）确认不进响应。

## 结论

**FAIL**。必须修项：F-01（启动命令不可用，无交付启动路径）、F-02（静态服务符号链接越目录读文件）。P2（F-03–F-06）可登记延期，不阻断合并。修完后请新开审查会话复核，重点复跑 `node <文档命令>` 启动与符号链接探针。
