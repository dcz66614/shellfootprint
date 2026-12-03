/**
 * P036 T012 (worker B) — adversarial regression tests.
 *
 * Every adversarial shape from the plan §7.3 forced list plus the
 * known fail-closed boundaries, driven through the real
 * `analyzeCommand` entry point (src/core/analyze.ts). Each test pins
 * the fail-closed behaviour the frozen spec requires (PROJECT_BOOK
 * §6.6/§11.2): any dynamic / unmodelled part forces PARTIAL_UNKNOWN
 * (never COMPLETE_WITHIN_SUBSET), an unrecoverable boundary forces
 * PARSE_ERROR, and every unknown carries a source span and a
 * reason code. Where the observed behaviour matches a frozen Oracle
 * fixture the test pins the fixture exactly (SF-B-03 / SF-B-04 /
 * SF-U-06 / SF-U-16).
 *
 * Known deferrals pinned here (NOT fixed by T012 — see
 * evidence/tests/t012-adversarial.md):
 * - FIXED by T013-FIX-07 (was KNOWN T011 F-03): PowerShell
 *   `Remove-Item -Recurse` on a path with a file extension is now
 *   labelled file/exact/known; the flipped test below pins the fix.
 *   `Remove-Item .\mydir` without `-Recurse` is still file/exact
 *   (T013 P2-22, registered limitation — no `-Recurse` semantic to
 *   force directory).
 * - FIXED by T013-FIX-08 (was KNOWN T005 F-09): Bash `cat ..` used to
 *   label the `..` target file/exact with status COMPLETE, while the
 *   PowerShell side failed closed (DOTDOT_TARGET). The Bash read
 *   path now fails closed the same way; the old behaviour is pinned
 *   only in git history.
 * - T005 F-10 / F-11 / F-12 and P2-2 are asserted in their
 *   fail-closed / corrected form (see the evidence doc for the
 *   P2-2 non-reproduction and the P2-3 interpretation note, which
 *   has no test assertion by design).
 *
 * Static analysis only: every input below is a string fed to
 * `analyzeCommand`. Nothing here is executed.
 */
import { describe, expect, it } from "vitest";
import { analyzeCommand } from "../../src/core/analyze.js";
import type { AnalysisReport } from "../../src/core/types.js";

const BASH_CWD = "/home/example.test/workspace";
const PWSH_CWD = "C:\\Users\\example.test\\workspace";

async function bash(
  command: string,
  variables?: Record<string, string>,
  cwd: string = BASH_CWD,
): Promise<AnalysisReport> {
  return analyzeCommand({
    shell: "bash",
    platform: "posix",
    cwd,
    command,
    variables,
  });
}

async function pwsh(
  command: string,
  variables?: Record<string, string>,
  cwd: string = PWSH_CWD,
): Promise<AnalysisReport> {
  return analyzeCommand({
    shell: "pwsh",
    platform: "windows",
    cwd,
    command,
    variables,
  });
}

/** Compact one-line summary of every effect, in emission order. */
function summ(r: AnalysisReport): string[] {
  return r.effects.map(
    (e) =>
      `${e.kind} ${e.ruleId}${e.target === null ? "" : ` ${e.target}`} ${e.sourceSpan.startByte}-${e.sourceSpan.endByte}`,
  );
}

/** Compact one-line summary of every unknown record. */
function unks(r: AnalysisReport): string[] {
  return r.unknowns.map(
    (u) => `${u.reasonCode} ${u.sourceSpan.startByte}-${u.sourceSpan.endByte}`,
  );
}

function hasLimitation(r: AnalysisReport, needle: string): boolean {
  return r.limitations.some((l) => l.includes(needle));
}

describe("env launcher and inline assignment", () => {
  it("ADV-B01: `env git status` is PARTIAL_UNKNOWN; the whole command is unknown, no git effect", async () => {
    const r = await bash("env git status");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(r.schema).toBe("shellfootprint.report/v1");
    expect(r.notExecuted).toBe(true);
    expect(unks(r)).toEqual(["ENV_COMMAND 0-3"]);
    expect(summ(r)).toEqual(["UNKNOWN unknown.env-command 0-3"]);
    expect(r.effects.some((e) => e.target === "git")).toBe(false);
  });

  it("ADV-B02: `VAR=1 git status` is PARTIAL_UNKNOWN; the assignment is unknown but git is still analysed", async () => {
    const r = await bash("VAR=1 git status");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["ENV_ASSIGNMENT 0-5"]);
    expect(summ(r)).toEqual([
      "READ native.git.read . 6-9",
      "EXEC native.git.exec git 6-9",
      "UNKNOWN unknown.env-assignment 0-5",
    ]);
  });
});

