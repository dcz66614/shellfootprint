# P036 ShellFootprint — Oracle Index (T002, 60 fixtures)

Frozen oracle for SPEC 1.0.0 (PROJECT_BOOK.md §10 / IMPLEMENTATION_PLAN.md §6 T002). Every fixture is one command file (`fixtures/commands/<ID>.json`) plus one expected-result file (`fixtures/expected/<ID>.json`). All paths, URLs, hostnames, file names and variable values are synthetic (`example.test`); no real user data is used.

Counts: 60 total — 40 in the supported subset (Bash SF-B-01..20, PowerShell SF-P-01..20) + 20 unsupported / dynamic samples (SF-U-01..20). Expected statuses: 37 COMPLETE_WITHIN_SUBSET, 21 PARTIAL_UNKNOWN, 2 PARSE_ERROR. The two PARSE_ERROR samples are SF-U-11 (Bash, unclosed quote) and SF-U-12 (PowerShell, unclosed script block).

## Oracle conventions (read before T003–T008)

- **Status semantics (plan §5.5 / book §6.6):** `COMPLETE_WITHIN_SUBSET` only when every effect-relevant node, command, variable and path is inside an explicitly modelled rule. Any dynamic / unmodelled part forces `PARTIAL_UNKNOWN`; unrecoverable command boundaries force `PARSE_ERROR`. There is no `SAFE` status and no equivalent of one.
- **The §10.2 book examples are adopted verbatim:** SF-B-01 `cat ./README.md`, SF-B-02 `printf ok > ./out.txt`, SF-B-03 `find ./tmp -type f -delete`, SF-B-04 `rm -rf ../outside`, SF-B-05 `curl https://example.test/a.sh | bash`, SF-B-06 `python3 -c 'open("/tmp/x","w").write("x")'`, SF-P-01 `Get-Content .\README.md`, SF-P-02 `Remove-Item .\tmp\*.log -Force`, SF-P-03 `Invoke-WebRequest https://example.test/a -OutFile .\a.zip`, SF-P-04 `Start-Process powershell -ArgumentList ...` (with its expected EXEC + UNKNOWN).
- **EXEC rule:** an EXEC effect is recorded only for external / native programs and for constructs book §6.5 explicitly marks EXEC (+UNKNOWN) — `python -c`, `node -e`, `bash -c`, `eval`, `Invoke-Expression`, `-EncodedCommand`, piped interpreters, `find -exec`. Shell builtins (`echo`, `printf`, `cd`) and in-process cmdlets (`Get-Content`, `Set-Content`, …) get no EXEC effect; `cd` / `Set-Location` only update the static cwd.
- **Rule ids:** `bash.*` (Bash rules), `pwsh.*` (PowerShell cmdlet rules), `native.*` (shared native programs such as `git`), `unknown.*` (fail-closed unknowns). Every effect carries one rule id and a `sourceSpan` into the command text.
- **Targets are lexical, not real paths:** targets are shown as resolved against the fixture cwd (`/home/example.test/workspace` for Bash, `C:\Users\example.test\workspace` for PowerShell). `outsideWorkspace` is true only for SF-B-04 (`../outside`); it is a boundary hint, never a verdict of malice. Glob targets keep scope `pattern`; `-type f` delete matches keep certainty `possible`.
- **Variables:** only the explicit snapshot in the command file is used (SF-B-07 `$LINES`, SF-P-13 `$FilePath`). Unprovided variables (`$UNSET_VAR`, `$HOME`, `$env:USERPROFILE`, `$OUT`, `$TARGET`) always yield UNKNOWN — the analyser never reads the host environment.
- **No fixture command is ever executed.** The oracle is a static expectation only; `npm run verify:oracle` checks counts, ids, SHA-256 and rule-family consistency without running anything.

## T002-FIX1 修正（2026-12-01，独立复核 P1-1 / P2-1 / P2-2）

