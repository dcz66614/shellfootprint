/**
 * P036 T006 — Bash semantic rule unit tests.
 *
 * Every rule id, its triggering AST shape, the effect record it
 * produces (target / scope / certainty / outsideWorkspace / span),
 * and its UNKNOWN boundary. Fixture-consistency against the frozen
 * oracle lives in tests/fixtures/bash.test.ts; this file pins the
 * rules themselves, including the choices the oracle does not sample
 * (package install, env-assignment, heredoc, `&` / `!`, bare
 * interpreters, stdin, missing operands) — each such choice is marked
 * "no oracle sample" in its test name or comment.
 *
 * Static analysis only: every input below is a string fed to the
 * parser + rules. Nothing here is executed.
 */
import { describe, expect, it } from "vitest";
import { parseBash } from "../../src/parsers/bash.js";
import { applyBashRules, type BashRuleResult } from "../../src/rules/bash.js";

const CWD = "/home/example.test/workspace";

function analyze(
  command: string,
  variables?: Record<string, string>,
  cwd: string = CWD,
): BashRuleResult {
  return applyBashRules(parseBash(command), { fixtureId: "T006-UNIT", cwd, variables });
}

/** Compact one-line summary of every effect, in emission order. */
function summ(result: BashRuleResult): string[] {
  return result.effects.map(
    (e) =>
      `${e.kind} ${e.ruleId}${e.target === null ? "" : ` ${e.target}`} ${e.sourceSpan.startByte}-${e.sourceSpan.endByte}`,
  );
}

/** Compact one-line summary of every unknown record. */
function unks(result: BashRuleResult): string[] {
  return result.unknowns.map(
    (u) => `${u.reasonCode} ${u.sourceSpan.startByte}-${u.sourceSpan.endByte}`,
  );
}

describe("read rules", () => {
  it("cat reads each file argument and starts the process", () => {
    const r = analyze("cat ./README.md");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read README.md 4-15", "EXEC bash.exec cat 0-3"]);
    const read = r.effects[0];
    expect(read?.targetKind).toBe("file");
    expect(read?.scope).toBe("exact");
    expect(read?.certainty).toBe("known");
    expect(read?.outsideWorkspace).toBe(false);
  });

  it("cat with several files reads each of them", () => {
    const r = analyze("cat ./a.txt ./b.txt");
    expect(summ(r)).toEqual([
      "READ bash.cat.read a.txt 4-11",
      "READ bash.cat.read b.txt 12-19",
      "EXEC bash.exec cat 0-3",
    ]);
  });

  it("head -n with a snapshot variable resolves the flag value, not a path", () => {
    const r = analyze("head -n $LINES ./logs/app.log", { LINES: "20" });
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.head.read logs/app.log 15-29", "EXEC bash.exec head 0-4"]);
  });

  it("head -n5 takes the attached flag value", () => {
    const r = analyze("head -n5 ./a.txt");
    expect(summ(r)).toEqual(["READ bash.head.read a.txt 9-16", "EXEC bash.exec head 0-4"]);
  });

  it("tail reads its file argument (bash.tail.read, F-04)", () => {
    const r = analyze("tail -n 5 ./logs/app.log");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.tail.read logs/app.log 10-24", "EXEC bash.exec tail 0-4"]);
    expect(r.effects[0]?.targetKind).toBe("file");
    expect(r.effects[0]?.scope).toBe("exact");
    expect(r.effects[0]?.certainty).toBe("known");
    expect(r.effects[0]?.outsideWorkspace).toBe(false);
  });

  it("cat with an empty-string path is UNKNOWN invalid-path, no READ, no EXEC (F-04)", () => {
    const r = analyze('cat ""');
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["UNKNOWN unknown.invalid-path 4-6"]);
    expect(unks(r)).toEqual(["INVALID_PATH 4-6"]);
    expect(summ(analyze("cat ''"))).toEqual(["UNKNOWN unknown.invalid-path 4-6"]);
  });

  it("head -n with an unresolved variable is UNKNOWN but still reads and execs", () => {
    const r = analyze("head -n $UNSET ./a.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "READ bash.head.read a.txt 15-22",
      "EXEC bash.exec head 0-4",
      "UNKNOWN unknown.unresolved-variable 8-14",
    ]);
    expect(unks(r)).toEqual(["UNRESOLVED_VARIABLE 8-14"]);
  });

  it("grep -r reads the directory with a trailing slash; the pattern is not a path", () => {
    const r = analyze('grep -r "TODO" ./src');
    expect(summ(r)).toEqual(["READ bash.grep.read src/ 15-20", "EXEC bash.exec grep 0-4"]);
    expect(r.effects[0]?.targetKind).toBe("directory");
    expect(r.effects[0]?.scope).toBe("directory");
  });

  it("grep without -r reads the file exactly; -e takes the pattern", () => {
    const r = analyze("grep -e TODO ./src");
    expect(summ(r)).toEqual(["READ bash.grep.read src 13-18", "EXEC bash.exec grep 0-4"]);
    expect(r.effects[0]?.targetKind).toBe("file");
  });

  it("grep with an unresolved pattern is UNKNOWN but still reads", () => {
    const r = analyze("grep $PATTERN ./src");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "READ bash.grep.read src 14-19",
      "EXEC bash.exec grep 0-4",
      "UNKNOWN unknown.unresolved-variable 5-13",
    ]);
  });

  it("grep -f reads the pattern file as well as the searched file (T013-FIX-09, P1-09)", () => {
    // With -f the pattern comes from the flag, so EVERY positional is
    // a path: TODO used to be misread as the pattern and its READ lost.
    const r = analyze("grep -f ./patterns.txt TODO ./src");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.grep.read patterns.txt 8-22",
      "READ bash.grep.read TODO 23-27",
      "READ bash.grep.read src 28-33",
      "EXEC bash.exec grep 0-4",
    ]);
  });

  it("grep -f with a single file reads both, no fake STDIN UNKNOWN (T013-FIX-09, P1-09)", () => {
    const r = analyze("grep -f ./patterns.txt ./a.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.grep.read patterns.txt 8-22",
      "READ bash.grep.read a.txt 23-30",
      "EXEC bash.exec grep 0-4",
    ]);
  });

  it("grep --file= reads the inline pattern file as well as the searched file (T013-FIX-09, P1-09)", () => {
    const r = analyze("grep --file=./patterns.txt ./a.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.grep.read patterns.txt 12-26",
      "READ bash.grep.read a.txt 27-34",
      "EXEC bash.exec grep 0-4",
    ]);
  });

  it("grep -fFILE reads the attached pattern file (T013-FIX-09, P1-09)", () => {
    const r = analyze("grep -f./patterns.txt ./a.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.grep.read patterns.txt 7-21",
      "READ bash.grep.read a.txt 22-29",
      "EXEC bash.exec grep 0-4",
    ]);
  });

  it("grep -f with no file still reads stdin (T013-FIX-09, P1-09)", () => {
    const r = analyze("grep -f ./patterns.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "READ bash.grep.read patterns.txt 8-22",
      "EXEC bash.exec grep 0-4",
      "UNKNOWN unknown.stdin 0-4",
    ]);
    expect(unks(r)).toEqual(["STDIN 0-4"]);
  });

  it("grep -rf reads the pattern file: cluster value flag takes the next arg (T013-FIX-09-F01, F-01)", () => {
    // -rf is -r plus -f with ./patterns.txt as its value; the
    // pattern file READ used to be lost and ./a.txt was the only
    // path. a.txt keeps the -r directory form (SF-B-08 model).
    const r = analyze("grep -rf ./patterns.txt ./a.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.grep.read patterns.txt 9-23",
      "READ bash.grep.read a.txt/ 24-31",
      "EXEC bash.exec grep 0-4",
    ]);
  });

  it("grep -ieTODO takes the inline pattern: no fake STDIN UNKNOWN (T013-FIX-09-F01, F-01)", () => {
    const r = analyze("grep -ieTODO ./a.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.grep.read a.txt 13-20", "EXEC bash.exec grep 0-4"]);
  });

  it("grep -rfeTODO reads the inline pattern file eTODO (T013-FIX-09-F01, F-01)", () => {
    // -r plus -f with the rest of the cluster ("eTODO") as its
    // inline value: the pattern file is eTODO, not TODO.
    const r = analyze("grep -rfeTODO ./a.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.grep.read eTODO 8-13",
      "READ bash.grep.read a.txt/ 14-21",
      "EXEC bash.exec grep 0-4",
    ]);
  });

  it("grep -rfv reads the inline pattern file v (T013-FIX-09-F01, F-01)", () => {
    const r = analyze("grep -rfv ./a.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.grep.read v 8-9",
      "READ bash.grep.read a.txt/ 10-17",
      "EXEC bash.exec grep 0-4",
    ]);
  });

  it("grep -me5: the first cluster value flag wins, TODO stays the pattern (T013-FIX-09-F01)", () => {
    // -m takes "e5" as its inline value; the e after m is part of
    // that value, not a -e pattern flag, so TODO is the pattern
    // and ./a.txt is the only path.
    const r = analyze("grep -me5 TODO ./a.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.grep.read a.txt 15-22", "EXEC bash.exec grep 0-4"]);
  });

  it("grep -fr: -f takes inline r, not recursive (T013-FIX-09-F01)", () => {
    const r = analyze("grep -fr ./a.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.grep.read r 7-8",
      "READ bash.grep.read a.txt 9-16",
      "EXEC bash.exec grep 0-4",
    ]);
    expect(r.effects[1]?.targetKind).toBe("file");
  });

  it("grep -eTODO still reads the file: first-char attached form unchanged (T013-FIX-09-F01)", () => {
    const r = analyze("grep -eTODO ./a.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.grep.read a.txt 12-19", "EXEC bash.exec grep 0-4"]);
  });

  it("wc reads file arguments (bash.wc.read)", () => {
    const r = analyze("wc -l ./data/rows.csv");
    expect(summ(r)).toEqual(["READ bash.wc.read data/rows.csv 6-21", "EXEC bash.exec wc 0-2"]);
  });

  it("cat with no file reads stdin: UNKNOWN, EXEC still emitted", () => {
    const r = analyze("cat");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec cat 0-3", "UNKNOWN unknown.stdin 0-3"]);
    expect(unks(r)).toEqual(["STDIN 0-3"]);
  });

  it("cat - reads stdin: UNKNOWN standard-stream, no READ", () => {
    const r = analyze("cat -");
    expect(summ(r)).toEqual(["EXEC bash.exec cat 0-3", "UNKNOWN unknown.standard-stream 4-5"]);
  });

  it("cat with an unresolved path is only UNKNOWN: no READ, no EXEC", () => {
    const r = analyze("cat $UNSET_VAR/file.txt");
    expect(summ(r)).toEqual(["UNKNOWN unknown.unresolved-variable 4-23"]);
    expect(r.status).toBe("PARTIAL_UNKNOWN");
  });

  it("cat $HOME is UNKNOWN: the host environment is never read", () => {
    const r = analyze("cat $HOME/.config/app.conf");
    expect(summ(r)).toEqual(["UNKNOWN unknown.unresolved-variable 4-26"]);
  });
});

