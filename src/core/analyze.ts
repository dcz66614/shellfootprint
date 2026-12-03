/**
 * P036 ShellFootprint — core analysis entry point (T008).
 *
 * Source of truth: PROJECT_BOOK.md §6.4/§6.6/§7, IMPLEMENTATION_PLAN.md
 * §5. The single function CLI, HTTP API and UI share (book §7.3).
 *
 * `analyzeCommand` is asynchronous (ADR-001): the PowerShell parser
 * (`tree-sitter-pwsh`, ESM-only) loads via dynamic `import()`, so the
 * PowerShell rules are async and no synchronous entry point can drive
 * them. The report schema is unchanged by ADR-001.
 *
 * Dispatch:
 * - bash: `parseBash` + `applyBashRules` (both synchronous).
 * - pwsh: `analyzePowershell` (async; parses internally).
 *
 * Aggregation rules (fail-closed, enforced here — never trusted to
 * the engines):
 * - Effect order is the engine's order, never re-sorted: Bash emits
 *   non-EXEC, then EXEC, then UNKNOWN; PowerShell emits in source
 *   order. Re-sorting would contradict the frozen Oracle (e.g.
 *   SF-P-09 lists the Move-Item DELETE after the WRITE although both
 *   share a span).
 * - Effect ids are renumbered to `e1..eN` in that order (report.ts).
 *   The Bash engine needs a fixture id (`<id>-e<n>`); `AnalyzeInput`
 *   carries none, so aggregation calls it with a placeholder prefix
 *   and discards it — the placeholder never reaches a report.
 * - Status is derived by `deriveStatus` (report.ts): a parse error
 *   beats any unknown, any unknown beats COMPLETE. A PARSE_ERROR
 *   report carries no effects.
 * - The UNKNOWN mirror invariant is enforced by `enforceUnknownMirror`
 *   (report.ts): a missing counterpart is added, never dropped.
 *
 * Report `cwd` — the final static cwd, or null when indeterminate:
 * neither engine exposes its final cwd, so aggregation derives it
 * with the T005 state machine (`createCwdState` / `applyCd` /
 * `markCwdUnreliable` / `currentCwd`) by walking the parser events.
 * Only an unconditional, deterministic `cd` / `Set-Location` moves
 * it; a `cd` after `&&` / `||` (or `&` in Bash), a `cd` in a
 * pipeline, a dynamic target, or an `eval` / `Invoke-Expression` /
 * dynamic call makes it indeterminate until a later determinable
 * absolute `cd` resets it. A parse error also yields null: an
 * unrecoverable boundary cannot prove no `cd` ran.
 *
 * The engines apply the same conditional rule (T013-FIX-03), so
 * the two layers agree: a `cd` before `&&` (SF-B-16:
 * `cd ./subdir && cat ./notes.txt`) ran unconditionally, so both
 * the engine and the report claim the subdirectory — but a `cd`
 * *after* `&&` / `||` / `&` is conditional, so the engine marks
 * the cwd indeterminate (CONDITIONAL_CD) and the report's final
 * cwd is likewise null, and a backgrounded `cd` (`cd /tmp &`) is
 * not applied by either. Before T013-FIX-03 the engine resolved
 * later paths as if a conditional branch were taken while the
 * report claimed null — that asymmetry is closed for conditional,
 * backgrounded, and pipelined `cd`: for those shapes the report
 * now claims only what is unconditional, and the engine resolves
 * only what is unconditional. It is not closed for a `cd` hidden
 * inside an unmodelled construct (see the T013-FIX-03 residual
 * below), where the engine receives no command event at all.
 *
 * Known limitations (fail-closed direction, disclosed rather
 * than silently fixed):
 * - N-05: an uncalled function definition (`f() { cd ./sub; }`
 *   with no later call) still yields a null cwd. The scan sees
 *   the definition text only and does not check whether the
 *   function is ever invoked in the same scope, so it stays
 *   indeterminate rather than claiming the input cwd. Closing
 *   it needs a call-site scan and is out of scope for FIX3.
 * - T013-FIX-03 residual (review P2-01, parser layer, follow-up):
 *   a `cd` inside an unmodelled construct (`if` / `for` / brace
 *   group) emits no command event, so the engine cannot see it
 *   and still resolves later relative paths under the old cwd
 *   while the report's final cwd is null. Closing it needs
 *   parser changes and is out of scope here.
 *
 * Static analysis only: this module never executes the input
 * command, never starts a child process, never touches the network
 * or the real filesystem, and never reads `process.env` — variables
 * come only from `input.variables`.
 */

import { MAX_VARIABLES } from "./limits.js";
import {
  buildReport,
  wholeCommandSpan,
} from "./report.js";
import type { AnalysisReport, AnalyzeInput } from "./types.js";
import { parseBash, type BashArgument, type BashCommandEvent, type BashParseResult, type BashUnknownEvent } from "../parsers/bash.js";
import { applyBashRules } from "../rules/bash.js";
import {
  bashArgText,
  normalizeBashWord,
  resolveBashCommandName,
} from "./bashCommandName.js";
import { parsePowershell, DYNAMIC_REASONS, type PwshParseResult } from "../parsers/powershell.js";
import { analyzePowershell } from "../rules/powershell.js";
import {
  applyCd,
  createCwdState,
  currentCwd,
  markCwdUnreliable,
  normalizeAbsoluteCwd,
  type CwdState,
} from "../paths/resolve.js";
import { fixVariableBoundaries } from "../paths/variables.js";

/** Placeholder fixture id for the Bash engine; discarded by renumbering (see header). */
const BASH_FIXTURE_ID_PLACEHOLDER = "analyze";

