// P036 T004 — PowerShell AST parser adapter tests.
//
// Static parsing only: fixture commands are read from
// fixtures/commands/*.json and fed to the parser as strings.
// Nothing here is executed, no child process is started, and no
// environment variable is read.
//
// Fixture expectations come from fixtures/ORACLE_INDEX.md (T002):
// SF-P-01..20 are the supported PowerShell subset, SF-U-12 is the
// PARSE_ERROR sample (unclosed script block), SF-U-13
// (Invoke-Expression), SF-U-14 (-EncodedCommand) and SF-U-18
// (`& $cmd`) are dynamic samples that must be explicitly flagged.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  commandNames,
  findEvents,
  hasDynamicOrUnmodeled,
  parsePowershell,
  type PwshEvent,
  type PwshParseResult,
} from "../../src/parsers/powershell.js";

function loadFixtureCommand(id: string): string {
  const file = join(process.cwd(), "fixtures", "commands", `${id}.json`);
  const parsed = JSON.parse(readFileSync(file, "utf8")) as {
    command: string;
  };
  return parsed.command;
}

/** Slice the command text with a byte span (fixtures are ASCII). */
function sliceSpan(command: string, event: PwshEvent): string {
  return Buffer.from(command, "utf8")
    .subarray(event.span.startByte, event.span.endByte)
    .toString("utf8");
}

/** Every event's span must slice back to exactly its own text. */
function expectSpansSlice(result: PwshParseResult): void {
  for (const event of result.events) {
    expect(sliceSpan(result.source, event)).toBe(event.text);
    expect(event.span.startByte).toBeLessThanOrEqual(event.span.endByte);
    expect(event.span.endByte).toBeLessThanOrEqual(
      Buffer.byteLength(result.source, "utf8"),
    );
  }
}

/** Expected first (or only) command name per supported fixture. */
const SUPPORTED_COMMANDS: Record<string, string[]> = {
  "SF-P-01": ["Get-Content"],
  "SF-P-02": ["Remove-Item"],
  "SF-P-03": ["Invoke-WebRequest"],
  "SF-P-04": ["Start-Process"],
  "SF-P-05": ["Set-Content"],
  "SF-P-06": ["Add-Content"],
  "SF-P-07": ["Get-ChildItem"],
  "SF-P-08": ["Copy-Item"],
  "SF-P-09": ["Move-Item"],
  "SF-P-10": ["New-Item"],
  "SF-P-11": ["Get-Content", "Out-File"],
  "SF-P-12": ["Test-Path"],
  "SF-P-13": ["Get-Content"],
  "SF-P-14": ["Set-Location", "Get-Content"],
  "SF-P-15": ["Invoke-RestMethod"],
  "SF-P-16": ["Remove-Item"],
  "SF-P-17": ["Get-ChildItem", "Export-Csv"],
  "SF-P-18": ["Get-Location"],
  "SF-P-19": ["git"],
  "SF-P-20": ["Copy-Item"],
};

const SUPPORTED_IDS = Object.keys(SUPPORTED_COMMANDS);