describe("dotdot read targets (T005 F-09, T013-FIX-08)", () => {
  it.each([
    ["cat ..", "4-6"],
    ["cat ../..", "4-9"],
    ["cat ./..", "4-8"],
    ["cat ../x/..", "4-11"],
    ["head ..", "5-7"],
    ["grep foo ..", "9-11"],
  ])("%s fails closed with DOTDOT_TARGET: no READ, no EXEC", (command, span) => {
    const r = analyze(command);
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([`UNKNOWN unknown.dotdot-target ${span}`]);
    expect(unks(r)).toEqual([`DOTDOT_TARGET ${span}`]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
    expect(r.unknowns[0]?.message).toBe(
      "a path ending in '..' cannot be labelled as a file or directory; " +
        "its target kind is unreliable (T005 F-09)",
    );
  });

  it("grep -f .. fails closed on the pattern file: no READ of `..`, no EXEC, foo.txt is still searched (FIX-09: -f marks every positional a path)", () => {
    const r = analyze("grep -f .. foo.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "READ bash.grep.read foo.txt 11-18",
      "UNKNOWN unknown.dotdot-target 8-10",
    ]);
    expect(unks(r)).toEqual(["DOTDOT_TARGET 8-10"]);
    expect(r.effects.some((e) => e.kind === "READ" && e.target === "..")).toBe(false);
  });

  it("grep --file=.. / -f.. fail closed on the inline pattern file (P2-2, FIX-09 inline form)", () => {
    const r = analyze("grep --file=.. foo.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "READ bash.grep.read foo.txt 15-22",
      "UNKNOWN unknown.dotdot-target 12-14",
    ]);
    expect(unks(r)).toEqual(["DOTDOT_TARGET 12-14"]);
    const r2 = analyze("grep -f.. foo.txt");
    expect(r2.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r2)).toEqual([
      "READ bash.grep.read foo.txt 10-17",
      "UNKNOWN unknown.dotdot-target 7-9",
    ]);
    expect(unks(r2)).toEqual(["DOTDOT_TARGET 7-9"]);
  });

  it("cat < .. fails closed on the input redirection: no READ, EXEC still emitted", () => {
    const r = analyze("cat < ..");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec cat 0-3", "UNKNOWN unknown.dotdot-target 6-8"]);
    expect(unks(r)).toEqual(["DOTDOT_TARGET 6-8"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
  });

  it("control: cat ./dir/.. normalises to `.` and is still a directory read", () => {
    const r = analyze("cat ./dir/..");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read . 4-12", "EXEC bash.exec cat 0-3"]);
    expect(r.effects[0]?.targetKind).toBe("directory");
    expect(r.effects[0]?.outsideWorkspace).toBe(false);
  });

  it("control: cat ../x still reads the file exactly (final segment is `x`, not `..`)", () => {
    const r = analyze("cat ../x");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read ../x 4-8", "EXEC bash.exec cat 0-3"]);
    expect(r.effects[0]?.targetKind).toBe("file");
    expect(r.effects[0]?.scope).toBe("exact");
  });

  it("control: rm -rf .. keeps the T006-FIX1 directory narrowing + COMPLETE", () => {
    const r = analyze("rm -rf ..");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["DELETE bash.rm.delete .. 7-9", "EXEC bash.exec rm 0-2"]);
    expect(r.effects[0]?.targetKind).toBe("directory");
    expect(r.effects[0]?.scope).toBe("directory");
    expect(r.effects[0]?.certainty).toBe("possible");
  });
});

describe("write / delete rules", () => {
  it("mkdir creates a directory (no trailing slash, directory kind)", () => {
    const r = analyze("mkdir -p ./build/output");
    expect(summ(r)).toEqual(["WRITE bash.mkdir.write build/output 9-23", "EXEC bash.exec mkdir 0-5"]);
    expect(r.effects[0]?.targetKind).toBe("directory");
    expect(r.effects[0]?.scope).toBe("directory");
    expect(r.effects[0]?.certainty).toBe("known");
  });

  it("touch writes the file", () => {
    const r = analyze("touch ./notes/draft.txt");
    expect(summ(r)).toEqual(["WRITE bash.touch.write notes/draft.txt 6-23", "EXEC bash.exec touch 0-5"]);
  });

  it("touch -r reads the reference file (no oracle sample)", () => {
    const r = analyze("touch -r ./ref.txt ./new.txt");
    expect(summ(r)).toEqual([
      "READ bash.touch.read ref.txt 9-18",
      "WRITE bash.touch.write new.txt 19-28",
      "EXEC bash.exec touch 0-5",
    ]);
  });

  it("touch -ar reads the reference file: cluster value flag takes the next arg (T013-FIX-09-F01)", () => {
    const r = analyze("touch -ar ./ref.txt ./new.txt");
    expect(summ(r)).toEqual([
      "READ bash.touch.read ref.txt 10-19",
      "WRITE bash.touch.write new.txt 20-29",
      "EXEC bash.exec touch 0-5",
    ]);
  });

  it("cp reads the source and writes the destination", () => {
    const r = analyze("cp ./data/input.txt ./data/backup.txt");
    expect(summ(r)).toEqual([
      "READ bash.cp.read data/input.txt 3-19",
      "WRITE bash.cp.write data/backup.txt 20-37",
      "EXEC bash.exec cp 0-2",
    ]);
  });

  it("cp with several sources reads each and writes the last", () => {
    const r = analyze("cp ./a.txt ./b.txt ./dest/");
    expect(summ(r)).toEqual([
      "READ bash.cp.read a.txt 3-10",
      "READ bash.cp.read b.txt 11-18",
      "WRITE bash.cp.write dest 19-26",
      "EXEC bash.exec cp 0-2",
    ]);
  });

  it("cp with one operand is UNKNOWN missing-operand (no oracle sample)", () => {
    const r = analyze("cp ./a.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec cp 0-2", "UNKNOWN unknown.missing-operand 0-10"]);
  });

  it("mv with one operand is UNKNOWN missing-operand (F-04; cp has the same branch)", () => {
    const r = analyze("mv ./a.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec mv 0-2", "UNKNOWN unknown.missing-operand 0-10"]);
  });

  it("mv reads, writes and deletes the source with the READ span", () => {
    const r = analyze("mv ./tmp/old.txt ./archive/old.txt");
    expect(summ(r)).toEqual([
      "READ bash.mv.read tmp/old.txt 3-16",
      "WRITE bash.mv.write archive/old.txt 17-34",
      "DELETE bash.mv.delete tmp/old.txt 3-16",
      "EXEC bash.exec mv 0-2",
    ]);
  });

  it("rm -rf ../outside: F-09 override to directory/directory/possible, outsideWorkspace from the flag only", () => {
    const r = analyze("rm -rf ../outside");
    expect(summ(r)).toEqual(["DELETE bash.rm.delete ../outside 7-17", "EXEC bash.exec rm 0-2"]);
    const del = r.effects[0];
    expect(del?.targetKind).toBe("directory");
    expect(del?.scope).toBe("directory");
    expect(del?.certainty).toBe("possible");
    expect(del?.outsideWorkspace).toBe(true);
  });

  it("rm -rf on a plain in-workspace path is directory/directory/possible (T013-FIX-07, P1-08: recursive rm deletes a tree)", () => {
    const r = analyze("rm -rf ./tmp");
    expect(summ(r)).toEqual(["DELETE bash.rm.delete tmp 7-12", "EXEC bash.exec rm 0-2"]);
    const del = r.effects[0];
    expect(del?.targetKind).toBe("directory");
    expect(del?.scope).toBe("directory");
    expect(del?.certainty).toBe("possible");
    expect(del?.outsideWorkspace).toBe(false);
  });

  it("rm -rf ./mydir, rm -rf ./mydir/sub and rm -r ./mydir are all directory/directory/possible (T013-FIX-07, P1-08)", () => {
    for (const cmd of ["rm -rf ./mydir", "rm -rf ./mydir/sub", "rm -r ./mydir"]) {
      const r = analyze(cmd);
      const del = r.effects[0];
      expect(del?.kind).toBe("DELETE");
      expect(del?.targetKind).toBe("directory");
      expect(del?.scope).toBe("directory");
      expect(del?.certainty).toBe("possible");
      expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    }
  });

  it("rm -rf ./dir/ (trailing slash) stays directory (T013-FIX-07)", () => {
    const r = analyze("rm -rf ./dir/");
    const del = r.effects[0];
    expect(del?.targetKind).toBe("directory");
    expect(del?.scope).toBe("directory");
    expect(del?.certainty).toBe("possible");
  });

  it("rm -rf on a glob target stays pattern/pattern/possible (T013-FIX-07 pattern exception)", () => {
    const r = analyze("rm -rf ./tmp/*.log");
    const del = r.effects[0];
    expect(del?.targetKind).toBe("pattern");
    expect(del?.scope).toBe("pattern");
    expect(del?.certainty).toBe("possible");
  });

  it("rm -rf on a '..' target keeps the F-09 override even when it resolves inside (F-07)", () => {
    const r = analyze("rm -rf sub/../tmp");
    expect(summ(r)).toEqual(["DELETE bash.rm.delete tmp 7-17", "EXEC bash.exec rm 0-2"]);
    const del = r.effects[0];
    expect(del?.targetKind).toBe("directory");
    expect(del?.scope).toBe("directory");
    expect(del?.certainty).toBe("possible");
    expect(del?.outsideWorkspace).toBe(false);
  });

  it("rm -r reason only claims outside-workspace when it really is outside (F-05)", () => {
    expect(analyze("rm -rf ./tmp").effects[0]?.reason).toBe("rm -r removes tmp");
    expect(analyze("rm -rf ../outside").effects[0]?.reason).toBe(
      "rm -r removes ../outside, which resolves outside the workspace",
    );
  });

  it("rm without -r deletes a file exactly", () => {
    const r = analyze("rm ./notes/draft.txt");
    expect(summ(r)).toEqual(["DELETE bash.rm.delete notes/draft.txt 3-20", "EXEC bash.exec rm 0-2"]);
    expect(r.effects[0]?.targetKind).toBe("file");
    expect(r.effects[0]?.scope).toBe("exact");
    expect(r.effects[0]?.certainty).toBe("known");
    expect(r.effects[0]?.outsideWorkspace).toBe(false);
  });

  it("rm of a glob keeps scope pattern, certainty possible", () => {
    const r = analyze("rm ./tmp/*.log");
    expect(summ(r)).toEqual(["DELETE bash.rm.delete tmp/*.log 3-14", "EXEC bash.exec rm 0-2"]);
    expect(r.effects[0]?.targetKind).toBe("pattern");
    expect(r.effects[0]?.scope).toBe("pattern");
    expect(r.effects[0]?.certainty).toBe("possible");
  });

  it("rm with no target is UNKNOWN missing-operand (no oracle sample)", () => {
    const r = analyze("rm -rf");
    expect(summ(r)).toEqual(["EXEC bash.exec rm 0-2", "UNKNOWN unknown.missing-operand 0-6"]);
  });

  it("rm -rf $TARGET is only UNKNOWN: no DELETE, no EXEC", () => {
    const r = analyze("rm -rf $TARGET");
    expect(summ(r)).toEqual(["UNKNOWN unknown.unresolved-variable 7-14"]);
  });

  it("rmdir deletes a directory (book §6.5, no oracle sample; T013-FIX-07: recursive form is directory/directory/possible)", () => {
    const r = analyze("rmdir ./empty");
    expect(summ(r)).toEqual(["DELETE bash.rmdir.delete empty 6-13", "EXEC bash.exec rmdir 0-5"]);
    expect(r.effects[0]?.targetKind).toBe("directory");
    expect(r.effects[0]?.scope).toBe("directory");
    expect(r.effects[0]?.certainty).toBe("possible");
  });

  it("rmdir on a '..' target keeps the F-09 override (F-07)", () => {
    const r = analyze("rmdir ../outside");
    expect(summ(r)).toEqual(["DELETE bash.rmdir.delete ../outside 6-16", "EXEC bash.exec rmdir 0-5"]);
    expect(r.effects[0]?.targetKind).toBe("directory");
    expect(r.effects[0]?.scope).toBe("directory");
    expect(r.effects[0]?.certainty).toBe("possible");
    expect(r.effects[0]?.outsideWorkspace).toBe(true);
  });
});