function isRecord(value: unknown): value is Record<string, string> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateInput(input: AnalyzeInput): void {
  if (typeof input !== "object" || input === null) {
    throw new TypeError("analyzeCommand expects an AnalyzeInput object");
  }
  if (input.shell !== "bash" && input.shell !== "pwsh") {
    throw new TypeError(
      `analyzeCommand: unsupported shell ${JSON.stringify(input.shell)} (expected "bash" or "pwsh")`,
    );
  }
  if (input.platform !== "posix" && input.platform !== "windows") {
    throw new TypeError(
      `analyzeCommand: unsupported platform ${JSON.stringify(input.platform)} (expected "posix" or "windows")`,
    );
  }
  if (typeof input.command !== "string") {
    throw new TypeError("analyzeCommand expects a string command");
  }
  if (typeof input.cwd !== "string") {
    throw new TypeError("analyzeCommand expects a string cwd");
  }
  if (input.variables !== undefined) {
    if (!isRecord(input.variables)) {
      throw new TypeError("analyzeCommand expects variables to be a record of strings");
    }
    for (const [key, value] of Object.entries(input.variables)) {
      if (typeof value !== "string") {
        throw new TypeError(
          `analyzeCommand: variable ${JSON.stringify(key)} must be a string`,
        );
      }
    }
    if (Object.keys(input.variables).length > MAX_VARIABLES) {
      throw new RangeError(
        `analyzeCommand: variable snapshot exceeds the ${MAX_VARIABLES}-item limit`,
      );
    }
  }
}

/* ------------------------------------------------------------------ */
/* Final-cwd derivation (T005 state machine over parser events)        */
/* ------------------------------------------------------------------ */

/** True when `span` lies strictly inside any span in `opaque`. */
function strictlyInsideAny(
  span: { startByte: number; endByte: number },
  opaque: readonly { startByte: number; endByte: number }[],
): boolean {
  return opaque.some(
    (o) => span.startByte > o.startByte && span.endByte < o.endByte,
  );
}


function bashIsFlagText(text: string): boolean {
  return text.startsWith("-") && text.length > 1;
}

/**
 * Quoting provenance of a Bash path argument for `applyCd` (mirrors
 * `argPathInput` in the Bash rules layer, T013-FIX-01). `text` is the
 * de-quoted text (see {@link bashArgText}); `verbatim` is true when
 * the whole argument is single-quoted (or a concatenation of only
 * single-quoted parts); `quoted` is true when the whole argument is
 * double-quoted (or a concatenation of only double-quoted parts);
 * `hasLiteralDollar` is true when any single-quoted part contains a
 * `$` — that `$` is literal, so the cd target is unresolvable and
 * the final cwd is marked unreliable instead of moved to the falsely
 * expanded location.
 */
interface BashArgPathInput {
  text: string;
  verbatim: boolean;
  quoted: boolean;
  hasLiteralDollar: boolean;
}

function bashArgPathInput(arg: BashArgument): BashArgPathInput {
  if (arg.kind === "concatenation" && arg.parts !== undefined) {
    const parts = arg.parts;
    const partInputs = parts.map((p) => bashArgPathInput(p));
    return {
      // fixVariableBoundaries keeps `$D` + `x` from gluing into
      // `$Dx` (review P1-1; mirrors the rules layer's argPathInput).
      text: fixVariableBoundaries(partInputs).join(""),
      verbatim: parts.length > 0 && partInputs.every((pi) => pi.verbatim),
      quoted: parts.length > 0 && partInputs.every((pi) => pi.quoted),
      hasLiteralDollar: partInputs.some((pi) => pi.hasLiteralDollar),
    };
  }
  const isDoubleQuoted =
    arg.kind === "string" &&
    arg.verbatim !== true &&
    arg.text.length >= 2 &&
    arg.text.startsWith('"') &&
    arg.text.endsWith('"');
  return {
    text: bashArgText(arg),
    verbatim: arg.verbatim === true,
    quoted: isDoubleQuoted,
    hasLiteralDollar: arg.verbatim === true && arg.text.includes("$"),
  };
}

/** Node types whose `unknown` event provably runs in a subshell, never in the parent shell. */
const BASH_SUBSHELL_UNKNOWN_TYPES: ReadonlySet<string> = new Set([
  "subshell",
  "command_substitution",
  "process_substitution",
]);

/**
 * Node types whose `unknown` event may execute commands in the
 * current shell (FIX2, F-04/N-02). A bare nodeType-only rule ("any
 * such node makes the cwd indeterminate") would also null a
 * `cd`-free `if`/`while`/`for`/`case`/brace group, which the
 * rereview's probes require to keep the input cwd — so the nodeType
 * gates *which* constructs can run in this shell, and a normalised
 * command-position scan of the node's text decides whether one
 * actually may move the cwd (see `scanCurrentShellFragmentForCd`).
 * Types not listed here (subshell, command/process substitution,
 * `test_command`, `variable_assignment`, comments, heredocs) cannot
 * move the parent cwd and are never flagged.
 */
const BASH_CURRENT_SHELL_UNKNOWN_TYPES: ReadonlySet<string> = new Set([
  "if_statement",
  "function_definition",
  "while_statement", // tree-sitter-bash also uses this for `until`
  "for_statement", // also `select`
  "case_statement",
  "compound_statement", // `{ ...; }` brace groups (and `(( ... ))`, which the scan finds nothing in)
  // NOTE (T013-FIX-11): `negated_command` is deliberately NOT here.
  // The parser now recurses into it and emits a real command event,
  // so a `! cd ...` moves the cwd through the normal command path
  // instead of via this unknown-node scan; no `negated_command`
  // unknown event is ever produced anymore.
  // Ruling recorded in the FIX-11 commit: `!` only negates the exit
  // status, `cd` really runs in the current shell.
]);


