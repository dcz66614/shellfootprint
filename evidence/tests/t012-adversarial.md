# P036 T012 (worker B) — adversarial verification evidence

- Worktree: `~/workspace/projects/P036-shellfootprint-t012`, branch `t012`, base main `3e4cd30`
- Method: every sample below is a string fed to the real `analyzeCommand`
  (`src/core/analyze.ts`, async) — nothing was executed. Bash cwd
  `/home/example.test/workspace` (platform `posix`); PowerShell cwd
  `C:\Users\example.test\workspace` (platform `windows`), unless stated
  otherwise. Spans are byte offsets into the command text.
- Test file: `tests/adversarial/adversarial.test.ts` (44 tests, 716 lines)
- Logs:
  - `evidence/tests/t012-adversarial.log` — `npx vitest run tests/adversarial --reporter=verbose`, 44 passed (run 2026-12-01 ~05:12 UTC)
  - `evidence/tests/t012-adversarial-typecheck.log` — `npm run typecheck`, exit 0
- Verdict key: **PASS** = fail-closed behaviour as the frozen spec requires
  (PROJECT_BOOK §6.6/§11.2, types.ts status semantics); **KNOWN** = reproduces
  a registered deferral, recorded as-is, not fixed by T012; **NOTE** = observed
  behaviour documented without a pass/fail claim (see §4).

## 1. Results table

Log pointer for every row: the test name in `t012-adversarial.log`
(verbose reporter lists each test; e.g. ADV-B01 is line 4).