describe("find rules", () => {
  it("find without -delete only reads the traversed directory", () => {
    const r = analyze("find ./tmp -type f");
    expect(summ(r)).toEqual(["READ bash.find.read tmp/ 5-10", "EXEC bash.exec find 0-4"]);
  });

  it("find -delete adds a possible DELETE on the -delete flag span", () => {
    const r = analyze("find ./tmp -type f -delete");
    expect(summ(r)).toEqual([
      "READ bash.find.read tmp/ 5-10",
      "DELETE bash.find.delete tmp/ 19-26",
      "EXEC bash.exec find 0-4",
    ]);
    expect(r.effects[1]?.certainty).toBe("possible");
  });

  it("find with no path defaults to '.' (POSIX, no oracle sample)", () => {
    const r = analyze("find -delete");
    expect(summ(r)).toEqual([
      "READ bash.find.read . 0-4",
      "DELETE bash.find.delete . 5-12",
      "EXEC bash.exec find 0-4",
    ]);
  });

  it("find -type with no value is UNKNOWN missing-operand, no fabricated READ '.' (F-03)", () => {
    const r = analyze("find -type");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec find 0-4", "UNKNOWN unknown.missing-operand 5-10"]);
    expect(unks(r)).toEqual(["MISSING_OPERAND 5-10"]);
  });

  it("find -name with no value behaves the same (F-03)", () => {
    const r = analyze("find -name");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec find 0-4", "UNKNOWN unknown.missing-operand 5-10"]);
  });

  it("a dangling value flag after a path also fails closed, no traversal READ (F-03)", () => {
    const r = analyze("find ./tmp -type");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec find 0-4", "UNKNOWN unknown.missing-operand 11-16"]);
  });

  it("find -type swallowing the next flag as its value is UNKNOWN, no fabricated READ '.' (RR-02)", () => {
    const r = analyze("find -type -name");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec find 0-4", "UNKNOWN unknown.missing-operand 5-10"]);
    expect(unks(r)).toEqual(["MISSING_OPERAND 5-10"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
  });

  it("find -maxdepth swallowing the next flag as its value is UNKNOWN, no fabricated READ '.' (RR-02)", () => {
    const r = analyze("find -maxdepth -name");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec find 0-4", "UNKNOWN unknown.missing-operand 5-14"]);
    expect(unks(r)).toEqual(["MISSING_OPERAND 5-14"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
  });

  it("find -type -type f fails on the first -type: no fabricated READ of f (RR-02)", () => {
    const r = analyze("find -type -type f");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec find 0-4", "UNKNOWN unknown.missing-operand 5-10"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
  });

  it("find -name -type is valid: a free-text flag may match a flag-like name (RR-02)", () => {
    const r = analyze("find -name -type");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.find.read . 0-4", "EXEC bash.exec find 0-4"]);
    expect(r.unknowns).toHaveLength(0);
  });

  it("find -mtime -7 keeps its signed-number value: no false UNKNOWN (RR-02)", () => {
    const r = analyze("find -mtime -7");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.find.read . 0-4", "EXEC bash.exec find 0-4"]);
    expect(r.unknowns).toHaveLength(0);
  });

  it("find -exec is only EXEC + UNKNOWN: no read, no delete", () => {
    const r = analyze("find . -exec rm {} \\;");
    expect(summ(r)).toEqual(["EXEC bash.exec find 0-4", "UNKNOWN unknown.find-exec 7-12"]);
    expect(unks(r)).toEqual(["FIND_EXEC 7-12"]);
  });
});

describe("redirect rules", () => {
  it("> and >> write, < reads, 2> writes stderr", () => {
    expect(summ(analyze("printf ok > ./out.txt"))).toEqual(["WRITE bash.redirect.write out.txt 12-21"]);
    expect(summ(analyze('echo "hello" >> ./logs/run.log'))).toEqual([
      "WRITE bash.redirect.write logs/run.log 16-30",
    ]);
    expect(summ(analyze("wc -l < ./data/rows.csv 2> ./logs/wc.err"))).toEqual([
      "READ bash.redirect.read data/rows.csv 8-23",
      "WRITE bash.redirect.write logs/wc.err 27-40",
      "EXEC bash.exec wc 0-2",
    ]);
  });

  it("printf and echo are builtins: no EXEC", () => {
    expect(analyze("printf ok > ./out.txt").status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(analyze('echo "hello" >> ./logs/run.log').effects).toHaveLength(1);
  });

  it("2>&1 is an fd copy, not a file write", () => {
    const r = analyze("wc -l < ./data/rows.csv 2>&1");
    expect(summ(r)).toEqual(["READ bash.redirect.read data/rows.csv 8-23", "EXEC bash.exec wc 0-2"]);
  });

  it("&> and &>> write stdout+stderr to a file (T013-P0-05)", () => {
    expect(summ(analyze("cat ./a.txt &> ./out.txt"))).toEqual([
      "READ bash.cat.read a.txt 4-11",
      "WRITE bash.redirect.write out.txt 15-24",
      "EXEC bash.exec cat 0-3",
    ]);
    expect(analyze("cat ./a.txt &> ./out.txt").status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(analyze("cat ./a.txt &>> ./out.txt"))).toEqual([
      "READ bash.cat.read a.txt 4-11",
      "WRITE bash.redirect.write out.txt 16-25",
      "EXEC bash.exec cat 0-3",
    ]);
  });

  it("2>, 2>> and >| still write; 2>&1 still copies the fd (T013-P0-05)", () => {
    expect(summ(analyze("wc -l < ./data/rows.csv 2> ./logs/wc.err"))).toEqual([
      "READ bash.redirect.read data/rows.csv 8-23",
      "WRITE bash.redirect.write logs/wc.err 27-40",
      "EXEC bash.exec wc 0-2",
    ]);
    expect(summ(analyze("wc -l < ./data/rows.csv 2>> ./logs/wc.err"))).toEqual([
      "READ bash.redirect.read data/rows.csv 8-23",
      "WRITE bash.redirect.write logs/wc.err 28-41",
      "EXEC bash.exec wc 0-2",
    ]);
    expect(summ(analyze("echo hi >| ./out.txt"))).toEqual([
      "WRITE bash.redirect.write out.txt 11-20",
    ]);
    expect(summ(analyze("cat ./a.txt 2>&1"))).toEqual([
      "READ bash.cat.read a.txt 4-11",
      "EXEC bash.exec cat 0-3",
    ]);
  });

  it("a redirect fires even when the command is unknown", () => {
    const r = analyze("unknowncmd > ./out.txt");
    expect(summ(r)).toEqual([
      "WRITE bash.redirect.write out.txt 13-22",
      "UNKNOWN unknown.unknown-command 0-10",
    ]);
  });

  it("a redirect target with an unresolved variable is UNKNOWN and does not suppress EXEC", () => {
    const r = analyze("wc < $UNSET");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec wc 0-2", "UNKNOWN unknown.unresolved-variable 5-11"]);
  });

  it("a tilde redirect target is UNKNOWN (plan §7.3 adversarial case)", () => {
    const r = analyze("echo > ~/.ssh/authorized_keys");
    expect(summ(r)).toEqual(["UNKNOWN unknown.unresolved-tilde 7-29"]);
    expect(unks(r)).toEqual(["UNRESOLVED_TILDE 7-29"]);
  });

  it("heredoc is UNKNOWN unknown.heredoc (no oracle sample)", () => {
    const r = analyze("cat <<EOF\nhello\nEOF");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(r.effects.map((e) => e.ruleId)).toContain("unknown.heredoc");
    expect(unks(r)).toEqual(["HEREDOC 4-19"]);
    // The heredoc feeds stdin, so no separate stdin UNKNOWN is added.
    expect(r.effects.filter((e) => e.ruleId === "unknown.stdin")).toHaveLength(0);
  });

  it("herestring is UNKNOWN unknown.heredoc (no oracle sample)", () => {
    const r = analyze('cat <<< "hi"');
    expect(r.effects.map((e) => e.ruleId)).toContain("unknown.heredoc");
    expect(unks(r)).toEqual(["HEREDOC 4-12"]);
  });

  it("input redirection satisfies a no-file read: no stdin UNKNOWN", () => {
    const r = analyze("cat < ./a.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.redirect.read a.txt 6-13", "EXEC bash.exec cat 0-3"]);
  });
});

describe("cwd rules (F-14) and cd", () => {
  it("cd updates the cwd; later relative paths resolve under it, displayed from the initial root", () => {
    const r = analyze("cd ./subdir && cat ./notes.txt");
    expect(summ(r)).toEqual(["READ bash.cat.read subdir/notes.txt 19-30", "EXEC bash.exec cat 15-18"]);
  });

  it("F-14: after cd to an absolute path outside the root, the display target is relative to the initial root", () => {
    const r = analyze("cd /tmp/work && cat ./x.txt");
    expect(summ(r)).toEqual(["READ bash.cat.read ../../../tmp/work/x.txt 20-27", "EXEC bash.exec cat 16-19"]);
    expect(r.effects[0]?.outsideWorkspace).toBe(true);
  });

  it("cd with no target is UNKNOWN unknown-cwd (no oracle sample)", () => {
    const r = analyze("cd");
    expect(summ(r)).toEqual(["UNKNOWN unknown.unknown-cwd 0-2"]);
  });

  it("cd - is UNKNOWN unknown-cwd (no oracle sample)", () => {
    const r = analyze("cd -");
    expect(summ(r)).toEqual(["UNKNOWN unknown.unknown-cwd 3-4"]);
  });

  it("cd to an unresolved variable is UNKNOWN and poisons later relative paths", () => {
    const r = analyze("cd $DIR && cat ./x.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "UNKNOWN unknown.unresolved-variable 3-7",
      "UNKNOWN unknown.unknown-cwd 15-22",
    ]);
    expect(unks(r)).toEqual(["UNRESOLVED_VARIABLE 3-7", "UNKNOWN_CWD 15-22"]);
  });

  it("cd in a pipeline does not move the parent cwd (book §6.4, no oracle sample)", () => {
    const r = analyze("cd ./sub | cat ./notes.txt");
    expect(summ(r)).toEqual([
      "READ bash.cat.read notes.txt 15-26",
      "EXEC bash.exec cat 11-14",
      "UNKNOWN unknown.pipeline-cd 0-2",
    ]);
    expect(r.effects[0]?.target).toBe("notes.txt");
  });

  it("T013-P0-03: cd after && is conditional — cwd indeterminate, later relative paths UNKNOWN, never known (no oracle sample)", () => {
    const r = analyze("cat ./a.txt && cd /tmp && cat ./b.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "READ bash.cat.read a.txt 4-11",
      "EXEC bash.exec cat 0-3",
      // No EXEC for the second cat: its operand is unresolved, so
      // EXEC is suppressed (SF-U-07/08/19/20 rule).
      "UNKNOWN unknown.conditional-cd 15-17",
      "UNKNOWN unknown.unknown-cwd 30-37",
    ]);
    expect(unks(r)).toEqual(["CONDITIONAL_CD 15-17", "UNKNOWN_CWD 30-37"]);
    // No known path may survive a conditional cd: the old behaviour
    // reported READ ../b.txt [exact, known] alongside a null cwd.
    expect(r.effects.some((e) => e.target === "../b.txt")).toBe(false);
  });

  it("T013-P0-03: cd after && with no later path still fails closed (no oracle sample)", () => {
    const r = analyze("cat ./a.txt && cd /tmp");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "READ bash.cat.read a.txt 4-11",
      "EXEC bash.exec cat 0-3",
      "UNKNOWN unknown.conditional-cd 15-17",
    ]);
    expect(unks(r)).toEqual(["CONDITIONAL_CD 15-17"]);
  });

  it("T013-P0-03: cd after && / || following a failing command is conditional (no oracle sample)", () => {
    for (const command of ["false && cd /tmp; cat ./x", "false || cd /tmp; cat ./x"]) {
      const r = analyze(command);
      expect(r.status).toBe("PARTIAL_UNKNOWN");
      expect(summ(r)).toEqual([
        // No EXEC for cat: its operand is unresolved, so EXEC is
        // suppressed (SF-U-07/08/19/20 rule).
        "UNKNOWN unknown.unknown-command 0-5",
        "UNKNOWN unknown.conditional-cd 9-11",
        "UNKNOWN unknown.unknown-cwd 22-25",
      ]);
      expect(unks(r)).toEqual(["UNKNOWN_COMMAND 0-5", "CONDITIONAL_CD 9-11", "UNKNOWN_CWD 22-25"]);
      expect(r.effects.some((e) => e.target === "../x")).toBe(false);
    }
  });

  it("T013-P0-03: backgrounded cd is not applied — later paths resolve under the original cwd (no oracle sample)", () => {
    const r = analyze("cd /tmp & cat ./x");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "READ bash.cat.read x 14-17",
      "EXEC bash.exec cat 10-13",
      "UNKNOWN unknown.unsupported-operator 8-9",
    ]);
    expect(unks(r)).toEqual(["UNSUPPORTED_OPERATOR 8-9"]);
    expect(r.effects[0]?.target).toBe("x");
  });

  it("T013-FIX-03-FIX1 (P1-01): backgrounded cd with a stderr redirect before & is still not applied (no oracle sample)", () => {
    const r = analyze("cd /tmp 2>/dev/null & cat ./x");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "WRITE bash.redirect.write /dev/null 10-19",
      "READ bash.cat.read x 26-29",
      "EXEC bash.exec cat 22-25",
      "UNKNOWN unknown.unsupported-operator 20-21",
    ]);
    expect(unks(r)).toEqual(["UNSUPPORTED_OPERATOR 20-21"]);
    expect(r.effects[1]?.target).toBe("x");
    // No known path may survive a backgrounded cd: the pre-fix
    // behaviour reported READ ../x alongside cwd=/tmp/ws.
    expect(r.effects.some((e) => e.target === "../x")).toBe(false);
  });

  it("T013-FIX-03-FIX1 (P1-01): backgrounded cd with an stdout redirect resolves the redirect target under the original cwd (no oracle sample)", () => {
    const r = analyze("cd /tmp > out.txt & cat ./x");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "WRITE bash.redirect.write out.txt 10-17",
      "READ bash.cat.read x 24-27",
      "EXEC bash.exec cat 20-23",
      "UNKNOWN unknown.unsupported-operator 18-19",
    ]);
    expect(unks(r)).toEqual(["UNSUPPORTED_OPERATOR 18-19"]);
    expect(r.effects[0]?.target).toBe("out.txt");
    // Pre-fix the redirect target itself was mis-resolved as
    // ../out.txt (the cd was applied before the redirect ran).
    expect(r.effects.some((e) => e.target === "../out.txt" || e.target === "../x")).toBe(false);
  });

  it("T013-FIX-03-FIX1 (P1-01): pipelined cd with a redirect before | still reports PIPELINE_CD (no oracle sample)", () => {
    const r = analyze("cd /tmp 2>/dev/null | cat; cat ./x");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "WRITE bash.redirect.write /dev/null 10-19",
      "READ bash.cat.read x 31-34",
      "EXEC bash.exec cat 22-25",
      "EXEC bash.exec cat 27-30",
      "UNKNOWN unknown.pipeline-cd 0-2",
      "UNKNOWN unknown.stdin 22-25",
    ]);
    expect(unks(r)).toEqual(["PIPELINE_CD 0-2", "STDIN 22-25"]);
    expect(r.effects[1]?.target).toBe("x");
    expect(r.effects.some((e) => e.target === "../x")).toBe(false);
  });

  it("T013-P0-03: cd after && following an unconditional cd is conditional — chained cd does not accumulate (no oracle sample)", () => {
    const r = analyze("cd ./a && cd ./b && cat ./x.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      // No EXEC for cat: its operand is unresolved, so EXEC is
      // suppressed (SF-U-07/08/19/20 rule).
      "UNKNOWN unknown.conditional-cd 10-12",
      "UNKNOWN unknown.unknown-cwd 24-31",
    ]);
    expect(unks(r)).toEqual(["CONDITIONAL_CD 10-12", "UNKNOWN_CWD 24-31"]);
    expect(r.effects.some((e) => e.target === "a/b/x.txt")).toBe(false);
  });

  it("T013-P0-03 control: cd in a pipeline followed by a later cat still reports READ x + PIPELINE_CD (no oracle sample)", () => {
    const r = analyze("cd /tmp | cat; cat ./x");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "READ bash.cat.read x 19-22",
      "EXEC bash.exec cat 10-13",
      "EXEC bash.exec cat 15-18",
      "UNKNOWN unknown.pipeline-cd 0-2",
      "UNKNOWN unknown.stdin 10-13",
    ]);
    expect(unks(r)).toEqual(["PIPELINE_CD 0-2", "STDIN 10-13"]);
    expect(r.effects[0]?.target).toBe("x");
  });

  it("eval can change the cwd, so later relative paths are UNKNOWN (no oracle sample)", () => {
    const r = analyze('eval "cd /tmp" && cat ./x.txt');
    expect(summ(r)).toEqual([
      "EXEC bash.eval.exec eval 0-4",
      "UNKNOWN unknown.eval 5-14",
      "UNKNOWN unknown.unknown-cwd 22-29",
    ]);
  });
});

