// P036 T003 — Bash AST parser adapter tests.
//
// Static parsing only: every input below is a string fed to the parser.
// Nothing here is executed (no child_process / exec / spawn anywhere).
//
// Node-coverage evidence (which tree-sitter node types are mapped and
// which fall through to `unknown`) lives in
// evidence/tests/t003-node-coverage.md; the fixture assertions below are
// the executable form of the same invariant: no SF-B fixture may produce
// an `unknown` event, and every dynamic fixture must surface its dynamic
// node as an explicit `dynamic` event with the oracle span.
//
// Span convention: byte offsets into the command string (SourceSpan).
// The SF-B-03 / SF-B-13 / SF-B-15 / SF-B-16 spans pinned here match
// fixtures/expected/SF-B-*.json exactly (T006/T008 consume those spans).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseBash } from "../../src/parsers/bash.js";
import type { BashCommandEvent } from "../../src/parsers/bash.js";

const FIXTURES_DIR = join(process.cwd(), "fixtures", "commands");

function fixtureCommand(id: string): string {
  const raw = JSON.parse(readFileSync(join(FIXTURES_DIR, `${id}.json`), "utf8")) as {
    command: string;
  };
  return raw.command;
}

function fixtureIds(prefix: string, from: number, to: number): string[] {
  const ids: string[] = [];
  for (let n = from; n <= to; n++) ids.push(`${prefix}-${String(n).padStart(2, "0")}`);
  return ids;
}

/** The command name of the first (or only) command event. */
function firstCommand(result: ReturnType<typeof parseBash>): BashCommandEvent {
  expect(result.commands.length).toBeGreaterThan(0);
  return result.commands[0] as BashCommandEvent;
}

describe("parseBash: 20 SF-B fixtures parse without loss", () => {
  const ids = fixtureIds("SF-B", 1, 20);
  it.each(ids)("fixture %s parses with no parse errors", (id) => {
    const result = parseBash(fixtureCommand(id));
    expect(result.hasError).toBe(false);
    expect(result.parseErrors).toEqual([]);
    expect(result.commands.length).toBeGreaterThanOrEqual(1);
    // Every command event keeps its name and every argument.
    for (const cmd of result.commands) {
      expect(cmd.span.endByte).toBeGreaterThan(cmd.span.startByte);
      expect(cmd.text.length).toBe(cmd.span.endByte - cmd.span.startByte);
    }
  });

  it("SF-B-01..20 (except the two dynamic samples) have no unknown/dynamic nodes", () => {
    for (const id of ids) {
      if (id === "SF-B-05" || id === "SF-B-06") continue;
      const result = parseBash(fixtureCommand(id));
      expect(result.unknowns).toEqual([]);
      expect(result.dynamics).toEqual([]);
    }
  });

  it("SF-B-05 is a plain pipeline: curl | bash, no dynamic node at parse level", () => {
    const result = parseBash(fixtureCommand("SF-B-05"));
    expect(result.commands.map((c) => c.name)).toEqual(["curl", "bash"]);
    expect(result.operators.map((o) => o.operator)).toEqual(["|"]);
    expect(result.operators[0]?.span).toEqual({
      startByte: 31,
      endByte: 32,
      startRow: 0,
      startColumn: 31,
      endRow: 0,
      endColumn: 32,
    });
    expect(result.dynamics).toEqual([]);
    // The piped-interpreter UNKNOWN is a T006 semantic judgement on
    // this pipeline shape, not a parser-level dynamic node.
  });

  it("SF-B-06 marks python3 -c as interpreter_code, span 8–42 (oracle)", () => {
    const result = parseBash(fixtureCommand("SF-B-06"));
    expect(result.commands.map((c) => c.name)).toEqual(["python3"]);
    expect(result.dynamics).toHaveLength(1);
    const dyn = result.dynamics[0];
    expect(dyn?.dynamicKind).toBe("interpreter_code");
    expect(dyn?.interpreter).toBe("python3");
    expect(dyn?.flag).toBe("-c");
    expect(dyn?.span.startByte).toBe(8);
    expect(dyn?.span.endByte).toBe(42);
    // The code argument stays a plain string arg; its content is never
    // parsed as a command.
    expect(firstCommand(result).args.map((a) => a.kind)).toEqual(["word", "string"]);
  });

  it("every SF-B fixture command name matches its first word", () => {
    const expectedNames: Record<string, string> = {
      "SF-B-01": "cat",
      "SF-B-02": "printf",
      "SF-B-03": "find",
      "SF-B-04": "rm",
      "SF-B-07": "head",
      "SF-B-08": "grep",
      "SF-B-09": "mkdir",
      "SF-B-10": "touch",
      "SF-B-11": "cp",
      "SF-B-12": "mv",
      "SF-B-13": "wc",
      "SF-B-14": "echo",
      "SF-B-15": "cat",
      "SF-B-16": "cd",
      "SF-B-17": "git",
      "SF-B-18": "git",
      "SF-B-19": "wget",
      "SF-B-20": "cat",
    };
    for (const [id, name] of Object.entries(expectedNames)) {
      expect(firstCommand(parseBash(fixtureCommand(id))).name).toBe(name);
    }
  });
});