/** True for the command words that may move the cwd in this shell. */
function isCwdMovingWord(norm: string): boolean {
  return norm === "cd" || norm === "eval" || norm === "source" || norm === ".";
}

/** Index just past the balanced closer whose opener is at `start` (depth counts from 0), or the end of the text. Quote- and backslash-aware. */
function skipBalanced(
  text: string,
  start: number,
  open: string,
  close: string,
): number {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let i = start;
  while (i < text.length) {
    const ch = text[i] as string;
    if (ch === "\\" && !inSingle) {
      i += 2;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      i += 1;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      i += 1;
      continue;
    }
    if (inSingle || inDouble) {
      i += 1;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return text.length;
}

type BashFragmentToken =
  | { type: "word"; raw: string; norm: string }
  | { type: "op"; value: string }
  | { type: "subst" } // `$(...)` / backquotes — contents run in a subshell
  | { type: "arith" }; // `((...))` / `$((...))` — arithmetic only

/**
 * Tokenise one unmodelled Bash fragment for the command-position
 * scan. Words keep their raw text and its normalised form;
 * `$(...)`, backquotes and `((...))` are consumed whole (their
 * contents cannot move the parent cwd); comments run to end of
 * line. Newlines are `op` tokens: in Bash a newline separates
 * commands, exactly like `;`.
 */
function tokenizeBashFragment(text: string): BashFragmentToken[] {
  const tokens: BashFragmentToken[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i] as string;
    if (ch === " " || ch === "\t" || ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === "\n") {
      tokens.push({ type: "op", value: "\n" });
      i += 1;
      continue;
    }
    if (
      ch === "#" &&
      (i === 0 || /[\s;|&()\n]/.test(text[i - 1] as string))
    ) {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "$" && text[i + 1] === "(") {
      const end = skipBalanced(text, i + 1, "(", ")");
      tokens.push(text[i + 2] === "(" ? { type: "arith" } : { type: "subst" });
      i = end;
      continue;
    }
    if (ch === "`") {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === "\\") {
          j += 2;
          continue;
        }
        if (text[j] === "`") break;
        j += 1;
      }
      tokens.push({ type: "subst" });
      i = j < text.length ? j + 1 : text.length;
      continue;
    }
    if (ch === "(" && text[i + 1] === "(") {
      i = skipBalanced(text, i, "(", ")");
      tokens.push({ type: "arith" });
      continue;
    }
    if (ch === "(" || ch === ")") {
      tokens.push({ type: "op", value: ch });
      i += 1;
      continue;
    }
    if (
      ch === "{" &&
      (i + 1 >= text.length || /[\s;\n]/.test(text[i + 1] as string))
    ) {
      tokens.push({ type: "op", value: "{" });
      i += 1;
      continue;
    }
    if (
      ch === "}" &&
      (i === 0 || /[\s;\n(]/.test(text[i - 1] as string))
    ) {
      tokens.push({ type: "op", value: "}" });
      i += 1;
      continue;
    }
    if (ch === ";") {
      if (text.startsWith(";;&", i)) {
        tokens.push({ type: "op", value: ";;&" });
        i += 3;
      } else if (text.startsWith(";;", i)) {
        tokens.push({ type: "op", value: ";;" });
        i += 2;
      } else if (text.startsWith(";&", i)) {
        tokens.push({ type: "op", value: ";&" });
        i += 2;
      } else {
        tokens.push({ type: "op", value: ";" });
        i += 1;
      }
      continue;
    }
    if (ch === "&") {
      if (text[i + 1] === "&") {
        tokens.push({ type: "op", value: "&&" });
        i += 2;
      } else {
        tokens.push({ type: "op", value: "&" });
        i += 1;
      }
      continue;
    }
    if (ch === "|") {
      if (text[i + 1] === "|") {
        tokens.push({ type: "op", value: "||" });
        i += 2;
      } else {
        tokens.push({ type: "op", value: "|" });
        i += 1;
      }
      continue;
    }
    if (ch === "!") {
      const next = text[i + 1];
      if (next === undefined || /[\s(\n]/.test(next)) {
        tokens.push({ type: "op", value: "!" });
        i += 1;
        continue;
      }
      // Otherwise `!` is part of a word (`a!b`, `!=`).
    }
    if (ch === "<") {
      if (text.startsWith("<<<", i)) {
        tokens.push({ type: "op", value: "<<<" });
        i += 3;
      } else if (text.startsWith("<<-", i)) {
        tokens.push({ type: "op", value: "<<" });
        i += 3;
      } else if (text.startsWith("<<", i)) {
        tokens.push({ type: "op", value: "<<" });
        i += 2;
      } else if (text.startsWith("<&", i)) {
        tokens.push({ type: "op", value: "<&" });
        i += 2;
      } else {
        tokens.push({ type: "op", value: "<" });
        i += 1;
      }
      continue;
    }
    if (ch === ">") {
      if (text.startsWith(">>", i)) {
        tokens.push({ type: "op", value: ">>" });
        i += 2;
      } else if (text.startsWith(">&", i)) {
        tokens.push({ type: "op", value: ">&" });
        i += 2;
      } else {
        tokens.push({ type: "op", value: ">" });
        i += 1;
      }
      continue;
    }
    // Word: quotes, escapes and `$(...)` / `${...}` are consumed as
    // part of it (a word containing a substitution is dynamic, so it
    // can never normalise to `cd`). The word ends at whitespace or
    // an operator character.
    let raw = "";
    while (i < text.length) {
      const c = text[i] as string;
      if (
        c === " " ||
        c === "\t" ||
        c === "\r" ||
        c === "\n" ||
        c === ";" ||
        c === "|" ||
        c === "&" ||
        c === "(" ||
        c === ")" ||
        c === "<" ||
        c === ">" ||
        c === "`"
      ) {
        break;
      }
      if (c === "\\") {
        raw += text.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (c === "'" || c === '"') {
        const quote = c;
        raw += c;
        i += 1;
        while (i < text.length && text[i] !== quote) {
          if (quote === '"' && text[i] === "\\" && i + 1 < text.length) {
            raw += text.slice(i, i + 2);
            i += 2;
            continue;
          }
          raw += text[i] as string;
          i += 1;
        }
        if (i < text.length) {
          raw += text[i] as string;
          i += 1;
        }
        continue;
      }
      if (c === "$" && (text[i + 1] === "(" || text[i + 1] === "{")) {
        const open = text[i + 1] as string;
        const end = skipBalanced(text, i + 1, open, open === "(" ? ")" : "}");
        raw += text.slice(i, end);
        i = end;
        continue;
      }
      raw += c;
      i += 1;
    }
    if (raw.length > 0) {
      tokens.push({ type: "word", raw, norm: normalizeBashWord(raw) });
    } else {
      // Defensive: never stall on a character the branches above did
      // not consume (e.g. a lone `{` not followed by whitespace).
      i += 1;
    }
  }
  return tokens;
}

/**
 * True when a Bash fragment that runs in the current shell may move
 * the cwd (FIX2, F-04/N-02). This replaces the FIX1 lexical scan,
 * which stripped quoted segments wholesale and matched the bare
 * word `cd` anywhere: it missed `"cd"` / `\cd` / `eval "cd …"`
 * and over-triggered on `echo cd`.
 *
 * The scan is command-position aware over `tokenizeBashFragment`:
 * only a word in command position counts, after the same
 * normalisation as `resolveBashCommandName` (quotes/escapes
 * stripped, `command`/`builtin`/`time` prefix peeled, `-v`-style
 * flags block the peel). `cd` as an argument (`echo cd`), inside
 * a subshell (`(cd …)`), inside a substitution (`$(cd …)`), or
 * inside a heredoc body does not count; a substitution in
 * statement position does (`$(…)` output is executed as a command
 * in this shell, and its content is statically unknown).
 * Assignment prefixes (`x=1 cd …`), `if`/`while` conditions and
 * `then`/`do`/`else` bodies restart command position; `for`/`case`
 * variable and pattern words do not.
 */
function scanCurrentShellFragmentForCd(text: string): boolean {
  const tokens = tokenizeBashFragment(text);
  let cmdStart = true;
  let atLineStart = true;
  let i = 0;
  // Heredoc bodies, queued in order (`cat <<A <<B` has two bodies,
  // in that order); while inside one, tokens are skipped.
  const heredocQueue: string[] = [];
  let heredocDelim: string | null = null;
  let heredocArmed = false; // `<<` seen; the next word is the delimiter

  while (i < tokens.length) {
    const tok = tokens[i] as BashFragmentToken;
    i += 1;
    if (tok.type === "arith") continue; // arithmetic cannot move the cwd
    if (tok.type === "subst") {
      if (cmdStart) return true;
      continue;
    }
    if (tok.type === "op") {
      const op = tok.value;
      if (op === "\n") {
        if (heredocDelim !== null) {
          atLineStart = true;
          continue;
        }
        if (heredocQueue.length > 0) {
          heredocDelim = heredocQueue.shift() as string;
          atLineStart = true;
          cmdStart = false;
          continue;
        }
        cmdStart = true;
        atLineStart = true;
        continue;
      }
      if (heredocDelim !== null) continue; // inside a heredoc body
      if (op === "<<") {
        heredocArmed = true;
        cmdStart = false;
        atLineStart = false;
        continue;
      }
      if (op === "(") {
        // Subshell, function-definition parens, or case-pattern
        // parens: skip to the matching `)`; only a case-pattern
        // `)` (after `in`, `|` or `;;`) restarts a command.
        const prev = tokens[i - 2];
        const isCasePattern =
          (prev !== undefined &&
            prev.type === "word" &&
            prev.norm === "in") ||
          (prev !== undefined &&
            prev.type === "op" &&
            (prev.value === "|" ||
              prev.value === ";;" ||
              prev.value === ";&" ||
              prev.value === ";;&"));
        let depth = 1;
        while (i < tokens.length && depth > 0) {
          const inner = tokens[i] as BashFragmentToken;
          i += 1;
          if (inner.type === "op" && inner.value === "(") depth += 1;
          else if (inner.type === "op" && inner.value === ")") depth -= 1;
        }
        cmdStart = isCasePattern;
        atLineStart = false;
        continue;
      }
      if (op === ")") {
        // A bare `)` is a case-pattern terminator: a command follows.
        cmdStart = true;
        atLineStart = false;
        continue;
      }
      if (op === "{") {
        cmdStart = true;
        atLineStart = false;
        continue;
      }
      if (op === "}") {
        cmdStart = false;
        atLineStart = false;
        continue;
      }
      if (
        op === ";" ||
        op === ";;" ||
        op === ";&" ||
        op === ";;&" ||
        op === "&" ||
        op === "|" ||
        op === "&&" ||
        op === "||" ||
        op === "!"
      ) {
        cmdStart = true;
        atLineStart = false;
        continue;
      }
      // Redirects (and anything else): the next word is a target, not a command.
      cmdStart = false;
      atLineStart = false;
      continue;
    }
    // Word token.
    if (heredocDelim !== null) {
      // A heredoc body line consisting only of the delimiter ends it.
      if (atLineStart && tok.norm === heredocDelim) heredocDelim = null;
      atLineStart = false;
      continue;
    }
    if (heredocArmed) {
      heredocQueue.push(tok.norm);
      heredocArmed = false;
      cmdStart = false;
      atLineStart = false;
      continue;
    }
    if (!cmdStart) {
      atLineStart = false;
      continue;
    }
    const norm = tok.norm;
    if (isCwdMovingWord(norm)) return true;
    if (norm === "command" || norm === "builtin" || norm === "time") {
      // Peel the prefix: `command -p` / `time -p` still execute the
      // named command; any other flag (`command -v`) only describes
      // it, so the word after it is not executed.
      let j = i;
      let peeled: string | null = null;
      while (j < tokens.length) {
        const next = tokens[j] as BashFragmentToken;
        if (next.type !== "word") break;
        if (next.norm === "-p" || (norm !== "time" && next.norm === "--")) {
          j += 1;
          continue;
        }
        if (next.norm.startsWith("-") && next.norm.length > 1) break;
        peeled = next.norm;
        j += 1;
        break;
      }
      if (peeled !== null) {
        if (isCwdMovingWord(peeled)) return true;
        i = j; // skip past the effective command name; the rest are its arguments
        cmdStart = false;
        atLineStart = false;
        continue;
      }
      // No resolvable command word after the prefix: the prefix
      // itself runs nothing that moves the cwd.
      i = j;
      cmdStart = false;
      atLineStart = false;
      continue;
    }
    if (norm === "coproc") {
      cmdStart = false; // a coproc runs in its own subshell
      atLineStart = false;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(norm)) {
      // Assignment prefix (`x=1 cd …`): the command follows.
      atLineStart = false;
      continue; // cmdStart stays true
    }
    if (
      norm === "then" ||
      norm === "do" ||
      norm === "else" ||
      norm === "elif" ||
      norm === "if" ||
      norm === "while" ||
      norm === "until"
    ) {
      cmdStart = true;
      atLineStart = false;
      continue;
    }
    if (
      norm === "for" ||
      norm === "select" ||
      norm === "case" ||
      norm === "in" ||
      norm === "function"
    ) {
      // The next word is a variable / subject / name, not a command.
      cmdStart = false;
      atLineStart = false;
      continue;
    }
    // Any other command word: the rest of the line is its arguments.
    cmdStart = false;
    atLineStart = false;
  }
  return false;
}

/**
 * True when a Bash `unknown` event may hide a `cd` that runs in
 * the parent shell (F-04, FIX2). The parser emits one `unknown`
 * event per unmodelled node with no recursion, so an `if` / loop /
 * `case` / function definition / brace group containing a `cd`
 * shows no command event for it. Only statement-level unknowns
 * count: one strictly inside a `command` event is an
 * argument-level node, whose enclosing command's own handling
 * applies. The decision is nodeType-gated (only constructs that
 * can execute in the current shell are considered) and then
 * command-position scanned — never a bare word search.
 */
function unknownMayContainCurrentShellCd(
  event: BashUnknownEvent,
  commandSpans: readonly { startByte: number; endByte: number }[],
): boolean {
  if (BASH_SUBSHELL_UNKNOWN_TYPES.has(event.nodeType)) return false;
  if (!BASH_CURRENT_SHELL_UNKNOWN_TYPES.has(event.nodeType)) return false;
  if (strictlyInsideAny(event.span, commandSpans)) return false;
  return scanCurrentShellFragmentForCd(event.text);
}

/**
 * Final static cwd for a Bash parse. Walks `parse.events` in source
 * order, applying only unconditional deterministic `cd`s. See the
 * module header for the conditional / pipeline / opaque rules.
 */
function deriveBashFinalCwd(
  parse: BashParseResult,
  input: AnalyzeInput,
): string | null {
  let state: CwdState = createCwdState(input.cwd, "posix");
  // Spans of dynamic / unmodelled constructs. A `cd` inside one runs
  // in a subshell, a conditional branch, or otherwise not in the
  // parent shell, so it never moves the reported cwd — and because
  // the construct is unmodelled, the cwd becomes indeterminate.
  const opaque = [
    ...parse.dynamics.map((d) => d.span),
    ...parse.unknowns.map((u) => u.span),
  ];
  const events = parse.events;
  let lastOperator: string | null = null;
  // Spans of the enclosing `command` events. An `unknown` event
  // strictly inside one of these is an argument-level node, not a
  // statement-level construct, so it cannot hide a `cd` of its own
  // (see `unknownMayContainCurrentShellCd` below).
  const commandSpans = events
    .filter((e) => e.kind === "command")
    .map((e) => e.span);

  for (let i = 0; i < events.length; i += 1) {
    const event = events[i] as (typeof events)[number];
    if (event.kind === "operator") {
      // T013-FIX-11-FIX1 (F-01): `!` is transparent to operator
      // state — the same rule as processOperator in
      // src/rules/bash.ts. `!` negates only the following command's
      // exit status, so it must not overwrite the `&&` / `||` / `&` /
      // `|` that precedes it: otherwise `cd /tmp && ! cd /sub` would
      // report cwd /sub (false-known) instead of indeterminate, and
      // `cat a | ! cd /tmp` would move the parent cwd instead of
      // leaving it alone. A negated `cd` is therefore judged exactly
      // like the same `cd` without `!` on this layer too.
      if (event.operator !== "!") {
        lastOperator = event.operator;
      }
      continue;
    }
    if (event.kind === "unknown") {
      // A statement-level unmodelled construct (if / loop / case /
      // function definition / brace group) may contain a `cd` that
      // runs in this shell, but the parser exposes no command event
      // for it — so the final cwd is indeterminate (F-04). A
      // subshell / command substitution provably does not move the
      // parent cwd and is excluded; so is an unknown with no `cd`
      // word in it at all.
      if (unknownMayContainCurrentShellCd(event, commandSpans)) {
        state = markCwdUnreliable(state);
      }
      continue;
    }
    if (event.kind !== "command") continue;
    if (event.name === null) continue; // bare assignment / empty command
    // Normalised identity (N-01): `"cd"`, `\cd` and `command cd`
    // are the same command as bare `cd`; `command -v cd` is not.
    const resolved = resolveBashCommandName(event);
    const name = resolved.name;
    const insideOpaque = strictlyInsideAny(event.span, opaque);

    if (insideOpaque) {
      if (name === "cd" || name === "eval" || name === "source" || name === ".") {
        state = markCwdUnreliable(state);
      }
      continue;
    }
    if (name === "eval" || name === "source" || name === ".") {
      // Runs arbitrary code / a script in this shell: it may move the
      // cwd in ways static analysis cannot see.
      state = markCwdUnreliable(state);
      continue;
    }
    if (name !== "cd") continue;

    // A `cd` next to a pipe runs in a subshell (book §6.4): the
    // parent cwd is unchanged and the engine already reports it.
    // A `cd` followed by `&` is likewise backgrounded: `cmd &`
    // runs in a subshell, so a backgrounded `cd` provably does not
    // move the parent cwd — keep the current value, do not mark
    // it indeterminate (F-01).
    let nextIsPipe = false;
    let nextIsBackground = false;
    for (let j = i + 1; j < events.length; j += 1) {
      const next = events[j] as (typeof events)[number];
      if (next.kind === "command") break;
      if (next.kind === "operator") {
        nextIsPipe = next.operator === "|";
        nextIsBackground = next.operator === "&";
        break;
      }
    }
    if (lastOperator === "|" || nextIsPipe || nextIsBackground) continue;
    // A `cd` after && / || / & runs only if the previous command
    // allows it (or in the background): the final cwd is unprovable.
    if (lastOperator === "&&" || lastOperator === "||" || lastOperator === "&") {
      state = markCwdUnreliable(state);
      continue;
    }

    // First positional argument (no value flags for `cd`), from the
    // arguments that remain after any `command`/`builtin` prefix.
    let target: BashArgPathInput | null = null;
    let flagsDone = false;
    for (const arg of resolved.args) {
      if (!flagsDone && arg.kind === "word") {
        if (arg.text === "--") {
          flagsDone = true;
          continue;
        }
        if (bashIsFlagText(arg.text)) continue;
      }
      target = bashArgPathInput(arg);
      break;
    }
    if (target !== null && target.hasLiteralDollar) {
      // A literal `$` in single quotes (e.g. `cd '$D'`): the target
      // is a literal directory name, not the snapshot value — the
      // final cwd is unreliable (never the falsely expanded location),
      // matching the Bash rules layer's LITERAL_DOLLAR handling.
      state = markCwdUnreliable(state);
    } else {
      state = applyCd(state, target === null ? "" : target.text, {
        shell: "bash",
        platform: "posix",
        variables: input.variables,
        verbatim: target === null ? false : target.verbatim,
        quoted: target === null ? false : target.quoted,
        // The target comes from a Bash shell word: honour its
        // backslash escapes (T013-FIX-01, P2-02).
        shellEscapes: true,
      });
    }
  }
  return currentCwd(state);
}

/** Normalise a PowerShell command name the way the parser does (aliases + `.exe` strip). */
function normalisePwshName(raw: string): string {
  const lowered = raw.toLowerCase();
  const aliased = lowered === "cd" ? "set-location" : lowered === "iex" ? "invoke-expression" : lowered;
  return aliased.endsWith(".exe") ? aliased.slice(0, -4) : aliased;
}

/** Strip one pair of surrounding single/double quotes, if present. */
function stripQuotes(text: string): string {
  if (
    text.length >= 2 &&
    ((text.startsWith('"') && text.endsWith('"')) ||
      (text.startsWith("'") && text.endsWith("'")))
  ) {
    return text.slice(1, -1);
  }
  return text;
}

/**
 * Final static cwd for a PowerShell parse. Walks the parser's flat
 * event list in command groups, mirroring the T007 collector's
 * `Set-Location` handling (pipeline -> unreliable, `;` keeps the
 * update) with the same conditional rule as the Bash walk: a
 * `Set-Location` after `&&` / `||` makes the final cwd
 * indeterminate. Groups inside opaque spans (any unmodelled or
 * dynamic event: ScriptBlock / sub-expression / `if` / loop /
 * function body) are not applied; a `Set-Location` there makes the
 * cwd indeterminate instead.
 */
function derivePwshFinalCwd(
  parse: PwshParseResult,
  input: AnalyzeInput,
): string | null {
  let state: CwdState = createCwdState(input.cwd, input.platform);
  // Opaque spans: every unmodelled or dynamic event. A
  // `Set-Location` strictly inside one runs in a conditional
  // branch, a loop, a function body, a script block, a
  // sub-expression, or another construct the parser does not model
  // — it may or may not run, so it never moves the reported cwd and
  // instead makes it indeterminate (F-02: the previous allow-list
  // of `script-block` / `sub_expression` kinds missed the
  // `unmodeled` events for `if` / `foreach` / `while` /
  // `function` bodies). A span can only swallow a group strictly
  // inside it, so a top-level command is never swallowed by its
  // own event.
  const opaque = parse.events
    .filter((e) => e.unmodeled || e.dynamic)
    .map((e) => e.span);

  interface Group {
    commandEvent: (typeof parse.events)[number];
    nameRaw: string;
    nameNorm: string;
    events: (typeof parse.events)[number][];
    separatorBefore: string[];
    separatorAfter: string[];
  }
  const groups: Group[] = [];
  let pendingOperators: string[] = [];
  let current: Group | null = null;
  const closeGroup = (): void => {
    current = null;
  };
  for (const event of parse.events) {
    if (event.kind === "command") {
      closeGroup();
      current = {
        commandEvent: event,
        nameRaw: "",
        nameNorm: "",
        events: [],
        separatorBefore: pendingOperators,
        separatorAfter: [],
      };
      pendingOperators = [];
      groups.push(current);
      continue;
    }
    if (event.kind === "operator") {
      const op = event.detail.operator ?? "";
      if (op === "|" || op === ";" || op === "&&" || op === "||") {
        pendingOperators.push(op);
      }
      continue;
    }
    if (current !== null) current.events.push(event);
  }
  groups.forEach((group, index) => {
    group.separatorAfter =
      index + 1 < groups.length ? (groups[index + 1] as Group).separatorBefore : [];
  });

  for (const group of groups) {
    const insideOpaque = strictlyInsideAny(group.commandEvent.span, opaque);
    // The command name is the first command-name event in the group.
    for (const event of group.events) {
      if (event.kind === "command-name") {
        group.nameRaw = event.detail.name ?? event.text;
        group.nameNorm = normalisePwshName(group.nameRaw);
        break;
      }
    }
    if (insideOpaque) {
      if (
        group.nameNorm === "set-location" ||
        group.commandEvent.dynamic ||
        group.commandEvent.unmodeled
      ) {
        state = markCwdUnreliable(state);
      }
      continue;
    }
    if (
      group.commandEvent.unmodeled ||
      (group.commandEvent.dynamic &&
        (group.commandEvent.reason === DYNAMIC_REASONS.invokeExpression ||
          group.commandEvent.reason === DYNAMIC_REASONS.dynamicInvocation))
    ) {
      // The invoked command itself is unknown (dynamic call,
      // dot-sourcing, unknown cmdlet) or is Invoke-Expression: it
      // could be a function / dynamic code that moves the cwd in
      // this shell, so the final cwd is indeterminate. A dynamic
      // *argument* alone does not do this: `-EncodedCommand` runs in
      // a child process, and a ScriptBlock / sub-expression argument
      // is covered by the opaque-span rule below, so those leave
      // the cwd alone.
      state = markCwdUnreliable(state);
      continue;
    }
    if (group.nameNorm === "invoke-expression") {
      state = markCwdUnreliable(state);
      continue;
    }
    if (group.nameNorm !== "set-location") continue;

    // T007: a `Set-Location` in a pipeline does not propagate — the
    // collector marks the cwd unreliable rather than leaving it.
    if (
      group.separatorBefore.includes("|") ||
      group.separatorAfter.includes("|")
    ) {
      state = markCwdUnreliable(state);
      continue;
    }
    if (
      group.separatorBefore.includes("&&") ||
      group.separatorBefore.includes("||")
    ) {
      state = markCwdUnreliable(state);
      continue;
    }

    // Path token candidates, deduplicated by span (outer wins over
    // anything strictly inside it; equal spans keep the first, as in
    // T007's buildSegments). Parameter events are not candidates.
    // T013-FIX-06-F01: an `expandable_bareword` unmodelled event
    // (`$Dir/sub`) is a candidate too, mirroring the rules layer's
    // eventToToken — otherwise the dedup keeps only `$Dir` and the
    // headline cwd stops one segment short of the rules layer's
    // READ. Other unmodelled grammar types stay out (notably the
    // verbatim-string-characters artefact, which shares its string
    // token's span).
    const candidates = group.events
      .filter(
        (e) =>
          e.kind === "argument" ||
          e.kind === "string" ||
          e.kind === "variable" ||
          e.kind === "expression" ||
          (e.kind === "unmodeled" && e.grammarType === "expandable_bareword"),
      )
      .sort(
        (a, b) =>
          a.span.startByte - b.span.startByte ||
          b.span.endByte - a.span.endByte,
      );
    const deduped: typeof candidates = [];
    for (const candidate of candidates) {
      const covered = deduped.some(
        (kept) =>
          (candidate.span.startByte === kept.span.startByte &&
            candidate.span.endByte === kept.span.endByte) ||
          (candidate.span.startByte >= kept.span.startByte &&
            candidate.span.endByte <= kept.span.endByte),
      );
      if (!covered) deduped.push(candidate);
    }

    // `-Path` / `-LiteralPath` value wins over the first positional.
    let targetRaw: string | null = null;
    let targetEvent: (typeof deduped)[number] | undefined;
    const pathParam = group.events.find(
      (e) =>
        e.kind === "parameter" &&
        ["-path", "-literalpath"].includes(
          (e.detail.name ?? e.text).toLowerCase().replace(/:.*$/, ""),
        ),
    );
    if (pathParam !== undefined) {
      targetEvent = deduped.find(
        (c) => c.span.startByte > pathParam.span.endByte,
      );
      targetRaw = targetEvent !== undefined ? stripQuotes(targetEvent.text) : "";
    } else {
      targetEvent = deduped[0];
      targetRaw = targetEvent !== undefined ? stripQuotes(targetEvent.text) : "";
    }
    // T013-FIX-13-F01-F03: a splatting marker (`@files`, `@files[0]`,
    // `@files.Count`) before the chosen target occupies the target's
    // positional slot (array splat) or binds by name (hashtable
    // splat), so the token after it is not the target — e.g.
    // `Set-Location @files .\x` must not report `C:\ws\x` as the
    // headline cwd. The rules layer reports UNKNOWN_CWD for
    // this shape once FIX-13-F01 lands; the headline cwd must agree instead
    // of naming a false known value. Only `reason: "splatting"`
    // markers count: the `expandable_bareword` unmodelled event
    // (`$Dir/sub`, FIX-06-F01) is a genuine candidate, and a marker
    // *after* the target (a trailing extra argument) leaves the
    // target itself untouched. The same holds for a `-Path` value
    // after a splat: an array splat already fills the Path slot, so
    // a hashtable splat carrying Path (or a non-empty array splat)
    // makes the binding a duplicate-binding error, unknowable
    // statically — the cwd is indeterminate either way.
    const splatBeforeTarget =
      targetEvent !== undefined &&
      group.events.some(
        (e) =>
          e.reason === DYNAMIC_REASONS.splatting &&
          e.span.startByte < targetEvent.span.startByte,
      );
    if (splatBeforeTarget) {
      state = markCwdUnreliable(state);
      continue;
    }
    // T013-FIX-06-F01: a single-quoted target (`Set-Location '$D'`)
    // is verbatim — the `$` is literal, never the snapshot value —
    // matching the Bash walk's hasLiteralDollar handling and the
    // rules layer's LITERAL_DOLLAR (same text-shape test as its
    // unwrapQuoted: first and last characters are `'`). The dedup
    // winner for a quoted target is the `expression` event, not the
    // `string` event, so the test is on the text, not the kind.
    // Without this the headline cwd was falsely expanded while the
    // rules layer reported LITERAL_DOLLAR + UNKNOWN_CWD. applyCd
    // turns a verbatim `$` target indeterminate.
    // T013-FIX-06-F01-FIX1: verbatim is only for targets containing
    // `$`. A blanket verbatim flag made applyCd skip its fail-closed
    // glob/tilde checks for every single-quoted target, so
    // `Set-Location '*.txt'` / `'a*b'` / `'~\x'` got a non-null
    // headline cwd while the rules layer reported UNKNOWN_CWD —
    // a self-contradictory report (review P1 regression). The
    // rules layer never passes verbatim to applyCd; non-`$`
    // single-quoted targets parse identically with verbatim false,
    // except glob/tilde, where false matches the rules layer.
    const verbatim =
      targetEvent !== undefined &&
      targetEvent.text.length >= 2 &&
      targetEvent.text.startsWith("'") &&
      targetEvent.text.endsWith("'") &&
      (targetRaw ?? "").includes("$");
    state = applyCd(state, targetRaw, {
      shell: "pwsh",
      platform: input.platform,
      variables: input.variables,
      verbatim,
    });
  }
  return currentCwd(state);
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

/**
 * Analyse one command and return its `shellfootprint.report/v1`
 * report. Pure static analysis; never executes the command.
 *
 * Throws `TypeError` for a malformed input shape (unknown shell /
 * platform, non-string command/cwd/variables) and `RangeError` when
 * the variable snapshot exceeds the 32-item limit. An oversize
 * command (> 64 KiB) is a PARSE_ERROR report, not a throw, matching
 * the PowerShell rules' own mapping.
 */
export async function analyzeCommand(
  input: AnalyzeInput,
): Promise<AnalysisReport> {
  validateInput(input);

  if (input.shell === "bash") {
    let parse: BashParseResult;
    try {
      parse = parseBash(input.command);
    } catch (err) {
      if (err instanceof RangeError) {
        return buildReport({
          shell: "bash",
          platform: input.platform,
          cwd: null,
          initialCwdIsAbsolute:
            normalizeAbsoluteCwd(input.cwd, "posix") !== null,
          command: input.command,
          effects: [],
          unknowns: [
            {
              reasonCode: "PARSE_ERROR",
              message: "command exceeds the 64 KiB input limit; it was not parsed",
              sourceSpan: wholeCommandSpan(input.command),
            },
          ],
          isParseError: true,
        });
      }
      throw err;
    }
    const result = applyBashRules(parse, {
      fixtureId: BASH_FIXTURE_ID_PLACEHOLDER,
      cwd: input.cwd,
      variables: input.variables,
    });
    const isParseError = result.status === "PARSE_ERROR";
    return buildReport({
      shell: "bash",
      platform: input.platform,
      cwd: isParseError ? null : deriveBashFinalCwd(parse, input),
      initialCwdIsAbsolute: normalizeAbsoluteCwd(input.cwd, "posix") !== null,
      command: input.command,
      effects: result.effects,
      unknowns: result.unknowns,
      isParseError,
    });
  }

  // pwsh: the rules parse internally; a second parse here feeds only
  // the final-cwd walk (the parse result is not exposed by
  // analyzePowershell, and T008 may not modify the rules module).
  const result = await analyzePowershell({
    command: input.command,
    cwd: input.cwd,
    platform: input.platform,
    variables: input.variables,
  });
  let finalCwd: string | null = null;
  if (!result.isParseError) {
    try {
      const parse = await parsePowershell(input.command);
      finalCwd = parse.isParseError
        ? null
        : derivePwshFinalCwd(parse, input);
    } catch {
      // A second-parse failure cannot change the analysed result;
      // fail closed on the cwd claim only.
      finalCwd = null;
    }
  }
  return buildReport({
    shell: "pwsh",
    platform: input.platform,
    cwd: finalCwd,
    initialCwdIsAbsolute:
      normalizeAbsoluteCwd(input.cwd, input.platform) !== null,
    command: input.command,
    effects: result.effects,
    unknowns: result.unknowns,
    isParseError: result.isParseError,
  });
}