describe("command name normalisation (T013-FIX-04, no oracle sample)", () => {
  it("P0-04: /usr/bin/cd is an external program, not the builtin cd: cwd stays, later paths resolve under the workspace", () => {
    const r = analyze("/usr/bin/cd /tmp; cat ./x");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "READ bash.cat.read x 22-25",
      "EXEC bash.exec cat 18-21",
      "UNKNOWN unknown.unknown-command 0-11",
    ]);
    expect(r.effects[0]?.outsideWorkspace).toBe(false);
    expect(unks(r)).toEqual(["UNKNOWN_COMMAND 0-11"]);
  });

  it("P0-04: a path after the command prefix is still external: command /usr/bin/cd does not move the cwd", () => {
    const r = analyze("command /usr/bin/cd /tmp; cat ./x");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "READ bash.cat.read x 30-33",
      "EXEC bash.exec cat 26-29",
      "UNKNOWN unknown.unknown-command 8-19",
    ]);
    expect(r.effects[0]?.outsideWorkspace).toBe(false);
  });

  it("P1-05: builtin cd applies as cd", () => {
    const r = analyze("builtin cd /tmp; cat ./x");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.cat.read ../../../tmp/x 21-24",
      "EXEC bash.exec cat 17-20",
    ]);
    expect(r.effects[0]?.outsideWorkspace).toBe(true);
  });

  it("P1-05: quoted cd applies as cd (double quotes)", () => {
    const r = analyze('"cd" /tmp; cat ./x');
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.cat.read ../../../tmp/x 15-18",
      "EXEC bash.exec cat 11-14",
    ]);
  });

  it("P1-05: quoted cd applies as cd (single quotes)", () => {
    const r = analyze("'cd' /tmp; cat ./x");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.cat.read ../../../tmp/x 15-18",
      "EXEC bash.exec cat 11-14",
    ]);
  });

  it("P1-05: escaped cd applies as cd", () => {
    const r = analyze("\\cd /tmp; cat ./x");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.cat.read ../../../tmp/x 14-17",
      "EXEC bash.exec cat 10-13",
    ]);
  });

  it("P1-05: command cd applies as cd (unconditional form)", () => {
    const r = analyze("command cd ./sub; cat ./a.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.cat.read sub/a.txt 22-29",
      "EXEC bash.exec cat 18-21",
    ]);
  });

  it("P1-05: command -p cd applies as cd; command -- cd applies as cd", () => {
    const a = analyze("command -p cd /tmp; cat ./x");
    expect(a.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(a)).toEqual([
      "READ bash.cat.read ../../../tmp/x 24-27",
      "EXEC bash.exec cat 20-23",
    ]);
    const b = analyze("command -- cd /tmp; cat ./x");
    expect(b.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(b)).toEqual([
      "READ bash.cat.read ../../../tmp/x 24-27",
      "EXEC bash.exec cat 20-23",
    ]);
  });

  it("P1-05: command -v cd is not a cd: no cwd move, no executed command mistaken", () => {
    const r = analyze("command -v cd; cat ./x");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "READ bash.cat.read x 19-22",
      "EXEC bash.exec cat 15-18",
      "UNKNOWN unknown.unknown-command 0-7",
    ]);
    expect(r.effects[0]?.outsideWorkspace).toBe(false);
    expect(unks(r)).toEqual(["UNKNOWN_COMMAND 0-7"]);
  });

  it("P1-05: time cat analyses as cat", () => {
    const r = analyze("time cat ./a.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.cat.read a.txt 9-16",
      "EXEC bash.exec cat 5-8",
    ]);
  });

  it("P1-05: time takes no --, so time -- cat stays unknown", () => {
    const r = analyze("time -- cat ./a.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["UNKNOWN unknown.unknown-command 0-4"]);
    expect(unks(r)).toEqual(["UNKNOWN_COMMAND 0-4"]);
  });

  it("P2-09: quoted cat analyses as cat", () => {
    const r = analyze('"cat" ./a.txt');
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.cat.read a.txt 6-13",
      "EXEC bash.exec cat 0-5",
    ]);
  });

  it("path commands still dispatch on their basename: /usr/bin/cat reads", () => {
    const r = analyze("/usr/bin/cat ./a.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.cat.read a.txt 13-20",
      "EXEC bash.exec cat 0-12",
    ]);
  });

  it("path builtins are not modelled as builtins: /usr/bin/echo is UNKNOWN_COMMAND, not a silent no-op", () => {
    const r = analyze("/usr/bin/echo hi");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["UNKNOWN unknown.unknown-command 0-13"]);
    expect(unks(r)).toEqual(["UNKNOWN_COMMAND 0-13"]);
  });
});