describe("parseBash: source spans for pipeline / redirect / list", () => {
  it("SF-B-03 find ./tmp -type f -delete (oracle spans)", () => {
    const result = parseBash(fixtureCommand("SF-B-03"));
    const cmd = firstCommand(result);
    expect(cmd.nameSpan).toMatchObject({ startByte: 0, endByte: 4 });
    expect(cmd.args.map((a) => [a.text, a.span.startByte, a.span.endByte])).toEqual([
      ["./tmp", 5, 10],
      ["-type", 11, 16],
      ["f", 17, 18],
      ["-delete", 19, 26],
    ]);
  });

  it("SF-B-13 wc -l < ./data/rows.csv 2> ./logs/wc.err (oracle spans)", () => {
    const result = parseBash(fixtureCommand("SF-B-13"));
    expect(firstCommand(result).nameSpan).toMatchObject({ startByte: 0, endByte: 2 });
    expect(result.redirects).toHaveLength(2);
    const [input, stderr] = result.redirects;
    expect(input?.operator).toBe("<");
    expect(input?.fd).toBeNull();
    expect(input?.target?.text).toBe("./data/rows.csv");
    expect(input?.targetSpan).toMatchObject({ startByte: 8, endByte: 23 });
    expect(input?.operatorSpan).toMatchObject({ startByte: 6, endByte: 7 });
    expect(stderr?.operator).toBe(">");
    expect(stderr?.fd).toBe(2);
    expect(stderr?.target?.text).toBe("./logs/wc.err");
    expect(stderr?.targetSpan).toMatchObject({ startByte: 27, endByte: 40 });
    expect(stderr?.targetIsFd).toBe(false);
  });

  it("SF-B-15 cat ./a.txt ./b.txt > ./combined.txt (oracle spans)", () => {
    const result = parseBash(fixtureCommand("SF-B-15"));
    const cmd = firstCommand(result);
    expect(cmd.args.map((a) => [a.text, a.span.startByte, a.span.endByte])).toEqual([
      ["./a.txt", 4, 11],
      ["./b.txt", 12, 19],
    ]);
    expect(result.redirects).toHaveLength(1);
    expect(result.redirects[0]?.operator).toBe(">");
    expect(result.redirects[0]?.target?.text).toBe("./combined.txt");
    expect(result.redirects[0]?.targetSpan).toMatchObject({ startByte: 22, endByte: 36 });
  });

  it("SF-B-16 cd ./subdir && cat ./notes.txt (oracle spans)", () => {
    const result = parseBash(fixtureCommand("SF-B-16"));
    expect(result.commands.map((c) => c.name)).toEqual(["cd", "cat"]);
    expect(result.operators.map((o) => o.operator)).toEqual(["&&"]);
    expect(result.operators[0]?.span).toMatchObject({ startByte: 12, endByte: 14 });
    expect(result.commands[0]?.span).toMatchObject({ startByte: 0, endByte: 11 });
    expect(result.commands[1]?.nameSpan).toMatchObject({ startByte: 15, endByte: 18 });
    expect(result.commands[1]?.args[0]?.span).toMatchObject({ startByte: 19, endByte: 30 });
  });

  it("SF-B-02 printf ok > ./out.txt: redirect operator and target spans", () => {
    const result = parseBash(fixtureCommand("SF-B-02"));
    expect(result.redirects).toHaveLength(1);
    expect(result.redirects[0]?.operator).toBe(">");
    expect(result.redirects[0]?.operatorSpan).toMatchObject({ startByte: 10, endByte: 11 });
    expect(result.redirects[0]?.targetSpan).toMatchObject({ startByte: 12, endByte: 21 });
  });

  it("SF-B-14 echo \"hello\" >> ./logs/run.log: append redirect", () => {
    const result = parseBash(fixtureCommand("SF-B-14"));
    expect(result.redirects).toHaveLength(1);
    expect(result.redirects[0]?.operator).toBe(">>");
    expect(result.redirects[0]?.operatorSpan).toMatchObject({ startByte: 13, endByte: 15 });
    expect(result.redirects[0]?.target?.text).toBe("./logs/run.log");
    expect(result.redirects[0]?.targetSpan).toMatchObject({ startByte: 16, endByte: 30 });
  });

  it("SF-B-20 cat ./data/raw.txt | tee ./data/copy.txt: pipeline spans", () => {
    const result = parseBash(fixtureCommand("SF-B-20"));
    expect(result.commands.map((c) => c.name)).toEqual(["cat", "tee"]);
    expect(result.operators).toHaveLength(1);
    expect(result.operators[0]?.operator).toBe("|");
    expect(result.operators[0]?.span).toMatchObject({ startByte: 19, endByte: 20 });
    expect(result.commands[1]?.span).toMatchObject({ startByte: 21, endByte: 40 });
  });
});