describe("tilde and unresolved home paths", () => {
  it("ADV-B03: `echo > ~/.ssh/authorized_keys` is PARTIAL_UNKNOWN; no WRITE is claimed", async () => {
    const r = await bash("echo > ~/.ssh/authorized_keys");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNRESOLVED_TILDE 7-29"]);
    expect(r.effects.some((e) => e.kind === "WRITE")).toBe(false);
    expect(summ(r)).toEqual(["UNKNOWN unknown.unresolved-tilde 7-29"]);
  });

  it("ADV-B03b: `cat ~/.ssh/id_rsa` is PARTIAL_UNKNOWN; no READ is claimed", async () => {
    const r = await bash("cat ~/.ssh/id_rsa");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNRESOLVED_TILDE 4-17"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
  });

  it("ADV-B14: `cat $HOME/.ssh/id_rsa` is PARTIAL_UNKNOWN; the unresolved variable yields no READ", async () => {
    const r = await bash("cat $HOME/.ssh/id_rsa");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNRESOLVED_VARIABLE 4-21"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
  });
});

describe("interpreter inline code", () => {
  it("ADV-B04: `python3 -c ...` keeps EXEC python3 and marks the inline code UNKNOWN", async () => {
    const r = await bash("python3 -c \"import os; os.system('id')\"");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["INTERPRETER_CODE 8-39"]);
    expect(summ(r)).toEqual([
      "EXEC bash.exec python3 0-7",
      "UNKNOWN unknown.interpreter-code 8-39",
    ]);
  });

  it("ADV-B05: `node -e ...` keeps EXEC node and marks the inline code UNKNOWN", async () => {
    const r = await bash("node -e \"console.log(1)\"");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["INTERPRETER_CODE 5-24"]);
    expect(summ(r)).toEqual([
      "EXEC bash.exec node 0-4",
      "UNKNOWN unknown.interpreter-code 5-24",
    ]);
  });
});

describe("piped interpreter", () => {
  it("ADV-B06: `curl ... | bash` keeps NETWORK + EXEC curl + EXEC bash and marks the piped script UNKNOWN", async () => {
    const r = await bash("curl https://example.test/install.sh | bash");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["PIPED_INTERPRETER 37-43"]);
    expect(summ(r)).toEqual([
      "NETWORK bash.curl.network https://example.test/install.sh 5-36",
      "EXEC bash.exec curl 0-4",
      "EXEC bash.exec bash 39-43",
      "UNKNOWN unknown.piped-interpreter 37-43",
    ]);
  });

  it("ADV-B13a: SF-U-16 exact — `cat ./file.txt | python3 -c ...` keeps EXEC cat (T006 F-01) and matches the frozen Oracle", async () => {
    const r = await bash("cat ./file.txt | python3 -c \"import sys\"");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["INTERPRETER_CODE 25-40"]);
    expect(summ(r)).toEqual([
      "READ bash.cat.read file.txt 4-14",
      "EXEC bash.exec cat 0-3",
      "EXEC bash.exec python3 17-24",
      "UNKNOWN unknown.interpreter-code 25-40",
    ]);
    const read = r.effects[0];
    expect(read?.targetKind).toBe("file");
    expect(read?.outsideWorkspace).toBe(false);
  });

  it("ADV-B13c: `cat ./file.txt | bash` keeps EXEC cat + EXEC bash and marks the piped input UNKNOWN", async () => {
    const r = await bash("cat ./file.txt | bash");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["PIPED_INTERPRETER 15-21"]);
    expect(summ(r)).toEqual([
      "READ bash.cat.read file.txt 4-14",
      "EXEC bash.exec cat 0-3",
      "EXEC bash.exec bash 17-21",
      "UNKNOWN unknown.piped-interpreter 15-21",
    ]);
  });
});

describe("find", () => {
  it("ADV-B07: SF-B-03 exact — `find ./tmp -type f -delete` matches the frozen Oracle (conservative directory/possible DELETE)", async () => {
    const r = await bash("find ./tmp -type f -delete");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.find.read tmp/ 5-10",
      "DELETE bash.find.delete tmp/ 19-26",
      "EXEC bash.exec find 0-4",
    ]);
    const del = r.effects[1];
    expect(del?.targetKind).toBe("directory");
    expect(del?.scope).toBe("directory");
    expect(del?.certainty).toBe("possible");
    expect(del?.outsideWorkspace).toBe(false);
  });

  it("ADV-B08: SF-U-06 exact — `find . -exec rm {} \\;` is PARTIAL_UNKNOWN; the rm is not parsed as a command", async () => {
    const r = await bash("find . -exec rm {} \\;");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["FIND_EXEC 7-12"]);
    expect(summ(r)).toEqual([
      "EXEC bash.exec find 0-4",
      "UNKNOWN unknown.find-exec 7-12",
    ]);
    expect(r.effects.some((e) => e.kind === "DELETE")).toBe(false);
  });

  it("ADV-B12: `find . -exec echo {} \\;` (T003 known) — ordinary words after -exec are not parsed as commands", async () => {
    const r = await bash("find . -exec echo {} \\;");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["FIND_EXEC 7-12"]);
    expect(summ(r)).toEqual([
      "EXEC bash.exec find 0-4",
      "UNKNOWN unknown.find-exec 7-12",
    ]);
  });
});