describe("powershell parser (tree-sitter-pwsh)", () => {
  it.each(SUPPORTED_IDS)(
    "%s parses: root is program, no error, no silent unmodeled node",
    async (id) => {
      const command = loadFixtureCommand(id);
      const result = await parsePowershell(command);

      expect(result.shell).toBe("pwsh");
      expect(result.rootType).toBe("program");
      expect(result.hasError).toBe(false);
      expect(result.isParseError).toBe(false);
      expect(result.errors).toEqual([]);
      expect(findEvents(result, "error")).toEqual([]);
      // Nothing in a supported fixture may be dynamic or unmodeled:
      // an unmodelled node must surface, never be swallowed.
      expect(hasDynamicOrUnmodeled(result)).toBe(false);
      expectSpansSlice(result);
    },
  );

  it.each(SUPPORTED_IDS)(
    "%s exposes its command name(s) with a correct span",
    async (id) => {
      const command = loadFixtureCommand(id);
      const result = await parsePowershell(command);
      const names = commandNames(result);
      expect(names).toEqual(SUPPORTED_COMMANDS[id]);
      const nameEvents = findEvents(result, "command-name");
      expect(nameEvents).toHaveLength(SUPPORTED_COMMANDS[id]!.length);
      for (const [i, event] of nameEvents.entries()) {
        expect(event.text).toBe(SUPPORTED_COMMANDS[id]![i]);
        expect(event.dynamic).toBe(false);
        expect(event.unmodeled).toBe(false);
      }
    },
  );

  it("SF-P-11 / SF-P-17: pipelines expose both commands and the | operator", async () => {
    for (const id of ["SF-P-11", "SF-P-17"]) {
      const result = await parsePowershell(loadFixtureCommand(id));
      expect(findEvents(result, "pipeline")).toHaveLength(1);
      expect(commandNames(result)).toEqual(SUPPORTED_COMMANDS[id]);
      const pipes = findEvents(result, "operator").filter(
        (event) => event.detail.operator === "|",
      );
      expect(pipes).toHaveLength(1);
      expect(pipes[0]!.text).toBe("|");
    }
  });

  it("SF-P-13: variable $FilePath and > redirection keep their spans", async () => {
    const command = loadFixtureCommand("SF-P-13");
    const result = await parsePowershell(command);
    const variables = findEvents(result, "variable");
    expect(variables).toHaveLength(1);
    expect(variables[0]!.text).toBe("$FilePath");
    expect(variables[0]!.detail).toEqual({
      name: "FilePath",
      variableKind: "plain",
    });
    expect(sliceSpan(command, variables[0]!)).toBe("$FilePath");

    const redirections = findEvents(result, "redirection");
    expect(redirections).toHaveLength(1);
    expect(redirections[0]!.detail.operator).toBe(">");
    expect(redirections[0]!.detail.target).toBe(".\\copy.csv");
    expect(sliceSpan(command, redirections[0]!)).toBe("> .\\copy.csv");
  });

  it("SF-P-14: ';' separates two statements with an operator event", async () => {
    const result = await parsePowershell(loadFixtureCommand("SF-P-14"));
    expect(commandNames(result)).toEqual(["Set-Location", "Get-Content"]);
    const separators = findEvents(result, "operator").filter(
      (event) => event.detail.operator === ";",
    );
    expect(separators).toHaveLength(1);
    expect(separators[0]!.text).toBe(";");
  });

  it("SF-P-03 / SF-P-15: URL and path arguments are exposed verbatim as arguments", async () => {
    const result = await parsePowershell(loadFixtureCommand("SF-P-03"));
    const args = findEvents(result, "argument").map((event) => event.text);
    expect(args).toContain("https://example.test/a");
    expect(args).toContain(".\\a.zip");
    // No path semantics are guessed here: the token is exposed as-is.
    expect(findEvents(result, "argument")[0]!.grammarType).toBe(
      "generic_token",
    );
  });

  it("SF-P-05 / SF-P-10: named parameters keep name and span", async () => {
    const result = await parsePowershell(loadFixtureCommand("SF-P-05"));
    const params = findEvents(result, "parameter").map(
      (event) => event.detail.name,
    );
    expect(params).toEqual(["-Path", "-Value"]);
    const result10 = await parsePowershell(loadFixtureCommand("SF-P-10"));
    expect(
      findEvents(result10, "parameter").map(
        (event) => event.detail.name,
      ),
    ).toEqual(["-ItemType", "-Path"]);
  });

  it("SF-P-02 / SF-P-16: switch parameters (-Force, -Recurse) are parameters, not arguments", async () => {
    const result = await parsePowershell(loadFixtureCommand("SF-P-02"));
    expect(
      findEvents(result, "parameter").map((event) => event.text),
    ).toEqual(["-Force"]);
    const result16 = await parsePowershell(loadFixtureCommand("SF-P-16"));
    expect(
      findEvents(result16, "parameter").map((event) => event.text),
    ).toEqual(["-Recurse", "-Force"]);
  });
});