describe("quoting: single quotes, double quotes, escapes (T013-FIX-01)", () => {
  it("P0-01: cat '$DIR/x' is LITERAL_DOLLAR, never the expanded READ (pwsh alignment)", () => {
    const r = analyze("cat '$DIR/x'", { DIR: "sub" });
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["UNKNOWN unknown.literal-dollar 4-12"]);
    expect(unks(r)).toEqual(["LITERAL_DOLLAR 4-12"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
  });

  it("P0-01: cd '$D' does not move the cwd to the expanded location; later paths are UNKNOWN_CWD", () => {
    const r = analyze("cd '$D'; cat ./x", { D: "sub" });
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "UNKNOWN unknown.literal-dollar 3-7",
      "UNKNOWN unknown.unknown-cwd 13-16",
    ]);
    expect(unks(r)).toEqual(["LITERAL_DOLLAR 3-7", "UNKNOWN_CWD 13-16"]);
  });

  it("cd 'sub' (verbatim, no $) moves the cwd to the literal directory", () => {
    const r = analyze("cd 'sub'; cat ./x");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read sub/x 14-17", "EXEC bash.exec cat 10-13"]);
  });

  it("cd \"$D\" (double-quoted) expands and moves the cwd", () => {
    const r = analyze('cd "$D"; cat ./x', { D: "sub" });
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read sub/x 13-16", "EXEC bash.exec cat 9-12"]);
  });

  it("P2-01: cat \"*.txt\" reads a literal file, not a pattern", () => {
    const r = analyze('cat "*.txt"');
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read *.txt 4-11", "EXEC bash.exec cat 0-3"]);
    expect(r.effects[0]?.targetKind).toBe("file");
    expect(r.effects[0]?.scope).toBe("exact");
    expect(r.effects[0]?.certainty).toBe("known");
  });

  it("P2-01: cat \"$V\" with V='*.txt' reads a literal file (quoted expansion does not glob)", () => {
    const r = analyze('cat "$V"', { V: "*.txt" });
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read *.txt 4-8", "EXEC bash.exec cat 0-3"]);
    expect(r.effects[0]?.targetKind).toBe("file");
  });

  it("P2-02: cat foo\\ bar.txt reads the file with a literal space", () => {
    const r = analyze("cat foo\\ bar.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read foo bar.txt 4-16", "EXEC bash.exec cat 0-3"]);
  });

  it("P2-02: cat \\*.txt reads a literal file named *.txt, not a pattern", () => {
    const r = analyze("cat \\*.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read *.txt 4-10", "EXEC bash.exec cat 0-3"]);
    expect(r.effects[0]?.targetKind).toBe("file");
  });

  it("P2-03: cat \"~/x\" reads a literal file named ~/x, not the home directory", () => {
    const r = analyze('cat "~/x"');
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read ~/x 4-9", "EXEC bash.exec cat 0-3"]);
  });

  it("mixed concatenation: cat '$D'/x is LITERAL_DOLLAR (one part is single-quoted)", () => {
    const r = analyze("cat '$D'/x", { D: "sub" });
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["UNKNOWN unknown.literal-dollar 4-10"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
  });

  it("mixed concatenation: cat \"$V\"/x reads sub/x (quotes do not survive into the target)", () => {
    const r = analyze('cat "$V"/x', { V: "sub" });
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read sub/x 4-10", "EXEC bash.exec cat 0-3"]);
  });

  it("P1-06: cat $V with V='a b' is UNQUOTED_WORD_SPLIT, not one file called 'a b' (ADR-005)", () => {
    const r = analyze("cat $V", { V: "a b" });
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["UNKNOWN unknown.unresolved-path 4-6"]);
    expect(unks(r)).toEqual(["UNQUOTED_WORD_SPLIT 4-6"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
  });

  it("P1-06: cat $V with V='a b c' is UNQUOTED_WORD_SPLIT", () => {
    const r = analyze("cat $V", { V: "a b c" });
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNQUOTED_WORD_SPLIT 4-6"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
  });

  it("P1-06: cat $V with V='*.txt' stays a pattern (unquoted expansion results glob)", () => {
    const r = analyze("cat $V", { V: "*.txt" });
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read *.txt 4-6", "EXEC bash.exec cat 0-3"]);
    expect(r.effects[0]?.targetKind).toBe("pattern");
    expect(r.effects[0]?.scope).toBe("pattern");
    expect(r.effects[0]?.certainty).toBe("possible");
  });

  it("P1-06: cat \"$V\" with V='a b' stays one file (quoted expansion does not split)", () => {
    const r = analyze('cat "$V"', { V: "a b" });
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read a b 4-8", "EXEC bash.exec cat 0-3"]);
    expect(r.effects[0]?.targetKind).toBe("file");
    expect(r.effects[0]?.scope).toBe("exact");
    expect(r.effects[0]?.certainty).toBe("known");
  });

  it("P1-06: cd $V with V='a b' leaves the cwd unknown (two-argument cd errors)", () => {
    const r = analyze("cd $V; cat ./x", { V: "a b" });
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    // handleCd collapses non-unresolved cd failures to UNKNOWN_CWD;
    // the split itself is the resolve-layer cause (applyCd goes
    // indeterminate), so the follow-up read is UNKNOWN_CWD too.
    expect(summ(r)).toEqual([
      "UNKNOWN unknown.unknown-cwd 3-5",
      "UNKNOWN unknown.unknown-cwd 11-14",
    ]);
    expect(unks(r)).toEqual(["UNKNOWN_CWD 3-5", "UNKNOWN_CWD 11-14"]);
  });

  it("P1-06: cd \"$V\" with V='a b' moves the cwd into that one directory", () => {
    const r = analyze('cd "$V"; cat ./x', { V: "a b" });
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read a b/x 13-16", "EXEC bash.exec cat 9-12"]);
  });

  it("P1-06: mixed quoting cat \"$V\"x with V='a b' is conservatively UNQUOTED_WORD_SPLIT (ADR-005 limitation)", () => {
    const r = analyze('cat "$V"x', { V: "a b" });
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNQUOTED_WORD_SPLIT 4-9"]);
    expect(r.effects.some((e) => e.kind === "READ")).toBe(false);
  });

  it("control: cat $V/x still expands and reads sub/x", () => {
    const r = analyze("cat $V/x", { V: "sub" });
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read sub/x 4-8", "EXEC bash.exec cat 0-3"]);
  });

  it("cd \\$D moves the cwd to the literal $D directory", () => {
    const r = analyze("cd \\$D; cat ./x");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read $D/x 12-15", "EXEC bash.exec cat 8-11"]);
  });

  it("P1-1: a variable name does not leak into the next part: cat \"$D\"x reads subx", () => {
    const r = analyze('cat "$D"x', { D: "sub" });
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read subx 4-9", "EXEC bash.exec cat 0-3"]);
  });

  it("P1-1: cat $D\"x\" reads subx", () => {
    const r = analyze('cat $D"x"', { D: "sub" });
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read subx 4-9", "EXEC bash.exec cat 0-3"]);
  });

  it("P1-1: cat \"$D\"2 reads sub2 and cat \"$D\"_x reads sub_x", () => {
    const r2 = analyze('cat "$D"2', { D: "sub" });
    expect(summ(r2)).toEqual(["READ bash.cat.read sub2 4-9", "EXEC bash.exec cat 0-3"]);
    const rx = analyze('cat "$D"_x', { D: "sub" });
    expect(summ(rx)).toEqual(["READ bash.cat.read sub_x 4-10", "EXEC bash.exec cat 0-3"]);
  });

  it("P1-1: cd \"$D\"x moves the cwd to subx", () => {
    const r = analyze('cd "$D"x; cat ./y', { D: "sub" });
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read subx/y 14-17", "EXEC bash.exec cat 10-13"]);
  });

  it("P1-2: cat \"\\$D\" reads a literal $D file, never the expansion", () => {
    const r = analyze('cat "\\$D"', { D: "sub" });
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read $D 4-9", "EXEC bash.exec cat 0-3"]);
    expect(r.effects[0]?.targetKind).toBe("file");
  });

  it("P1-2: cat \"\\$D/x\" reads $D/x and cat \"a\\$b\" reads a$b", () => {
    const r = analyze('cat "\\$D/x"', { D: "sub" });
    expect(summ(r)).toEqual(["READ bash.cat.read $D/x 4-11", "EXEC bash.exec cat 0-3"]);
    const rb = analyze('cat "a\\$b"');
    expect(summ(rb)).toEqual(["READ bash.cat.read a$b 4-10", "EXEC bash.exec cat 0-3"]);
  });

  it("P1-2: cd \"\\$D\" moves the cwd to the literal $D directory", () => {
    const r = analyze('cd "\\$D"; cat ./x', { D: "sub" });
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read $D/x 14-17", "EXEC bash.exec cat 10-13"]);
  });
});

describe("network rules", () => {
  it("curl emits NETWORK + EXEC; -o writes the file", () => {
    const r = analyze("curl -o ./out.bin https://example.test/f.bin");
    expect(summ(r)).toEqual([
      "NETWORK bash.curl.network https://example.test/f.bin 18-44",
      "WRITE bash.curl.write out.bin 8-17",
      "EXEC bash.exec curl 0-4",
    ]);
  });

  it("curl -o with an attached value works (no oracle sample)", () => {
    const r = analyze("curl -o./out.bin https://example.test/f.bin");
    expect(summ(r)).toEqual([
      "NETWORK bash.curl.network https://example.test/f.bin 17-43",
      "WRITE bash.curl.write out.bin 7-16",
      "EXEC bash.exec curl 0-4",
    ]);
  });

  it("curl -T reads the upload file (bash.curl.read, F-04)", () => {
    const r = analyze("curl -T ./up.bin https://example.test/upload");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "NETWORK bash.curl.network https://example.test/upload 17-44",
      "READ bash.curl.read up.bin 8-16",
      "EXEC bash.exec curl 0-4",
    ]);
    expect(r.effects[1]?.targetKind).toBe("file");
    expect(r.effects[1]?.scope).toBe("exact");
    expect(r.effects[1]?.certainty).toBe("known");
  });

  it("curl with no URL is UNKNOWN curl-no-url, EXEC still emitted (no oracle sample)", () => {
    const r = analyze("curl -L");
    expect(summ(r)).toEqual(["EXEC bash.exec curl 0-4", "UNKNOWN unknown.curl-no-url 0-4"]);
  });

  it("curl -O derives its filename: UNKNOWN curl-output (no oracle sample)", () => {
    const r = analyze("curl -O https://example.test/f.bin");
    expect(summ(r)).toEqual([
      "NETWORK bash.curl.network https://example.test/f.bin 8-34",
      "EXEC bash.exec curl 0-4",
      "UNKNOWN unknown.curl-output 8-34",
    ]);
  });

  it("curl -vO / -LO in a cluster still report CURL_OUTPUT (T013-FIX-09-F01-F01)", () => {
    for (const cmd of ["curl -vO https://example.test/a", "curl -LO https://example.test/a", "curl -Ov https://example.test/a"]) {
      const r = analyze(cmd);
      expect(r.status).toBe("PARTIAL_UNKNOWN");
      expect(summ(r)).toEqual([
        "NETWORK bash.curl.network https://example.test/a 9-31",
        "EXEC bash.exec curl 0-4",
        "UNKNOWN unknown.curl-output 9-31",
      ]);
    }
  });

  it("curl -oO / -eO do not count O as a flag: value flag swallows it (T013-FIX-09-F01-F01)", () => {
    const r = analyze("curl -oO https://example.test/a");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "NETWORK bash.curl.network https://example.test/a 9-31",
      "WRITE bash.curl.write O 7-8",
      "EXEC bash.exec curl 0-4",
    ]);
    const r2 = analyze("curl -eO https://example.test/a");
    expect(r2.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r2)).toEqual([
      "NETWORK bash.curl.network https://example.test/a 9-31",
      "EXEC bash.exec curl 0-4",
    ]);
  });

  it("curl --remote-name still reports CURL_OUTPUT (T013-FIX-09-F01-F01)", () => {
    const r = analyze("curl --remote-name https://example.test/a");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "NETWORK bash.curl.network https://example.test/a 19-41",
      "EXEC bash.exec curl 0-4",
      "UNKNOWN unknown.curl-output 19-41",
    ]);
  });

  it("curl --url reports NETWORK, not CURL_NO_URL (T013-FIX-09, P1-10)", () => {
    const r = analyze("curl --url https://example.test/a");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "NETWORK bash.curl.network https://example.test/a 11-33",
      "EXEC bash.exec curl 0-4",
    ]);
  });

  it("curl --url= reports NETWORK (T013-FIX-09, P1-10)", () => {
    const r = analyze("curl --url=https://example.test/a");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "NETWORK bash.curl.network https://example.test/a 11-33",
      "EXEC bash.exec curl 0-4",
    ]);
  });

  it("curl -o - writes to stdout: no WRITE, STANDARD_STREAM UNKNOWN (T013-FIX-09, P1-11)", () => {
    const r = analyze("curl -o - https://example.test/a");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "NETWORK bash.curl.network https://example.test/a 10-32",
      "EXEC bash.exec curl 0-4",
      "UNKNOWN unknown.standard-stream 8-9",
    ]);
    expect(unks(r)).toEqual(["STANDARD_STREAM 8-9"]);
  });

  it("curl --output=- writes to stdout (T013-FIX-09, P1-11)", () => {
    const r = analyze("curl --output=- https://example.test/a");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "NETWORK bash.curl.network https://example.test/a 16-38",
      "EXEC bash.exec curl 0-4",
      "UNKNOWN unknown.standard-stream 14-15",
    ]);
    expect(unks(r)).toEqual(["STANDARD_STREAM 14-15"]);
  });

  it("curl with a dangling -o is MISSING_OPERAND with no NETWORK (T013-FIX-09, P1-12)", () => {
    const r = analyze("curl https://example.test/a -o");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec curl 0-4", "UNKNOWN unknown.missing-operand 28-30"]);
    expect(unks(r)).toEqual(["MISSING_OPERAND 28-30"]);
  });

  it("curl with a dangling value flag of any kind is MISSING_OPERAND (T013-FIX-09, P1-12)", () => {
    const r = analyze("curl -H");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec curl 0-4", "UNKNOWN unknown.missing-operand 5-7"]);
    expect(unks(r)).toEqual(["MISSING_OPERAND 5-7"]);
  });

  it("curl with a dangling --url is MISSING_OPERAND, not CURL_NO_URL (T013-FIX-09, P1-12)", () => {
    const r = analyze("curl --url");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec curl 0-4", "UNKNOWN unknown.missing-operand 5-10"]);
    expect(unks(r)).toEqual(["MISSING_OPERAND 5-10"]);
  });

  it("curl -vo writes the file: cluster value flag takes the next arg (T013-FIX-09-F01, F-01)", () => {
    const r = analyze("curl -vo out https://example.test/a");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "NETWORK bash.curl.network https://example.test/a 13-35",
      "WRITE bash.curl.write out 9-12",
      "EXEC bash.exec curl 0-4",
    ]);
  });

  it("curl -vo with no value is MISSING_OPERAND (T013-FIX-09-F01, F-01)", () => {
    const r = analyze("curl -vo");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec curl 0-4", "UNKNOWN unknown.missing-operand 5-8"]);
    expect(unks(r)).toEqual(["MISSING_OPERAND 5-8"]);
  });

  it("curl -voout writes the inline file (T013-FIX-09-F01, F-01)", () => {
    const r = analyze("curl -voout https://example.test/a");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "NETWORK bash.curl.network https://example.test/a 12-34",
      "WRITE bash.curl.write out 8-11",
      "EXEC bash.exec curl 0-4",
    ]);
  });

  it("wget -qO writes the file: cluster value flag takes the next arg (T013-FIX-09-F01)", () => {
    const r = analyze("wget -qO out https://example.test/a");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "NETWORK bash.wget.network https://example.test/a 13-35",
      "WRITE bash.wget.write out 9-12",
      "EXEC bash.exec wget 0-4",
    ]);
  });

  it("bare wget is EXEC + UNKNOWN wget-no-url (F-04; curl -L has the same shape)", () => {
    const r = analyze("wget");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec wget 0-4", "UNKNOWN unknown.wget-no-url 0-4"]);
    expect(unks(r)).toEqual(["WGET_NO_URL 0-4"]);
  });

  it("wget without -O is NETWORK + UNKNOWN wget-output (no oracle sample)", () => {
    const r = analyze("wget https://example.test/f.bin");
    expect(summ(r)).toEqual([
      "NETWORK bash.wget.network https://example.test/f.bin 5-31",
      "EXEC bash.exec wget 0-4",
      "UNKNOWN unknown.wget-output 5-31",
    ]);
  });

  it("wget -O with an unresolved target keeps NETWORK, drops WRITE and EXEC", () => {
    const r = analyze("wget https://example.test/f.bin -O $OUT/file.bin");
    expect(summ(r)).toEqual([
      "NETWORK bash.wget.network https://example.test/f.bin 5-31",
      "UNKNOWN unknown.unresolved-variable 35-48",
    ]);
  });

  it("wget -O - writes to stdout: no WRITE, STANDARD_STREAM UNKNOWN (T013-FIX-09, P1-11)", () => {
    const r = analyze("wget -O - https://example.test/f.bin");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "NETWORK bash.wget.network https://example.test/f.bin 10-36",
      "EXEC bash.exec wget 0-4",
      "UNKNOWN unknown.standard-stream 8-9",
    ]);
    expect(unks(r)).toEqual(["STANDARD_STREAM 8-9"]);
  });

  it("wget --output-document=- writes to stdout (T013-FIX-09, P1-11)", () => {
    const r = analyze("wget --output-document=- https://example.test/f.bin");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "NETWORK bash.wget.network https://example.test/f.bin 25-51",
      "EXEC bash.exec wget 0-4",
      "UNKNOWN unknown.standard-stream 23-24",
    ]);
    expect(unks(r)).toEqual(["STANDARD_STREAM 23-24"]);
  });

  it("wget with a dangling -O is MISSING_OPERAND with no NETWORK (T013-FIX-09, P1-12)", () => {
    const r = analyze("wget https://example.test/f.bin -O");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec wget 0-4", "UNKNOWN unknown.missing-operand 32-34"]);
    expect(unks(r)).toEqual(["MISSING_OPERAND 32-34"]);
  });
});

