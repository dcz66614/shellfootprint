# P036 T013-FIX-09-F01-F01 — 独立审查记录

**Verdict：FIX VERIFIED**

审查对象：分支 `t013-fix09-f01-f01`，施工 commit `de7f860`，base `954bd5c`（main）。审查在全新 detached worktree `~/workspace/projects/P036-shellfootprint-t013-fix09-f01-f01-review`（`de7f860`）中只读进行；node_modules 为指向主仓库的 symlink；TMPDIR 为 `~/workspace/tmp/t013-fix09-f01-f01-review`。干净 base 对照 worktree：`~/workspace/projects/P036-shellfootprint-t013-fix09-f01-f01-base`（`954bd5c`）。审查期间未改任何文件、未提交（两个 worktree `git status` 均干净）。

## 亲自跑过的命令与退出码

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run typecheck`（审查 worktree） | 0 | 通过 |
| `npm run verify:oracle` | 0 | `1277 checks, 0 failures`，60 fixtures，PASS |
| `npx vitest run tests/semantics/bash.test.ts` | 0 | **236/236 通过**（含新增 3 个 pin；base 为 233） |
| `npm test` 全量第 1 次 | 0（vitest 汇总 2 失败） | 1217/1219；失败为 metrics §11.3 P95 与 server launch 超时 |
| `npm test` 全量第 2 次 | 0 | **1219/1219 全过** |
| `npx vitest run tests/metrics/metrics.test.ts tests/server/launch.test.ts`（审查分支隔离） | 0（1 失败） | metrics P95 通过（pwsh P95 269.9ms ≤ 300ms）；launch 60 秒超时失败 |
| 同上两文件（干净 base `954bd5c` 隔离） | 0 | **两文件均通过**（pwsh P95 193.8ms；launch 30.8s） |

**全量 2 失败定性**：第 1 次全量的两失败与既往审查登记的两项既存负载敏感 flake（metrics §11.3 P95、server launch 超时）一致；第 2 次全量 1219/1219 全过，且干净 base 隔离重跑两文件均通过、审查分支隔离重跑 metrics 亦通过。diff 只动 curl `-O` 判定 + 3 个 bash 语义 pin，不可能影响 metrics 计时或 server 启动。与本次改动无关，不阻塞。

## CLI 探针（全部 `--shell bash --cwd /tmp/ws` 实测）

### 验收 8 条（任务指定）——全部符合预期

| 命令 | 实测结果 | 判定 |
|---|---|---|
| `curl -vO https://example.test/a` | PARTIAL_UNKNOWN；NETWORK + EXEC + UNKNOWN CURL_OUTPUT（bytes 9-31） | ✓ |
| `curl -LO https://example.test/a` | PARTIAL_UNKNOWN；NETWORK + EXEC + CURL_OUTPUT（9-31） | ✓ |
| `curl -Ov https://example.test/a` | PARTIAL_UNKNOWN；NETWORK + EXEC + CURL_OUTPUT（9-31） | ✓ |
| `curl -O https://example.test/a` | PARTIAL_UNKNOWN；CURL_OUTPUT（8-30） | ✓ 不回归 |
| `curl --remote-name https://example.test/a` | PARTIAL_UNKNOWN；CURL_OUTPUT（19-41） | ✓ 不回归 |
| `curl -oO https://example.test/a` | COMPLETE；NETWORK + WRITE O + EXEC，无 CURL_OUTPUT | ✓（`-o` 吞 `O` 作值） |
| `curl -eO https://example.test/a` | COMPLETE；NETWORK + EXEC，无 CURL_OUTPUT、无 WRITE | ✓（`-e` 吞 `O` 作值） |
| `curl -vo out https://example.test/a` | COMPLETE；NETWORK + WRITE out + EXEC | ✓ FIX-09-F01 不回归 |

### 边界探针 15 条——无新 false-complete / false-unknown

