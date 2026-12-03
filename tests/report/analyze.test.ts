/**
 * P036 T008 — `analyzeCommand` behaviour tests (non-Oracle).
 *
 * Covers what the 60-fixture comparison cannot pin on its own:
 * determinism, the report `cwd` derivation (T005 state machine over
 * parser events), the UNKNOWN status table, fail-closed status
 * computation, the UNKNOWN mirror invariant (including its repair
 * path, exercised directly on the `report.ts` helpers), report
 * validation, evidence-driven limitations, and input validation.
 *
 * Static checks only: no command string in any test is executed.
 */
import { describe, expect, it } from "vitest";
import { analyzeCommand } from "../../src/core/analyze.js";
import {
  buildReport,
  computeLimitations,
  deriveStatus,
  enforceUnknownMirror,
  reasonCodeForUnknownRuleId,
  renumberEffects,
  statusForUnknownReason,
  UNKNOWN_REASON_STATUS_TABLE,
  validateReport,
  wholeCommandSpan,
} from "../../src/core/report.js";
import {
  REPORT_SCHEMA,
  type AnalysisReport,
  type EffectRecord,
  type SourceSpan,
  type UnknownRecord,
} from "../../src/core/types.js";

const BASH_CWD = "/home/example.test/workspace";
const PWSH_CWD = "C:\\Users\\example.test\\workspace";

function span(startByte: number, endByte: number): SourceSpan {
  return {
    startByte,
    endByte,
    startRow: 0,
    startColumn: startByte,
    endRow: 0,
    endColumn: endByte,
  };
}

function effect(
  partial: Partial<EffectRecord> & { id?: string },
): EffectRecord {
  return {
    id: partial.id ?? "",
    kind: partial.kind ?? "READ",
    target: partial.target ?? "a.txt",
    targetKind: partial.targetKind ?? "file",
    scope: partial.scope ?? "exact",
    certainty: partial.certainty ?? "known",
    outsideWorkspace: partial.outsideWorkspace ?? false,
    sourceSpan: partial.sourceSpan ?? span(0, 3),
    ruleId: partial.ruleId ?? "bash.cat.read",
    reason: partial.reason ?? "test effect",
  };
}

function unknown(
  partial: Partial<UnknownRecord> & { reasonCode: string },
): UnknownRecord {
  return {
    reasonCode: partial.reasonCode,
    message: partial.message ?? "test unknown",
    sourceSpan: partial.sourceSpan ?? span(0, 3),
  };
}