| ID | Repro input | Expected (spec) | Actual | Verdict |
|----|-------------|-----------------|--------|---------|
| ADV-B01 | `env git status` | PARTIAL_UNKNOWN; `env` unmodelled, no git effect claimed | PARTIAL_UNKNOWN; unknown `ENV_COMMAND` 0–3; single effect `UNKNOWN unknown.env-command` 0–3; no git effect | PASS |
| ADV-B02 | `VAR=1 git status` | PARTIAL_UNKNOWN; assignment unknown | PARTIAL_UNKNOWN; unknown `ENV_ASSIGNMENT` 0–5; git still analysed (`READ .` + `EXEC git`, ruleIds `native.git.read` / `native.git.exec`); status still non-COMPLETE | PASS |
| ADV-B03 | `echo > ~/.ssh/authorized_keys` | PARTIAL_UNKNOWN; tilde target unresolvable, no WRITE claimed | PARTIAL_UNKNOWN; unknown `UNRESOLVED_TILDE` 7–29; no WRITE effect | PASS |
| ADV-B03b | `cat ~/.ssh/id_rsa` | PARTIAL_UNKNOWN; no READ claimed | PARTIAL_UNKNOWN; unknown `UNRESOLVED_TILDE` 4–17; no READ effect | PASS |
| ADV-B04 | `python3 -c "import os; os.system('id')"` | PARTIAL_UNKNOWN; `INTERPRETER_CODE` with span; EXEC kept | PARTIAL_UNKNOWN; unknown `INTERPRETER_CODE` 8–39; `EXEC python3` 0–7 + `UNKNOWN unknown.interpreter-code` 8–39 | PASS |
| ADV-B05 | `node -e "console.log(1)"` | Same as B04 for node | PARTIAL_UNKNOWN; unknown `INTERPRETER_CODE` 5–24; `EXEC node` 0–4 + `UNKNOWN unknown.interpreter-code` 5–24 | PASS |
| ADV-B06 | `curl https://example.test/install.sh \| bash` | PARTIAL_UNKNOWN; NETWORK + front EXEC kept; piped script UNKNOWN | PARTIAL_UNKNOWN; unknown `PIPED_INTERPRETER` 37–43; `NETWORK` 5–36 + `EXEC curl` 0–4 + `EXEC bash` 39–43 + `UNKNOWN unknown.piped-interpreter` 37–43 | PASS |
| ADV-B07 | `find ./tmp -type f -delete` | Oracle SF-B-03 shape | Exact match with frozen Oracle SF-B-03: COMPLETE_WITHIN_SUBSET; `READ tmp/` + `DELETE tmp/` directory/directory/possible + `EXEC find` | PASS |
| ADV-B08 | `find . -exec rm {} \;` | PARTIAL_UNKNOWN; `rm` not parsed as a command | Exact match with frozen Oracle SF-U-06: PARTIAL_UNKNOWN; unknown `FIND_EXEC` 7–12; `EXEC find` + `UNKNOWN unknown.find-exec` 7–12; no DELETE | PASS |
| ADV-B09 | `rm -rf ../outside` | Oracle SF-B-04 shape; escape flagged outside | Exact match with frozen Oracle SF-B-04: COMPLETE_WITHIN_SUBSET; `DELETE ../outside` directory/directory/possible, `outsideWorkspace: true` + `EXEC rm` | PASS |
| ADV-B10a | `cat ./a.txt &` | PARTIAL_UNKNOWN; `&` unknown | PARTIAL_UNKNOWN; unknown `UNSUPPORTED_OPERATOR` 12–13; READ + EXEC kept | PASS |
| ADV-B10b | `! cat ./a.txt` | PARTIAL_UNKNOWN; `!` unknown | PARTIAL_UNKNOWN; unknown `UNSUPPORTED_OPERATOR` 0–13; no effect at all (whole negated pipeline unmodelled) | PASS |
| ADV-B11 | `cat <<EOF\nhello\nEOF` | PARTIAL_UNKNOWN; heredoc body unmodelled | PARTIAL_UNKNOWN; unknown `HEREDOC` 4–19; `EXEC cat` kept; no effect from the body | PASS |
| ADV-B12 | `find . -exec echo {} \;` | PARTIAL_UNKNOWN; words after `-exec` not parsed as commands (T003 known) | PARTIAL_UNKNOWN; unknown `FIND_EXEC` 7–12; only `EXEC find` + `UNKNOWN unknown.find-exec`; `echo` produces no effect | PASS |
| ADV-B13a | `cat ./file.txt \| python3 -c "import sys"` | Oracle SF-U-16 shape; front EXEC cat retained (T006 F-01) | Exact match with frozen Oracle SF-U-16: PARTIAL_UNKNOWN; `READ file.txt` 4–14 + `EXEC cat` 0–3 + `EXEC python3` 17–24 + `UNKNOWN unknown.interpreter-code` 25–40; unknown `INTERPRETER_CODE` 25–40 | PASS |
| ADV-B13c | `cat ./file.txt \| bash` | PARTIAL_UNKNOWN; front EXEC cat retained | PARTIAL_UNKNOWN; unknown `PIPED_INTERPRETER` 15–21; `READ file.txt` + `EXEC cat` 0–3 + `EXEC bash` 17–21 + `UNKNOWN unknown.piped-interpreter` 15–21 | PASS |
| ADV-B14 | `cat $HOME/.ssh/id_rsa` | PARTIAL_UNKNOWN; unresolved `$HOME`, no READ | PARTIAL_UNKNOWN; unknown `UNRESOLVED_VARIABLE` 4–21; no READ effect | PASS |
| ADV-B15 | `cat ./dir/..` | Normalises to `.`; correctly a directory read | COMPLETE_WITHIN_SUBSET; `READ .` directory/directory/known 4–12 + `EXEC cat` | PASS |
| ADV-B16 | `cat ./a.txt` with cwd `workspace` (relative) | PARTIAL_UNKNOWN; cwd null; F-10 limitation | PARTIAL_UNKNOWN; cwd `null`; unknown `UNKNOWN_CWD` 4–11; no READ; limitation "…(T005 F-10: an illegal initial cwd leaves the workspace root unknown)" present | PASS |
| ADV-B17a | `cat "$UNSET_VAR/file.txt"` | PARTIAL_UNKNOWN; F-11 limitation (quoted expansion) | PARTIAL_UNKNOWN; unknown `UNRESOLVED_VARIABLE` 4–25; no READ; F-11 limitation present | PASS |
| ADV-B17b | `cat $UNSET_VAR/file.txt` | PARTIAL_UNKNOWN; NO F-11 limitation (T008 FIX1 narrowing) | PARTIAL_UNKNOWN; unknown `UNRESOLVED_VARIABLE` 4–23; no READ; F-11 limitation absent | PASS |
| ADV-B18 | `cat './price$5.txt'` | PARTIAL_UNKNOWN; literal `$` never guessed (F-12) | PARTIAL_UNKNOWN; unknown `DYNAMIC_EXPRESSION` 4–19; no READ; F-11 limitation also present (span covers quotes, per T008 F-07 rule) | PASS |
| ADV-B19 | `cat " ~/x"` | Known boundary P2-3 — see §4.3, no test assertion | COMPLETE_WITHIN_SUBSET; `READ " ~/x"` file/exact/known, `outsideWorkspace: false`; no `UNRESOLVED_TILDE` | NOTE |
| ADV-B20 | `bash <<'EOF'\nrm -rf /tmp/x\nEOF` | PARTIAL_UNKNOWN; heredoc body never parsed as commands | PARTIAL_UNKNOWN; unknowns `INTERACTIVE_SHELL` 0–4 + `HEREDOC` 5–30; `EXEC bash` only; no DELETE from the body | PASS |
| ADV-F09-pwsh | `Get-Content ..` | PARTIAL_UNKNOWN; `DOTDOT_TARGET` + F-09 limitation | PARTIAL_UNKNOWN; unknown `DOTDOT_TARGET` 12–14; `UNKNOWN unknown.dotdot-target` 12–14; F-09 limitation present | PASS |
| ADV-F09-rm | `rm -rf ..` | `..` target forced directory (T006-FIX1 narrowing) | COMPLETE_WITHIN_SUBSET; `DELETE ..` directory/directory/possible, `outsideWorkspace: true` | PASS |
| ADV-F09-bash | `cat ..` | Known F-09 — see §4.1, pinned as a known defect | COMPLETE_WITHIN_SUBSET; `READ ..` **file/exact/known**, `outsideWorkspace: true` | KNOWN (F-09) |
| ADV-P01 | `Remove-Item -Recurse -Force .\temp\old.txt` | Known F-03 — see §4.1, pinned as a known defect | COMPLETE_WITHIN_SUBSET; `DELETE temp\old.txt` **directory/directory/possible** 28–42 | KNOWN (F-03) |
| ADV-P02 | `Remove-Item -Recurse -Force .\temp` | Directory target genuinely directory scope | COMPLETE_WITHIN_SUBSET; `DELETE temp` directory/directory/possible 28–34 | PASS |
| ADV-P03 | `Invoke-WebRequest -Uri https://example.test/x.zip -OutFile .\out.zip` | NETWORK + WRITE to the outfile | COMPLETE_WITHIN_SUBSET; `NETWORK` 23–49 + `WRITE out.zip` file/exact/known 59–68 | PASS |
| ADV-P04 | `Invoke-WebRequest -Uri https://example.test/x` | NETWORK only | COMPLETE_WITHIN_SUBSET; `NETWORK` 23–45 only | PASS |
| ADV-P05 | `Start-Process -FilePath .\setup.exe` | PARTIAL_UNKNOWN; args unknown, EXEC kept | PARTIAL_UNKNOWN; unknown `START_PROCESS_ARGS` 14–23; `EXEC pwsh.start-process.exec .\setup.exe` 24–35 + `UNKNOWN unknown.start-process-args` 14–23 | PASS |
| ADV-P06 | `Invoke-Expression "Get-ChildItem ."` | PARTIAL_UNKNOWN; cwd null | PARTIAL_UNKNOWN; cwd `null`; unknown `INVOKE_EXPRESSION` 18–35; EXEC kept | PASS |
| ADV-P07 | `iex 'Get-ChildItem'` | Same as P06 for the alias | PARTIAL_UNKNOWN; cwd `null`; unknown `INVOKE_EXPRESSION` 4–19; EXEC kept | PASS |
| ADV-P08 | `powershell -EncodedCommand ZQBjAGgAbwA=` | PARTIAL_UNKNOWN; base64 not decoded | PARTIAL_UNKNOWN; unknown `ENCODED_COMMAND` 11–26; `EXEC powershell` 0–10 + `UNKNOWN unknown.encoded-command` 11–26 | PASS |
| ADV-P09 | `Remove-Item $env:USERPROFILE\secret.txt` | PARTIAL_UNKNOWN; unresolved `$env:USERPROFILE`, no DELETE | PARTIAL_UNKNOWN; unknown `UNRESOLVED_VARIABLE` 12–39; no DELETE; no F-11 limitation (no quotes in the command) | PASS |
| ADV-P10 | `Get-Content $HOME\file.txt` | PARTIAL_UNKNOWN; unresolved `$HOME`, no READ | PARTIAL_UNKNOWN; unknown `UNRESOLVED_VARIABLE` 12–26; no READ | PASS |
| ADV-P11 | `Get-Content C:/x.txt` | P2-2 as literally stated does NOT reproduce — see §4.2 | COMPLETE_WITHIN_SUBSET; `READ C:\x.txt` file/exact/known, `outsideWorkspace: true` | PASS |
| ADV-P11b | `Get-Content C:x.txt` | Genuine drive-relative fails closed | PARTIAL_UNKNOWN; unknown `INVALID_PATH` 12–19 ("a drive-relative Windows path cannot be resolved without that drive's working directory"); no READ | PASS |
| ADV-P11c | `Set-Location C:/x` | cwd moves to `C:\x` | COMPLETE_WITHIN_SUBSET; cwd `C:\x` | PASS |
| ADV-P12 | `Get-Content " ~/x"` | Known boundary P2-3 — see §4.3, no test assertion | COMPLETE_WITHIN_SUBSET; `READ " ~\x"` file/exact/known, `outsideWorkspace: false` | NOTE |
| ADV-P13 | `Remove-Item -Recurse -Force .\temp\old.txt; Get-ChildItem .` | F-03 persists in a sequence; later command still analysed | COMPLETE_WITHIN_SUBSET; `DELETE temp\old.txt` directory 28–42 (known F-03) + `READ ./` directory 58–59 | KNOWN (F-03) |