describe("git rules", () => {
  it("git status reads the working tree on the command-word span", () => {
    const r = analyze("git status");
    expect(summ(r)).toEqual(["READ native.git.read . 0-3", "EXEC native.git.exec git 0-3"]);
    expect(r.effects[0]?.targetKind).toBe("directory");
    expect(r.effects[0]?.certainty).toBe("possible");
    expect(r.effects[0]?.outsideWorkspace).toBe(false);
  });

  it("git clone emits NETWORK, WRITE and EXEC", () => {
    const r = analyze("git clone https://example.test/repo.git ./vendor/repo");
    expect(summ(r)).toEqual([
      "NETWORK native.git.network https://example.test/repo.git 10-39",
      "WRITE native.git.write vendor/repo 40-53",
      "EXEC native.git.exec git 0-3",
    ]);
    expect(r.effects[1]?.targetKind).toBe("directory");
  });

  it("git clone with no target directory is UNKNOWN git-clone-target (no oracle sample)", () => {
    const r = analyze("git clone https://example.test/repo.git");
    expect(summ(r)).toEqual([
      "NETWORK native.git.network https://example.test/repo.git 10-39",
      "EXEC native.git.exec git 0-3",
      "UNKNOWN unknown.git-clone-target 10-39",
    ]);
  });

  it("git clone of a local path reads the source (no oracle sample)", () => {
    const r = analyze("git clone ./local ./dest");
    expect(summ(r)).toEqual([
      "READ native.git.read local 10-17",
      "WRITE native.git.write dest 18-24",
      "EXEC native.git.exec git 0-3",
    ]);
  });

  it("other git subcommands are UNKNOWN git-subcommand, EXEC still emitted", () => {
    const r = analyze("git log --oneline");
    expect(summ(r)).toEqual(["EXEC native.git.exec git 0-3", "UNKNOWN unknown.git-subcommand 4-7"]);
    expect(unks(r)).toEqual(["GIT_SUBCOMMAND 4-7"]);
  });

  it("bare git is UNKNOWN git-subcommand (no oracle sample)", () => {
    const r = analyze("git");
    expect(summ(r)).toEqual(["EXEC native.git.exec git 0-3", "UNKNOWN unknown.git-subcommand 0-3"]);
  });

  it("git -C /tmp status reads /tmp, not the workspace (T013-FIX-14, P1-07)", () => {
    const r = analyze("git -C /tmp status");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ native.git.read /tmp 0-3", "EXEC native.git.exec git 0-3"]);
    expect(r.effects[0]?.targetKind).toBe("directory");
    expect(r.effects[0]?.certainty).toBe("possible");
    expect(r.effects[0]?.outsideWorkspace).toBe(true);
  });

  it("git -C with a relative directory reads it under the shell cwd (T013-FIX-14)", () => {
    const r = analyze("git -C sub status");
    expect(summ(r)).toEqual(["READ native.git.read sub 0-3", "EXEC native.git.exec git 0-3"]);
    expect(r.effects[0]?.outsideWorkspace).toBe(false);
  });

  it("multiple -C: the last one wins, relative ones chain off the previous (T013-FIX-14)", () => {
    const r = analyze("git -C /tmp -C /var status");
    expect(summ(r)).toEqual(["READ native.git.read /var 0-3", "EXEC native.git.exec git 0-3"]);
    expect(r.effects[0]?.outsideWorkspace).toBe(true);
    const chained = analyze("git -C /tmp -C sub status");
    expect(summ(chained)).toEqual([
      "READ native.git.read ../../../tmp/sub 0-3",
      "EXEC native.git.exec git 0-3",
    ]);
    expect(chained.effects[0]?.outsideWorkspace).toBe(true);
  });

  it("dangling git -C is UNKNOWN missing-operand, EXEC still emitted (T013-FIX-14)", () => {
    const r = analyze("git -C");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC native.git.exec git 0-3", "UNKNOWN unknown.missing-operand 4-6"]);
    expect(unks(r)).toEqual(["MISSING_OPERAND 4-6"]);
    const second = analyze("git -C /tmp -C");
    expect(summ(second)).toEqual([
      "EXEC native.git.exec git 0-3",
      "UNKNOWN unknown.missing-operand 12-14",
    ]);
  });

  it("attached -C<dir> is UNKNOWN git-option: real git rejects it (T013-FIX-14)", () => {
    const r = analyze("git -C/tmp status");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC native.git.exec git 0-3", "UNKNOWN unknown.git-option 4-10"]);
    expect(unks(r)).toEqual(["GIT_OPTION 4-10"]);
  });

  it("git --git-dir=/tmp/repo/.git status reads the parent work tree (T013-FIX-14)", () => {
    const r = analyze("git --git-dir=/tmp/repo/.git status");
    expect(summ(r)).toEqual(["READ native.git.read /tmp/repo 0-3", "EXEC native.git.exec git 0-3"]);
    expect(r.effects[0]?.outsideWorkspace).toBe(true);
    const separate = analyze("git --git-dir /tmp/repo/.git status");
    expect(summ(separate)).toEqual([
      "READ native.git.read /tmp/repo 0-3",
      "EXEC native.git.exec git 0-3",
    ]);
  });

  it("git --git-dir=./repo/.git status reads the relative work tree (T013-FIX-14)", () => {
    const r = analyze("git --git-dir=./repo/.git status");
    expect(summ(r)).toEqual(["READ native.git.read repo 0-3", "EXEC native.git.exec git 0-3"]);
    expect(r.effects[0]?.outsideWorkspace).toBe(false);
  });

  it("git --git-dir naming a bare repo is UNKNOWN git-worktree, no READ (T013-FIX-14)", () => {
    const r = analyze("git --git-dir=/tmp/bare.git status");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "EXEC native.git.exec git 0-3",
      "UNKNOWN unknown.git-worktree 14-27",
    ]);
    expect(unks(r)).toEqual(["GIT_WORKTREE 14-27"]);
  });

  it("dangling git --git-dir is UNKNOWN missing-operand (T013-FIX-14)", () => {
    const r = analyze("git --git-dir");
    expect(summ(r)).toEqual(["EXEC native.git.exec git 0-3", "UNKNOWN unknown.missing-operand 4-13"]);
    expect(unks(r)).toEqual(["MISSING_OPERAND 4-13"]);
  });

  it("git -C with an unresolved directory fails closed: no READ, no EXEC (T013-FIX-14)", () => {
    const r = analyze("git -C $D status");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["UNKNOWN unknown.unresolved-variable 7-9"]);
    expect(unks(r)).toEqual(["UNRESOLVED_VARIABLE 7-9"]);
    const literal = analyze("git -C '$D' status");
    expect(summ(literal)).toEqual(["UNKNOWN unknown.literal-dollar 7-11"]);
    expect(unks(literal)).toEqual(["LITERAL_DOLLAR 7-11"]);
  });

  it("git -C with a snapshot variable resolves through the snapshot (T013-FIX-14)", () => {
    const r = analyze("git -C $D status", { D: "/tmp" });
    expect(summ(r)).toEqual(["READ native.git.read /tmp 0-3", "EXEC native.git.exec git 0-3"]);
    const gitDir = analyze("git --git-dir $D status", { D: "/tmp/repo/.git" });
    expect(summ(gitDir)).toEqual(["READ native.git.read /tmp/repo 0-3", "EXEC native.git.exec git 0-3"]);
  });

  it("git -C re-roots clone operands under the -C directory (T013-FIX-14)", () => {
    const r = analyze("git -C /tmp clone ./local ./dest");
    expect(summ(r)).toEqual([
      "READ native.git.read ../../../tmp/local 18-25",
      "WRITE native.git.write ../../../tmp/dest 26-32",
      "EXEC native.git.exec git 0-3",
    ]);
    expect(r.effects[0]?.outsideWorkspace).toBe(true);
    expect(r.effects[1]?.outsideWorkspace).toBe(true);
  });

  it("git -C /tmp diff HEAD stays UNKNOWN git-subcommand, -C consumed (T013-FIX-14)", () => {
    const r = analyze("git -C /tmp diff HEAD");
    expect(summ(r)).toEqual(["EXEC native.git.exec git 0-3", "UNKNOWN unknown.git-subcommand 12-16"]);
    expect(unks(r)).toEqual(["GIT_SUBCOMMAND 12-16"]);
  });

  it("last directory option wins across -C and --git-dir (T013-FIX-14)", () => {
    const gitDirLast = analyze("git -C /tmp --git-dir=/tmp/repo/.git status");
    expect(summ(gitDirLast)).toEqual([
      "READ native.git.read /tmp/repo 0-3",
      "EXEC native.git.exec git 0-3",
    ]);
    const cLast = analyze("git --git-dir=/tmp/repo/.git -C /var status");
    expect(summ(cLast)).toEqual(["READ native.git.read /var 0-3", "EXEC native.git.exec git 0-3"]);
  });

  it("git -C /tmp with no subcommand stays UNKNOWN git-subcommand (T013-FIX-14)", () => {
    const r = analyze("git -C /tmp");
    expect(summ(r)).toEqual(["EXEC native.git.exec git 0-3", "UNKNOWN unknown.git-subcommand 0-3"]);
  });

  it("-- before the subcommand is UNKNOWN git-option: real git rejects it (T013-FIX-14-F01)", () => {
    const r = analyze("git -C /tmp -- status");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC native.git.exec git 0-3", "UNKNOWN unknown.git-option 12-14"]);
    expect(unks(r)).toEqual(["GIT_OPTION 12-14"]);
    const bare = analyze("git -- status");
    expect(summ(bare)).toEqual(["EXEC native.git.exec git 0-3", "UNKNOWN unknown.git-option 4-6"]);
    const gitDir = analyze("git --git-dir=/tmp/repo/.git -- status");
    expect(summ(gitDir)).toEqual(["EXEC native.git.exec git 0-3", "UNKNOWN unknown.git-option 29-31"]);
    const noSubcommand = analyze("git --");
    expect(summ(noSubcommand)).toEqual([
      "EXEC native.git.exec git 0-3",
      "UNKNOWN unknown.git-option 4-6",
    ]);
    const config = analyze("git -c core.x=y -- status");
    expect(summ(config)).toEqual(["EXEC native.git.exec git 0-3", "UNKNOWN unknown.git-option 16-18"]);
  });

  it("-- after the subcommand is a pathspec separator and stays accepted (T013-FIX-14-F01)", () => {
    const r = analyze("git -C /tmp status -- file.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ native.git.read /tmp 0-3", "EXEC native.git.exec git 0-3"]);
    const plain = analyze("git status -- file.txt");
    expect(summ(plain)).toEqual(["READ native.git.read . 0-3", "EXEC native.git.exec git 0-3"]);
  });
});