| 命令 | 实测结果 | 判定 |
|---|---|---|
| `curl -O=x https://example.test/a` | PARTIAL_UNKNOWN + CURL_OUTPUT（`O` 在 `=` 之前，符合既有 `=` 约定） | ✓ |
| `curl -v=O https://example.test/a` | COMPLETE，无 CURL_OUTPUT | 见 P2-01（先存，base 一致） |
| `curl -uO https://example.test/a` | COMPLETE，无 CURL_OUTPUT | ✓（`-u` 吞 `O`） |
| `curl -dO https://example.test/a` | COMPLETE，无 CURL_OUTPUT | ✓（`-d` 吞 `O`） |
| `curl -xO https://example.test/a` | COMPLETE，无 CURL_OUTPUT | ✓（`-x` 吞 `O`） |
| `curl -LvO https://example.test/a` | PARTIAL_UNKNOWN + CURL_OUTPUT | ✓ |
| `curl -sSO https://example.test/a` | PARTIAL_UNKNOWN + CURL_OUTPUT | ✓ |
| `curl -TO https://example.test/a` | COMPLETE；READ O（`-T` 吞 `O` 作上传文件） | ✓ |
| `curl -O -o out https://example.test/a` | COMPLETE；WRITE out | ✓（显式 `-o` 优先，既有分支逻辑未动） |
| `curl -o -O https://example.test/a` | COMPLETE；WRITE `-O` | ✓（getopt：`-o` 消费 `-O` 作值，FIX-09 已验） |
| `curl "-vO" https://example.test/a` | COMPLETE，无 CURL_OUTPUT | ✓（引用的簇不是 flag token） |
| `curl -- -vO https://example.test/a` | COMPLETE，无 CURL_OUTPUT，NETWORK 正常 | ✓（`--` 后 `-vO` 为位置参数） |
| `curl -vO`（无 URL） | PARTIAL_UNKNOWN；仅 CURL_NO_URL，无 CURL_OUTPUT | 观察（先存 `url !== null` 守卫，fail-closed） |
| `wget -qO out https://example.test/a` | COMPLETE；WRITE out | ✓ 不回归 |
| `wget -O out https://example.test/a` | COMPLETE；WRITE out | ✓ 不回归 |

### base 对照（干净 `954bd5c`，CLI 实测）

- `curl -vO` / `-LO` / `-Ov` 在 base 上均为 COMPLETE、无 CURL_OUTPUT——bug 在 base 上确实存在，修复是真实的，非测试假象。
- `curl -v=O` 在 base 上同样为 COMPLETE——P2-01 行为与 base 完全一致，非本次引入。
- `curl -oO` 在 base 上同样为 WRITE O——无回归。

### 真实 curl（本机 curl 8.5.0，对 `example.test`，DNS 失败前无任何写盘）核对语义

- `curl -v=O …` → `curl: option -v=O: is unknown`，真实 curl 在取数前直接拒绝（见 P2-01）。
- `curl -O -o out …` → 真实 curl 接受并进入取数流程（进度条出现），与引擎 WRITE out 的建模一致。
- `curl -vO …` → 真实 curl 进入取数流程，确认 `-vO` 确为取数 + 落盘语义。

## Diff 逐行核对

`git diff 954bd5c --stat`：5 个文件，+186/−1。`src/rules/bash.ts` +35/−1、`tests/semantics/bash.test.ts` +38/−0、3 份施工员日志。**禁碰文件**：`git diff 954bd5c --name-only -- fixtures/ package-lock.json evidence/s0/ METRICS_REPORT.md` 为空。✓

- **新增 `clusterHasBooleanFlag`（bash.ts:401–423）**：与 `clusterValueFlag` 同构的扫描——长度 ≤2 或 `--` 开头返回 false；逐字符扫描，`=` 提前终止（与 `clusterValueFlag` 的 `=` 约定一致：`=` 之前出现目标字符仍计入，如 `-O=x`；`=` 在前则不计，如 `-v=O`）；命中目标字符 `O` 返回 true，命中任一单字符 value flag（由调用点传入的 curl `valueFlags` 集导出：`o d H X u A e F T C x`）返回 false。语义与 GNU getopt 一致：首个 value flag 吞掉其后一切，`-oO`/`-eO`/`-uO`/`-dO`/`-xO`/`-TO` 的 `O` 均为值而非 flag。✓
- **`handleCurl` 的 `hasOutputFlag`（bash.ts:2205–2217）**：原精确匹配（`-O` / `--remote-name`）保留，新增 `clusterHasBooleanFlag(arg.text, "O", singles)` 一项；`cls.isFlag[i] === true && arg.kind === "word"` 守卫不变，故引用形与 `--` 后位置参数不受影响（探针已证实）。`singles` 由同一 `valueFlags` 集导出，与 `classifyArgs`/`findOption`/`danglingValueFlag` 共用同一集合，无语义漂移。✓
- **测试新增 3 个 pin（bash.test.ts +38/−0）**：`curl -vO/-LO/-Ov`（PARTIAL_UNKNOWN + CURL_OUTPUT，span 9-31）、`curl -oO`（WRITE O，span 7-8）与 `-eO`（无 CURL_OUTPUT）、`curl --remote-name` 回归。断言含 status、effects 顺序与 span。**零删除行——无既有 pin 被改动。**全部通过。✓
- 唯一的 1 行删除是原单行 `hasOutputFlag` 箭头函数被多行版替换，属最小必要改动。✓