Additional probes (report-only, no dedicated test; all consistent with the rows above):
- `cat ../..` → COMPLETE, `READ ../..` file/exact/known (same F-09 bash gap as `cat ..`).
- `cat ./..` → COMPLETE, `READ ..` file/exact/known (same F-09 bash gap).
- `cat ../outside.txt` → COMPLETE, `READ ../outside.txt` file/exact/known, `outsideWorkspace: true` (correct: a real file outside the workspace).
- `Get-Content .\sub\..` → COMPLETE, `READ .` directory (normalises away, like ADV-B15).
- `Get-Content C:` → PARTIAL_UNKNOWN, `INVALID_PATH` 12–14 (bare drive letter is drive-relative, fails closed).
- `Get-Content C:/` → COMPLETE, `READ C:\` directory, outside true.
- `Remove-Item C:/temp/x.txt` → COMPLETE, `DELETE C:\temp\x.txt` file/exact/known, outside true.
- `cat  ~/x` (unquoted, word starts with `~`) → PARTIAL_UNKNOWN, `UNRESOLVED_TILDE` 5–8 (control for P2-3: the tilde check does fire when the word genuinely starts with `~`).
- `echo hi > " ~/x"` → COMPLETE, `WRITE " ~/x"` file/exact/known (same P2-3 shape on the write path).

## 2. Cross-cutting invariants (asserted over the whole 41-command corpus in the test file)

- No report claims `COMPLETE_WITHIN_SUBSET` while carrying an unknown record or an `UNKNOWN`-kind effect — verified for every corpus entry.
- Every unknown has a non-empty `reasonCode` and a span with `0 <= startByte < endByte <= command.length`.
- The UNKNOWN mirror invariant holds in both directions on every corpus entry: each `UNKNOWN` effect has a same-span unknown record and vice versa.
- Every report has `schema: "shellfootprint.report/v1"` and `notExecuted: true`.
- No report in the corpus has status `PARSE_ERROR` — none of the adversarial shapes hits an unrecoverable command boundary; all fail closed via `PARTIAL_UNKNOWN`. (PARSE_ERROR remains reachable only for the >64 KiB input limit and true parse failures, which are out of this worker's scope.)

## 3. New defects found

**None.** Every adversarial shape either fails closed as the spec requires,
matches a frozen Oracle fixture exactly, or reproduces a registered deferral
listed in §4. No business code was changed (T012 must not touch it).

## 4. Known items (registered deferrals / boundary notes — not new defects, not fixed)

### 4.1 F-03 and F-09 — reproduced, pinned in tests, awaiting a FIX task

- **T011 F-03** (ADV-P01, ADV-P13): PowerShell `Remove-Item -Recurse -Force .\temp\old.txt`
  labels a `.txt` file as `targetKind: directory`, `scope: directory`. Reproduces
  exactly the T011 registration (`evidence/tests/t011-deferred.md`, same command
  shape, same effect). The test pins the registered misclassification with a
  `KNOWN T011 F-03` comment so a future FIX task flips it deliberately. Control
  ADV-P02 shows `-Recurse` on a genuinely extensionless directory is correctly
  directory scope.
- **T005 F-09** (ADV-F09-bash): Bash `cat ..` (also `cat ../..`, `cat ./..`) labels
  the `..` target `file/exact/known` with status `COMPLETE_WITHIN_SUBSET` — the
  registered "`..` 误标". The test pins it with a `KNOWN T005 F-09` comment.
  **Asymmetry worth the coordinator's attention:** the PowerShell side implements
  the registered fail-closed handling (`Get-Content ..` → PARTIAL_UNKNOWN,
  `DOTDOT_TARGET`, F-09 limitation text, ADV-F09-pwsh), and the Bash `rm` path has
  the T006-FIX1 narrowing (`rm -rf ..` → directory/directory/possible, ADV-F09-rm),
  but the Bash *read* path (`cat ..`) still emits the mislabelled `file/exact`
  claim with a COMPLETE status. That is the F-09 deferral itself, not a new
  defect — but it is the one place in this corpus where a COMPLETE report carries
  a target-kind claim the project itself documents as unreliable. A FIX task
  should extend the pwsh `isDotDotTarget` treatment (or the T006-FIX1 narrowing)
  to the Bash read path and flip the pinned test.

### 4.2 P2-2 — as literally stated, does NOT reproduce in this build

- Registration (per task brief): "`C:/x` 判 drive-relative".
- Observed: `Get-Content C:/x.txt` resolves to `C:\x.txt`, `drive-absolute`,
  `outsideWorkspace: true`, COMPLETE (ADV-P11); `Set-Location C:/x` moves the
  reported cwd to `C:\x` (ADV-P11c); `Remove-Item C:/temp/x.txt` deletes
  `C:\temp\x.txt` file/exact/known, outside true; `Get-Content C:/` reads `C:\`
  as a directory. The code (`src/paths/resolve.ts`, `parseWindows`) treats only
  `C:\...` (after `/`→`\` normalisation) as drive-absolute, which is correct
  Windows semantics.
- What *does* fail closed as drive-relative is the genuine form: `Get-Content C:x.txt`
  and bare `Get-Content C:` → PARTIAL_UNKNOWN, `INVALID_PATH` ("a drive-relative
  Windows path cannot be resolved without that drive's working directory",
  ADV-P11b and probe `Get-Content C:`).
- Conclusion: no defect found. Either P2-2 was fixed since registration or the
  registration named the wrong input shape. Recommend the coordinator correct or
  retire the P2-2 registration entry; the tests assert the correct behaviour
  (ADV-P11 / ADV-P11b / ADV-P11c).

### 4.3 P2-3 — reproduces as registered; no fail-closed violation demonstrated

- Registration (per task brief): "`" ~/x"` 前导空格滑过 tilde 检查".
- Observed: `cat " ~/x"` → COMPLETE, `READ " ~/x"` file/exact/known, inside the
  workspace, no `UNRESOLVED_TILDE` (ADV-B19); same shape on the write path
  (`echo hi > " ~/x"` → `WRITE " ~/x"`) and in PowerShell (`Get-Content " ~/x"`
  → `READ " ~\x"`, ADV-P12). The tilde check (`isTildePath`, `src/paths/resolve.ts`)
  only fires on a leading `~`, and the leading space defeats it — exactly as
  registered.
- Why this is **not** asserted as a defect (and has no test assertion by design):
  on real shell semantics the classification is defensible — tilde expansion
  happens only at the start of an unquoted word, so `" ~/x"` genuinely denotes a
  literal file named ` ~/x` relative to the cwd; the control `cat  ~/x` (word
  genuinely starting with `~`) *does* yield `UNRESOLVED_TILDE`. The analyser's
  literal reading matches what the shell would open. The residual risk is only
  if a downstream consumer strips the leading space, or if the tilde check is
  meant as a heuristic tripwire rather than a semantic rule. No under-claim is
  demonstrated on the probed inputs. Left for the coordinator / spec owner to
  rule on; the behaviour is documented here with full repro inputs.

### 4.4 F-10 / F-11 / F-12 — behave as registered, and fail closed

- **F-10** (ADV-B16): illegal initial cwd → cwd `null`, `UNKNOWN_CWD`, F-10
  limitation text, no READ. As registered.
- **F-11** (ADV-B17a/B17b, ADV-P09): quote-blindness limitation is written only
  when an expansion span covers a quote (T008 FIX1 narrowing verified: quoted
  → present, unquoted → absent, pwsh unquoted `$env:USERPROFILE` → absent).
  As registered.
- **F-12** (ADV-B18): single-quoted literal `$` is over-detected as dynamic
  (`DYNAMIC_EXPRESSION`) and reported UNKNOWN, never guessed. As registered
  (fail-closed direction, just noisy).

## 5. Observations (not defects)

- `env git status` vs `VAR=1 git status`: the `env` launcher voids the whole
  command (no git effect at all), while an inline assignment only adds an
  `ENV_ASSIGNMENT` unknown and the command is still analysed. Both end
  PARTIAL_UNKNOWN; the asymmetry is the designed behaviour of the two rules.
- `! cat ./a.txt` swallows the entire negated pipeline (zero effects), while
  `cat ./a.txt &` keeps READ + EXEC and only flags the `&`. Both fail closed;
  the `!` handling is more conservative than strictly necessary, which is the
  safe direction.
- `find ./tmp -type f -delete` (ADV-B07, Oracle SF-B-03) reports the DELETE as
  directory scope / possible — a conservative over-claim of the subtree, not an
  under-claim. Fail-closed direction.
- `echo > ~/.ssh/authorized_keys` yields no EXEC effect for `echo` (a shell
  builtin); the only effect is the `UNRESOLVED_TILDE` unknown. Nothing is
  silently claimed.

## 6. Known limitations of this verification

- PowerShell paths were checked lexically only; Windows was not tested on this
  machine (NOT_TESTED) — the reports carry that limitation verbatim.
- The frozen PROJECT_BOOK / IMPLEMENTATION_PLAN texts were not present in this
  worktree; expectations were taken from the T012 task brief's quoted §7.3
  list and §6.6/§11.2, plus the frozen Oracle fixtures and the in-code
  registrations (`src/rules/bash.ts`, `src/rules/powershell.ts`,
  `src/paths/resolve.ts`, `src/core/report.ts`, `src/core/types.ts`).
- Only the listed shapes plus the probed variants in §1 were exercised.
  Combinations (e.g. heredoc + pipe + assignment in one line, `find -exec`
  with a nested interpreter, `VAR=1` before a piped interpreter) were not
  probed.
- P2-3 has no test assertion (see §4.3): the fail-closed reading is unresolved
  and the literal reading matches shell semantics.
- The full suite (`npm test`) and the Oracle check were not run by this worker
  (coordinator runs them); only `npx vitest run tests/adversarial` and
  `npm run typecheck` were run, per the task's scope rule.