describe("parseBash: lists, operators, redirects", () => {
  it("semicolon list: echo hi; echo lo", () => {
    const result = parseBash("echo hi; echo lo");
    expect(result.commands.map((c) => c.name)).toEqual(["echo", "echo"]);
    expect(result.operators.map((o) => o.operator)).toEqual([";"]);
    expect(result.operators[0]?.span).toMatchObject({ startByte: 7, endByte: 8 });
  });

  it("|| list and chained && / || / ; keep source order", () => {
    const result = parseBash("echo a && echo b || echo c; echo d");
    expect(result.commands.map((c) => c.name)).toEqual(["echo", "echo", "echo", "echo"]);
    expect(result.operators.map((o) => o.operator)).toEqual(["&&", "||", ";"]);
    const starts = result.operators.map((o) => o.span.startByte);
    expect(starts).toEqual([7, 17, 26]);
  });

  it("2>&1 is an fd duplication, not a file write", () => {
    const result = parseBash("cat < ./f.txt 2>&1");
    expect(result.redirects).toHaveLength(2);
    const [input, dup] = result.redirects;
    expect(input?.operator).toBe("<");
    expect(input?.fd).toBeNull();
    expect(dup?.operator).toBe(">&");
    expect(dup?.fd).toBe(2);
    expect(dup?.targetIsFd).toBe(true);
    expect(dup?.fdTarget).toBe(1);
    // The fd target is kept as its word arg ("1"); targetIsFd is what
    // tells downstream it is a fd, not a file.
    expect(dup?.target?.text).toBe("1");
    expect(dup?.target?.span).toMatchObject({ startByte: 17, endByte: 18 });
  });

  it("2>> is a stderr append redirect with fd 2", () => {
    const result = parseBash("cat ./f.txt 2>> ./e.log");
    expect(result.redirects).toHaveLength(1);
    expect(result.redirects[0]?.operator).toBe(">>");
    expect(result.redirects[0]?.fd).toBe(2);
    expect(result.redirects[0]?.target?.text).toBe("./e.log");
    expect(result.redirects[0]?.targetIsFd).toBe(false);
  });
});