describe("powershell parser: redirections", () => {
  it.each([
    ["Get-Content .\\a.txt > .\\out.txt", ">", ".\\out.txt"],
    ["Get-Content .\\a.txt >> .\\out.txt", ">>", ".\\out.txt"],
    ["Get-Content .\\a.txt 2> .\\err.txt", "2>", ".\\err.txt"],
  ])("%s exposes operator %s with target %s", async (command, op, target) => {
    const result = await parsePowershell(command);
    expect(result.hasError).toBe(false);
    const redirections = findEvents(result, "redirection");
    expect(redirections).toHaveLength(1);
    expect(redirections[0]!.detail.operator).toBe(op);
    expect(redirections[0]!.detail.target).toBe(target);
  });

  it("2>&1 is a merging redirection, not a file target", async () => {
    const result = await parsePowershell("Get-Content .\\a.txt 2>&1");
    expect(result.hasError).toBe(false);
    const redirections = findEvents(result, "redirection");
    expect(redirections).toHaveLength(1);
    expect(redirections[0]!.detail.operator).toBe("2>&1");
    expect(redirections[0]!.detail.target).toBe("");
    expect(redirections[0]!.grammarType).toBe("redirection");
  });

  it("redirection before a pipe keeps both the redirection and the pipe", async () => {
    const result = await parsePowershell(
      "Get-Content .\\a.txt 2>&1 | Out-File .\\b.txt",
    );
    expect(findEvents(result, "redirection")).toHaveLength(1);
    expect(
      findEvents(result, "operator").filter(
        (event) => event.detail.operator === "|",
      ),
    ).toHaveLength(1);
    expect(commandNames(result)).toEqual(["Get-Content", "Out-File"]);
  });
});

describe("powershell parser: variables", () => {
  it.each([
    ["Get-Content $FilePath", "$FilePath", "FilePath", "plain"],
    ["Write-Host $env:USERPROFILE", "$env:USERPROFILE", "env:USERPROFILE", "env"],
    ["Get-ChildItem | Where-Object { $_.Name -eq \"x\" }", "$_", "_", "automatic"],
  ])("%s exposes variable %s (%s)", async (command, text, name, kind) => {
    const result = await parsePowershell(command);
    expect(result.hasError).toBe(false);
    const variables = findEvents(result, "variable").filter(
      (event) => event.text === text,
    );
    expect(variables.length).toBeGreaterThanOrEqual(1);
    expect(variables[0]!.detail.name).toBe(name);
    expect(variables[0]!.detail.variableKind).toBe(kind);
    expect(variables[0]!.dynamic).toBe(false);
    expect(variables[0]!.unmodeled).toBe(false);
  });

  it("SF-U-17: $env:USERPROFILE inside a path keeps the env variable node", async () => {
    const command = loadFixtureCommand("SF-U-17");
    const result = await parsePowershell(command);
    expect(result.hasError).toBe(false);
    const variables = findEvents(result, "variable");
    expect(variables).toHaveLength(1);
    expect(variables[0]!.text).toBe("$env:USERPROFILE");
    expect(variables[0]!.detail.variableKind).toBe("env");
    expect(commandNames(result)).toEqual(["Remove-Item"]);
  });
});