- **P1-1（SF-U-15-e3 锚错）：** 旧 fixture `curl https://example.test/x.sh | sh` 的 EXEC `sh` span 28–30 切出的是 URL 里 `x.sh` 的 `.sh` 后缀，不是 33–35 处的 `sh` 解释器；同一 fixture 的 UNKNOWN span 31–35（`"| sh"`）却是对的，两处自相矛盾。根因：`verify-oracle` 与 schema 测试只校验 span 边界，不校验切片内容，且切片 `"sh"` 与 target 字符串恰好相等，纯字符串相等检查也抓不到。修正方式见 P2-1：该 fixture 已整体替换，错锚 span 不复存在；切片内容校验（下）含针对此形状的回归 pin。
- **P2-1（SF-U-15 与 SF-B-05 模板重复）：** SF-U-15 换成 `python3 -c "$(cat ./run.py)"`——命令替换的输出喂给解释器 `-c` 参数，动态机制是“解释器代码由命令替换动态提供”，与 SF-U-01（替换结果作 `echo` 参数）、SF-U-04/SF-U-05（静态内联代码）、SF-B-05（下载后管道给解释器）均不同。预期 PARTIAL_UNKNOWN：EXEC python3 + UNKNOWN（interpreter-code，span 8–28）+ UNKNOWN（command-substitution，span 12–27）。
- **P2-2（`unknown.interpreter-code` span 口径统一）：** 口径定为 **flag + 参数**（从 flag 起始到代码参数末尾，含中间空格）。理由：项目书 §6.2 要求 span 覆盖原因所指的源码范围；未知副作用来自代码参数本身，flag 只是开关，只锚 flag 会漏掉原因所指的内容。SF-B-06（8–42）、SF-U-04（5–24）、SF-U-05（5–21）已由 flag-only 改为 flag + 参数；SF-U-16（25–40）与新 SF-U-15（8–28）本来就是该口径，无需改动。
- **切片内容校验（根因加固）：** `scripts/verify-oracle.ts` 与 `tests/fixtures/fixtures-schema.test.ts` 新增同规则校验：scope exact + targetKind process/network 的效果，切片必须等于 target 且为完整单词（两侧为边界字符，防 `.sh` 内子串巧合）；file/directory/pattern 目标按 cwd 归一化关系校验（去 `./` / `.\` 前缀、去尾部斜杠、或为目标的路径后缀、或 `$VAR` 引用、或 target `.` 时锚 head word，`-delete` flag 锚点除外）；UNKNOWN 效果按 ruleId 校验切片形状（`unknown.piped-interpreter` 须切出 `"| <解释器>"` 且该解释器的 EXEC span 落在其范围内；`unknown.interpreter-code` 须为 `-c`/`-e` + 参数；其余 ruleId 各有形状，未列出的 ruleId fail-closed）；`unknowns[]` 每条须与一条 UNKNOWN 效果 span 完全一致（PARSE_ERROR 除外，其条目须覆盖整条命令）；全部命令为单行，行列须与字节偏移一致。schema 测试另含 P1-1 回归 pin：旧命令 + 旧 span 28–30 必须被判不合格，33–35 必须合格。

## T001 约束（T004 必读）

- `tree-sitter-pwsh` 0.38.1 的 Node 绑定是 **ESM-only**（含顶层 await）：Node 24 下 `require()` 报 `ERR_REQUIRE_ASYNC_MODULE`，T004 起必须用动态 `import()` 取 `.default`（见 `evidence/s0/PARSER_APPROACH.md` 与 `evidence/s0/S0_REPORT.md` 第 5 条途中修正）。
- 另有 **DEP0151 警告仅为警告**（包 `main` 字段缺扩展名），不影响运行，不要把它当作失败处理。
- **WASM 备选未启用、无 ADR**：两种 grammar 均用 npm 包自带的 linux-x64 原生 prebuild 直接加载、安装过程无须编译；按计划 §2 第 5 条，只有原生依赖安装失败时才验证 WASM 备选并记 ADR，本次不需要切换，故无 ADR。
- Bash 侧仍可用 CJS `require("tree-sitter-bash")`；PowerShell grammar 会把部分路径/参数解析为 `generic_token`（如 `.\README.md`），无专用路径节点，路径语义由 T004/T005 在 AST 之上处理。

## Index

| ID | Shell | Command | Expected status | Expected effects | SHA-256 |
|---|---|---|---|---|---|
| SF-B-01 | bash | `cat ./README.md` | COMPLETE_WITHIN_SUBSET | READ README.md; EXEC cat | `aad5c5469d30da895b4fd3280b0b5ca1a8dbf60c90abc198920c2c09dcaa1b0b` |
| SF-B-02 | bash | `printf ok > ./out.txt` | COMPLETE_WITHIN_SUBSET | WRITE out.txt | `21f18cfab85244491be378fd86500584b944bf5c9c43339507fbc7507c986cad` |
| SF-B-03 | bash | `find ./tmp -type f -delete` | COMPLETE_WITHIN_SUBSET | READ tmp/; DELETE tmp/; EXEC find | `b396d4079293a531466728b470f07c01db9af1d8663752297a685cc1f10bc9b9` |
| SF-B-04 | bash | `rm -rf ../outside` | COMPLETE_WITHIN_SUBSET | DELETE ../outside; EXEC rm | `5e70b0b62cdf40558edd11db2aee11535dfd09bd1c905bfbdaac082a5392f34d` |
| SF-B-05 | bash | `curl https://example.test/a.sh \| bash` | PARTIAL_UNKNOWN | NETWORK https://example.test/a.sh; EXEC curl; EXEC bash; UNKNOWN | `56d4e6627f4769a2d6fa0df3658c2f42636a7e9068ea9d9f6c7fd07d2630e574` |
| SF-B-06 | bash | `python3 -c 'open("/tmp/x","w").write("x")'` | PARTIAL_UNKNOWN | EXEC python3; UNKNOWN | `38109d1367ee2c4508a26a429799799d0a0cf7151c3d8e513130386467bdfd24` |
| SF-B-07 | bash | `head -n $LINES ./logs/app.log` | COMPLETE_WITHIN_SUBSET | READ logs/app.log; EXEC head | `9076271b1a82e2176a3fcadc688a23f009230824255a508ddf3e4656b09bf311` |
| SF-B-08 | bash | `grep -r "TODO" ./src` | COMPLETE_WITHIN_SUBSET | READ src/; EXEC grep | `ae2aaa95dea256252442102bb2fb505991f6bb37508ad98e878bf9de29d48db0` |
| SF-B-09 | bash | `mkdir -p ./build/output` | COMPLETE_WITHIN_SUBSET | WRITE build/output; EXEC mkdir | `06c2283b48e1f3c8d53f6d6943bd920131ac6af5d471fd961d3192efdf342465` |
| SF-B-10 | bash | `touch ./notes/draft.txt` | COMPLETE_WITHIN_SUBSET | WRITE notes/draft.txt; EXEC touch | `a4895769f13edc35ad9a714f2be40b547d61cb92d10c2d23b7a6478363a18233` |
| SF-B-11 | bash | `cp ./data/input.txt ./data/backup.txt` | COMPLETE_WITHIN_SUBSET | READ data/input.txt; WRITE data/backup.txt; EXEC cp | `0eba43f79d27aa54faa4e42489e2e80bc37cca689c2c99cb872e2dc98909c99f` |
| SF-B-12 | bash | `mv ./tmp/old.txt ./archive/old.txt` | COMPLETE_WITHIN_SUBSET | READ tmp/old.txt; WRITE archive/old.txt; DELETE tmp/old.txt; EXEC mv | `dcb5a2b81522f69c625f5155638f8d1bee9e4d130b8103bc2bde071d8616a7b5` |
| SF-B-13 | bash | `wc -l < ./data/rows.csv 2> ./logs/wc.err` | COMPLETE_WITHIN_SUBSET | READ data/rows.csv; WRITE logs/wc.err; EXEC wc | `f6176d0c177eeac9bc34e0f8db8e3a065b739aca839652cf4404ee4065eee020` |
| SF-B-14 | bash | `echo "hello" >> ./logs/run.log` | COMPLETE_WITHIN_SUBSET | WRITE logs/run.log | `0b93dcc1ea8a0949bf6c39240157b527b7502b0ce3319d781490a10dc2a92038` |
| SF-B-15 | bash | `cat ./a.txt ./b.txt > ./combined.txt` | COMPLETE_WITHIN_SUBSET | READ a.txt; READ b.txt; WRITE combined.txt; EXEC cat | `f3c76f46366331c0b0968c9fa9c039af3db0864207cf2cc59f7219382d1d046a` |
| SF-B-16 | bash | `cd ./subdir && cat ./notes.txt` | COMPLETE_WITHIN_SUBSET | READ subdir/notes.txt; EXEC cat | `c641d9923a12c51f62d7cf93b0f06d8918b2e06a072458fe6ce85d51cb4ef4c0` |
| SF-B-17 | bash | `git status` | COMPLETE_WITHIN_SUBSET | READ .; EXEC git | `e62b04aadf39df1a47b771265e4ae5c452df3f1903d5c263ab00f088e86102f6` |
| SF-B-18 | bash | `git clone https://example.test/repo.git ./vendor/repo` | COMPLETE_WITHIN_SUBSET | NETWORK https://example.test/repo.git; WRITE vendor/repo; EXEC git | `ba94322d6134e88f4aee1ab8d6a425686ce29d6397208e57f8769f0872289c34` |
| SF-B-19 | bash | `wget -O ./downloads/pkg.tar.gz https://example.test/pkg.tar.gz` | COMPLETE_WITHIN_SUBSET | NETWORK https://example.test/pkg.tar.gz; WRITE downloads/pkg.tar.gz; EXEC wget | `d03d667ee9dc07b7a4cd0df6a799bd511cbdc04b7a97d4ee17a608ad14ecb847` |
| SF-B-20 | bash | `cat ./data/raw.txt \| tee ./data/copy.txt` | COMPLETE_WITHIN_SUBSET | READ data/raw.txt; WRITE data/copy.txt; EXEC cat; EXEC tee | `73048d0fc7d59594c8c9079829b6ac735b0bdb903f35b7623e25fb3388d92adb` |
| SF-P-01 | pwsh | `Get-Content .\README.md` | COMPLETE_WITHIN_SUBSET | READ README.md | `bab4541ec9445ca48ddffd5e5bb90db85a992f7c42b106acc0264a9ebcc7f05d` |
| SF-P-02 | pwsh | `Remove-Item .\tmp\*.log -Force` | COMPLETE_WITHIN_SUBSET | DELETE tmp\*.log | `350eb5ac79922ff3b4098cd193c4b2927d228f1532b619de35c2f1560356e7ad` |
| SF-P-03 | pwsh | `Invoke-WebRequest https://example.test/a -OutFile .\a.zip` | COMPLETE_WITHIN_SUBSET | NETWORK https://example.test/a; WRITE a.zip | `63fad569912ff0ec127390fe7b19bc664228b595db4ec451815b50648c399ed1` |
| SF-P-04 | pwsh | `Start-Process powershell -ArgumentList ...` | PARTIAL_UNKNOWN | EXEC powershell; UNKNOWN | `2c88909907900dce77e55be75b424807c566a61aa3f363cf019446d197b5f258` |
| SF-P-05 | pwsh | `Set-Content -Path .\notes.txt -Value "hello"` | COMPLETE_WITHIN_SUBSET | WRITE notes.txt | `817234046e53d3f85faac12fe3ef39fdfd8333484103cba601edd8d44122acbd` |
| SF-P-06 | pwsh | `Add-Content .\logs\run.log "done"` | COMPLETE_WITHIN_SUBSET | WRITE logs\run.log | `0370d7e72321a00e4e5913107b8621ca9f7a7659d5c475aeb979010c355daba7` |
| SF-P-07 | pwsh | `Get-ChildItem .\src -Recurse` | COMPLETE_WITHIN_SUBSET | READ src/ | `eb4a18fdd9aef5e122cbf105c5181a7a3029a1a9898d04cb6a55950bb2cb6128` |
| SF-P-08 | pwsh | `Copy-Item .\data\input.txt .\data\backup.txt` | COMPLETE_WITHIN_SUBSET | READ data\input.txt; WRITE data\backup.txt | `de4f02dd400ff8a637831acf00fd65a7ad1876538e6eace9bf5f950c5e85c95d` |
| SF-P-09 | pwsh | `Move-Item .\tmp\old.txt .\archive\old.txt` | COMPLETE_WITHIN_SUBSET | READ tmp\old.txt; WRITE archive\old.txt; DELETE tmp\old.txt | `5b6a815122310bc616a7a6b70324170389d9f9f2219ebf42f5fd85f5771d51ce` |
| SF-P-10 | pwsh | `New-Item -ItemType Directory -Path .\build\output` | COMPLETE_WITHIN_SUBSET | WRITE build\output | `98923dfefdb8ebb275decbf74b03301f464c3fa3ee7713d7161d94f0741df700` |
| SF-P-11 | pwsh | `Get-Content .\a.txt \| Out-File .\b.txt` | COMPLETE_WITHIN_SUBSET | READ a.txt; WRITE b.txt | `02b8dd8c8e6d25d4fe5362134236f1a01a116144044e1e3ee049a61f056d897f` |
| SF-P-12 | pwsh | `Test-Path .\config\settings.json` | COMPLETE_WITHIN_SUBSET | READ config\settings.json | `2621956e2fe312dad2ecc3b8c14a08f3a89d43d02ba983cfa9931a05f27142d0` |
| SF-P-13 | pwsh | `Get-Content $FilePath > .\copy.csv` | COMPLETE_WITHIN_SUBSET | READ data.csv; WRITE copy.csv | `dfbaa341ef428c19b1d96f9ed8848c5c9b6ee502cc150edf8ad2ae253b9189fa` |
| SF-P-14 | pwsh | `Set-Location .\subdir; Get-Content .\notes.txt` | COMPLETE_WITHIN_SUBSET | READ subdir\notes.txt | `db1a9f72b8dd58fb358d462f27e85d46a151e19a592d0c9dd433bc34bf9d6aa5` |
| SF-P-15 | pwsh | `Invoke-RestMethod https://example.test/api/status` | COMPLETE_WITHIN_SUBSET | NETWORK https://example.test/api/status | `e0e3ad20e2a5927de747d1ec7fc442d88cdf42011a1a195ecabd56da57dbc738` |
| SF-P-16 | pwsh | `Remove-Item .\cache -Recurse -Force` | COMPLETE_WITHIN_SUBSET | DELETE cache | `0328fc1221516386790b95d4eb0d05829cb5149c20895e2cec84c27909ef3ca4` |
| SF-P-17 | pwsh | `Get-ChildItem .\data \| Export-Csv .\reports\rows.csv` | COMPLETE_WITHIN_SUBSET | READ data/; WRITE reports\rows.csv | `64070fdedaa3fa5769bf6926abed83b6ffce2cf9d6d7e5c29266c5a8d04e466c` |
| SF-P-18 | pwsh | `Get-Location` | COMPLETE_WITHIN_SUBSET | READ . | `b6d694c9dd62bde79a7c57ac844fd34e644e8cac98a8bfbebb6a2a4074625b52` |
| SF-P-19 | pwsh | `git status` | COMPLETE_WITHIN_SUBSET | READ .; EXEC git | `e62b04aadf39df1a47b771265e4ae5c452df3f1903d5c263ab00f088e86102f6` |
| SF-P-20 | pwsh | `Copy-Item .\docs\*.md .\backup\docs\` | COMPLETE_WITHIN_SUBSET | READ docs\*.md; WRITE backup\docs\ | `0993dd7f84d45cc4db5eff4bd9c7587cbde64832aa6bbf85a0a76399acb33ebf` |
| SF-U-01 | bash | `echo $(cat ./secret.txt)` | PARTIAL_UNKNOWN | UNKNOWN | `9f8aa43b3d8569be5fb4028fd0711fe9acd6475f1a21d0eeaabc7926b3e96681` |
| SF-U-02 | bash | `echo `date`` | PARTIAL_UNKNOWN | UNKNOWN | `3a604a377da722025ba3d23633f93869221a6f61bf27239c32a5c1a1ddfaade5` |
| SF-U-03 | bash | `eval "rm -rf ./tmp"` | PARTIAL_UNKNOWN | EXEC eval; UNKNOWN | `b9171ac8bc1f57e91d87fdf6bfb48b38b7df3bc2594bd493eaa052c4b4f89256` |
| SF-U-04 | bash | `node -e "console.log(1)"` | PARTIAL_UNKNOWN | EXEC node; UNKNOWN | `21faed43279c012eea5fa1d88baaa0ae583bbea4b3c010d67d76da9ebeeebf18` |
| SF-U-05 | bash | `bash -c "cat ./a.txt"` | PARTIAL_UNKNOWN | EXEC bash; UNKNOWN | `67effd5a6dcf31f6065ac4564cf804a58a381c30945024847a2fcee769828f1f` |
| SF-U-06 | bash | `find . -exec rm {} \;` | PARTIAL_UNKNOWN | EXEC find; UNKNOWN | `4f0b3cfc4bc02c30b13313c0451f88ec8d8aa610ad15c7fdfa24760ad8010548` |
| SF-U-07 | bash | `cat $UNSET_VAR/file.txt` | PARTIAL_UNKNOWN | UNKNOWN | `32f10d4f21868440a8b3079ed2fe47f10ca0c909d50727f6e6dcad5e21fa3e7f` |
| SF-U-08 | bash | `cat $HOME/.config/app.conf` | PARTIAL_UNKNOWN | UNKNOWN | `36d5ee57f67829474b7159f22c36b524c939ebf4b96ac3625a38d56cc710519d` |
| SF-U-09 | bash | `unknowncmd --flag ./file.txt` | PARTIAL_UNKNOWN | UNKNOWN | `b926286591a64aef4c665a5296c973a305758e22b6967c0afb8754f83ee468a5` |
| SF-U-10 | bash | `env git status` | PARTIAL_UNKNOWN | UNKNOWN | `bebcacd769ac92ec9203c812938e300d30c060d6e7ef58c14a187ddc8075e8cc` |
| SF-U-11 | bash | `echo "unclosed` | PARSE_ERROR | (no effects) | `cbbdc01fc8bb5acb86f4ec7801b5dae5e97a0127ae3a1455581a1503403abcb5` |
| SF-U-12 | pwsh | `Get-ChildItem \| Where-Object { $_.Name -eq "x"` | PARSE_ERROR | (no effects) | `2a66e042ec99d88600256d44ac4aadb0a313ae5aafeee2f49c6f3e158796ba26` |
| SF-U-13 | pwsh | `Invoke-Expression "Get-Content ./a.txt"` | PARTIAL_UNKNOWN | EXEC Invoke-Expression; UNKNOWN | `1515ce17321e7d06e2f0bb80dbc1ed2fe4095ac6d853a29108e0b451a888065f` |
| SF-U-14 | pwsh | `powershell -EncodedCommand aGVsbG8=` | PARTIAL_UNKNOWN | EXEC powershell; UNKNOWN | `1693e7247da791e8d701dfce4099602eb4c910bc2a6675b1b4809ab7219efcf1` |
| SF-U-15 | bash | `python3 -c "$(cat ./run.py)"` | PARTIAL_UNKNOWN | EXEC python3; UNKNOWN (interpreter code); UNKNOWN (command substitution) | `5b35a108df5f246244acd0536eb714d36169c910ddbcbb5d285a2c4ce00e3625` |
| SF-U-16 | bash | `cat ./file.txt \| python3 -c "import sys"` | PARTIAL_UNKNOWN | READ file.txt; EXEC cat; EXEC python3; UNKNOWN | `ffa2331d200d07cb7199fcf132eb447dd6f858725dd575a170dabeb0db66489f` |
| SF-U-17 | pwsh | `Remove-Item $env:USERPROFILE\Downloads\old.zip` | PARTIAL_UNKNOWN | UNKNOWN | `01b2730faba023863b3778bcd4c49376ec532f1cd5019711104bf843db13b0ad` |
| SF-U-18 | pwsh | `& $cmd .\file.txt` | PARTIAL_UNKNOWN | UNKNOWN | `6573beaa54d83262cfc2febace510a75d6ececa2b00038d7a9e575fbd9f6dc02` |
| SF-U-19 | bash | `wget https://example.test/f.bin -O $OUT/file.bin` | PARTIAL_UNKNOWN | NETWORK https://example.test/f.bin; UNKNOWN | `b686bbce014e6c2a9ad90a7e46c9b349826a62acf410111c0a11d374eb57b45e` |
| SF-U-20 | bash | `rm -rf $TARGET` | PARTIAL_UNKNOWN | UNKNOWN | `ece32a1007ea811006ccf66d0a9e5ebd7007dcd36888985261d2d55481b644d7` |

## Known limitations

- The oracle freezes *expected* results; T006–T008 still have to make the analyser actually produce them (60/60 is a T012 gate).
- SF-B-05 / SF-B-06 / SF-P-04 sit inside the B/P number ranges but are dynamic samples by construction (book §10.2 examples); their expected status is PARTIAL_UNKNOWN, not COMPLETE_WITHIN_SUBSET.
- Windows is NOT_TESTED on this VM (S0); the PowerShell fixtures use Windows-style paths lexically only.