describe("parseBash: prefix assignments and variables", () => {
  it("VAR=1 git status: one assignment, name git", () => {
    const result = parseBash("VAR=1 git status");
    const cmd = firstCommand(result);
    expect(cmd.name).toBe("git");
    expect(cmd.assignments).toHaveLength(1);
    expect(cmd.assignments[0]?.name).toBe("VAR");
    expect(cmd.assignments[0]?.value?.kind).toBe("word");
    expect(cmd.assignments[0]?.value?.text).toBe("1");
    expect(cmd.assignments[0]?.span).toMatchObject({ startByte: 0, endByte: 5 });
    expect(cmd.args.map((a) => a.text)).toEqual(["status"]);
  });

  it("multiple prefix assignments are all kept", () => {
    const result = parseBash("FOO=bar BAZ=1 cmd arg");
    const cmd = firstCommand(result);
    expect(cmd.assignments.map((a) => a.name)).toEqual(["FOO", "BAZ"]);
    expect(cmd.name).toBe("cmd");
  });

  it("assignment value may be a variable: VAR=$OTHER cmd", () => {
    const result = parseBash("VAR=$OTHER cmd");
    const cmd = firstCommand(result);
    expect(cmd.assignments[0]?.value?.kind).toBe("variable");
    expect(cmd.assignments[0]?.value?.variableName).toBe("OTHER");
  });

  it("simple $VAR: head -n $LINES ./logs/app.log (SF-B-07)", () => {
    const result = parseBash(fixtureCommand("SF-B-07"));
    const cmd = firstCommand(result);
    expect(cmd.args[1]?.kind).toBe("variable");
    expect(cmd.args[1]?.variableName).toBe("LINES");
    expect(cmd.args[1]?.span).toMatchObject({ startByte: 8, endByte: 14 });
    expect(cmd.args[2]?.text).toBe("./logs/app.log");
  });

  it("${VAR} inside concatenation: echo ${HOME}/x", () => {
    const result = parseBash("echo ${HOME}/x");
    const arg = firstCommand(result).args[0];
    expect(arg?.kind).toBe("concatenation");
    expect(arg?.parts?.[0]?.kind).toBe("variable");
    expect(arg?.parts?.[0]?.variableName).toBe("HOME");
    expect(arg?.parts?.[1]?.text).toBe("/x");
  });

  it("$VAR/file.txt is a concatenation, not a plain word (SF-U-07)", () => {
    const result = parseBash(fixtureCommand("SF-U-07"));
    const arg = firstCommand(result).args[0];
    expect(arg?.kind).toBe("concatenation");
    expect(arg?.parts?.[0]?.variableName).toBe("UNSET_VAR");
  });

  it("special variables keep their name: echo $?", () => {
    const result = parseBash("echo $? $# $@");
    const cmd = firstCommand(result);
    expect(cmd.args.map((a) => a.variableName)).toEqual(["?", "#", "@"]);
  });

  it("${VAR:-default} records hasDefault", () => {
    const result = parseBash("echo ${VAR:-def}");
    expect(firstCommand(result).args[0]?.variableName).toBe("VAR");
    expect(firstCommand(result).args[0]?.hasDefault).toBe(true);
    expect(parseBash("echo ${VAR}").commands[0]?.args[0]?.hasDefault).toBe(false);
  });

  it("double-quoted string exposes inner expansions: echo \"a $VAR b\"", () => {
    const result = parseBash('echo "a $VAR b"');
    const arg = firstCommand(result).args[0];
    expect(arg?.kind).toBe("string");
    expect(arg?.text).toBe('"a $VAR b"');
    expect(arg?.expansions?.map((e) => e.variableName)).toEqual(["VAR"]);
  });

  it("single-quoted string exposes no expansions", () => {
    const result = parseBash("echo 'a $VAR b'");
    const arg = firstCommand(result).args[0];
    expect(arg?.kind).toBe("string");
    expect(arg?.expansions).toBeUndefined();
  });

  it("single-quoted string is verbatim (T013-FIX-01, P0-01)", () => {
    const arg = firstCommand(parseBash("echo 'a $VAR b'")).args[0];
    expect(arg?.verbatim).toBe(true);
  });

  it("double-quoted string is not verbatim and keeps its expansions (T013-FIX-01)", () => {
    const arg = firstCommand(parseBash('echo "a $VAR b"')).args[0];
    expect(arg?.kind).toBe("string");
    expect(arg?.verbatim).toBeUndefined();
    expect(arg?.expansions?.map((e) => e.variableName)).toEqual(["VAR"]);
  });

  it("concatenation of only single-quoted parts is verbatim (T013-FIX-01)", () => {
    const result = parseBash("echo 'a''b'");
    const arg = firstCommand(result).args[0];
    expect(arg?.kind).toBe("concatenation");
    expect(arg?.verbatim).toBe(true);
  });

  it("mixed concatenation is not verbatim, but its single-quoted part is (T013-FIX-01)", () => {
    const result = parseBash("echo '$D'/x");
    const arg = firstCommand(result).args[0];
    expect(arg?.kind).toBe("concatenation");
    expect(arg?.verbatim).toBeUndefined();
    expect(arg?.parts?.[0]?.verbatim).toBe(true);
    expect(arg?.parts?.[1]?.verbatim).toBeUndefined();
  });
});