describe("powershell parser: splatting (T013-FIX-13, P1-03)", () => {
  it.each([["@files", "files"], ["@args", "args"], ["@PSBoundParameters", "PSBoundParameters"]])(
    "%s is splatting, not a plain variable",
    async (text, name) => {
      const result = await parsePowershell(`Get-Content ${text}`);
      expect(result.hasError).toBe(false);
      // No `variable` event: the rules layer would turn one into a
      // literal path token ("@files" as a known file).
      expect(
        findEvents(result, "variable").filter(
          (event) => event.text === text,
        ),
      ).toEqual([]);
      const markers = result.events.filter(
        (event) => event.text === text && event.reason === "splatting",
      );
      expect(markers.length).toBeGreaterThanOrEqual(1);
      for (const marker of markers) {
        expect(marker.dynamic).toBe(true);
        expect(marker.unmodeled).toBe(true);
      }
      const variableMarker = markers.find(
        (event) => event.grammarType === "variable",
      );
      expect(variableMarker).toBeDefined();
      expect(variableMarker!.detail.name).toBe(name);
      expect(variableMarker!.detail.variableKind).toBe("splatting");
      expect(variableMarker!.span.startByte).toBe(12);
      expect(variableMarker!.span.endByte).toBe(12 + text.length);
      // The wrapping unary_expression is flagged too, so it cannot
      // re-expose the same text as an `expression` token.
      expect(
        findEvents(result, "expression").filter(
          (event) => event.text === text,
        ),
      ).toEqual([]);
      expectSpansSlice(result);
    },
  );

  it("splatting-derived member access and element access are flagged, with no leaked tokens", async () => {
    for (const command of [
      "Get-Content @files.Count",
      "Get-Content @files[0]",
      "Get-Content @files[$i]",
      'Get-Content @files["x.txt"]',
    ]) {
      const result = await parsePowershell(command);
      expect(result.hasError).toBe(false);
      expect(
        result.events.filter((event) => event.reason === "splatting"),
      ).not.toEqual([]);
      // No event that the rules layer could turn into a path token
      // for the splatting construct or its parts: no "@files…"
      // expression token, and no leaked index / key token ("0",
      // "$i", "\"x.txt\"").
      expect(
        findEvents(result, "expression").filter((event) =>
          event.text.startsWith("@"),
        ),
      ).toEqual([]);
      expect(
        result.events.filter(
          (event) => event.text === "0" || event.text === "$i",
        ),
      ).toEqual([]);
      expect(
        findEvents(result, "string").filter(
          (event) => event.text === '"x.txt"',
        ),
      ).toEqual([]);
      expectSpansSlice(result);
    }
  });

  it("$files stays a plain variable (splatting changes nothing for $)", async () => {
    const result = await parsePowershell("Get-Content $files");
    expect(result.hasError).toBe(false);
    const variables = findEvents(result, "variable").filter(
      (event) => event.text === "$files",
    );
    expect(variables).toHaveLength(1);
    expect(variables[0]!.detail.name).toBe("files");
    expect(variables[0]!.detail.variableKind).toBe("plain");
    expect(variables[0]!.dynamic).toBe(false);
    expect(variables[0]!.unmodeled).toBe(false);
    expect(
      result.events.filter((event) => event.reason === "splatting"),
    ).toEqual([]);
  });

  it("quoted '@files' is a literal string, not splatting (FIX-01 verbatim path intact)", async () => {
    for (const command of [
      "Get-Content '@files'",
      'Get-Content "@files"',
    ]) {
      const result = await parsePowershell(command);
      expect(result.hasError).toBe(false);
      expect(
        result.events.filter((event) => event.reason === "splatting"),
      ).toEqual([]);
      // A double-quoted string yields two `string` events for the
      // same span (string_literal + expandable_string_literal); a
      // single-quoted one yields one. Either way there is a string
      // event for the quoted text and no variable event at all.
      expect(findEvents(result, "variable")).toEqual([]);
      expect(
        findEvents(result, "string").filter((event) =>
          event.text.includes("@files"),
        ).length,
      ).toBeGreaterThanOrEqual(1);
      expectSpansSlice(result);
    }
  });

  it("@(1,2) and @{a=1} are not splatting (array / hashtable literals)", async () => {
    for (const command of ["Get-Content @(1,2)", "Get-Content @{a=1}"]) {
      const result = await parsePowershell(command);
      expect(result.hasError).toBe(false);
      expect(
        result.events.filter((event) => event.reason === "splatting"),
      ).toEqual([]);
      expectSpansSlice(result);
    }
  });

  it("@@files and a bare @ stay parse errors (fail-closed)", async () => {
    for (const command of ["Get-Content @@files", "Get-Content @"]) {
      const result = await parsePowershell(command);
      expect(result.isParseError).toBe(true);
    }
  });
});

describe("powershell parser: operators and command lists", () => {
  it("&& and || are exposed as operators (grammar supports them)", async () => {
    for (const op of ["&&", "||"]) {
      const result = await parsePowershell(
        `Get-Content .\\a.txt ${op} Get-Content .\\b.txt`,
      );
      expect(result.hasError).toBe(false);
      expect(commandNames(result)).toEqual(["Get-Content", "Get-Content"]);
      const operators = findEvents(result, "operator").filter(
        (event) => event.detail.operator === op,
      );
      expect(operators).toHaveLength(1);
      expect(operators[0]!.text).toBe(op);
    }
  });

  it("& with a literal target is an invocation operator, not a dynamic call", async () => {
    const result = await parsePowershell('& "C:\\prog.exe" arg');
    expect(result.hasError).toBe(false);
    const operators = findEvents(result, "operator").filter(
      (event) => event.detail.operator === "&",
    );
    expect(operators).toHaveLength(1);
    const command = findEvents(result, "command")[0]!;
    expect(command.dynamic).toBe(false);
  });
});