**同类缺口横扫**：`grep` 递归检测、`hasPatternFlag`、python `-m` 检查均已是簇感知（用 `clusterValueFlag`）；其余精确文本 flag 检查均为 `-`（stdin 哨兵）、长选项或 `--git-dir=` 形，无同类簇盲区。`wget -O` 是 value flag，走簇感知的 `findOption`，无布尔簇问题。✓

## 施工员日志核实（逐份读过，非只信摘要）

- `t013-fix09-f01-f01-repro-before.log`：6 条，`-vO`/`-LO`/`-Ov` 为 COMPLETE 无 CURL_OUTPUT——与我在干净 base `954bd5c` 上亲自复现的结果逐条一致。✓
- `t013-fix09-f01-f01-cli-repro.log`：8 条，`-vO`/`-LO`/`-O`/`-Ov`/`--remote-name` 为 PARTIAL_UNKNOWN + CURL_OUTPUT，`-oO` 为 WRITE O，`-eO` 无 CURL_OUTPUT，`-vo out` 为 WRITE out——与我亲自重跑的 8 条验收探针逐条一致。✓
- `t013-fix09-f01-f01-test-full.log`：29 文件、1219 测试全过（08:48:13）——与我第 2 次全量重跑 1219/1219 一致；其记载的 metrics P95（pwsh 279.5ms）与 launch（56.9s）均在门限内通过，与我两次全量一过一不过相互印证其负载敏感性，非造假。✓

## 发现清单

### P2-01（P2，先存，非本次引入，不阻塞）——`curl -v=O` 报 COMPLETE，但真实 curl 拒绝该选项

- 复现：审查分支 `curl -v=O https://example.test/a` → COMPLETE_WITHIN_SUBSET，NETWORK + EXEC，无 unknown。真实 curl 8.5.0：`curl: option -v=O: is unknown`，取数前即报错。
- 根因：`clusterHasBooleanFlag` 与 `clusterValueFlag` 共用的“`=` 终止簇扫描”约定（FIX-09-F01 已接受并审查通过：`-f=x` 的 `f` 计入）；该约定下 `-v=O` 的 `O` 在 `=` 之后，引擎视其不存在。同一约定下，真实 curl 的短选项本不支持 `=` 形，`-v=O` 应为未知选项错误——这是约定本身与真实 getopt 的偏差，不是本次 helper 的偏差。
- 证据：干净 base `954bd5c` 上 `curl -v=O` 行为完全相同（COMPLETE）；且该偏差是 fail-open 方向（引擎称会取数，实际 curl 报错不取数），但影响面仅限含 `=` 的畸形短选项簇。建议：若日后重审 `=` 约定，顺手处理（未知短选项字符报错）；本次不修，不阻塞。

### P2-02（P2，先存，独立缺口，不阻塞）——curl `-J` / `--remote-header-name` 未建模（裸形与簇形皆然）

- `grep -n "remote-header\|\"-J\""` 在 `src/rules/bash.ts` 中零命中：`-J` 同 `-O` 一样从服务端头派生本地文件名，引擎对裸 `-J` 与簇 `-vJ` 均无 CURL_OUTPUT 建模。
- 这不是簇专属缺口（裸形同样漏），故不属本次 F-01（布尔 `-O` 簇漏报）范围；建议另派任务，按 `-O` 的建模方式补 `-J`（裸形 + 簇形一并处理）。本次不修，不阻塞。

### 观察（不分级，非问题）

- `curl -vO` 无 URL 时只报 CURL_NO_URL、无 CURL_OUTPUT：`else if (hasOutputFlag && url !== null)` 守卫为既有逻辑，本次 diff 未动，fail-closed。`curl -O` 无 URL 时同理。
- `-O` 与 `-o` 同现时显式 `-o` 优先（WRITE out，无 CURL_OUTPUT）：既有 `output !== null` 分支优先级，本次 diff 未动；真实 curl 亦接受两者同现。

## 结论

- FIX-09-F01 审查登记的 F-01（布尔 `-O` 在簇中漏报）已关闭：`-vO`/`-LO`/`-Ov` 均报 PARTIAL_UNKNOWN + CURL_OUTPUT；`-oO`/`-eO` 等 value flag 吞 `O` 的情形正确不报；`--remote-name`、裸 `-O`、`-vo out`、wget 簇形均不回归。
- typecheck 0、verify:oracle 1277/0、bash 语义 236/236、全量第二轮 1219/1219；禁碰文件零修改；测试零删除行；施工员三份日志与亲自复现逐条相符。
- 发现 2 项 P2 均为先存（`-v=O` 的 `=` 约定偏差、`-J` 未建模），建议另派任务，不阻塞合并。