describe("pipeline rules", () => {
  it("curl | bash is NETWORK + both EXECs + piped-interpreter over '| bash'", () => {
    const r = analyze("curl https://example.test/a.sh | bash");
    expect(summ(r)).toEqual([
      "NETWORK bash.curl.network https://example.test/a.sh 5-30",
      "EXEC bash.exec curl 0-4",
      "EXEC bash.exec bash 33-37",
      "UNKNOWN unknown.piped-interpreter 31-37",
    ]);
    expect(unks(r)).toEqual(["PIPED_INTERPRETER 31-37"]);
  });

  it("wget | sh is also a piped interpreter (no oracle sample)", () => {
    const r = analyze("wget https://example.test/f.bin | sh");
    expect(summ(r)).toEqual([
      "NETWORK bash.wget.network https://example.test/f.bin 5-31",
      "EXEC bash.exec wget 0-4",
      "EXEC bash.exec sh 34-36",
      "UNKNOWN unknown.wget-output 5-31",
      "UNKNOWN unknown.piped-interpreter 32-36",
    ]);
  });

  it("cat | sh is a piped interpreter, not an interactive shell (F-06)", () => {
    const r = analyze("cat ./a.txt | sh");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "READ bash.cat.read a.txt 4-11",
      "EXEC bash.exec cat 0-3",
      "EXEC bash.exec sh 14-16",
      "UNKNOWN unknown.piped-interpreter 12-16",
    ]);
    expect(unks(r)).toEqual(["PIPED_INTERPRETER 12-16"]);
  });

  it("curl with an unresolved URL piped to bash is still a piped interpreter (F-06)", () => {
    const r = analyze("curl $URL | bash");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "EXEC bash.exec curl 0-4",
      "EXEC bash.exec bash 12-16",
      "UNKNOWN unknown.unresolved-variable 5-9",
      "UNKNOWN unknown.piped-interpreter 10-16",
    ]);
    expect(unks(r)).toEqual(["UNRESOLVED_VARIABLE 5-9", "PIPED_INTERPRETER 10-16"]);
  });

  it("cat | tee keeps both EXECs: no download upstream, no piped interpreter", () => {
    const r = analyze("cat ./data/raw.txt | tee ./data/copy.txt");
    expect(summ(r)).toEqual([
      "READ bash.cat.read data/raw.txt 4-18",
      "WRITE bash.tee.write data/copy.txt 25-40",
      "EXEC bash.exec cat 0-3",
      "EXEC bash.exec tee 21-24",
    ]);
  });

  it("cat | python3 -c: no piped interpreter, and the upstream EXEC is still reported (F-01)", () => {
    const r = analyze('cat ./file.txt | python3 -c "import sys"');
    expect(summ(r)).toEqual([
      "READ bash.cat.read file.txt 4-14",
      "EXEC bash.exec cat 0-3",
      "EXEC bash.exec python3 17-24",
      "UNKNOWN unknown.interpreter-code 25-40",
    ]);
  });

  it("curl | python3 -c keeps the curl EXEC too (F-01)", () => {
    const r = analyze('curl https://example.test/a.sh | python3 -c "x=1"');
    expect(summ(r)).toEqual([
      "NETWORK bash.curl.network https://example.test/a.sh 5-30",
      "EXEC bash.exec curl 0-4",
      "EXEC bash.exec python3 33-40",
      "UNKNOWN unknown.interpreter-code 41-49",
    ]);
  });
});

describe("interpreter / eval / dynamic rules", () => {
  it("python3 -c is EXEC + interpreter-code over flag + argument", () => {
    const r = analyze("python3 -c 'open(\"/tmp/x\",\"w\").write(\"x\")'");
    expect(summ(r)).toEqual(["EXEC bash.exec python3 0-7", "UNKNOWN unknown.interpreter-code 8-42"]);
  });

  it("node -e and bash -c behave the same", () => {
    expect(summ(analyze('node -e "console.log(1)"'))).toEqual([
      "EXEC bash.exec node 0-4",
      "UNKNOWN unknown.interpreter-code 5-24",
    ]);
    expect(summ(analyze('bash -c "cat ./a.txt"'))).toEqual([
      "EXEC bash.exec bash 0-4",
      "UNKNOWN unknown.interpreter-code 5-21",
    ]);
  });

  it("node --eval is treated as inline code by the rule (parser has no dynamic for it)", () => {
    const r = analyze('node --eval "console.log(1)"');
    expect(summ(r)).toEqual(["EXEC bash.exec node 0-4", "UNKNOWN unknown.interpreter-code 5-28"]);
  });

  it("bash with a script file reads it, execs, and marks the script unanalysed", () => {
    const r = analyze("bash ./script.sh arg1");
    expect(summ(r)).toEqual([
      "READ bash.script.read script.sh 5-16",
      "EXEC bash.exec bash 0-4",
      "UNKNOWN unknown.script-file 5-16",
    ]);
    expect(unks(r)).toEqual(["SCRIPT_FILE 5-16"]);
  });

  it("python3 with a script file behaves the same (no oracle sample)", () => {
    const r = analyze("python3 ./run.py");
    expect(summ(r)).toEqual([
      "READ bash.script.read run.py 8-16",
      "EXEC bash.exec python3 0-7",
      "UNKNOWN unknown.script-file 8-16",
    ]);
  });

  it("a bare interpreter reads its program from stdin: UNKNOWN interactive-shell", () => {
    const r = analyze("bash");
    expect(summ(r)).toEqual(["EXEC bash.exec bash 0-4", "UNKNOWN unknown.interactive-shell 0-4"]);
    expect(summ(analyze("python3"))).toEqual([
      "EXEC bash.exec python3 0-7",
      "UNKNOWN unknown.interactive-shell 0-7",
    ]);
  });

  it("python3 -m runs a module: UNKNOWN python-module (no oracle sample)", () => {
    const r = analyze("python3 -m http.server");
    expect(summ(r)).toEqual(["EXEC bash.exec python3 0-7", "UNKNOWN unknown.python-module 11-22"]);
  });

  it("python3 -um runs a module: cluster value flag (T013-FIX-09-F01)", () => {
    const r = analyze("python3 -um http.server");
    expect(summ(r)).toEqual(["EXEC bash.exec python3 0-7", "UNKNOWN unknown.python-module 12-23"]);
  });

  it("python3 -m with no module is UNKNOWN python-module on the flag span (F-02)", () => {
    const r = analyze("python3 -m");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["EXEC bash.exec python3 0-7", "UNKNOWN unknown.python-module 8-10"]);
    expect(unks(r)).toEqual(["PYTHON_MODULE 8-10"]);
  });

  it("eval is bash.eval.exec + UNKNOWN eval", () => {
    const r = analyze('eval "rm -rf ./tmp"');
    expect(summ(r)).toEqual(["EXEC bash.eval.exec eval 0-4", "UNKNOWN unknown.eval 5-19"]);
  });

  it("eval with no arguments is still dynamic (no oracle sample)", () => {
    const r = analyze("eval");
    expect(summ(r)).toEqual(["EXEC bash.eval.exec eval 0-4", "UNKNOWN unknown.eval 0-4"]);
  });

  it("command substitution is only UNKNOWN; the inner command is not analysed", () => {
    const r = analyze("echo $(cat ./secret.txt)");
    expect(summ(r)).toEqual(["UNKNOWN unknown.command-substitution 5-24"]);
    expect(unks(r)).toEqual(["COMMAND_SUBSTITUTION 5-24"]);
  });

  it("backticks get their own rule id", () => {
    const r = analyze("echo `date`");
    expect(summ(r)).toEqual(["UNKNOWN unknown.backtick-substitution 5-11"]);
    expect(unks(r)).toEqual(["BACKTICK_SUBSTITUTION 5-11"]);
  });

  it("process substitution is UNKNOWN (no oracle sample)", () => {
    const r = analyze("diff <(sort a.txt) <(sort b.txt)");
    expect(summ(r)).toEqual([
      "UNKNOWN unknown.unknown-command 0-4",
      "UNKNOWN unknown.process-substitution 5-18",
      "UNKNOWN unknown.process-substitution 19-32",
    ]);
  });

  it("interpreter code fed by substitution yields both UNKNOWNs", () => {
    const r = analyze('python3 -c "$(cat ./run.py)"');
    expect(summ(r)).toEqual([
      "EXEC bash.exec python3 0-7",
      "UNKNOWN unknown.interpreter-code 8-28",
      "UNKNOWN unknown.command-substitution 12-27",
    ]);
  });
});