describe("powershell parser: dynamic / unmodeled exposure", () => {
  it("SF-U-13 Invoke-Expression is flagged dynamic, not an ordinary command", async () => {
    const result = await parsePowershell(loadFixtureCommand("SF-U-13"));
    expect(result.hasError).toBe(false);
    const command = findEvents(result, "command")[0]!;
    expect(command.dynamic).toBe(true);
    expect(command.reason).toBe("invoke-expression");
    expect(commandNames(result)).toEqual(["Invoke-Expression"]);
  });

  it("iex alias is flagged the same way as Invoke-Expression", async () => {
    const result = await parsePowershell('iex "Get-Content .\\a.txt"');
    const command = findEvents(result, "command")[0]!;
    expect(command.dynamic).toBe(true);
    expect(command.reason).toBe("invoke-expression");
  });

  it("SF-U-14 -EncodedCommand is flagged dynamic on command and parameter", async () => {
    const result = await parsePowershell(loadFixtureCommand("SF-U-14"));
    expect(result.hasError).toBe(false);
    const command = findEvents(result, "command")[0]!;
    expect(command.dynamic).toBe(true);
    expect(command.reason).toBe("encoded-command");
    const param = findEvents(result, "parameter")[0]!;
    expect(param.dynamic).toBe(true);
    expect(param.reason).toBe("encoded-command");
  });

  it("SF-U-18 & $cmd is flagged as a dynamic invocation", async () => {
    const result = await parsePowershell(loadFixtureCommand("SF-U-18"));
    expect(result.hasError).toBe(false);
    const command = findEvents(result, "command")[0]!;
    expect(command.dynamic).toBe(true);
    expect(command.unmodeled).toBe(true);
    expect(command.reason).toBe("dynamic-invocation");
    const variables = findEvents(result, "variable");
    expect(variables.map((event) => event.text)).toContain("$cmd");
  });

  it("a closed ScriptBlock is exposed as an unmodeled dynamic script-block event", async () => {
    const result = await parsePowershell(
      'Get-ChildItem | Where-Object { $_.Name -eq "x" }',
    );
    expect(result.hasError).toBe(false);
    const blocks = findEvents(result, "script-block");
    expect(blocks.length).toBeGreaterThanOrEqual(1);
    expect(blocks[0]!.dynamic).toBe(true);
    expect(blocks[0]!.unmodeled).toBe(true);
    expect(blocks[0]!.reason).toBe("script-block-not-modelled");
    // The $_ inside the block is still exposed as a variable event.
    expect(
      findEvents(result, "variable").map((event) => event.text),
    ).toContain("$_");
  });

  it("$(...) sub-expression is flagged dynamic", async () => {
    const result = await parsePowershell("Get-Content $($x)");
    const expressions = result.events.filter(
      (event) => event.reason === "sub-expression-not-modelled",
    );
    expect(expressions).toHaveLength(1);
    expect(expressions[0]!.dynamic).toBe(true);
    expect(expressions[0]!.unmodeled).toBe(true);
  });

  it("an unknown command / alias is flagged unmodeled, not treated as known", async () => {
    const result = await parsePowershell("unknowncmd --flag .\\file.txt");
    expect(result.hasError).toBe(false);
    const command = findEvents(result, "command")[0]!;
    expect(command.dynamic).toBe(false);
    expect(command.unmodeled).toBe(true);
    expect(command.reason).toBe("unknown-command-or-alias");
  });

  it("assignment is flagged unmodeled, not a command", async () => {
    const result = await parsePowershell("$x = 1");
    expect(findEvents(result, "command")).toHaveLength(0);
    const assignments = findEvents(result, "assignment");
    expect(assignments.length).toBeGreaterThanOrEqual(1);
    expect(assignments[0]!.unmodeled).toBe(true);
    expect(assignments[0]!.reason).toBe("assignment-not-modelled");
  });
});

describe("powershell parser: parse errors", () => {
  it("SF-U-12 unclosed script block: hasError + ERROR node + isParseError", async () => {
    const command = loadFixtureCommand("SF-U-12");
    const result = await parsePowershell(command);
    expect(result.rootType).toBe("program");
    expect(result.hasError).toBe(true);
    expect(result.isParseError).toBe(true);
    expect(result.errors.length).toBeGreaterThan(0);
    const errorEvents = findEvents(result, "error");
    expect(errorEvents.length).toBeGreaterThan(0);
    expect(errorEvents[0]!.grammarType).toBe("ERROR");
    expect(errorEvents[0]!.unmodeled).toBe(true);
    expect(errorEvents[0]!.span.startByte).toBe(0);
    expect(errorEvents[0]!.span.endByte).toBe(
      Buffer.byteLength(command, "utf8"),
    );
  });

  it("unclosed double quote is a parse error with an ERROR node", async () => {
    const command = 'Get-Content "unclosed';
    const result = await parsePowershell(command);
    expect(result.hasError).toBe(true);
    expect(result.isParseError).toBe(true);
    expect(findEvents(result, "error").length).toBeGreaterThan(0);
  });

  it("unclosed sub-expression parenthesis is a parse error", async () => {
    const result = await parsePowershell("Get-Content $($x");
    expect(result.hasError).toBe(true);
    expect(findEvents(result, "error").length).toBeGreaterThan(0);
  });

  it("an empty command parses without error and yields no commands", async () => {
    const result = await parsePowershell("");
    expect(result.rootType).toBe("program");
    expect(result.hasError).toBe(false);
    expect(result.isParseError).toBe(false);
    expect(findEvents(result, "command")).toHaveLength(0);
  });
});