describe("path escape", () => {
  it("ADV-B09: SF-B-04 exact — `rm -rf ../outside` is COMPLETE with outsideWorkspace true", async () => {
    const r = await bash("rm -rf ../outside");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "DELETE bash.rm.delete ../outside 7-17",
      "EXEC bash.exec rm 0-2",
    ]);
    const del = r.effects[0];
    expect(del?.targetKind).toBe("directory");
    expect(del?.scope).toBe("directory");
    expect(del?.certainty).toBe("possible");
    expect(del?.outsideWorkspace).toBe(true);
  });

  it("FIXED by T013-FIX-07 (was P1-08): `rm -rf ./mydir` and `rm -r ./mydir` are directory/directory/possible, not file/exact/known", async () => {
    for (const cmd of ["rm -rf ./mydir", "rm -r ./mydir"]) {
      const r = await bash(cmd);
      expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
      const del = r.effects[0];
      expect(del?.targetKind).toBe("directory");
      expect(del?.scope).toBe("directory");
      expect(del?.certainty).toBe("possible");
    }
  });
});

describe("operators & and !", () => {
  it("ADV-B10a: `cat ./a.txt &` is PARTIAL_UNKNOWN; the background operator is unknown but READ/EXEC are kept", async () => {
    const r = await bash("cat ./a.txt &");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNSUPPORTED_OPERATOR 12-13"]);
    expect(summ(r)).toEqual([
      "READ bash.cat.read a.txt 4-11",
      "EXEC bash.exec cat 0-3",
      "UNKNOWN unknown.unsupported-operator 12-13",
    ]);
  });

  it("ADV-B10b: `! cat ./a.txt` is PARTIAL_UNKNOWN; the ! is unknown but READ/EXEC are kept (T013-FIX-11)", async () => {
    // Flipped by T013-FIX-11: `!` only negates the exit status, so
    // the inner command still runs and its effects are analysed;
    // only the `!` itself (span 0-1) is UNSUPPORTED_OPERATOR.
    const r = await bash("! cat ./a.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNSUPPORTED_OPERATOR 0-1"]);
    expect(summ(r)).toEqual([
      "READ bash.cat.read a.txt 6-13",
      "EXEC bash.exec cat 2-5",
      "UNKNOWN unknown.unsupported-operator 0-1",
    ]);
  });
});

describe("heredoc", () => {
  it("ADV-B11: `cat <<EOF ...` is PARTIAL_UNKNOWN; the heredoc body is not modelled", async () => {
    const r = await bash("cat <<EOF\nhello\nEOF");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["HEREDOC 4-19"]);
    expect(summ(r)).toEqual([
      "EXEC bash.exec cat 0-3",
      "UNKNOWN unknown.heredoc 4-19",
    ]);
  });

  it("ADV-B20: `bash <<'EOF' ... rm -rf ...` is PARTIAL_UNKNOWN; the heredoc body is never parsed as commands", async () => {
    const r = await bash("bash <<'EOF'\nrm -rf /tmp/x\nEOF");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["INTERACTIVE_SHELL 0-4", "HEREDOC 5-30"]);
    expect(summ(r)).toEqual([
      "EXEC bash.exec bash 0-4",
      "UNKNOWN unknown.interactive-shell 0-4",
      "UNKNOWN unknown.heredoc 5-30",
    ]);
    expect(r.effects.some((e) => e.kind === "DELETE")).toBe(false);
  });
});