describe("analyzeCommand basics", () => {
  it("is deterministic: the same input twice yields an equal report", async () => {
    const input = {
      shell: "bash" as const,
      command: "curl https://example.test/a.sh | bash",
      cwd: BASH_CWD,
      platform: "posix" as const,
    };
    const first = await analyzeCommand(input);
    const second = await analyzeCommand(input);
    expect(second).toEqual(first);
    const pwshFirst = await analyzeCommand({
      shell: "pwsh",
      command: "Invoke-WebRequest https://example.test/a -OutFile .\\a.zip",
      cwd: PWSH_CWD,
      platform: "windows",
    });
    const pwshSecond = await analyzeCommand({
      shell: "pwsh",
      command: "Invoke-WebRequest https://example.test/a -OutFile .\\a.zip",
      cwd: PWSH_CWD,
      platform: "windows",
    });
    expect(pwshSecond).toEqual(pwshFirst);
  });

  it("returns the v1 schema with no command text and notExecuted true", async () => {
    const report = await analyzeCommand({
      shell: "bash",
      command: "cat ./README.md",
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(report.schema).toBe(REPORT_SCHEMA);
    expect(report.shell).toBe("bash");
    expect(report.platform).toBe("posix");
    expect(report.notExecuted).toBe(true);
    expect(report.commandSha256).toBe(
      "aad5c5469d30da895b4fd3280b0b5ca1a8dbf60c90abc198920c2c09dcaa1b0b",
    );
    expect(validateReport(report)).toEqual([]);
  });

  it("reports an empty command as complete with no effects", async () => {
    const report = await analyzeCommand({
      shell: "bash",
      command: "",
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(report.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(report.effects).toEqual([]);
    expect(report.unknowns).toEqual([]);
    expect(report.cwd).toBe(BASH_CWD);
  });

  it("rejects a malformed shell / platform / variables shape", async () => {
    await expect(
      analyzeCommand({
        shell: "zsh",
        command: "ls",
        cwd: BASH_CWD,
        platform: "posix",
      } as never),
    ).rejects.toThrow(TypeError);
    await expect(
      analyzeCommand({
        shell: "bash",
        command: "ls",
        cwd: BASH_CWD,
        platform: "plan9",
      } as never),
    ).rejects.toThrow(TypeError);
    await expect(
      analyzeCommand({
        shell: "bash",
        command: 42,
        cwd: BASH_CWD,
        platform: "posix",
      } as never),
    ).rejects.toThrow(TypeError);
    const tooMany: Record<string, string> = {};
    for (let i = 0; i < 33; i++) tooMany[`V${i}`] = "x";
    await expect(
      analyzeCommand({
        shell: "bash",
        command: "ls",
        cwd: BASH_CWD,
        platform: "posix",
        variables: tooMany,
      }),
    ).rejects.toThrow(RangeError);
  });

  it("maps an oversize command to PARSE_ERROR instead of throwing", async () => {
    const big = `echo ${"x".repeat(70 * 1024)}`;
    for (const shell of ["bash", "pwsh"] as const) {
      const report = await analyzeCommand({
        shell,
        command: big,
        cwd: shell === "bash" ? BASH_CWD : PWSH_CWD,
        platform: shell === "bash" ? "posix" : "windows",
      });
      expect(report.status).toBe("PARSE_ERROR");
      expect(report.effects).toEqual([]);
      expect(report.unknowns).toHaveLength(1);
      expect(report.unknowns[0]?.reasonCode).toBe("PARSE_ERROR");
      expect(report.unknowns[0]?.sourceSpan).toEqual(wholeCommandSpan(big));
      expect(report.cwd).toBeNull();
      expect(validateReport(report)).toEqual([]);
    }
  });
});

describe("report cwd derivation", () => {
  it.each([
    ["no cd keeps the input cwd", "cat ./README.md", BASH_CWD],
    ["absolute cd resets the cwd", "cd /tmp", "/tmp"],
    ["sequential relative cds compose", "cd ./a; cd ./b", `${BASH_CWD}/a/b`],
    ["absolute cd resets after a relative one", "cd ./a; cd /abs", "/abs"],
    ["absolute cd resets after an unresolvable one", "cd $MISSING; cd /abs", "/abs"],
    ["pipeline cd does not move the parent cwd", "cd ./sub | cat ./x", BASH_CWD],
  ])("bash: %s", async (_label, command, expectedCwd) => {
    const report = await analyzeCommand({
      shell: "bash",
      command,
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(report.cwd).toBe(expectedCwd);
  });

  it.each([
    ["conditional cd after && is indeterminate", "cat ./x && cd ./sub", null],
    ["conditional cd after || is indeterminate", "cat ./x || cd ./sub", null],
    ["unresolvable cd target is indeterminate", "cd $MISSING", null],
    ["bare cd (home) is indeterminate", "cd", null],
    ["eval may move the cwd", 'eval "cd ./sub"', null],
    ["a cd inside command substitution does not move the parent cwd", "echo $(cd ./sub)", BASH_CWD],
    // T008 FIX1 F-01: a backgrounded `cd` runs in a subshell, so the
    // parent cwd is unchanged (not indeterminate).
    ["background cd does not move the parent cwd", "cd ./sub & cat ./x", BASH_CWD],
    ["trailing background cd does not move the parent cwd", "cd ./sub &", BASH_CWD],
    ["background cd after a foreground cd keeps the first", "cd ./sub; cd ./other & cat ./x", `${BASH_CWD}/sub`],
  ])("bash: %s", async (_label, command, expectedCwd) => {
    const report = await analyzeCommand({
      shell: "bash",
      command,
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(report.cwd).toBe(expectedCwd);
  });

  it("background cd keeps the parent cwd and stays PARTIAL_UNKNOWN (T008 FIX1 F-01)", async () => {
    const report = await analyzeCommand({
      shell: "bash",
      command: "cd ./sub & cat ./x",
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(report.cwd).toBe(BASH_CWD);
    expect(report.status).toBe("PARTIAL_UNKNOWN");
    expect(report.unknowns.some((u) => u.reasonCode === "UNSUPPORTED_OPERATOR")).toBe(true);
  });

  it("T013-FIX-11 (P1-04): negated cd moves the cwd and the later READ agrees with it", async () => {
    // The P0-03-class contradiction this fix must not reproduce:
    // a known READ resolved against the old cwd beside a moved (or
    // null) reported cwd. `!` negates only the exit status, so the
    // cd runs, the report cwd is /tmp, and ./x resolves to /tmp/x
    // (displayed relative to the input cwd as ../../../tmp/x).
    const report = await analyzeCommand({
      shell: "bash",
      command: "! cd /tmp; cat ./x",
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(report.cwd).toBe("/tmp");
    expect(report.status).toBe("PARTIAL_UNKNOWN");
    const read = report.effects.find((e) => e.kind === "READ");
    expect(read?.target).toBe("../../../tmp/x");
    expect(read?.certainty).toBe("known");
    expect(report.unknowns.map((u) => u.reasonCode)).toEqual(["UNSUPPORTED_OPERATOR"]);
  });

  it("T013-P0-03: engine and report cwd agree on conditional cd — no known path beside a null cwd", async () => {
    const report = await analyzeCommand({
      shell: "bash",
      command: "cat ./a.txt && cd /tmp && cat ./b.txt",
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(report.cwd).toBeNull();
    expect(report.status).toBe("PARTIAL_UNKNOWN");
    expect(report.unknowns.map((u) => u.reasonCode)).toEqual(["CONDITIONAL_CD", "UNKNOWN_CWD"]);
    expect(report.effects.filter((e) => e.kind === "READ" && e.certainty === "known")).toEqual([
      expect.objectContaining({ target: "a.txt" }),
    ]);
    expect(report.effects.some((e) => e.target === "../b.txt")).toBe(false);
    expect(validateReport(report)).toEqual([]);
  });

  it("T013-P0-03: backgrounded cd is not applied — later paths resolve under the input cwd", async () => {
    const report = await analyzeCommand({
      shell: "bash",
      command: "cd /tmp & cat ./x",
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(report.cwd).toBe(BASH_CWD);
    expect(report.status).toBe("PARTIAL_UNKNOWN");
    expect(report.effects.some((e) => e.kind === "READ" && e.target === "x")).toBe(true);
    expect(report.effects.some((e) => e.target === "../x")).toBe(false);
    expect(validateReport(report)).toEqual([]);
  });

  it.each([
    // T008 FIX1 F-04: a `cd` hidden inside an unmodelled construct
    // that runs in this shell makes the final cwd indeterminate.
    ["if block cd is indeterminate", "if true; then cd ./sub; fi", null],
    ["function definition cd is indeterminate", "f() { cd ./sub; }; f", null],
    ["while loop cd is indeterminate", "while true; do cd ./sub; done", null],
    ["for loop cd is indeterminate", "for i in 1; do cd ./sub; done", null],
    ["case branch cd is indeterminate", "case x in y) cd ./sub;; esac", null],
    ["brace group cd is indeterminate", "{ cd ./sub; }", null],
    ["cd after a deterministic cd inside an if block is indeterminate", "cd ./sub; if true; then cd ./other; fi", null],
    ["absolute cd after an if-block cd resets the cwd", "if true; then cd ./sub; fi; cd /abs", "/abs"],
  ])("bash: %s", async (_label, command, expectedCwd) => {
    const report = await analyzeCommand({
      shell: "bash",
      command,
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(report.cwd).toBe(expectedCwd);
  });

  it.each([
    // T008 FIX1 F-04 negatives: no `cd` word, or a `cd` provably
    // confined to a subshell, leaves the cwd alone.
    ["subshell cd does not move the parent cwd", "(cd ./sub)", BASH_CWD],
    ["if block without cd keeps the input cwd", "if true; then echo hi; fi", BASH_CWD],
  ])("bash: %s", async (_label, command, expectedCwd) => {
    const report = await analyzeCommand({
      shell: "bash",
      command,
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(report.cwd).toBe(expectedCwd);
  });

  it.each([
    // T008 FIX2 N-01: a disguised top-level `cd` is still `cd` —
    // quoted / backslash-escaped name, or `command`/`builtin` prefix.
    ['quoted cd applies', '"cd" ./sub', `${BASH_CWD}/sub`],
    ['backslash-escaped cd applies', "\\cd ./sub", `${BASH_CWD}/sub`],
    ['command cd applies', "command cd ./sub", `${BASH_CWD}/sub`],
    ['builtin cd applies', "builtin cd ./sub", `${BASH_CWD}/sub`],
    ['command with quoted cd applies', 'command "cd" ./sub', `${BASH_CWD}/sub`],
    ['command -p cd applies', "command -p cd ./sub", `${BASH_CWD}/sub`],
    ['quoted eval may move the cwd', '"eval" "cd ./sub"', null],
    ['backslash-escaped eval may move the cwd', '\\eval "cd ./sub"', null],
    ['command eval may move the cwd', 'command eval "cd ./sub"', null],
    ['quoted dot-sourcing may move the cwd', '"." ./x.sh', null],
    ['command source may move the cwd', "command source ./x.sh", null],
    ['bare cd via command is indeterminate', "command cd", null],
    // `command -v` only describes the command; it does not run it.
    ['command -v cd does not move the cwd', "command -v cd", BASH_CWD],
    ['command -V cd does not move the cwd', "command -V cd", BASH_CWD],
    // Command names are case-sensitive: `CD` is not `cd`.
    ['uppercase CD does not move the cwd', "CD ./sub", BASH_CWD],
  ])("bash FIX2 N-01: %s", async (_label, command, expectedCwd) => {
    const report = await analyzeCommand({
      shell: "bash",
      command,
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(report.cwd).toBe(expectedCwd);
  });

  it.each([
    // T008 FIX3 N-04: top-level `time` prefix is peeled (shared
    // with the fragment scan), and a command word containing `/`
    // is an external program, never the builtin `cd`.
    ['timed cd applies', "time cd ./sub", `${BASH_CWD}/sub`],
    ['timed cd with -p applies', "time -p cd ./sub", `${BASH_CWD}/sub`],
    ['timed quoted cd applies', 'time "cd" ./sub', `${BASH_CWD}/sub`],
    ['timed command cd applies', "time command cd ./sub", `${BASH_CWD}/sub`],
    ['timed cd with -- separator applies', "time cd -- ./sub", `${BASH_CWD}/sub`],
    ['timed cd then absolute cd resets', "time cd ./sub; cd /abs", "/abs"],
    ['timed eval may move the cwd', 'time eval "cd ./sub"', null],
    // A timed `cd` in a pipeline / in the background still runs
    // in a subshell: the parent cwd is unchanged.
    ['timed pipeline cd does not move the parent cwd', "time cd ./sub | cat ./x", BASH_CWD],
    ['timed background cd does not move the parent cwd', "time cd ./sub & cat ./x", BASH_CWD],
    // `time` takes no `--`: the `cd` after it never runs.
    ['time -- cd does not move the cwd', "time -- cd ./sub", BASH_CWD],
    // An external `cd` runs in a child process and cannot move
    // the parent cwd.
    ['absolute-path cd does not move the parent cwd', "/usr/bin/cd ./sub", BASH_CWD],
    ['bin cd does not move the parent cwd', "/bin/cd ./sub", BASH_CWD],
    ['command with absolute-path cd does not move the parent cwd', "command /usr/bin/cd ./sub", BASH_CWD],
    ['timed absolute-path cd does not move the parent cwd', "time /usr/bin/cd ./sub", BASH_CWD],
    ['quoted absolute-path cd does not move the parent cwd', '"/usr/bin/cd" ./sub', BASH_CWD],
    // N-05 known limitation (fail-closed, NOT fixed): an uncalled
    // function definition still yields null — the scan sees the
    // definition text only, not whether the function is invoked.
    ['uncalled function definition stays indeterminate (N-05 known limitation)', "f() { cd ./sub; }", null],
  ])("bash FIX3 N-04: %s", async (_label, command, expectedCwd) => {
    const report = await analyzeCommand({
      shell: "bash",
      command,
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(report.cwd).toBe(expectedCwd);
  });

  it.each([
    // T008 FIX2 N-02 / F-04 residual: disguised `cd` inside an
    // unmodelled construct that runs in this shell is indeterminate.
    ['if block quoted cd is indeterminate', 'if true; then "cd" ./sub; fi', null],
    ['if block backslash cd is indeterminate', "if true; then \\cd ./sub; fi", null],
    ['if block eval of cd is indeterminate', 'if true; then eval "cd ./sub"; fi', null],
    ['if block command cd is indeterminate', "if true; then command cd ./sub; fi", null],
    ['if block builtin cd is indeterminate', "if true; then builtin cd ./sub; fi", null],
    ['cd as an if condition is indeterminate', "if cd ./sub; then echo hi; fi", null],
    ['while loop quoted cd is indeterminate', 'while true; do "cd" ./sub; done', null],
    ['function quoted cd is indeterminate', 'f() { "cd" ./sub; }; f', null],
    ['if block timed cd is indeterminate', "if true; then time cd ./sub; fi", null],
    ['until loop cd is indeterminate', "until false; do cd ./sub; done", null],
    // T013-FIX-11 ruling: `!` only negates the exit status, so a
    // negated `cd` really runs in the current shell and moves the
    // cwd (the old "indeterminate" pin is flipped deliberately).
    ['negated cd moves the cwd', "! cd ./sub", `${BASH_CWD}/sub`],
    // T013-FIX-11-FIX1 (F-01): `!` is transparent to operator state,
    // so a negated cd in conditional / pipeline / background position
    // is judged exactly like the same cd without `!` — indeterminate
    // after && / || / &, unchanged in a pipeline.
    ['conditional negated cd after && is indeterminate', 'cd /tmp && ! cd ./sub', null],
    ['conditional negated cd after || is indeterminate', 'cd /tmp || ! cd ./sub', null],
    ['negated cd after & is indeterminate', 'cd /tmp & ! cd ./sub', null],
    ['pipelined negated cd leaves the cwd alone', 'cat ./a.txt | ! cd ./sub', BASH_CWD],
    ['assignment-prefixed cd in if is indeterminate', "if true; then x=1 cd ./sub; fi", null],
    ['command substitution in statement position is indeterminate', "if true; then $(echo hi); fi", null],
    ['if block command -p cd is indeterminate', "if true; then command -p cd ./sub; fi", null],
    ['case branch with parenthesised pattern cd is indeterminate', "case x in (y) cd ./sub;; esac", null],
    ['select loop cd is indeterminate', "select i in 1; do cd ./sub; done", null],
  ])("bash FIX2 N-02: %s", async (_label, command, expectedCwd) => {
    const report = await analyzeCommand({
      shell: "bash",
      command,
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(report.cwd).toBe(expectedCwd);
  });

  it.each([
    // T008 FIX2 N-02 negatives: `cd` that provably does not move
    // the parent cwd keeps the input cwd (the FIX1 scan over-
    // triggered on `echo cd`; the FIX2 scan is command-position aware).
    ["if block echo cd keeps the input cwd", "if true; then echo cd; fi", BASH_CWD],
    ["if block echo of a subshell cd keeps the input cwd", "if true; then echo $(cd ./sub); fi", BASH_CWD],
    ["if block subshell cd keeps the input cwd", "if true; then (cd ./sub); fi", BASH_CWD],
    ["if block command -v cd keeps the input cwd", "if true; then command -v cd; fi", BASH_CWD],
    ["if block coproc cd keeps the input cwd", "if true; then coproc cd ./sub; fi", BASH_CWD],
    ["while loop without cd keeps the input cwd", "while true; do echo hi; done", BASH_CWD],
    ["for loop without cd keeps the input cwd", "for i in 1; do echo hi; done", BASH_CWD],
    ["case branch without cd keeps the input cwd", "case x in y) echo hi;; esac", BASH_CWD],
    ["brace group without cd keeps the input cwd", "{ echo hi; }", BASH_CWD],
    ["function without cd keeps the input cwd", "f() { echo hi; }; f", BASH_CWD],
    ["if block heredoc body mentioning cd keeps the input cwd", "if true; then cat <<EOF\ncd ./sub\nEOF\nfi", BASH_CWD],
  ])("bash FIX2 negatives: %s", async (_label, command, expectedCwd) => {
    const report = await analyzeCommand({
      shell: "bash",
      command,
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(report.cwd).toBe(expectedCwd);
  });

  it.each([
    ["no Set-Location keeps the input cwd", "Get-Content .\\README.md", PWSH_CWD],
    ["absolute Set-Location resets the cwd", "Set-Location C:\\data", "C:\\data"],
    ["sequential Set-Locations compose", "Set-Location .\\a; Set-Location .\\b", `${PWSH_CWD}\\a\\b`],
    ["-Path form resolves", "Set-Location -Path .\\sub", `${PWSH_CWD}\\sub`],
    ["cd alias resolves", "cd .\\sub", `${PWSH_CWD}\\sub`],
    ["-LiteralPath form resolves", "Set-Location -LiteralPath .\\sub", `${PWSH_CWD}\\sub`],
  ])("pwsh: %s", async (_label, command, expectedCwd) => {
    const report = await analyzeCommand({
      shell: "pwsh",
      command,
      cwd: PWSH_CWD,
      platform: "windows",
    });
    expect(report.cwd).toBe(expectedCwd);
  });

  it.each([
    ["conditional Set-Location after && is indeterminate", "Get-Content .\\x && Set-Location .\\sub", null],
    ["pipeline Set-Location is indeterminate", "Set-Location .\\sub | Get-Content .\\x", null],
    ["unresolvable Set-Location target is indeterminate", "Set-Location $MISSING", null],
    ["bare Set-Location is indeterminate", "Set-Location", null],
    ["Invoke-Expression may move the cwd", 'Invoke-Expression "Set-Location .\\sub"', null],
    ["dynamic call may move the cwd", "& $cmd .\\file.txt", null],
    // T008 FIX1 F-02: a Set-Location inside any unmodelled
    // construct (if / loop / function body) is conditional, never
    // an unconditional top-level move.
    ["if block Set-Location is indeterminate", "if ($true) { Set-Location .\\sub }", null],
    ["foreach block Set-Location is indeterminate", "foreach ($x in 1) { Set-Location .\\sub }", null],
    ["while block Set-Location is indeterminate", "while ($true) { Set-Location .\\sub }", null],
    ["function body Set-Location is indeterminate", "function f { Set-Location .\\sub }", null],
    ["script-block Set-Location is indeterminate", "& { Set-Location .\\sub }", null],
  ])("pwsh: %s", async (_label, command, expectedCwd) => {
    const report = await analyzeCommand({
      shell: "pwsh",
      command,
      cwd: PWSH_CWD,
      platform: "windows",
    });
    expect(report.cwd).toBe(expectedCwd);
  });

  // T013-FIX-06-F01: an expandable bareword (`$Dir/sub`) is one
  // compound target — the headline cwd must follow the whole word
  // the rules layer reports, not just its `$Dir` head.
  it.each([
    [
      "expandable bareword moves the full compound target",
      "Set-Location $Dir/sub",
      `${PWSH_CWD}\\subdir\\sub`,
      { Dir: ".\\subdir" },
    ],
    [
      "expandable bareword with two trailing segments",
      "Set-Location $Dir/sub/x",
      `${PWSH_CWD}\\subdir\\sub\\x`,
      { Dir: ".\\subdir" },
    ],
    [
      "expandable bareword over an env: variable",
      "Set-Location $env:USERPROFILE\\sub",
      "C:\\Users\\example.test\\sub",
      { "env:USERPROFILE": "C:\\Users\\example.test" },
    ],
    [
      "-Path expandable bareword moves the full compound target",
      "Set-Location -Path $Dir/sub",
      `${PWSH_CWD}\\subdir\\sub`,
      { Dir: ".\\subdir" },
    ],
    [
      "-LiteralPath expandable bareword moves the full compound target",
      "Set-Location -LiteralPath $Dir/sub",
      `${PWSH_CWD}\\subdir\\sub`,
      { Dir: ".\\subdir" },
    ],
    [
      "cd alias moves the full compound target",
      "cd $Dir/sub",
      `${PWSH_CWD}\\subdir\\sub`,
      { Dir: ".\\subdir" },
    ],
    [
      "pure variable target is unchanged",
      "Set-Location $Dir",
      `${PWSH_CWD}\\subdir`,
      { Dir: ".\\subdir" },
    ],
    [
      "plain relative target is unchanged",
      "Set-Location .\\sub",
      `${PWSH_CWD}\\sub`,
      {},
    ],
    [
      "double-quoted variable still expands",
      'Set-Location "$D"',
      `${PWSH_CWD}\\subdir`,
      { D: ".\\subdir" },
    ],
    [
      "single-quoted target without $ still resolves",
      "Set-Location 'sub'",
      `${PWSH_CWD}\\sub`,
      {},
    ],
  ])("pwsh T013-FIX-06-F01: %s", async (_label, command, expectedCwd, variables) => {
    const report = await analyzeCommand({
      shell: "pwsh",
      command,
      cwd: PWSH_CWD,
      platform: "windows",
      variables,
    });
    expect(report.cwd).toBe(expectedCwd);
    expect(report.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(report.unknowns).toEqual([]);
  });

  // T013-FIX-06-F01: a single-quoted `$` target is literal — the
  // headline cwd must not be falsely expanded to the snapshot value
  // while the rules layer reports LITERAL_DOLLAR + UNKNOWN_CWD.
  it.each([
    ["single-quoted $ target does not move the headline cwd", "Set-Location '$D'", { D: ".\\subdir" }],
    ["single-quoted $ target after -Path does not move the headline cwd", "Set-Location -Path '$D'", { D: ".\\subdir" }],
    // T013-FIX-06-F01-FIX1: a compound single-quoted `$` target is
    // still literal — the whole `$Dir/sub` stays indeterminate,
    // not just its `$Dir` head.
    ["compound single-quoted $ target does not move the headline cwd", "Set-Location '$Dir/sub'", { Dir: ".\\subdir" }],
  ])("pwsh T013-FIX-06-F01 literal dollar: %s", async (_label, command, variables) => {
    const report = await analyzeCommand({
      shell: "pwsh",
      command,
      cwd: PWSH_CWD,
      platform: "windows",
      variables,
    });
    expect(report.cwd).toBeNull();
    expect(report.status).toBe("PARTIAL_UNKNOWN");
    expect(report.unknowns.some((u) => u.reasonCode === "LITERAL_DOLLAR")).toBe(true);
  });

  // T013-FIX-06-F01-FIX1: a single-quoted target WITHOUT `$` is
  // not verbatim — the fail-closed glob/tilde checks still apply,
  // so the headline cwd stays null exactly as the rules layer's
  // UNKNOWN_CWD says. (Before FIX1 the blanket verbatim flag let
  // these through with a non-null cwd beside UNKNOWN_CWD.)
  it.each([
    ["single-quoted glob target stays indeterminate", "Set-Location '*.txt'"],
    ["single-quoted glob target in a name stays indeterminate", "Set-Location 'a*b'"],
    ["single-quoted tilde target stays indeterminate", "Set-Location '~\\x'"],
  ])("pwsh T013-FIX-06-F01-FIX1: %s", async (_label, command) => {
    const report = await analyzeCommand({
      shell: "pwsh",
      command,
      cwd: PWSH_CWD,
      platform: "windows",
    });
    expect(report.cwd).toBeNull();
    expect(report.status).toBe("PARTIAL_UNKNOWN");
    expect(report.unknowns.some((u) => u.reasonCode === "UNKNOWN_CWD")).toBe(true);
    expect(report.unknowns.some((u) => u.reasonCode === "LITERAL_DOLLAR")).toBe(false);
  });

  // T013-FIX-13-F01-F03: a splatting marker before the target
  // occupies the target's positional slot, so the token after it
  // is not the target — the headline cwd must be indeterminate,
  // not the false known value the marker's follower resolves to
  // (FIX-13-F01 review F-03: `Set-Location @files .\x` reported
  // `C:\ws\x` while the rules layer reported UNKNOWN_CWD).
  it.each([
    ["splat before the target leaves the headline cwd indeterminate", "Set-Location @files .\\x"],
    ["bare splat leaves the headline cwd indeterminate", "Set-Location @files"],
    ["indexed splat before the target leaves the headline cwd indeterminate", "Set-Location @files[0] .\\x"],
    ["member splat before the target leaves the headline cwd indeterminate", "Set-Location @files.Count .\\x"],
    ["splat as -Path value leaves the headline cwd indeterminate", "Set-Location -Path @files .\\x"],
    ["splat before a -Path value leaves the headline cwd indeterminate", "Set-Location @files -Path .\\x"],
    ["two splats before the target leave the headline cwd indeterminate", "Set-Location @a @b .\\x"],
    ["cd alias with a splat before the target leaves the headline cwd indeterminate", "cd @files .\\x"],
    ["splat before the target leaves the headline cwd indeterminate across a following command", "Set-Location @files .\\x; Get-Content .\\y.txt"],
  ])("pwsh T013-FIX-13-F01-F03: %s", async (_label, command) => {
    const report = await analyzeCommand({
      shell: "pwsh",
      command,
      cwd: PWSH_CWD,
      platform: "windows",
    });
    expect(report.cwd).toBeNull();
    expect(report.status).toBe("PARTIAL_UNKNOWN");
  });

  // T013-FIX-13-F01-F03 no-regression: a plain target, and the
  // FIX-06-F01 compound target, still resolve; a splat *after* an
  // already-resolved target is a trailing extra argument (the
  // pre-existing F-06 extra-positional silence, out of scope) and
  // does not move the headline cwd off the target.
  it.each([
    ["plain relative target is unchanged", "Set-Location .\\x", `${PWSH_CWD}\\x`, {}],
    [
      "compound expandable target is unchanged",
      "Set-Location $Dir/sub",
      `${PWSH_CWD}\\subdir\\sub`,
      { Dir: ".\\subdir" },
    ],
    ["trailing splat after a resolved target leaves the target alone", "Set-Location .\\a @files", `${PWSH_CWD}\\a`, {}],
  ])("pwsh T013-FIX-13-F01-F03 no-regression: %s", async (_label, command, expectedCwd, variables) => {
    const report = await analyzeCommand({
      shell: "pwsh",
      command,
      cwd: PWSH_CWD,
      platform: "windows",
      variables,
    });
    expect(report.cwd).toBe(expectedCwd);
  });

  it("an illegal initial cwd yields null cwd and PARTIAL_UNKNOWN (T005 F-10)", async () => {
    const report = await analyzeCommand({
      shell: "bash",
      command: "cat ./README.md",
      cwd: "relative/path",
      platform: "posix",
    });
    expect(report.cwd).toBeNull();
    expect(report.status).toBe("PARTIAL_UNKNOWN");
    expect(report.unknowns.some((u) => u.reasonCode === "UNKNOWN_CWD")).toBe(true);
  });
});

describe("fail-closed status and the UNKNOWN mirror", () => {
  it("an unknown node can never be filtered: unknowns and PARTIAL_UNKNOWN are all present", async () => {
    const cases = [
      "cat $UNSET_VAR/file.txt",
      "echo $(cat ./secret.txt)",
      "unknowncmd --flag ./file.txt",
      "python3 -c 'open(\"/tmp/x\",\"w\").write(\"x\")'",
    ];
    for (const command of cases) {
      const report = await analyzeCommand({
        shell: "bash",
        command,
        cwd: BASH_CWD,
        platform: "posix",
      });
      expect(report.status).toBe("PARTIAL_UNKNOWN");
      expect(report.unknowns.length).toBeGreaterThan(0);
      expect(report.effects.some((fx) => fx.kind === "UNKNOWN")).toBe(true);
      expect(validateReport(report)).toEqual([]);
    }
  });

  it("PARSE_ERROR only appears when the command boundary is unrecoverable", async () => {
    const report = await analyzeCommand({
      shell: "bash",
      command: 'echo "unclosed',
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(report.status).toBe("PARSE_ERROR");
    expect(report.effects).toEqual([]);
    expect(report.unknowns).toHaveLength(1);
    expect(report.unknowns[0]?.reasonCode).toBe("PARSE_ERROR");
    expect(report.cwd).toBeNull();
    expect(validateReport(report)).toEqual([]);
  });

  it("UNKNOWN status table: every listed code maps to its status; unlisted codes fail closed", () => {
    for (const [code, status] of Object.entries(UNKNOWN_REASON_STATUS_TABLE)) {
      expect(statusForUnknownReason(code)).toBe(status);
    }
    expect(statusForUnknownReason("PARSE_ERROR")).toBe("PARSE_ERROR");
    expect(statusForUnknownReason("SOMETHING_NEW")).toBe("PARTIAL_UNKNOWN");
    expect(statusForUnknownReason("")).toBe("PARTIAL_UNKNOWN");
  });

  it("deriveStatus precedence: parse error > unknown > complete", () => {
    expect(
      deriveStatus({ isParseError: true, unknowns: [], effects: [] }),
    ).toBe("PARSE_ERROR");
    expect(
      deriveStatus({ isParseError: false, unknowns: [unknown({ reasonCode: "EVAL" })], effects: [] }),
    ).toBe("PARTIAL_UNKNOWN");
    expect(
      deriveStatus({
        isParseError: false,
        unknowns: [],
        effects: [effect({ kind: "UNKNOWN", ruleId: "unknown.eval" })],
      }),
    ).toBe("PARTIAL_UNKNOWN");
    expect(deriveStatus({ isParseError: false, unknowns: [], effects: [effect({})] })).toBe(
      "COMPLETE_WITHIN_SUBSET",
    );
  });

  it("deriveStatus: a PARSE_ERROR reason code forces PARSE_ERROR even without the flag (T008 FIX1 F-06)", () => {
    expect(
      deriveStatus({
        isParseError: false,
        unknowns: [unknown({ reasonCode: "PARSE_ERROR" })],
        effects: [],
      }),
    ).toBe("PARSE_ERROR");
    // The table is authoritative: an unlisted code still fails
    // closed to PARTIAL_UNKNOWN, never to COMPLETE.
    expect(
      deriveStatus({
        isParseError: false,
        unknowns: [unknown({ reasonCode: "SOMETHING_NEW" })],
        effects: [],
      }),
    ).toBe("PARTIAL_UNKNOWN");
  });

  it("buildReport: a PARSE_ERROR unknown without the flag still yields a valid PARSE_ERROR report (T008 FIX1 F-06)", () => {
    const report = buildReport({
      shell: "bash",
      platform: "posix",
      cwd: null,
      initialCwdIsAbsolute: true,
      command: "x",
      effects: [effect({})],
      unknowns: [unknown({ reasonCode: "PARSE_ERROR", message: "boom" })],
      isParseError: false,
    });
    expect(report.status).toBe("PARSE_ERROR");
    expect(report.effects).toEqual([]);
    expect(validateReport(report)).toEqual([]);
  });

  it("reasonCodeForUnknownRuleId follows the shared unknown.* convention", () => {
    expect(reasonCodeForUnknownRuleId("unknown.unresolved-variable")).toBe("UNRESOLVED_VARIABLE");
    expect(reasonCodeForUnknownRuleId("unknown.piped-interpreter")).toBe("PIPED_INTERPRETER");
    expect(reasonCodeForUnknownRuleId("unknown.dotdot-target")).toBe("DOTDOT_TARGET");
    expect(reasonCodeForUnknownRuleId("bash.cat.read")).toBe("UNMODELLED_NODE");
  });

  it("enforceUnknownMirror repairs a missing unknowns entry from the effect", () => {
    const fx = effect({ kind: "UNKNOWN", ruleId: "unknown.eval", reason: "eval runs dynamic code" });
    const { effects, unknowns, repaired } = enforceUnknownMirror([fx], []);
    expect(repaired).toBe(true);
    expect(unknowns).toHaveLength(1);
    expect(unknowns[0]).toMatchObject({
      reasonCode: "EVAL",
      message: "eval runs dynamic code",
      sourceSpan: fx.sourceSpan,
    });
    expect(effects).toHaveLength(1);
  });

  it("enforceUnknownMirror repairs a missing UNKNOWN effect from the entry", () => {
    const un = unknown({ reasonCode: "UNRESOLVED_VARIABLE", message: "$X is not in the snapshot" });
    const { effects, unknowns, repaired } = enforceUnknownMirror([], [un]);
    expect(repaired).toBe(true);
    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({
      kind: "UNKNOWN",
      target: null,
      ruleId: "unknown.unmodelled",
      sourceSpan: un.sourceSpan,
    });
    expect(unknowns).toHaveLength(1);
  });

  it("enforceUnknownMirror leaves a mirrored pair untouched", () => {
    const fx = effect({ kind: "UNKNOWN", ruleId: "unknown.eval" });
    const un = unknown({ reasonCode: "EVAL", sourceSpan: fx.sourceSpan });
    const out = enforceUnknownMirror([fx], [un]);
    expect(out.repaired).toBe(false);
    expect(out.effects).toEqual([fx]);
    expect(out.unknowns).toEqual([un]);
  });

  it("renumberEffects assigns sequential ids in engine order without re-sorting", () => {
    const fx = [effect({ kind: "READ" }), effect({ kind: "EXEC" }), effect({ kind: "UNKNOWN" })];
    const out = renumberEffects(fx);
    expect(out.map((e) => e.id)).toEqual(["e1", "e2", "e3"]);
    expect(out.map((e) => e.kind)).toEqual(["READ", "EXEC", "UNKNOWN"]);
  });

  it("buildReport drops effects on PARSE_ERROR and still validates", () => {
    const report = buildReport({
      shell: "bash",
      platform: "posix",
      cwd: null,
      initialCwdIsAbsolute: true,
      command: 'echo "unclosed',
      effects: [effect({})],
      unknowns: [unknown({ reasonCode: "PARSE_ERROR", message: "unclosed" })],
      isParseError: true,
    });
    expect(report.status).toBe("PARSE_ERROR");
    expect(report.effects).toEqual([]);
    expect(validateReport(report)).toEqual([]);
  });
});

describe("report validation", () => {
  function baseReport(): AnalysisReport {
    return {
      schema: REPORT_SCHEMA,
      shell: "bash",
      platform: "posix",
      cwd: BASH_CWD,
      status: "COMPLETE_WITHIN_SUBSET",
      notExecuted: true,
      commandSha256: "0".repeat(64),
      effects: [effect({ id: "e1" })],
      unknowns: [],
      limitations: ["Static analysis only."],
    };
  }

  it("accepts a well-formed report", () => {
    expect(validateReport(baseReport())).toEqual([]);
  });

  it("rejects COMPLETE with an UNKNOWN effect or unknowns", () => {
    const withEffect = baseReport();
    withEffect.effects = [effect({ id: "e1", kind: "UNKNOWN", ruleId: "unknown.eval" })];
    expect(validateReport(withEffect).length).toBeGreaterThan(0);
    const withUnknown = baseReport();
    withUnknown.unknowns = [unknown({ reasonCode: "EVAL" })];
    expect(validateReport(withUnknown).length).toBeGreaterThan(0);
  });

  it("rejects PARSE_ERROR with effects and a bad sha", () => {
    const report = baseReport();
    report.status = "PARSE_ERROR";
    report.unknowns = [unknown({ reasonCode: "PARSE_ERROR" })];
    expect(validateReport(report).length).toBeGreaterThan(0);
    const badSha = baseReport();
    badSha.commandSha256 = "xyz";
    expect(validateReport(badSha).length).toBeGreaterThan(0);
  });

  it("rejects a broken UNKNOWN mirror", () => {
    const report = baseReport();
    report.status = "PARTIAL_UNKNOWN";
    report.effects = [effect({ id: "e1", kind: "UNKNOWN", ruleId: "unknown.eval" })];
    report.unknowns = [];
    expect(validateReport(report).length).toBeGreaterThan(0);
  });

  it("rejects PARTIAL_UNKNOWN with unknowns but no UNKNOWN effect (T008 FIX1 F-05)", () => {
    const report = baseReport();
    report.status = "PARTIAL_UNKNOWN";
    report.unknowns = [unknown({ reasonCode: "EVAL" })];
    expect(validateReport(report).length).toBeGreaterThan(0);
  });

  it("rejects PARTIAL_UNKNOWN with an UNKNOWN effect but no unknowns entry (T008 FIX1 F-05)", () => {
    const report = baseReport();
    report.status = "PARTIAL_UNKNOWN";
    report.effects = [effect({ id: "e1", kind: "UNKNOWN", ruleId: "unknown.eval" })];
    report.unknowns = [];
    expect(validateReport(report).length).toBeGreaterThan(0);
  });
});

describe("limitations", () => {
  it("a POSIX complete report carries only the standing disclaimer", async () => {
    const report = await analyzeCommand({
      shell: "bash",
      command: "cat ./README.md",
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(report.limitations).toHaveLength(1);
    expect(report.limitations[0]).toMatch(/not a safety verdict/);
  });

  it("a Windows report names Windows NOT_TESTED", async () => {
    const report = await analyzeCommand({
      shell: "pwsh",
      command: "Get-Content .\\README.md",
      cwd: PWSH_CWD,
      platform: "windows",
    });
    expect(report.limitations.some((l) => l.includes("NOT_TESTED"))).toBe(true);
  });

  it("a quoted unresolved-variable report names the quote-blind expansion limit (T005 F-11)", async () => {
    const report = await analyzeCommand({
      shell: "pwsh",
      command: 'Remove-Item "$env:USERPROFILE\\Downloads\\old.zip"',
      cwd: PWSH_CWD,
      platform: "windows",
    });
    expect(report.status).toBe("PARTIAL_UNKNOWN");
    expect(report.limitations.some((l) => l.includes("F-11"))).toBe(true);
    const bashReport = await analyzeCommand({
      shell: "bash",
      command: 'cat "$UNSET_VAR/file.txt"',
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(bashReport.status).toBe("PARTIAL_UNKNOWN");
    expect(bashReport.limitations.some((l) => l.includes("F-11"))).toBe(true);
  });

  it("an unquoted unresolved-variable report does not name F-11 (T008 FIX1 F-07)", async () => {
    const report = await analyzeCommand({
      shell: "pwsh",
      command: "Remove-Item $env:USERPROFILE\\Downloads\\old.zip",
      cwd: PWSH_CWD,
      platform: "windows",
    });
    expect(report.status).toBe("PARTIAL_UNKNOWN");
    expect(report.limitations.some((l) => l.includes("F-11"))).toBe(false);
    const bashReport = await analyzeCommand({
      shell: "bash",
      command: "cat $UNSET_VAR/file.txt",
      cwd: BASH_CWD,
      platform: "posix",
    });
    expect(bashReport.status).toBe("PARTIAL_UNKNOWN");
    expect(bashReport.limitations.some((l) => l.includes("F-11"))).toBe(false);
  });

  it("a PARSE_ERROR report says no effects are reported", async () => {
    const report = await analyzeCommand({
      shell: "pwsh",
      command: 'Get-ChildItem | Where-Object { $_.Name -eq "x"',
      cwd: PWSH_CWD,
      platform: "windows",
    });
    expect(report.limitations.some((l) => l.includes("no effects are reported"))).toBe(true);
  });

  it("computeLimitations names F-09 / F-12 / the Get-ChildItem heuristic when triggered", () => {
    const base = {
      platform: "posix" as const,
      initialCwdIsAbsolute: true,
      status: "PARTIAL_UNKNOWN" as const,
      effects: [] as EffectRecord[],
      unknowns: [] as UnknownRecord[],
      command: "",
    };
    expect(
      computeLimitations({ ...base, unknowns: [unknown({ reasonCode: "DOTDOT_TARGET" })] }).some(
        (l) => l.includes("F-09"),
      ),
    ).toBe(true);
    expect(
      computeLimitations({ ...base, unknowns: [unknown({ reasonCode: "LITERAL_DOLLAR" })] }).some(
        (l) => l.includes("F-12"),
      ),
    ).toBe(true);
    expect(
      computeLimitations({
        ...base,
        effects: [
          effect({
            ruleId: "pwsh.get-childitem.read",
            target: "my.dir/",
            targetKind: "directory",
            scope: "directory",
          }),
        ],
      }).some((l) => l.includes("lexical extension heuristic")),
    ).toBe(true);
    // A dotless directory target does not trigger the heuristic line.
    expect(
      computeLimitations({
        ...base,
        effects: [
          effect({
            ruleId: "pwsh.get-childitem.read",
            target: "src/",
            targetKind: "directory",
            scope: "directory",
          }),
        ],
      }).some((l) => l.includes("lexical extension heuristic")),
    ).toBe(false);
  });

  it("computeLimitations writes F-11 only for quote-related expansions (T008 FIX1 F-07)", () => {
    const base = {
      platform: "posix" as const,
      initialCwdIsAbsolute: true,
      status: "PARTIAL_UNKNOWN" as const,
      effects: [] as EffectRecord[],
      unknowns: [] as UnknownRecord[],
      command: "",
    };
    const hasF11 = (out: string[]): boolean => out.some((l) => l.includes("F-11"));
    // Quoted unresolved variable: the unknown span covers the quotes.
    expect(
      hasF11(
        computeLimitations({
          ...base,
          command: 'cat "$UNSET_VAR/file.txt"',
          unknowns: [unknown({ reasonCode: "UNRESOLVED_VARIABLE", sourceSpan: span(4, 25) })],
        }),
      ),
    ).toBe(true);
    // Unquoted unresolved variable: the span covers no quote.
    expect(
      hasF11(
        computeLimitations({
          ...base,
          command: "cat $UNSET_VAR/file.txt",
          unknowns: [unknown({ reasonCode: "UNRESOLVED_VARIABLE", sourceSpan: span(4, 23) })],
        }),
      ),
    ).toBe(false);
    // A dynamic expression triggers on its own.
    expect(
      hasF11(
        computeLimitations({
          ...base,
          command: "echo $(date)",
          unknowns: [unknown({ reasonCode: "DYNAMIC_EXPRESSION" })],
        }),
      ),
    ).toBe(true);
  });
});

describe("wholeCommandSpan", () => {
  it("counts characters, not bytes, for endColumn (T008 FIX1 F-08)", () => {
    const s = wholeCommandSpan("echo héllo");
    expect(s.endByte).toBe(11);
    expect(s.endRow).toBe(0);
    expect(s.endColumn).toBe(10);
    expect(s.startByte).toBe(0);
    expect(s.startRow).toBe(0);
    expect(s.startColumn).toBe(0);
  });

  it("counts one column per code point across lines (T008 FIX1 F-08)", () => {
    const multi = wholeCommandSpan("echo héllo\necho wörld");
    expect(multi.endRow).toBe(1);
    expect(multi.endColumn).toBe(10);
    const emoji = wholeCommandSpan("echo 😀");
    expect(emoji.endByte).toBe(9);
    expect(emoji.endColumn).toBe(6);
  });
});