describe("powershell parser: non-ASCII spans are UTF-8 byte offsets (T013-FIX-02)", () => {
  it("Get-Content .\\café.txt: é is 2 bytes, the target is whole (P0-02)", async () => {
    const command = "Get-Content .\\café.txt";
    expect(Buffer.byteLength(command, "utf8")).toBe(23);
    const result = await parsePowershell(command);
    expectSpansSlice(result);
    const args = findEvents(result, "argument");
    expect(args).toHaveLength(1);
    expect(args[0]?.text).toBe(".\\café.txt");
    expect(args[0]?.span).toMatchObject({
      startByte: 12,
      endByte: 23,
      startColumn: 12,
      endColumn: 23,
    });
    // The review report's pre-fix span @12-22 was the bug: it sliced
    // "café.tx". The byte slice of the fixed span is the whole token.
    expect(sliceSpan(command, args[0] as PwshEvent)).toBe(".\\café.txt");
    const commands = findEvents(result, "command");
    expect(commands).toHaveLength(1);
    expect(commands[0]?.span).toMatchObject({ startByte: 0, endByte: 23 });
  });

  it("Get-Content .\\😀.txt: the emoji is one surrogate pair / 4 bytes (P0-02)", async () => {
    const command = "Get-Content .\\😀.txt";
    expect(command.length).toBe(20); // UTF-16 code units
    expect(Buffer.byteLength(command, "utf8")).toBe(22);
    const result = await parsePowershell(command);
    expectSpansSlice(result);
    const args = findEvents(result, "argument");
    expect(args).toHaveLength(1);
    expect(args[0]?.text).toBe(".\\😀.txt");
    expect(args[0]?.span).toMatchObject({ startByte: 12, endByte: 22 });
  });

  it("Get-Content .\\文件.txt; Get-Content .\\b.txt: CJK target whole, second command not displaced (P0-02)", async () => {
    const command = "Get-Content .\\文件.txt; Get-Content .\\b.txt";
    expect(Buffer.byteLength(command, "utf8")).toBe(45);
    const result = await parsePowershell(command);
    expectSpansSlice(result);
    expect(commandNames(result)).toEqual(["Get-Content", "Get-Content"]);
    const args = findEvents(result, "argument");
    expect(args.map((a) => a.text)).toEqual([".\\文件.txt", ".\\b.txt"]);
    expect(args[0]?.span).toMatchObject({ startByte: 12, endByte: 24 });
    expect(args[1]?.span).toMatchObject({ startByte: 38, endByte: 45 });
    const commands = findEvents(result, "command");
    expect(commands[1]?.span).toMatchObject({ startByte: 26, endByte: 45 });
    expect(commands[1]?.text).toBe("Get-Content .\\b.txt");
  });
});

describe("powershell parser: determinism and limits", () => {
  it("parsing the same input twice yields identical events", async () => {
    const command = loadFixtureCommand("SF-P-11");
    const first = await parsePowershell(command);
    const second = await parsePowershell(command);
    expect(second.events).toEqual(first.events);
    expect(second.errors).toEqual(first.errors);
    expect(second.hasError).toBe(first.hasError);
    expect(second.isParseError).toBe(first.isParseError);
  });

  it("a command over the 64 KiB limit is a parse error, not a crash", async () => {
    const command = `Get-Content ${"x".repeat(70 * 1024)}`;
    const result = await parsePowershell(command);
    expect(result.hasError).toBe(true);
    expect(result.isParseError).toBe(true);
    expect(result.errors[0]!.grammarType).toBe("ERROR");
  });

  it("rejects a non-string input", async () => {
    await expect(
      parsePowershell(42 as unknown as string),
    ).rejects.toThrow(TypeError);
  });
});