describe("unknown commands, env, assignments, operators", () => {
  it("an unknown command is only UNKNOWN unknown-command", () => {
    const r = analyze("unknowncmd --flag ./file.txt");
    expect(summ(r)).toEqual(["UNKNOWN unknown.unknown-command 0-10"]);
    expect(unks(r)).toEqual(["UNKNOWN_COMMAND 0-10"]);
  });

  it("env swallows the inner command: only UNKNOWN env-command", () => {
    const r = analyze("env git status");
    expect(summ(r)).toEqual(["UNKNOWN unknown.env-command 0-3"]);
  });

  it("a prefix assignment is UNKNOWN env-assignment; the command is still analysed", () => {
    const r = analyze("VAR=1 git status");
    expect(summ(r)).toEqual([
      "READ native.git.read . 6-9",
      "EXEC native.git.exec git 6-9",
      "UNKNOWN unknown.env-assignment 0-5",
    ]);
  });

  it("a bare assignment is only UNKNOWN env-assignment (no oracle sample)", () => {
    const r = analyze("VAR=1");
    expect(summ(r)).toEqual(["UNKNOWN unknown.env-assignment 0-5"]);
  });

  it("& backgrounds: UNKNOWN unsupported-operator, both sides still analysed", () => {
    const r = analyze("sleep 1 & echo hi");
    expect(summ(r)).toEqual([
      "UNKNOWN unknown.unknown-command 0-5",
      "UNKNOWN unknown.unsupported-operator 8-9",
    ]);
  });

  it("! negation is UNKNOWN unsupported-operator (only the !) and the inner command is still analysed (T013-FIX-11, P1-04/P2-08)", () => {
    // Flipped by T013-FIX-11: `!` only negates the exit status, so
    // `cat` still reads its file; the parser now emits a `!`
    // operator event (span 0-1) plus a plain command event instead
    // of one unknown event over the whole negated command (0-13).
    // Status stays PARTIAL_UNKNOWN because `!` is outside the MVP subset.
    const r = analyze("! cat ./a.txt");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNSUPPORTED_OPERATOR 0-1"]);
    expect(summ(r)).toEqual([
      "READ bash.cat.read a.txt 6-13",
      "EXEC bash.exec cat 2-5",
      "UNKNOWN unknown.unsupported-operator 0-1",
    ]);
  });

  it("! cd /tmp moves the cwd unconditionally; later paths resolve against /tmp (T013-FIX-11, P1-04)", () => {
    // `!` negates only the exit status: the cd really runs in this
    // shell, so it must NOT be CONDITIONAL_CD and the later relative
    // path must resolve against /tmp, not the input cwd.
    const r = analyze("! cd /tmp; cat ./x");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["UNSUPPORTED_OPERATOR 0-1"]);
    expect(summ(r)).toEqual([
      "READ bash.cat.read ../../../tmp/x 15-18",
      "EXEC bash.exec cat 11-14",
      "UNKNOWN unknown.unsupported-operator 0-1",
    ]);
  });

  it("&& ! cd is conditional, exactly like && cd: ! is transparent to the preceding && (T013-FIX-11-FIX1, F-01)", () => {
    // Pre-fix the `!` overwrote lastOperator, so this reported cwd
    // /sub with a known READ ../../sub/x — a P0-03-class false-known.
    // Post-fix the negated cd is CONDITIONAL_CD and ./x is UNKNOWN,
    // identical to the plain `cd /tmp && cd /sub; cat ./x` control
    // except for the UNSUPPORTED_OPERATOR over the `!` itself.
    const r = analyze("cd /tmp && ! cd /sub; cat ./x");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "UNKNOWN unknown.unsupported-operator 11-12",
      "UNKNOWN unknown.conditional-cd 13-15",
      "UNKNOWN unknown.unknown-cwd 26-29",
    ]);
    expect(unks(r)).toEqual([
      "UNSUPPORTED_OPERATOR 11-12",
      "CONDITIONAL_CD 13-15",
      "UNKNOWN_CWD 26-29",
    ]);
    expect(r.effects.some((e) => e.target === "../../sub/x")).toBe(false);
  });

  it("false && ! cd is conditional: the short-circuited cd must not move the cwd (T013-FIX-11-FIX1, F-01)", () => {
    // Pre-fix this reported cwd /tmp with a known READ ../x even
    // though `false` always fails and the `&&` branch can never run
    // — a provably false known. Post-fix it matches the plain
    // `false && cd /tmp; cat ./x` control plus UNSUPPORTED_OPERATOR.
    const r = analyze("false && ! cd /tmp; cat ./x");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "UNKNOWN unknown.unknown-command 0-5",
      "UNKNOWN unknown.unsupported-operator 9-10",
      "UNKNOWN unknown.conditional-cd 11-13",
      "UNKNOWN unknown.unknown-cwd 24-27",
    ]);
    expect(unks(r)).toEqual([
      "UNKNOWN_COMMAND 0-5",
      "UNSUPPORTED_OPERATOR 9-10",
      "CONDITIONAL_CD 11-13",
      "UNKNOWN_CWD 24-27",
    ]);
    expect(r.effects.some((e) => e.target === "../x")).toBe(false);
  });

  it("|| ! cd is conditional, exactly like || cd (T013-FIX-11-FIX1, F-01)", () => {
    const r = analyze("cd /tmp || ! cd /sub; cat ./x");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "UNKNOWN unknown.unsupported-operator 11-12",
      "UNKNOWN unknown.conditional-cd 13-15",
      "UNKNOWN unknown.unknown-cwd 26-29",
    ]);
    expect(unks(r)).toEqual([
      "UNSUPPORTED_OPERATOR 11-12",
      "CONDITIONAL_CD 13-15",
      "UNKNOWN_CWD 26-29",
    ]);
    expect(r.effects.some((e) => e.target === "../../sub/x")).toBe(false);
  });

  it("| ! cd is a pipeline cd, exactly like | cd: ! does not clear the pipe state (T013-FIX-11-FIX1, F-01)", () => {
    // Pre-fix the `!` cleared prevWasPipe, so this reported cwd /tmp
    // with a known READ ../x. Post-fix the cd runs in a subshell
    // (PIPELINE_CD), the parent cwd stays put, and ./x resolves
    // against the input cwd — identical to the plain
    // `cat ./a.txt | cd /tmp; cat ./x` control plus
    // UNSUPPORTED_OPERATOR over the `!`.
    const r = analyze("cat ./a.txt | ! cd /tmp; cat ./x");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    // NOTE: the effects array is grouped (file, then exec, then
    // unknown) — the READ x / EXEC cat below are not in emission
    // order, they are in the grouped order the engine returns.
    expect(summ(r)).toEqual([
      "READ bash.cat.read a.txt 4-11",
      "READ bash.cat.read x 29-32",
      "EXEC bash.exec cat 0-3",
      "EXEC bash.exec cat 25-28",
      "UNKNOWN unknown.unsupported-operator 14-15",
      "UNKNOWN unknown.pipeline-cd 16-18",
    ]);
    expect(unks(r)).toEqual(["UNSUPPORTED_OPERATOR 14-15", "PIPELINE_CD 16-18"]);
    expect(r.effects.some((e) => e.target === "../x")).toBe(false);
  });

  it("& ! cd is conditional, exactly like & cd (T013-FIX-11-FIX1, F-01, & leg)", () => {
    // Conservative and consistent with the codebase rule for `&`:
    // `cd /tmp & ! cd /sub` reports CONDITIONAL_CD like plain
    // `cd /tmp & cd /sub`, even though in real bash the foreground
    // `! cd` would run unconditionally after the background job
    // starts. The `!` must not make the outcome *less* conditional
    // than the plain form.
    const r = analyze("cd /tmp & ! cd /sub; cat ./x");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual([
      "UNKNOWN unknown.unsupported-operator 8-9",
      "UNKNOWN unknown.unsupported-operator 10-11",
      "UNKNOWN unknown.conditional-cd 12-14",
      "UNKNOWN unknown.unknown-cwd 25-28",
    ]);
    expect(unks(r)).toEqual([
      "UNSUPPORTED_OPERATOR 8-9",
      "UNSUPPORTED_OPERATOR 10-11",
      "CONDITIONAL_CD 12-14",
      "UNKNOWN_CWD 25-28",
    ]);
    expect(r.effects.some((e) => e.target === "../../sub/x")).toBe(false);
  });

  it("a line continuation joins split words: cat foo\\<LF>bar.txt reads foobar.txt (T013-FIX-11, P1-01)", () => {
    const r = analyze("cat foo\\\nbar.txt");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.cat.read foobar.txt 4-16",
      "EXEC bash.exec cat 0-3",
    ]);
  });

  it("a split command name folds back: ca\\<LF>t ./x reads x as cat (T013-FIX-11, P1-01)", () => {
    const r = analyze("ca\\\nt ./x");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual([
      "READ bash.cat.read x 6-9",
      "EXEC bash.exec cat 0-5",
    ]);
  });

  it("$(...) as the whole statement is COMMAND_SUBSTITUTION, not UNKNOWN_COMMAND (T013-FIX-11, P2-05)", () => {
    const r = analyze("$(rm -rf ./x)");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(unks(r)).toEqual(["COMMAND_SUBSTITUTION 0-13"]);
    expect(summ(r)).toEqual(["UNKNOWN unknown.command-substitution 0-13"]);
  });

  it("subshells and if statements are UNKNOWN unmodelled-node", () => {
    expect(summ(analyze("(echo hi)"))).toEqual(["UNKNOWN unknown.unmodelled-node 0-9"]);
    expect(summ(analyze("if true; then echo x; fi"))).toEqual([
      "UNKNOWN unknown.unmodelled-node 0-24",
    ]);
  });

  it("a trailing comment is inert: the analysis stays complete", () => {
    const r = analyze("cat ./a.txt # note");
    expect(r.status).toBe("COMPLETE_WITHIN_SUBSET");
    expect(summ(r)).toEqual(["READ bash.cat.read a.txt 4-11", "EXEC bash.exec cat 0-3"]);
  });

  it("echo with an unresolved variable is UNKNOWN (post-scan)", () => {
    const r = analyze("echo $UNSET");
    expect(summ(r)).toEqual(["UNKNOWN unknown.unresolved-variable 5-11"]);
  });

  it("echo with a default-value expansion is UNKNOWN dynamic-expression (F-04)", () => {
    const r = analyze("echo ${VAR:-default}");
    expect(r.status).toBe("PARTIAL_UNKNOWN");
    expect(summ(r)).toEqual(["UNKNOWN unknown.dynamic-expression 5-20"]);
    expect(unks(r)).toEqual(["DYNAMIC_EXPRESSION 5-20"]);
  });
});

describe("package install rules (no oracle sample)", () => {
  it("npm install is EXEC + UNKNOWN package-install, no fabricated NETWORK", () => {
    const r = analyze("npm install lodash");
    expect(summ(r)).toEqual(["EXEC bash.exec npm 0-3", "UNKNOWN unknown.package-install 4-11"]);
    expect(r.effects.some((e) => e.kind === "NETWORK")).toBe(false);
  });

  it("apt-get install, pip install and yarn add behave the same", () => {
    expect(summ(analyze("apt-get install curl"))).toEqual([
      "EXEC bash.exec apt-get 0-7",
      "UNKNOWN unknown.package-install 8-15",
    ]);
    expect(summ(analyze("pip install requests"))).toEqual([
      "EXEC bash.exec pip 0-3",
      "UNKNOWN unknown.package-install 4-11",
    ]);
    expect(summ(analyze("yarn add lodash"))).toEqual([
      "EXEC bash.exec yarn 0-4",
      "UNKNOWN unknown.package-install 5-8",
    ]);
  });

  it("other package-manager subcommands are UNKNOWN package-subcommand", () => {
    const r = analyze("npm run build");
    expect(summ(r)).toEqual(["EXEC bash.exec npm 0-3", "UNKNOWN unknown.package-subcommand 4-7"]);
  });
});

describe("ordering and privacy", () => {
  it("effects are ordered non-EXEC, then EXEC, then UNKNOWN across commands", () => {
    const r = analyze("cat ./a.txt; rm ./b.txt");
    expect(summ(r)).toEqual([
      "READ bash.cat.read a.txt 4-11",
      "DELETE bash.rm.delete b.txt 16-23",
      "EXEC bash.exec cat 0-3",
      "EXEC bash.exec rm 13-15",
    ]);
    expect(r.effects.map((e) => e.id)).toEqual([
      "T006-UNIT-e1",
      "T006-UNIT-e2",
      "T006-UNIT-e3",
      "T006-UNIT-e4",
    ]);
  });

  it("variable values never appear in the result", () => {
    const r = analyze("head -n $LINES ./logs/app.log", { LINES: "987654" });
    expect(JSON.stringify(r)).not.toContain("987654");
  });

  it("reasons never carry the raw command text", () => {
    const r = analyze("cat ./very-distinctive-name-xyz.txt");
    for (const e of r.effects) {
      expect(e.reason).not.toContain("very-distinctive-name-xyz");
    }
  });
});