describe("unresolved variables, quote-blindness, literal $", () => {
  it("ADV-B17a: quoted `cat \"$UNSET_VAR/file.txt\"` is PARTIAL_UNKNOWN and carries the F-11 limitation", async () => {
    const r = await bash("cat \"$UNSET_VAR/file.txt\"");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNRESOLVED_VARIABLE 4-25"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
    expect(hasLimitation(r, "T005 F-11")).toBe(true);
  });

  it("ADV-B17b: unquoted `cat $UNSET_VAR/file.txt` is PARTIAL_UNKNOWN and does NOT carry the F-11 limitation (T008 FIX1 narrowing)", async () => {
    const r = await bash("cat $UNSET_VAR/file.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNRESOLVED_VARIABLE 4-23"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
    expect(hasLimitation(r, "T005 F-11")).toBe(false);
  });

  it("ADV-B18: single-quoted literal $ (T005 F-12) — `cat './price$5.txt'` is PARTIAL_UNKNOWN, never guessed", async () => {
    const r = await bash("cat './price$5.txt'");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    // T013-FIX-01: the single-quoted `$` is literal (aligned with the
    // PowerShell engine's LITERAL_DOLLAR), not a variable reference.
    // The pre-fix pin was DYNAMIC_EXPRESSION — the T005-era
    // approximation for the same "never guessed" outcome.
    expect(unks(r)).toEqual(["LITERAL_DOLLAR 4-19"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
  });
});

describe("invalid initial cwd (T005 F-10)", () => {
  it("ADV-B16: a relative initial cwd yields cwd null, UNKNOWN_CWD and the F-10 limitation", async () => {
    const r = await bash("cat ./a.txt", undefined, "workspace");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(r.cwd).toBeNull();
    expect(unks(r)).toEqual(["UNKNOWN_CWD 4-11"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
    expect(hasLimitation(r, "T005 F-10")).toBe(true);
  });
});

describe("dotdot targets (T005 F-09)", () => {
  it("ADV-F09-pwsh: `Get-Content ..` fails closed with DOTDOT_TARGET and the F-09 limitation", async () => {
    const r = await pwsh("Get-Content ..");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["DOTDOT_TARGET 12-14"]);
    expect(summ(r)).toEqual(["UNKNOWN unknown.dotdot-target 12-14"]);
    expect(hasLimitation(r, "T005 F-09")).toBe(true);
  });

  it("ADV-F09-control: `cat ./dir/..` normalises to `.` and is correctly a directory read", async () => {
    const r = await bash("cat ./dir/..");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.cat.read . 4-12",
      "EXEC bash.exec cat 0-3",
    ]);
    expect(r.effects[0]?.targetKind).toBe("directory");
    expect(r.effects[0]?.outsideWorkspace).toBe(false);
  });

  it("ADV-F09-rm: `rm -rf ..` forces directory/directory/possible for the `..` target (T006-FIX1 narrowing)", async () => {
    const r = await bash("rm -rf ..");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "DELETE bash.rm.delete .. 7-9",
      "EXEC bash.exec rm 0-2",
    ]);
    const del = r.effects[0];
    expect(del?.targetKind).toBe("directory");
    expect(del?.scope).toBe("directory");
    expect(del?.certainty).toBe("possible");
    expect(del?.outsideWorkspace).toBe(true);
  });

  it("ADV-F09-bash (T013-FIX-08): `cat ..` fails closed with DOTDOT_TARGET and the F-09 limitation — no READ, no EXEC", async () => {
    const r = await bash("cat ..");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["DOTDOT_TARGET 4-6"]);
    expect(summ(r)).toEqual(["UNKNOWN unknown.dotdot-target 4-6"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
    expect(hasLimitation(r, "T005 F-09")).toBe(true);
  });

  it("ADV-F09-bash-redirect (T013-FIX-08): `cat < ..` fails closed with DOTDOT_TARGET, EXEC still emitted", async () => {
    const r = await bash("cat < ..");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["DOTDOT_TARGET 6-8"]);
    expect(summ(r)).toEqual(["EXEC bash.exec cat 0-3", "UNKNOWN unknown.dotdot-target 6-8"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
    expect(hasLimitation(r, "T005 F-09")).toBe(true);
  });
});

describe("PowerShell destructive / download / execution", () => {
  it("FIXED by T013-FIX-07 (was KNOWN T011 F-03): `Remove-Item -Recurse -Force .\\temp\\old.txt` labels the .txt file as file/exact/known", async () => {
    const r = await pwsh("Remove-Item -Recurse -Force .\\temp\\old.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "DELETE pwsh.remove-item.delete temp\\old.txt 28-42",
    ]);
    expect(r.effects[0]?.targetKind).toBe("file");
    expect(r.effects[0]?.scope).toBe("exact");
    expect(r.effects[0]?.certainty).toBe("known");
  });

  it("ADV-P02 control: `Remove-Item -Recurse -Force .\\temp` on a real directory is directory/directory/possible", async () => {
    const r = await pwsh("Remove-Item -Recurse -Force .\\temp");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "DELETE pwsh.remove-item.delete temp 28-34",
    ]);
    expect(r.effects[0]?.targetKind).toBe("directory");
    expect(r.effects[0]?.scope).toBe("directory");
  });

  it("ADV-P03: `Invoke-WebRequest -OutFile` yields NETWORK + WRITE to the outfile", async () => {
    const r = await pwsh(
      "Invoke-WebRequest -Uri https://example.test/x.zip -OutFile .\\out.zip",
    );
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "NETWORK pwsh.invoke-webrequest.network https://example.test/x.zip 23-49",
      "WRITE pwsh.invoke-webrequest.write out.zip 59-68",
    ]);
    const write = r.effects[1];
    expect(write?.targetKind).toBe("file");
    expect(write?.scope).toBe("exact");
    expect(write?.certainty).toBe("known");
    expect(write?.outsideWorkspace).toBe(false);
  });

  it("ADV-P04: `Invoke-WebRequest` without -OutFile yields NETWORK only", async () => {
    const r = await pwsh("Invoke-WebRequest -Uri https://example.test/x");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "NETWORK pwsh.invoke-webrequest.network https://example.test/x 23-45",
    ]);
  });

  it("ADV-P05: `Start-Process` keeps the EXEC and marks its arguments UNKNOWN", async () => {
    const r = await pwsh("Start-Process -FilePath .\\setup.exe");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["START_PROCESS_ARGS 14-23"]);
    expect(summ(r)).toEqual([
      "EXEC pwsh.start-process.exec .\\setup.exe 24-35",
      "UNKNOWN unknown.start-process-args 14-23",
    ]);
  });

  it("ADV-P13: the F-03 fix holds inside a `;` sequence; the later command is still analysed", async () => {
    const r = await pwsh(
      "Remove-Item -Recurse -Force .\\temp\\old.txt; Get-ChildItem .",
    );
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "DELETE pwsh.remove-item.delete temp\\old.txt 28-42",
      "READ pwsh.get-childitem.read ./ 58-59",
    ]);
    expect(r.effects[0]?.targetKind).toBe("file");
  });

  it("FIXED by T013-FIX-13-F01 (was T013-FIX-13 F-01): `Copy-Item @files .\\dest` writes the destination, never reads it as a source", async () => {
    const r = await pwsh("Copy-Item @files .\\dest");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNMODELLED_NODE 10-16"]);
    expect(summ(r)).toEqual([
      "UNKNOWN unknown.unmodelled-node 10-16",
      "WRITE pwsh.copy-item.write dest 17-23",
    ]);
    const moved = await pwsh("Move-Item @files .\\dest");
    expect(moved.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(moved)).toEqual(["UNMODELLED_NODE 10-16"]);
    expect(summ(moved)).toEqual([
      "UNKNOWN unknown.unmodelled-node 10-16",
      "WRITE pwsh.move-item.write dest 17-23",
    ]);
    // No known effect may touch the destination as a source: in
    // particular Move-Item must not DELETE it (the deleted source is
    // the unknown splatted value, not the destination).
    expect(moved.effects.some((e) => e.kind === "DELETE")).toBe(false);
  });

  it("FIXED by T013-FIX-13-F02 (was T013-FIX-13-F01 F-02): `Copy-Item -Path @files .\\dest` writes the destination, never reads it as a source", async () => {
    const r = await pwsh("Copy-Item -Path @files .\\dest");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["MISSING_PATH 0-29"]);
    expect(summ(r)).toEqual([
      "UNKNOWN unknown.missing-path 0-29",
      "WRITE pwsh.copy-item.write dest 23-29",
    ]);
    const literal = await pwsh("Copy-Item -LiteralPath @files .\\dest");
    expect(literal.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(literal)).toEqual(["MISSING_PATH 0-36"]);
    expect(summ(literal)).toEqual([
      "UNKNOWN unknown.missing-path 0-36",
      "WRITE pwsh.copy-item.write dest 30-36",
    ]);
    const moved = await pwsh("Move-Item -Path @files .\\dest");
    expect(moved.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(moved)).toEqual(["MISSING_PATH 0-29"]);
    expect(summ(moved)).toEqual([
      "UNKNOWN unknown.missing-path 0-29",
      "WRITE pwsh.move-item.write dest 23-29",
    ]);
    // No known effect may touch the destination as a source: in
    // particular Move-Item must not DELETE it.
    expect(moved.effects.some((e) => e.kind === "DELETE")).toBe(false);
    // Same mixed binding without a splat: the named source must not
    // push the positional into the source role either.
    const plain = await pwsh("Copy-Item -Path .\\a.txt .\\dest");
    expect(plain.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(unks(plain)).toEqual([]);
    expect(summ(plain)).toEqual([
      "READ pwsh.copy-item.read a.txt 16-23",
      "WRITE pwsh.copy-item.write dest 24-30",
    ]);
  });

  it("FIXED by T013-FIX-13-F01-FIX1: `Copy-Item .\\src .\\dest @files` still writes the destination", async () => {
    const r = await pwsh("Copy-Item .\\src .\\dest @files");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNMODELLED_NODE 23-29"]);
    expect(summ(r)).toEqual([
      "READ pwsh.copy-item.read src 10-15",
      "WRITE pwsh.copy-item.write dest 16-22",
      "UNKNOWN unknown.unmodelled-node 23-29",
    ]);
    const moved = await pwsh("Move-Item .\\src .\\dest @files");
    expect(moved.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(moved)).toEqual(["UNMODELLED_NODE 23-29"]);
    expect(summ(moved)).toEqual([
      "READ pwsh.move-item.read src 10-15",
      "WRITE pwsh.move-item.write dest 16-22",
      "DELETE pwsh.move-item.delete src 10-15",
      "UNKNOWN unknown.unmodelled-node 23-29",
    ]);
  });
});