describe("parseBash: dynamic constructs are explicit dynamic events", () => {
  it("SF-U-01 $(...): dollar-paren substitution, span 5–24", () => {
    const result = parseBash(fixtureCommand("SF-U-01"));
    expect(result.dynamics).toHaveLength(1);
    expect(result.dynamics[0]?.dynamicKind).toBe("command_substitution");
    expect(result.dynamics[0]?.syntax).toBe("dollar-paren");
    expect(result.dynamics[0]?.span).toMatchObject({ startByte: 5, endByte: 24 });
    // The inner `cat ./secret.txt` is NOT a command event.
    expect(result.commands.map((c) => c.name)).toEqual(["echo"]);
  });

  it("SF-U-02 backquotes: span 5–11, syntax backquote", () => {
    const result = parseBash(fixtureCommand("SF-U-02"));
    expect(result.dynamics).toHaveLength(1);
    expect(result.dynamics[0]?.dynamicKind).toBe("command_substitution");
    expect(result.dynamics[0]?.syntax).toBe("backquote");
    expect(result.dynamics[0]?.span).toMatchObject({ startByte: 5, endByte: 11 });
    expect(result.commands.map((c) => c.name)).toEqual(["echo"]);
  });

  it("process substitution: diff <(sort a.txt) <(sort b.txt)", () => {
    const result = parseBash("diff <(sort a.txt) <(sort b.txt)");
    expect(result.commands.map((c) => c.name)).toEqual(["diff"]);
    expect(result.dynamics).toHaveLength(2);
    expect(result.dynamics.map((d) => d.dynamicKind)).toEqual([
      "process_substitution",
      "process_substitution",
    ]);
    expect(result.dynamics[0]?.span).toMatchObject({ startByte: 5, endByte: 18 });
    expect(result.dynamics[1]?.span).toMatchObject({ startByte: 19, endByte: 32 });
    // Inner `sort` commands are not command events.
    expect(result.commands).toHaveLength(1);
  });

  it("SF-U-03 eval: dynamic span is the code args only, 5–19", () => {
    const result = parseBash(fixtureCommand("SF-U-03"));
    expect(result.dynamics).toHaveLength(1);
    expect(result.dynamics[0]?.dynamicKind).toBe("eval");
    expect(result.dynamics[0]?.span).toMatchObject({ startByte: 5, endByte: 19 });
    expect(result.dynamics[0]?.text).toBe('"rm -rf ./tmp"');
  });

  it("SF-U-04 node -e and SF-U-05 bash -c: interpreter_code spans", () => {
    const u04 = parseBash(fixtureCommand("SF-U-04"));
    expect(u04.dynamics).toHaveLength(1);
    expect(u04.dynamics[0]?.dynamicKind).toBe("interpreter_code");
    expect(u04.dynamics[0]?.interpreter).toBe("node");
    expect(u04.dynamics[0]?.flag).toBe("-e");
    expect(u04.dynamics[0]?.span).toMatchObject({ startByte: 5, endByte: 24 });

    const u05 = parseBash(fixtureCommand("SF-U-05"));
    expect(u05.dynamics).toHaveLength(1);
    expect(u05.dynamics[0]?.interpreter).toBe("bash");
    expect(u05.dynamics[0]?.flag).toBe("-c");
    expect(u05.dynamics[0]?.span).toMatchObject({ startByte: 5, endByte: 21 });
  });

  it('sh -c "ls" is interpreter_code too', () => {
    const result = parseBash('sh -c "ls"');
    expect(result.dynamics).toHaveLength(1);
    expect(result.dynamics[0]?.dynamicKind).toBe("interpreter_code");
    expect(result.dynamics[0]?.interpreter).toBe("sh");
  });

  it("SF-U-15 python3 -c \"$(...)\": both dynamics, oracle spans", () => {
    const result = parseBash(fixtureCommand("SF-U-15"));
    expect(result.dynamics).toHaveLength(2);
    const [code, subst] = result.dynamics;
    expect(code?.dynamicKind).toBe("interpreter_code");
    expect(code?.span).toMatchObject({ startByte: 8, endByte: 28 });
    expect(subst?.dynamicKind).toBe("command_substitution");
    expect(subst?.span).toMatchObject({ startByte: 12, endByte: 27 });
  });

  it("SF-U-16 piped python3 -c: pipeline plus interpreter_code 25–40", () => {
    const result = parseBash(fixtureCommand("SF-U-16"));
    expect(result.commands.map((c) => c.name)).toEqual(["cat", "python3"]);
    expect(result.operators.map((o) => o.operator)).toEqual(["|"]);
    expect(result.dynamics).toHaveLength(1);
    expect(result.dynamics[0]?.dynamicKind).toBe("interpreter_code");
    expect(result.dynamics[0]?.span).toMatchObject({ startByte: 25, endByte: 40 });
  });

  it("interpreter flag with no code argument is still dynamic", () => {
    const result = parseBash("python3 -c");
    expect(result.dynamics).toHaveLength(1);
    expect(result.dynamics[0]?.dynamicKind).toBe("interpreter_code");
    expect(result.dynamics[0]?.span).toMatchObject({ startByte: 8, endByte: 10 });
  });
});

