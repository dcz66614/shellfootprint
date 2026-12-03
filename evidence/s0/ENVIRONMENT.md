# P036 ShellFootprint — T001 环境探测记录（S0 第 1 步）

- 探测时间：2026-12-01 01:35:46 UTC
- 工作区绝对路径：`/home/hatch/workspace/projects/P036-shellfootprint`
- 操作系统：Ubuntu 24.04.5 LTS (Noble Numbat)，内核 Linux htch-runtime 7.0.0-44-generic x86_64
- 平台/架构：`linux x64`
- Node.js：`v24.22.1`（`/usr/bin/node`）
- npm：`10.9.4`（`/opt/hatch-image/bin/npm`，npx 同目录）
- Git：`git version 2.43.0`
- CPU：4 核
- 内存：总 7.7 GiB，已用 6.9 GiB，空闲 215 MiB，可用 831 MiB（内存紧张，构建时注意峰值）
- 磁盘：`/home/hatch` 所在卷 150G，已用 72G，可用 78G（48%）
- 浏览器：系统未装 chromium / chromium-browser / google-chrome 可执行文件（`which` 无结果）
- Playwright 浏览器缓存：`~/.cache/ms-playwright`（2.7G），含 chromium-1228、chromium-1248、chromium-1254、chromium-1255、chromium_headless_shell-1228/1248/1254/1255、ffmpeg-1011、ffmpeg-1013
- Windows：当前 VM 不是 Windows。Windows 尚未实机验证（NOT_TESTED），不得声称已验证。
- 探测命令：`node -v`、`npm -v`、`node -p "process.platform + ' ' + process.arch"`、`git --version`、`uname -a`、`nproc`、`free -h`、`df -h ~`、`cat /etc/os-release`，全部 exit 0。