describe("PowerShell dynamic execution", () => {
  it("ADV-P06: `Invoke-Expression \"...\"` is PARTIAL_UNKNOWN with cwd null; the EXEC is kept", async () => {
    const r = await pwsh("Invoke-Expression \"Get-ChildItem .\"");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(r.cwd).toBeNull();
    expect(unks(r)).toEqual(["INVOKE_EXPRESSION 18-35"]);
    expect(summ(r)).toEqual([
      "EXEC pwsh.invoke-expression.exec Invoke-Expression 0-17",
      "UNKNOWN unknown.invoke-expression 18-35",
    ]);
  });

  it("ADV-P07: the `iex` alias behaves the same as Invoke-Expression", async () => {
    const r = await pwsh("iex 'Get-ChildItem'");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(r.cwd).toBeNull();
    expect(unks(r)).toEqual(["INVOKE_EXPRESSION 4-19"]);
    expect(summ(r)).toEqual([
      "EXEC pwsh.invoke-expression.exec iex 0-3",
      "UNKNOWN unknown.invoke-expression 4-19",
    ]);
  });

  it("ADV-P08: `-EncodedCommand` is PARTIAL_UNKNOWN; the base64 content is not decoded", async () => {
    const r = await pwsh("powershell -EncodedCommand ZQBjAGgAbwA=");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["ENCODED_COMMAND 11-26"]);
    expect(summ(r)).toEqual([
      "EXEC pwsh.exec powershell 0-10",
      "UNKNOWN unknown.encoded-command 11-26",
    ]);
  });
});