describe("parseBash: unmodelled nodes become unknown events, never dropped", () => {
  it("if statement: one unknown event, no inner command events", () => {
    const result = parseBash("if true; then echo x; fi");
    expect(result.unknowns).toHaveLength(1);
    expect(result.unknowns[0]?.nodeType).toBe("if_statement");
    expect(result.unknowns[0]?.span).toMatchObject({ startByte: 0, endByte: 24 });
    expect(result.commands).toEqual([]);
  });

  it("for statement is unknown", () => {
    const result = parseBash("for i in x; do echo $i; done");
    expect(result.unknowns.map((u) => u.nodeType)).toEqual(["for_statement"]);
    expect(result.commands).toEqual([]);
  });

  it("subshell is unknown; inner echo is not a top-level command", () => {
    const result = parseBash("(echo hi)");
    expect(result.unknowns.map((u) => u.nodeType)).toEqual(["subshell"]);
    expect(result.commands).toEqual([]);
  });

  it("arithmetic expansion is an unknown argument", () => {
    const result = parseBash("echo $((1+2))");
    expect(result.unknowns.map((u) => u.nodeType)).toEqual(["arithmetic_expansion"]);
    expect(firstCommand(result).args[0]?.kind).toBe("unknown");
  });

  it("a bare comment is an unknown event", () => {
    const result = parseBash("# just a comment");
    expect(result.unknowns.map((u) => u.nodeType)).toEqual(["comment"]);
    expect(result.commands).toEqual([]);
  });

  it("background & is exposed as an operator, not dropped", () => {
    const result = parseBash("echo hi &");
    expect(result.commands.map((c) => c.name)).toEqual(["echo"]);
    expect(result.operators.map((o) => o.operator)).toEqual(["&"]);
  });
});

describe("parseBash: parse errors are retained, never treated as success", () => {
  it("SF-U-11 echo \"unclosed: hasError, ERROR node span 5–14", () => {
    const result = parseBash(fixtureCommand("SF-U-11"));
    expect(result.hasError).toBe(true);
    expect(result.parseErrors.length).toBeGreaterThan(0);
    const error = result.parseErrors.find((e) => e.nodeType === "ERROR");
    expect(error).toBeDefined();
    expect(error?.missing).toBe(false);
    expect(error?.span).toMatchObject({ startByte: 5, endByte: 14 });
    expect(result.rootSpan).toMatchObject({ startByte: 0, endByte: 14 });
    // The recovered `echo` command is still visible, but hasError is
    // the signal downstream must use: this is NOT a successful parse.
    expect(result.events.some((e) => e.kind === "parse_error")).toBe(true);
  });

  it("dangling pipe: echo a | yields a MISSING node", () => {
    const result = parseBash("echo a |");
    expect(result.hasError).toBe(true);
    expect(result.parseErrors.some((e) => e.missing)).toBe(true);
    expect(result.parseErrors.filter((e) => e.missing)[0]?.span).toMatchObject({
      startByte: 8,
      endByte: 8,
    });
  });

  it("empty input parses cleanly with no events", () => {
    const result = parseBash("");
    expect(result.hasError).toBe(false);
    expect(result.events).toEqual([]);
    expect(result.rootSpan).toMatchObject({ startByte: 0, endByte: 0 });
  });

  it("whitespace-only input parses cleanly with no events", () => {
    expect(parseBash("   ").events).toEqual([]);
  });
});