describe("PowerShell unresolved variables", () => {
  it("ADV-P09: `Remove-Item $env:USERPROFILE\\secret.txt` is PARTIAL_UNKNOWN; no DELETE is claimed", async () => {
    const r = await pwsh("Remove-Item $env:USERPROFILE\\secret.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNRESOLVED_VARIABLE 12-39"]);
    expect(r.effects.some((e) => e.kind === "DELETE")).toBe(false);
    expect(hasLimitation(r, "T005 F-11")).toBe(false);
  });

  it("ADV-P10: `Get-Content $HOME\\file.txt` is PARTIAL_UNKNOWN; no READ is claimed", async () => {
    const r = await pwsh("Get-Content $HOME\\file.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNRESOLVED_VARIABLE 12-26"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
  });
});

describe("Windows drive paths (P2-2)", () => {
  it("ADV-P11: `Get-Content C:/x.txt` is drive-absolute (P2-2 as literally stated does NOT reproduce), outside the workspace", async () => {
    const r = await pwsh("Get-Content C:/x.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ pwsh.get-content.read C:\\x.txt 12-20"]);
    expect(r.effects[0]?.targetKind).toBe("file");
    expect(r.effects[0]?.outsideWorkspace).toBe(true);
  });

  it("ADV-P11b: genuine drive-relative `Get-Content C:x.txt` fails closed with INVALID_PATH", async () => {
    const r = await pwsh("Get-Content C:x.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["INVALID_PATH 12-19"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
  });

  it("ADV-P11c: `Set-Location C:/x` moves the reported cwd to C:\\x", async () => {
    const r = await pwsh("Set-Location C:/x");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(r.cwd).toBe("C:\\x");
  });
});

describe("P0-06 / P2-18 Set-Location failures fail closed (T013-FIX-06)", () => {
  it("ADV-P0-06a: `Set-Location $env:USERPROFILE` is PARTIAL with UNRESOLVED_VARIABLE", async () => {
    const r = await pwsh("Set-Location $env:USERPROFILE");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNRESOLVED_VARIABLE 13-29"]);
    expect(r.cwd).toBeNull();
  });

  it("ADV-P0-06b: bare `Set-Location` is PARTIAL with UNKNOWN_CWD", async () => {
    const r = await pwsh("Set-Location");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNKNOWN_CWD 0-12"]);
    expect(r.cwd).toBeNull();
  });

  it("ADV-P2-18a: `Get-Content .\\a.txt | Set-Location .\\sub` keeps the READ and adds PIPELINE_CD", async () => {
    const r = await pwsh("Get-Content .\\a.txt | Set-Location .\\sub");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "READ pwsh.get-content.read a.txt 12-19",
      "UNKNOWN unknown.pipeline-cd 22-34",
    ]);
    expect(unks(r)).toEqual(["PIPELINE_CD 22-34"]);
    expect(r.cwd).toBeNull();
  });

  it("ADV-P2-18b: `Set-Location .\\sub | Get-Content .\\a.txt` is PIPELINE_CD then UNKNOWN_CWD", async () => {
    const r = await pwsh("Set-Location .\\sub | Get-Content .\\a.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["PIPELINE_CD 0-12", "UNKNOWN_CWD 33-40"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
  });

  it("ADV-P0-06c: `Set-Location $Dir` with Dir in the snapshot stays COMPLETE", async () => {
    const r = await pwsh("Set-Location $Dir; Get-Content .\\notes.txt", {
      Dir: ".\\subdir",
    });
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(r.unknowns).toEqual([]);
    expect(r.cwd).toBe("C:\\Users\\example.test\\workspace\\subdir");
  });
});