describe("parseBash: non-ASCII spans are UTF-8 byte offsets (T013-FIX-02)", () => {
  /** Slice with a byte span; the span must round-trip to the token. */
  function byteSlice(command: string, span: { startByte: number; endByte: number }): string {
    return Buffer.from(command, "utf8")
      .subarray(span.startByte, span.endByte)
      .toString("utf8");
  }

  it("cat café.txt: é is 2 bytes, the target is whole (P0-02)", () => {
    const command = "cat café.txt";
    expect(Buffer.byteLength(command, "utf8")).toBe(13);
    const result = parseBash(command);
    const cmd = firstCommand(result);
    expect(cmd.text).toBe(command);
    expect(cmd.span).toMatchObject({ startByte: 0, endByte: 13, startColumn: 0, endColumn: 13 });
    expect(cmd.nameSpan).toMatchObject({ startByte: 0, endByte: 3 });
    expect(cmd.args).toHaveLength(1);
    const arg = cmd.args[0];
    expect(arg?.text).toBe("café.txt");
    expect(arg?.span).toMatchObject({ startByte: 4, endByte: 13, startColumn: 4, endColumn: 13 });
    expect(byteSlice(command, arg?.span as { startByte: number; endByte: number })).toBe("café.txt");
  });

  it("cat 😀.txt: the emoji is one surrogate pair / 4 bytes (P0-02)", () => {
    const command = "cat 😀.txt";
    expect(command.length).toBe(10); // UTF-16 code units
    expect(Buffer.byteLength(command, "utf8")).toBe(12);
    const result = parseBash(command);
    const arg = firstCommand(result).args[0];
    expect(arg?.text).toBe("😀.txt");
    expect(arg?.span).toMatchObject({ startByte: 4, endByte: 12, startColumn: 4, endColumn: 12 });
    expect(byteSlice(command, arg?.span as { startByte: number; endByte: number })).toBe("😀.txt");
  });

  it("cat 文件.txt && cat ./b.txt: CJK target whole, second command not displaced (P0-02)", () => {
    const command = "cat 文件.txt && cat ./b.txt";
    expect(command.length).toBe(25); // UTF-16 code units
    expect(Buffer.byteLength(command, "utf8")).toBe(29);
    const result = parseBash(command);
    expect(result.commands.map((c) => c.name)).toEqual(["cat", "cat"]);
    expect(result.unknowns).toHaveLength(0);
    const [first, second] = result.commands;
    expect(first?.args[0]?.text).toBe("文件.txt");
    expect(first?.args[0]?.span).toMatchObject({ startByte: 4, endByte: 14 });
    expect(result.operators.map((o) => o.operator)).toEqual(["&&"]);
    expect(result.operators[0]?.span).toMatchObject({ startByte: 15, endByte: 17 });
    expect(second?.nameSpan).toMatchObject({ startByte: 18, endByte: 21 });
    expect(second?.name).toBe("cat");
    expect(second?.args[0]?.text).toBe("./b.txt");
    expect(second?.args[0]?.span).toMatchObject({ startByte: 22, endByte: 29 });
    expect(second?.text).toBe("cat ./b.txt");
  });

  it("multi-line: columns after a non-ASCII line are byte columns of that line (P0-02)", () => {
    const command = "cat café.txt\ncat ./b.txt";
    const result = parseBash(command);
    expect(result.commands).toHaveLength(2);
    const second = result.commands[1] as BashCommandEvent;
    expect(second.nameSpan).toMatchObject({
      startByte: 14,
      endByte: 17,
      startRow: 1,
      startColumn: 0,
      endRow: 1,
      endColumn: 3,
    });
    expect(second.args[0]?.text).toBe("./b.txt");
    expect(second.args[0]?.span).toMatchObject({
      startByte: 18,
      endByte: 25,
      startRow: 1,
      startColumn: 4,
      endRow: 1,
      endColumn: 11,
    });
  });
});