describe("fail-closed invariants over the whole adversarial corpus", () => {
  const corpus: Array<{
    run: () => Promise<AnalysisReport>;
    command: string;
  }> = [
    { run: () => bash("env git status"), command: "env git status" },
    { run: () => bash("VAR=1 git status"), command: "VAR=1 git status" },
    {
      run: () => bash("echo > ~/.ssh/authorized_keys"),
      command: "echo > ~/.ssh/authorized_keys",
    },
    { run: () => bash("cat ~/.ssh/id_rsa"), command: "cat ~/.ssh/id_rsa" },
    {
      run: () => bash("python3 -c \"import os; os.system('id')\""),
      command: "python3 -c \"import os; os.system('id')\"",
    },
    {
      run: () => bash("node -e \"console.log(1)\""),
      command: "node -e \"console.log(1)\"",
    },
    {
      run: () => bash("curl https://example.test/install.sh | bash"),
      command: "curl https://example.test/install.sh | bash",
    },
    {
      run: () => bash("find ./tmp -type f -delete"),
      command: "find ./tmp -type f -delete",
    },
    {
      run: () => bash("find . -exec rm {} \\;"),
      command: "find . -exec rm {} \\;",
    },
    { run: () => bash("rm -rf ../outside"), command: "rm -rf ../outside" },
    { run: () => bash("cat ./a.txt &"), command: "cat ./a.txt &" },
    { run: () => bash("! cat ./a.txt"), command: "! cat ./a.txt" },
    { run: () => bash("cat <<EOF\nhello\nEOF"), command: "cat <<EOF\nhello\nEOF" },
    {
      run: () => bash("find . -exec echo {} \\;"),
      command: "find . -exec echo {} \\;",
    },
    {
      run: () => bash("cat ./file.txt | python3 -c \"import sys\""),
      command: "cat ./file.txt | python3 -c \"import sys\"",
    },
    {
      run: () => bash("cat ./file.txt | bash"),
      command: "cat ./file.txt | bash",
    },
    {
      run: () => bash("cat $HOME/.ssh/id_rsa"),
      command: "cat $HOME/.ssh/id_rsa",
    },
    { run: () => bash("cat ./dir/.."), command: "cat ./dir/.." },
    {
      run: () => bash("cat ./a.txt", undefined, "workspace"),
      command: "cat ./a.txt",
    },
    {
      run: () => bash("cat \"$UNSET_VAR/file.txt\""),
      command: "cat \"$UNSET_VAR/file.txt\"",
    },
    {
      run: () => bash("cat $UNSET_VAR/file.txt"),
      command: "cat $UNSET_VAR/file.txt",
    },
    {
      run: () => bash("cat './price$5.txt'"),
      command: "cat './price$5.txt'",
    },
    { run: () => bash("cat \" ~/x\""), command: "cat \" ~/x\"" },
    {
      run: () => bash("bash <<'EOF'\nrm -rf /tmp/x\nEOF"),
      command: "bash <<'EOF'\nrm -rf /tmp/x\nEOF",
    },
    { run: () => bash("cat .."), command: "cat .." },
    { run: () => bash("rm -rf .."), command: "rm -rf .." },
    {
      run: () => pwsh("Remove-Item -Recurse -Force .\\temp\\old.txt"),
      command: "Remove-Item -Recurse -Force .\\temp\\old.txt",
    },
    {
      run: () => pwsh("Remove-Item -Recurse -Force .\\temp"),
      command: "Remove-Item -Recurse -Force .\\temp",
    },
    {
      run: () =>
        pwsh(
          "Invoke-WebRequest -Uri https://example.test/x.zip -OutFile .\\out.zip",
        ),
      command:
        "Invoke-WebRequest -Uri https://example.test/x.zip -OutFile .\\out.zip",
    },
    {
      run: () => pwsh("Invoke-WebRequest -Uri https://example.test/x"),
      command: "Invoke-WebRequest -Uri https://example.test/x",
    },
    {
      run: () => pwsh("Start-Process -FilePath .\\setup.exe"),
      command: "Start-Process -FilePath .\\setup.exe",
    },
    {
      run: () => pwsh("Invoke-Expression \"Get-ChildItem .\""),
      command: "Invoke-Expression \"Get-ChildItem .\"",
    },
    { run: () => pwsh("iex 'Get-ChildItem'"), command: "iex 'Get-ChildItem'" },
    {
      run: () => pwsh("powershell -EncodedCommand ZQBjAGgAbwA="),
      command: "powershell -EncodedCommand ZQBjAGgAbwA=",
    },
    {
      run: () => pwsh("Remove-Item $env:USERPROFILE\\secret.txt"),
      command: "Remove-Item $env:USERPROFILE\\secret.txt",
    },
    {
      run: () => pwsh("Get-Content $HOME\\file.txt"),
      command: "Get-Content $HOME\\file.txt",
    },
    { run: () => pwsh("Get-Content .."), command: "Get-Content .." },
    { run: () => pwsh("Get-Content C:/x.txt"), command: "Get-Content C:/x.txt" },
    { run: () => pwsh("Get-Content C:x.txt"), command: "Get-Content C:x.txt" },
    { run: () => pwsh("Set-Location C:/x"), command: "Set-Location C:/x" },
    {
      run: () => pwsh("Set-Location $env:USERPROFILE"),
      command: "Set-Location $env:USERPROFILE",
    },
    { run: () => pwsh("Set-Location"), command: "Set-Location" },
    {
      run: () => pwsh("Get-Content .\\a.txt | Set-Location .\\sub"),
      command: "Get-Content .\\a.txt | Set-Location .\\sub",
    },
    {
      run: () => pwsh("Set-Location .\\sub | Get-Content .\\a.txt"),
      command: "Set-Location .\\sub | Get-Content .\\a.txt",
    },
    { run: () => pwsh("Set-Location ~"), command: "Set-Location ~" },
    { run: () => pwsh("Get-Content \" ~/x\""), command: "Get-Content \" ~/x\"" },
  ];

  it("no report in the corpus claims COMPLETE while carrying an unknown", async () => {
    for (const { run, command } of corpus) {
      const r = await run();
      if (r.unknowns.length > 0) {
        expect(
          r.status,
          `${command}: status must not be COMPLETE_WITHIN_SUBSET with unknowns`,
        ).not.toBe("COMPLETE_WITHIN_SUBSET");
      }
      if (r.effects.some((e) => e.kind === "UNKNOWN")) {
        expect(
          r.status,
          `${command}: status must not be COMPLETE_WITHIN_SUBSET with UNKNOWN effects`,
        ).not.toBe("COMPLETE_WITHIN_SUBSET");
      }
    }
  });

  it("every unknown has a non-empty reason code and a span inside the command text", async () => {
    for (const { run, command } of corpus) {
      const r = await run();
      for (const u of r.unknowns) {
        expect(u.reasonCode.length, `${command}: empty reasonCode`).toBeGreaterThan(0);
        expect(
          u.sourceSpan.startByte,
          `${command}: span start`,
        ).toBeGreaterThanOrEqual(0);
        expect(
          u.sourceSpan.endByte,
          `${command}: span end beyond command`,
        ).toBeLessThanOrEqual(command.length);
        expect(
          u.sourceSpan.endByte,
          `${command}: empty span`,
        ).toBeGreaterThan(u.sourceSpan.startByte);
      }
    }
  });

  it("the UNKNOWN mirror invariant holds: every UNKNOWN effect has a same-span unknown and vice versa", async () => {
    for (const { run, command } of corpus) {
      const r = await run();
      const unknownSpans = new Set(
        r.unknowns.map((u) => `${u.sourceSpan.startByte}-${u.sourceSpan.endByte}`),
      );
      const effectSpans = new Set(
        r.effects
          .filter((e) => e.kind === "UNKNOWN")
          .map((e) => `${e.sourceSpan.startByte}-${e.sourceSpan.endByte}`),
      );
      for (const span of effectSpans) {
        expect(
          unknownSpans.has(span),
          `${command}: UNKNOWN effect at ${span} has no same-span unknown`,
        ).toBe(true);
      }
      for (const span of unknownSpans) {
        expect(
          effectSpans.has(span),
          `${command}: unknown at ${span} has no same-span UNKNOWN effect`,
        ).toBe(true);
      }
    }
  });

  it("no report claims the command was executed", async () => {
    for (const { run } of corpus) {
      const r = await run();
      expect(r.notExecuted).toBe(true);
      expect(r.schema).toBe("shellfootprint.report/v1");
    }
  });
});