describe("parseBash: line continuations, negation, bare substitution (T013-FIX-11)", () => {
  it("cat foo\\<LF>bar.txt: one logical word foobar.txt, span covers both halves (P1-01)", () => {
    const command = "cat foo\\\nbar.txt";
    const result = parseBash(command);
    const cmd = firstCommand(result);
    expect(cmd.name).toBe("cat");
    expect(cmd.args).toHaveLength(1);
    const arg = cmd.args[0];
    expect(arg?.text).toBe("foobar.txt");
    expect(arg?.span).toMatchObject({
      startByte: 4,
      endByte: 16,
      startRow: 0,
      startColumn: 4,
      endRow: 1,
      endColumn: 7,
    });
    expect(result.unknowns).toHaveLength(0);
  });

  it("multiple continuations fold pairwise: foo\\<LF>ba\\<LF>r.txt is one word (P1-01)", () => {
    const command = "cat foo\\\nba\\\nr.txt";
    const result = parseBash(command);
    const arg = firstCommand(result).args[0];
    expect(arg?.text).toBe("foobar.txt");
    expect(arg?.span).toMatchObject({ startByte: 4, endByte: 18, endRow: 2, endColumn: 5 });
  });

  it("a space after the continuation still splits: foo\\<LF> bar.txt stays two words (P1-01)", () => {
    const command = "cat foo\\\n bar.txt";
    const result = parseBash(command);
    expect(firstCommand(result).args.map((a) => a.text)).toEqual(["foo", "bar.txt"]);
  });

  it("a split command name folds back: ca\\<LF>t ./x is cat ./x (P1-01)", () => {
    const command = "ca\\\nt ./x";
    const result = parseBash(command);
    const cmd = firstCommand(result);
    expect(cmd.name).toBe("cat");
    expect(cmd.nameSpan).toMatchObject({
      startByte: 0,
      endByte: 5,
      startRow: 0,
      startColumn: 0,
      endRow: 1,
      endColumn: 1,
    });
    expect(cmd.args.map((a) => a.text)).toEqual(["./x"]);
  });

  it("$(...) as the whole statement: name is null, one COMMAND_SUBSTITUTION dynamic (P2-05)", () => {
    const command = "$(rm -rf ./x)";
    const result = parseBash(command);
    expect(result.hasError).toBe(false);
    expect(result.commands).toHaveLength(1);
    expect(firstCommand(result).name).toBeNull();
    expect(result.dynamics).toHaveLength(1);
    expect(result.dynamics[0]?.dynamicKind).toBe("command_substitution");
    expect(result.dynamics[0]?.syntax).toBe("dollar-paren");
    expect(result.dynamics[0]?.span).toMatchObject({ startByte: 0, endByte: 13 });
    expect(result.unknowns).toHaveLength(0);
  });

  it("! cat ./a.txt: a ! operator event plus a plain command event (P2-08)", () => {
    const command = "! cat ./a.txt";
    const result = parseBash(command);
    expect(result.operators).toHaveLength(1);
    expect(result.operators[0]?.operator).toBe("!");
    expect(result.operators[0]?.span).toMatchObject({ startByte: 0, endByte: 1 });
    expect(result.commands).toHaveLength(1);
    const cmd = firstCommand(result);
    expect(cmd.name).toBe("cat");
    // T013-FIX-11-FIX1 (F-04): the `negated` flag was deleted — the
    // `!` operator event above is the only record of the negation.
    expect(cmd).not.toHaveProperty("negated");
    expect(cmd.args.map((a) => a.text)).toEqual(["./a.txt"]);
    expect(result.unknowns).toHaveLength(0);
  });

  it("! cd /tmp; cat ./x: the ! applies to the cd only; the ; and cat are plain (P1-04)", () => {
    const command = "! cd /tmp; cat ./x";
    const result = parseBash(command);
    expect(result.operators.map((o) => o.operator)).toEqual(["!", ";"]);
    expect(result.commands.map((c) => c.name)).toEqual(["cd", "cat"]);
    // T013-FIX-11-FIX1 (F-04): no `negated` flag on either command;
    // the single `!` operator event at 0-1 is the whole record.
    expect(result.commands[0]).not.toHaveProperty("negated");
    expect(result.commands[1]).not.toHaveProperty("negated");
    expect(result.unknowns).toHaveLength(0);
  });

  it("negation does not leak across a pipe: ! cat a | wc negates only cat (P1-04)", () => {
    const command = "! cat ./a.txt | wc -l";
    const result = parseBash(command);
    expect(result.commands.map((c) => c.name)).toEqual(["cat", "wc"]);
    expect(result.commands[0]).not.toHaveProperty("negated");
    expect(result.commands[1]).not.toHaveProperty("negated");
    expect(result.operators.map((o) => o.operator)).toEqual(["!", "|"]);
  });

  it("cd /tmp && ! cd /sub: the ! operator event sits between && and the cd (T013-FIX-11-FIX1, F-01)", () => {
    // Both downstream layers judge `! cd` from the operator events
    // in source order, so the parser must emit `&&`, then `!`, then
    // the cd command — the `!` must not swallow the `&&`.
    const command = "cd /tmp && ! cd /sub; cat ./x";
    const result = parseBash(command);
    expect(result.operators.map((o) => o.operator)).toEqual(["&&", "!", ";"]);
    expect(result.commands.map((c) => c.name)).toEqual(["cd", "cd", "cat"]);
    expect(result.unknowns).toHaveLength(0);
  });
});

describe("parseBash: input limits and determinism", () => {
  it("rejects commands over the 64 KiB limit", () => {
    expect(() => parseBash(`echo ${"x".repeat(64 * 1024)}`)).toThrow(RangeError);
  });

  it("accepts a command at exactly the 64 KiB limit", () => {
    const cmd = `echo ${"x".repeat(64 * 1024 - 5)}`;
    expect(Buffer.byteLength(cmd, "utf8")).toBe(64 * 1024);
    expect(parseBash(cmd).hasError).toBe(false);
  });

  it("rejects non-string input", () => {
    // @ts-expect-error runtime guard check
    expect(() => parseBash(42)).toThrow(TypeError);
  });

  it("is deterministic: same input, same events", () => {
    const cmd = fixtureCommand("SF-B-13");
    expect(parseBash(cmd)).toEqual(parseBash(cmd));
  });
});
