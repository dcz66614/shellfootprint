/**
 * P036 ShellFootprint — Bash finite semantic rules (T006).
 *
 * Turns the flat T003 AST event stream (`parseBash`) into the frozen
 * effect set (types.ts): READ / WRITE / DELETE / NETWORK / EXEC /
 * UNKNOWN, with `AnalysisStatus` derived fail-closed.
 *
 * Source of truth: PROJECT_BOOK.md §6.5 / §6.6 and
 * IMPLEMENTATION_PLAN.md §6 T006, pinned against the frozen oracle
 * (fixtures/ORACLE_INDEX.md, fixtures/expected/SF-B-*.json and
 * SF-U-01/02/03/04/05/06/07/08/09/10/11/15/16/19/20). Every oracle
 * effect (kind, ruleId, target, targetKind, scope, certainty,
 * outsideWorkspace, span) and every oracle unknown (reasonCode, span)
 * is reproduced by `tests/fixtures/bash.test.ts`.
 *
 * Ordering (oracle-pinned): all non-EXEC, non-UNKNOWN effects first
 * (in handler emission order), then all EXEC effects (source order),
 * then all UNKNOWN effects (source order). Effect ids are assigned
 * at the end as `<fixtureId>-e<n>` in that final order.
 *
 * EXEC rule (derived from, and verified against, all 35 Bash
 * fixtures): a known external command gets its EXEC effect (bash.exec;
 * git uses native.git.exec; eval uses bash.eval.exec) unless its main
 * file/path operand failed to resolve — cat/head/rm/wget etc. emit no
 * EXEC when their main path operand is unresolved (SF-U-07/08/19/20).
 * Interpreter `-c`/`-e`, eval and find `-exec` are exceptions: the
 * unknown part is code / a sub-command, not the command's own file
 * operand, so EXEC is still emitted. Builtins (echo, printf, cd, pwd)
 * never get EXEC; cd only updates the static cwd. Other determined
 * effects (e.g. wget NETWORK) are still emitted when EXEC is
 * suppressed.
 *
 * F-01 (T006-FIX3): an interpreter running inline code (`python3
 * -c`, ...) does NOT absorb the EXEC effects of earlier pipeline
 * segments — every segment's EXEC is reported. `cat ./file.txt |
 * python3 -c "import sys"` (SF-U-16) therefore yields READ +
 * EXEC cat + EXEC python3 + UNKNOWN. The earlier absorption rule
 * was removed with the oracle entry corrected, per the lead's
 * decision: cat is a real process, and suppressing its EXEC
 * contradicted the fail-closed semantics.
 *
 * F-14 (frozen, T005): `displayTarget` is relative to the *initial*
 * workspace root, so a leading `..` in it is arithmetic, not escape
 * evidence. Escape is judged ONLY from `resolvePath`'s
 * `outsideWorkspace` flag — never from the displayTarget text.
 *
 * F-09 (T005 known deferral; recursive-delete half closed in
 * T013-FIX-07, read paths closed in T013-FIX-08): `resolvePath`
 * labels a `..` target such as `../outside` file/exact because it
 * has no trailing separator. Every recursive `rm`/`rmdir` target is
 * forced to directory/directory/possible by command semantics (see
 * `handleRm`, T013-FIX-07 generalising the T006-FIX1 / F-07
 * narrowing) — that is the shape the oracle pins for SF-B-04.
 * `rmdir`'s target is a directory by command semantics (RR-01,
 * T006-FIX2) and likewise reports possible. Bash read paths fail closed on it:
 * `handlePathOperand` (read targets only), the `grep -f`
 * pattern-file loop and input redirections in `processRedirect`
 * emit UNKNOWN `unknown.dotdot-target` (`DOTDOT_TARGET`) instead
 * of a READ when the resolved `displayTarget` is `..`-final (see
 * `isDotDotTarget` below), matching the PowerShell engine. Write,
 * delete and traversal targets keep their existing semantics, and a
 * write target such as `cat > ..` is out of scope for this fix. Do
 * not "fix" this by reading the displayTarget text outside the
 * `isDotDotTarget` guard.
 *
 * Other T005 deferrals (F-10/F-11/F-12) are not worked around: any
 * rule that would depend on one of them emits UNKNOWN instead.
 *
 * Static analysis only: this module never executes a command, never
 * reads process.env or the real filesystem, never spawns, never
 * fetches. Reasons carry variable *names* only, never values, and
 * never the raw command text.
 *
 * Deliberate deviations from PROJECT_BOOK.md §6.5 — fail-closed
 * judgements, NOT pinned by the task card (IMPLEMENTATION_PLAN.md
 * §6 T006 names package install as a focus rule but pins neither
 * effect shape); to be recorded in an ADR at T008 integration:
 * - Package install (`apt-get`/`apt`/`npm`/`pnpm`/`yarn`/`pip install`)
 *   is EXEC + UNKNOWN `unknown.package-install`. The book sketches
 *   NETWORK + WRITE for it, but the registry address and the installed
 *   file set are unmodelled, so no NETWORK target is fabricated.
 * - `git` models only `status` and `clone`; every other subcommand is
 *   UNKNOWN `unknown.git-subcommand` (EXEC still emitted). The book
 *   also sketches READ for diff/log/show and NETWORK for fetch/pull/
 *   push; those are not modelled in this task. `git -C <dir>` and
 *   `git --git-dir <dir>` / `--git-dir=<dir>` re-root the status
 *   read target and the clone operands (T013-FIX-14, P1-07): the
 *   last directory option wins, relative `-C` values chain, a
 *   `--git-dir` that does not end in `/.git` has no derivable work
 *   tree (UNKNOWN `GIT_WORKTREE`), a dangling `-C` / `--git-dir` is
 *   UNKNOWN `MISSING_OPERAND`, and the attached `-C<dir>` form is
 *   UNKNOWN `GIT_OPTION` (real git rejects it, exit 129).
 *   `--` before the subcommand is likewise UNKNOWN `GIT_OPTION`
 *   (T013-FIX-14-F01): real git rejects it ("unknown option: --",
 *   exit 129), so it is not a flags terminator to skip past; `--`
 *   after the subcommand (a pathspec separator) is unaffected.
 */

import type {
  AnalysisStatus,
  EffectKind,
  EffectRecord,
  SourceSpan,
  UnknownRecord,
} from "../core/types.js";
import type {
  BashArgument,
  BashCommandEvent,
  BashParseResult,
} from "../parsers/bash.js";
import { resolveBashCommandName } from "../core/bashCommandName.js";
import {
  applyCd,
  createCwdState,
  encodeDoubleQuotedEscapes,
  encodePosixEscapes,
  isInsideWorkspace,
  LITERAL_DOLLAR_MESSAGE,
  markCwdUnreliable,
  resolvePath,
  type CwdState,
  type ResolvedPath,
} from "../paths/resolve.js";
import {
  createVariableSnapshot,
  expandVariables,
  fixVariableBoundaries,
  type VariableSnapshot,
} from "../paths/variables.js";

/** Options for {@link applyBashRules}. */
export interface ApplyBashRulesOptions {
  /** Fixture/test id used as the prefix of generated effect ids (`<id>-e<n>`). */
  fixtureId: string;
  /** Initial working directory (absolute). This is the workspace root. */
  cwd: string;
  /** Explicit caller-supplied variable snapshot. Never process.env. */
  variables?: Record<string, string>;
}

/** Result of {@link applyBashRules}. */
export interface BashRuleResult {
  effects: EffectRecord[];
  unknowns: UnknownRecord[];
  status: AnalysisStatus;
}

/**
 * Interpreter code flags. Mirrors the parser's INTERPRETER_FLAGS
 * (parsers/bash.ts), plus the long form `node --eval`, which the
 * parser does not turn into a dynamic event — the rule below emits
 * the `unknown.interpreter-code` itself for that form.
 */
const INTERPRETER_CODE_FLAGS: Readonly<Record<string, readonly string[]>> = {
  python: ["-c"],
  python3: ["-c"],
  node: ["-e", "--eval"],
  bash: ["-c"],
  sh: ["-c"],
};

/** Code flags the parser already reports as `interpreter_code`. */
const PARSER_CODE_FLAGS: Readonly<Record<string, readonly string[]>> = {
  python: ["-c"],
  python3: ["-c"],
  node: ["-e"],
  bash: ["-c"],
  sh: ["-c"],
};

/** Interpreters whose program may come from `-c`/`-e`, a file, or stdin. */
const INTERPRETERS = new Set(["python", "python3", "node", "bash", "sh"]);

/** Package managers: only `install`/`add` is modelled (see header). */
const PACKAGE_MANAGERS = new Set([
  "apt-get",
  "apt",
  "npm",
  "pnpm",
  "yarn",
  "pip",
  "pip3",
]);

/** `reasonCode` -> `unknown.*` rule id for a failed path resolution. */
const UNKNOWN_RULE_BY_REASON: Readonly<Record<string, string>> = {
  UNRESOLVED_VARIABLE: "unknown.unresolved-variable",
  DYNAMIC_EXPRESSION: "unknown.dynamic-expression",
  UNKNOWN_CWD: "unknown.unknown-cwd",
  INVALID_PATH: "unknown.invalid-path",
  UNRESOLVED_TILDE: "unknown.unresolved-tilde",
  LITERAL_DOLLAR: "unknown.literal-dollar",
};

/**
 * T005 F-09 (T013-FIX-08): a resolved path whose final component is
 * `..` (see module header). Same wording as the PowerShell engine's
 * `isDotDotTarget` / `DOTDOT_MESSAGE`, except the `\\..` arm is
 * dropped on purpose: on POSIX `\` is an ordinary filename
 * character, so a target ending in `\..` is a file literally named
 * `\..`, not a `..` target — only `/` separates components here.
 */
function isDotDotTarget(displayTarget: string): boolean {
  return displayTarget === ".." || displayTarget.endsWith("/..");
}

const DOTDOT_MESSAGE =
  "a path ending in '..' cannot be labelled as a file or directory; " +
  "its target kind is unreliable (T005 F-09)";

/**
 * Basename of a command word (`/usr/bin/python3` -> `python3`).
 * Used ONLY to find the external-program handler for a path
 * command word. It must never reduce a path to a builtin:
 * `/usr/bin/cd` runs in a child process and cannot move the
 * parent cwd, so a path whose basename is a builtin word is
 * routed to UNKNOWN_COMMAND by the dispatch guard below instead
 * (T013-FIX-04, N-04).
 */
function baseName(word: string): string {
  const slash = word.lastIndexOf("/");
  return slash >= 0 ? word.slice(slash + 1) : word;
}

/**
 * Command words with a builtin case in the engine dispatch below.
 * A path command word whose basename is one of these
 * (`/usr/bin/cd`, `/usr/bin/echo`, ...) names an external
 * program, never the builtin, so the dispatch guard sends it to
 * UNKNOWN_COMMAND instead of the builtin case (T013-FIX-04, N-04).
 */
const BUILTIN_WORDS: ReadonlySet<string> = new Set([
  "cd",
  "eval",
  "echo",
  "printf",
  "pwd",
]);

/** Span from the start of `from` to the end of `to`. */
function spanFrom(from: SourceSpan, to: SourceSpan): SourceSpan {
  return {
    startByte: from.startByte,
    endByte: to.endByte,
    startRow: from.startRow,
    startColumn: from.startColumn,
    endRow: to.endRow,
    endColumn: to.endColumn,
  };
}

/**
 * Raw text of an argument for variable expansion / path resolution.
 * Quotes are stripped from `string` args (single- or double-quoted);
 * anything else keeps its raw slice (`$VAR`, `$VAR/file`, `$(...)`).
 */
function argText(arg: BashArgument): string {
  if (arg.kind === "string") {
    const text = arg.text;
    if (
      text.length >= 2 &&
      ((text.startsWith('"') && text.endsWith('"')) ||
        (text.startsWith("'") && text.endsWith("'")))
    ) {
      return text.slice(1, -1);
    }
    return text;
  }
  return arg.text;
}

/**
 * Quoting provenance of a path argument for the resolver (T013-FIX-01).
 * `text` is the de-quoted text (see {@link argText}); `verbatim` is
 * true when the whole argument is single-quoted (or a concatenation of
 * only single-quoted parts); `quoted` is true when the whole argument
 * is double-quoted (or a concatenation of only double-quoted parts);
 * `hasLiteralDollar` is true when any single-quoted part contains a
 * `$` — that `$` is a literal filename character, never a variable
 * reference, so the path is unresolvable (LITERAL_DOLLAR UNKNOWN,
 * aligned with the PowerShell engine's `LITERAL_DOLLAR`).
 */
interface ArgPathInput {
  text: string;
  verbatim: boolean;
  quoted: boolean;
  hasLiteralDollar: boolean;
}

function argPathInput(arg: BashArgument): ArgPathInput {
  if (arg.kind === "concatenation" && arg.parts !== undefined) {
    const parts = arg.parts;
    const partInputs = parts.map((p) => argPathInput(p));
    return {
      // Assemble part-wise so quotes are stripped from string parts
      // (`"$V"/x` becomes `$V/x`, not `"$V"/x` with the quotes kept
      // in the target — a pre-existing bug in this family).
      // fixVariableBoundaries keeps `$D` + `x` from gluing into
      // `$Dx` (review P1-1): a trailing unbraced `$NAME` before a
      // part starting with a name character is rewritten `${NAME}`.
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
    text: argText(arg),
    verbatim: arg.verbatim === true,
    quoted: isDoubleQuoted,
    hasLiteralDollar: arg.verbatim === true && arg.text.includes("$"),
  };
}

/** True when the argument text starts with `-` and is not bare `-`. */
function isFlagText(text: string): boolean {
  return text.startsWith("-") && text.length > 1;
}

/**
 * True when the argument is (or contains) a dynamic construct whose
 * UNKNOWN is produced by a parser `dynamic` event: a `dynamic` arg, an
 * `unknown` arg (e.g. arithmetic expansion, which the parser reports
 * as an `unknown` event), a string with a dynamic expansion, or a
 * concatenation containing either.
 */
function argIsDynamic(arg: BashArgument): boolean {
  if (arg.kind === "dynamic" || arg.kind === "unknown") return true;
  if (arg.kind === "string" && arg.expansions !== undefined) {
    return arg.expansions.some((e) => argIsDynamic(e));
  }
  if (arg.kind === "concatenation" && arg.parts !== undefined) {
    return arg.parts.some((p) => argIsDynamic(p));
  }
  return false;
}

/** Result of resolving one argument as a path. */
type ArgResolution =
  | { status: "resolved"; resolved: ResolvedPath }
  | {
      status: "unresolved";
      reasonCode: string;
      message: string;
      unresolvedNames: string[];
    }
  | { status: "dynamic" };

/** Classified command arguments: flags vs positionals. */
interface ClassifiedArgs {
  /** Indices of positional (non-flag, non-flag-value) args, in order. */
  positionals: number[];
  /** flag index -> value arg index, for the separate `-o FILE` form. */
  flagValues: Map<number, number>;
  /** flag index -> inline value text, for `-oFILE` / `--output=FILE`. */
  inlineValues: Map<number, string>;
  /** Per-index: true when the arg is a flag token. */
  isFlag: boolean[];
}

/**
 * Single-char short forms of a value-flag set (`-o` -> `o`).
 */
function singleCharValueFlags(valueFlags: ReadonlySet<string>): Set<string> {
  const singles = new Set<string>();
  for (const flag of valueFlags) {
    if (flag.length === 2 && flag.startsWith("-")) singles.add(flag[1] as string);
  }
  return singles;
}

/**
 * First single-char value flag inside a short-flag cluster, scanning
 * left to right (`-rf` -> `f` at 2, `-ieTODO` -> `e` at 1,
 * `-rfeTODO` -> `f` at 2). The scan stops at that flag: everything
 * after it is the flag's (inline) value, so a later char is never a
 * flag (`-me5` -> `m`, not `e`). Returns null for long options,
 * two-char tokens, and clusters holding no value flag. A `=` ends
 * the scan — the `=` form is handled by classifyArgs' `=` branch,
 * but a value flag before the `=` still counts (`-f=x` -> `f`).
 */
function clusterValueFlag(
  text: string,
  singles: ReadonlySet<string>,
): { char: string; index: number } | null {
  if (text.length <= 2 || text.startsWith("--")) return null;
  for (let i = 1; i < text.length; i++) {
    const ch = text[i] as string;
    if (ch === "=") return null;
    if (singles.has(ch)) return { char: ch, index: i };
  }
  return null;
}

/**
 * True when a short-flag cluster contains a boolean flag char before
 * any value flag swallows the rest (`-vO`, `-LO` contain `-O`;
 * `-oO` does not — `o` takes `O` as its value; `-eO` likewise).
 * Long options are not clusters; exact matches are handled by the
 * caller. Mirrors the scan in clusterValueFlag: a `=` ends the flag
 * part (T013-FIX-09-F01-F01).
 */
function clusterHasBooleanFlag(
  text: string,
  ch: string,
  singles: ReadonlySet<string>,
): boolean {
  if (text.length <= 2 || text.startsWith("--")) return false;
  for (let i = 1; i < text.length; i++) {
    const c = text[i] as string;
    if (c === "=") return false;
    if (c === ch) return true;
    if (singles.has(c)) return false;
  }
  return false;
}

/**
 * Chars before the inline value inside a flag token: just after the
 * value-flag char, or just after a `=` that follows it (`-vo=out`).
 */
function inlineValuePrefixLength(text: string, valueFlagIndex: number): number {
  const eq = text.indexOf("=", valueFlagIndex);
  return eq >= 0 ? eq + 1 : valueFlagIndex + 1;
}

/**
 * Split a command's args into flags and positionals. Only `word` args
 * can be flags (a quoted `"-n"` is a literal filename, not a flag).
 * `valueFlags` are flags that consume the following arg as their value
 * (`-n`, `-o`, `-type`, ...); their single-char short forms also match
 * the attached form (`-n5`, `-oFILE`). `--` ends flag parsing.
 */
function classifyArgs(
  cmd: BashCommandEvent,
  valueFlags: ReadonlySet<string>,
): ClassifiedArgs {
  const positionals: number[] = [];
  const flagValues = new Map<number, number>();
  const inlineValues = new Map<number, string>();
  const isFlag: boolean[] = cmd.args.map(() => false);
  const consumed = new Set<number>();
  const singles = singleCharValueFlags(valueFlags);
  let flagsDone = false;
  for (let i = 0; i < cmd.args.length; i++) {
    if (consumed.has(i)) continue;
    const arg = cmd.args[i] as BashArgument;
    if (!flagsDone && arg.kind === "word") {
      const text = arg.text;
      if (text === "--") {
        isFlag[i] = true;
        flagsDone = true;
        continue;
      }
      if (isFlagText(text)) {
        isFlag[i] = true;
        const eq = text.indexOf("=");
        if (eq > 0) {
          inlineValues.set(i, text.slice(eq + 1));
          continue;
        }
        if (valueFlags.has(text)) {
          if (i + 1 < cmd.args.length) {
            flagValues.set(i, i + 1);
            consumed.add(i + 1);
          }
          continue;
        }
        // Short-flag cluster: scan every char after `-`; the first
        // single-char value flag decides the value (GNU getopt
        // semantics). `-rf` -> -r plus -f taking the next arg;
        // `-ieTODO` -> -i plus -e with inline value "TODO";
        // `-rfeTODO` -> -r plus -f with inline value "eTODO".
        // A value flag at the cluster end with no following arg is
        // dangling: no entry is recorded, and callers that care
        // (curl/wget) report MISSING_OPERAND via danglingValueFlag
        // (T013-FIX-09-F01).
        const cluster = clusterValueFlag(text, singles);
        if (cluster !== null) {
          if (cluster.index === text.length - 1) {
            if (i + 1 < cmd.args.length) {
              flagValues.set(i, i + 1);
              consumed.add(i + 1);
            }
          } else {
            inlineValues.set(i, text.slice(cluster.index + 1));
          }
          continue;
        }
        continue; // boolean flag / short-flag cluster
      }
    }
    positionals.push(i);
  }
  return { positionals, flagValues, inlineValues, isFlag };
}

/** Per-command outcome, mutated by the handlers. */
interface CommandOutcome {
  /** True when a main path operand failed to resolve: suppress EXEC. */
  suppressExec: boolean;
  /** EXEC effect to emit, or null for builtins / unknown commands. */
  exec: { ruleId: string; target: string } | null;
  /** Bare interpreter with no `-c`/`-e` and no script file. */
  bareInterpreter: boolean;
}

function freshOutcome(): CommandOutcome {
  return { suppressExec: false, exec: null, bareInterpreter: false };
}

/** Per-command pending state, flushed at the next command/operator. */
interface PendingState {
  cmd: BashCommandEvent;
  /** Arg indices already handled as path operands (post-scan skips them). */
  pathOperandIndices: Set<number>;
  /** No file operand was given: stdin may be the input (decided at flush). */
  deferStdin: boolean;
  /** Span for a deferred stdin UNKNOWN (the command name span). */
  stdinSpan: SourceSpan | null;
  /** An input redirect (`<`, heredoc) was seen for this command. */
  hasInputRedirect: boolean;
  /** A path operand was dynamic (its input is not stdin). */
  hasDynamicArg: boolean;
  /** This command's segment emitted a NETWORK effect. */
  emittedNetwork: boolean;
}

/**
 * Directories selected by git's global options, for the subcommand
 * (T013-FIX-14). `baseCwd` is the cwd subsequent paths resolve
 * against; `worktree` is the `git status` READ target when a
 * directory option was given (null when none was: the caller keeps
 * the existing "." target).
 */
interface GitDirectories {
  baseCwd: CwdState;
  worktree: { target: string; outsideWorkspace: boolean | null } | null;
}

class BashRuleEngine {
  private cwdState: CwdState;
  private readonly snapshot: VariableSnapshot;
  private readonly fixtureId: string;
  private readonly fileEffects: EffectRecord[] = [];
  private readonly execEffects: EffectRecord[] = [];
  private readonly unknownEffects: EffectRecord[] = [];
  private readonly unknownRecords: UnknownRecord[] = [];
  private readonly dynamicSpans: SourceSpan[] = [];
  private readonly unmodelledSpans: SourceSpan[] = [];
  private pending: PendingState | null = null;
  private prevWasPipe = false;
  private lastPipeSpan: SourceSpan | null = null;
  private pipelineHadNetwork = false;
  /**
   * The operator event most recently seen before the command now
   * being processed (`;`, `&&`, `||`, `&`, `|`, `!`, or null at the
   * start of input). Mirrors `deriveBashFinalCwd` in
   * `src/core/analyze.ts`: a `cd` after `&&` / `||` / `&` is
   * conditional, so it must not move the engine cwd (T013-P0-03).
   */
  private lastOperator: string | null = null;

  constructor(
    private readonly parse: BashParseResult,
    options: ApplyBashRulesOptions,
  ) {
    this.fixtureId = options.fixtureId;
    this.variables = options.variables;
    this.cwdState = createCwdState(options.cwd, "posix");
    this.snapshot = createVariableSnapshot(options.variables);
  }

  run(): BashRuleResult {
    // Any ERROR / MISSING node makes the command boundary unrecoverable:
    // PARSE_ERROR with no effects and one unknown spanning the whole
    // command (SF-U-11: 0-14, the root program span).
    if (this.parse.hasError || this.parse.parseErrors.length > 0) {
      return {
        effects: [],
        unknowns: [
          {
            reasonCode: "PARSE_ERROR",
            message:
              "the command could not be parsed; the command boundary cannot be recovered",
            sourceSpan: this.parse.rootSpan,
          },
        ],
        status: "PARSE_ERROR",
      };
    }

    const events = this.parse.events;
    for (let i = 0; i < events.length; i++) {
      const event = events[i] as (typeof events)[number];
      switch (event.kind) {
        case "command": {
          this.flushPending();
          // Forward scan (T013-FIX-03-FIX1, P1-01): a redirect
          // event sits between the `cd` command event and the `|` /
          // `&` operator event (`cd /tmp 2>/dev/null & ...`), so
          // looking only at events[i + 1] misses a pipelined or
          // backgrounded `cd` and applies it unconditionally. Scan
          // ahead the same way `deriveBashFinalCwd` does
          // (`src/core/analyze.ts`): skip non-command/non-operator
          // events and stop at the next command event.
          let nextIsPipe = false;
          let nextIsBackground = false;
          for (let j = i + 1; j < events.length; j++) {
            const next = events[j] as (typeof events)[number];
            if (next.kind === "command") break;
            if (next.kind === "operator") {
              nextIsPipe = next.operator === "|";
              nextIsBackground = next.operator === "&";
              break;
            }
          }
          this.processCommand(event, nextIsPipe, nextIsBackground);
          break;
        }
        case "redirect":
          this.processRedirect(event);
          break;
        case "dynamic":
          this.processDynamic(event);
          break;
        case "unknown":
          this.processUnknown(event);
          break;
        case "operator":
          this.processOperator(event);
          break;
        case "parse_error":
          // Unreachable: hasError / parseErrors are handled up front.
          break;
      }
    }
    this.flushPending();

    const effects = [...this.fileEffects, ...this.execEffects, ...this.unknownEffects];
    effects.forEach((effect, index) => {
      effect.id = `${this.fixtureId}-e${index + 1}`;
    });
    return {
      effects,
      unknowns: this.unknownRecords,
      status: this.unknownRecords.length > 0 ? "PARTIAL_UNKNOWN" : "COMPLETE_WITHIN_SUBSET",
    };
  }

  // -- effect / unknown construction ---------------------------------------

  private makeEffect(
    kind: EffectKind,
    ruleId: string,
    target: string | null,
    targetKind: EffectRecord["targetKind"],
    scope: EffectRecord["scope"],
    certainty: EffectRecord["certainty"],
    outsideWorkspace: boolean | null,
    span: SourceSpan,
    reason: string,
  ): EffectRecord {
    return {
      id: "",
      kind,
      target,
      targetKind,
      scope,
      certainty,
      outsideWorkspace,
      sourceSpan: span,
      ruleId,
      reason,
    };
  }

  private addUnknown(
    ruleId: string,
    reasonCode: string,
    span: SourceSpan,
    effectReason: string,
    message: string,
  ): void {
    this.unknownEffects.push(
      this.makeEffect("UNKNOWN", ruleId, null, "unknown", "unknown", "unknown", null, span, effectReason),
    );
    this.unknownRecords.push({ reasonCode, message, sourceSpan: span });
  }

  private addNetwork(ruleId: string, url: string, span: SourceSpan, reason: string): void {
    this.fileEffects.push(
      this.makeEffect("NETWORK", ruleId, url, "network", "exact", "known", null, span, reason),
    );
    if (this.pending !== null) this.pending.emittedNetwork = true;
  }

  // -- path helpers ----------------------------------------------------------

  /**
   * Resolve one path input against the given static cwd (default: the
   * current shell cwd), using the caller-supplied snapshot record
   * (rebuilt by resolvePath). A literal `$` from single quotes is
   * intercepted here as LITERAL_DOLLAR (aligned with the PowerShell
   * engine) instead of being expanded — including mixed
   * concatenations such as `'$D'/x`, where the whole argument is not
   * verbatim but one part is. `baseCwd` lets a caller resolve
   * against a different base (T013-FIX-14: git `-C` / `--git-dir`
   * re-root the paths that follow them).
   */
  private resolveRaw(input: ArgPathInput, baseCwd: CwdState = this.cwdState): ArgResolution {
    if (input.hasLiteralDollar) {
      return {
        status: "unresolved",
        reasonCode: "LITERAL_DOLLAR",
        message: LITERAL_DOLLAR_MESSAGE,
        unresolvedNames: [],
      };
    }
    const resolution = resolvePath(input.text, {
      cwd: baseCwd,
      platform: "posix",
      shell: "bash",
      variables: this.variables,
      verbatim: input.verbatim,
      quoted: input.quoted,
      // The input comes from a Bash shell word: honour its backslash
      // escapes (T013-FIX-01, P2-02).
      shellEscapes: true,
    });
    if (resolution.status === "resolved") return { status: "resolved", resolved: resolution };
    return {
      status: "unresolved",
      reasonCode: resolution.reasonCode,
      message: resolution.message,
      unresolvedNames: resolution.unresolvedNames,
    };
  }

  /** The caller's variable record, for resolvePath / applyCd. Never logged. */
  private readonly variables: Record<string, string> | undefined;

  /**
   * Emit the UNKNOWN for a path operand that failed to resolve, and
   * mark the command's EXEC as suppressed (the main operand is
   * unresolved). Returns null; on success returns the resolution.
   * `contextNoun` names the operand in the reason (e.g. "read target",
   * "-O output target"); only variable *names* are ever included.
   */
  private resolveOperand(
    input: ArgPathInput,
    span: SourceSpan,
    contextNoun: string,
    outcome: CommandOutcome,
    baseCwd: CwdState = this.cwdState,
  ): ResolvedPath | null {
    const resolution = this.resolveRaw(input, baseCwd);
    if (resolution.status === "resolved") return resolution.resolved;
    if (resolution.status === "dynamic") {
      // A dynamic operand has no usable path, and its UNKNOWN comes
      // from the parser dynamic event; only EXEC is suppressed here.
      outcome.suppressExec = true;
      return null;
    }
    const ruleId = UNKNOWN_RULE_BY_REASON[resolution.reasonCode] ?? "unknown.unresolved-path";
    const names = resolution.unresolvedNames;
    const reason =
      names.length > 0
        ? `${names.map((n) => `$${n}`).join(", ")} is not in the variable snapshot, so the ${contextNoun} cannot be resolved`
        : `${resolution.message}; the ${contextNoun} cannot be resolved`;
    this.addUnknown(ruleId, resolution.reasonCode, span, reason, reason);
    outcome.suppressExec = true;
    return null;
  }

  /**
   * Directory form for traversal targets (find / grep -r): the oracle
   * pins `tmp/` and `src/` with a trailing slash. Patterns keep their
   * text and stay pattern/possible; `.` stays `.`.
   */
  private traversalForm(resolved: ResolvedPath): {
    target: string;
    targetKind: "directory" | "pattern";
    scope: "directory" | "pattern";
    certainty: "known" | "possible";
  } {
    if (resolved.isPattern) {
      return { target: resolved.displayTarget, targetKind: "pattern", scope: "pattern", certainty: "possible" };
    }
    const target = resolved.displayTarget === "." ? "." : `${resolved.displayTarget}/`;
    return { target, targetKind: "directory", scope: "directory", certainty: "known" };
  }

  /**
   * Directory form for created directories (mkdir / git clone): the
   * oracle pins `build/output` and `vendor/repo` with NO trailing
   * slash, but still targetKind/scope directory.
   */
  private directoryForm(resolved: ResolvedPath): {
    target: string;
    targetKind: "directory" | "pattern";
    scope: "directory" | "pattern";
    certainty: "known" | "possible";
  } {
    if (resolved.isPattern) {
      return { target: resolved.displayTarget, targetKind: "pattern", scope: "pattern", certainty: "possible" };
    }
    return { target: resolved.displayTarget, targetKind: "directory", scope: "directory", certainty: "known" };
  }

  /** File form straight from the resolver (no override). */
  private fileForm(resolved: ResolvedPath): {
    target: string;
    targetKind: "file" | "directory" | "pattern";
    scope: "exact" | "directory" | "pattern";
    certainty: "known" | "possible";
  } {
    return {
      target: resolved.displayTarget,
      targetKind: resolved.targetKind,
      scope: resolved.scope,
      certainty: resolved.certainty,
    };
  }

  /** Span of the inline value part of `-oFILE` / `--output=FILE`. */
  private inlineValueSpan(flagArg: BashArgument, prefixLength: number): SourceSpan {
    const span = flagArg.span;
    return {
      startByte: span.startByte + prefixLength,
      endByte: span.endByte,
      startRow: span.startRow,
      startColumn: span.startColumn + prefixLength,
      endRow: span.endRow,
      endColumn: span.endColumn,
    };
  }

  // -- pending / post-scan ---------------------------------------------------

  /**
   * Flush the pending command: scan its args that were NOT handled as
   * path operands for unresolved variables (a fail-closed UNKNOWN),
   * and decide the deferred stdin UNKNOWN. Runs at the next command /
   * operator / end of input, when every dynamic event belonging to
   * this command has already been seen.
   */
  private flushPending(): void {
    const pending = this.pending;
    if (pending === null) return;
    this.pending = null;
    const cmd = pending.cmd;
    for (let i = 0; i < cmd.args.length; i++) {
      if (pending.pathOperandIndices.has(i)) continue;
      const arg = cmd.args[i] as BashArgument;
      if (argIsDynamic(arg)) {
        if (!this.isCoveredByDynamic(arg.span)) {
          this.addUnknown(
            "unknown.dynamic-expression",
            "DYNAMIC_EXPRESSION",
            arg.span,
            "the argument contains a dynamic construct that cannot be evaluated statically",
            "the argument contains a dynamic construct that cannot be evaluated statically",
          );
        }
        continue;
      }
      const expansion = expandVariables(argText(arg), this.snapshot, "bash");
      if (expansion.status === "dynamic") {
        if (!this.isCoveredByDynamic(arg.span)) {
          this.addUnknown(
            "unknown.dynamic-expression",
            "DYNAMIC_EXPRESSION",
            arg.span,
            "the argument contains a dynamic construct that cannot be evaluated statically",
            "the argument contains a dynamic construct that cannot be evaluated statically",
          );
        }
      } else if (expansion.status === "unresolved") {
        const names = expansion.unresolvedNames;
        const reason = `${names.map((n) => `$${n}`).join(", ")} is not in the variable snapshot, so the argument cannot be resolved`;
        this.addUnknown("unknown.unresolved-variable", "UNRESOLVED_VARIABLE", arg.span, reason, reason);
      }
    }
    if (
      pending.deferStdin &&
      !pending.hasInputRedirect &&
      !pending.hasDynamicArg &&
      pending.stdinSpan !== null
    ) {
      this.addUnknown(
        "unknown.stdin",
        "STDIN",
        pending.stdinSpan,
        "the command reads standard input; stdin content is not modelled",
        "the command reads standard input; stdin content is not modelled",
      );
    }
  }

  /** True when a dynamic / unmodelled event span overlaps `span`. */
  private isCoveredByDynamic(span: SourceSpan): boolean {
    const overlaps = (other: SourceSpan): boolean =>
      other.startByte < span.endByte && other.endByte > span.startByte;
    return (
      this.dynamicSpans.some(overlaps) || this.unmodelledSpans.some(overlaps)
    );
  }

  // -- event processing ------------------------------------------------------

  private processCommand(cmd: BashCommandEvent, nextIsPipe: boolean, nextIsBackground: boolean): void {
    // T013-FIX-04: resolve the effective command identity once,
    // with the same normalisation the top-level cwd scan uses
    // (`resolveBashCommandName`, shared from core/bashCommandName):
    // strip quoting/escapes, peel `command`/`builtin`/`time`
    // prefixes, and never reduce a path to a builtin (N-04). From
    // here on `cmd` is the resolved event: handlers see the
    // arguments that remain after the peel, so `builtin cd /tmp`
    // applies as `cd /tmp` and `"cat" ./a.txt` analyses as
    // `cat ./a.txt`. Spans still point at the original words.
    if (cmd.name !== null) {
      const resolved = resolveBashCommandName(cmd);
      cmd = {
        ...cmd,
        name: resolved.name,
        args: [...resolved.args],
        nameSpan: resolved.nameSpan ?? cmd.nameSpan,
      };
    }
    const pending: PendingState = {
      cmd,
      pathOperandIndices: new Set<number>(),
      deferStdin: false,
      stdinSpan: null,
      hasInputRedirect: false,
      hasDynamicArg: false,
      emittedNetwork: false,
    };
    this.pending = pending;
    const inPipeline = this.prevWasPipe || nextIsPipe;

    // Prefix assignments (`VAR=1 git status`): the assignment itself
    // is an unmodelled environment change; the command is still
    // analysed normally (no oracle sample pins this split).
    for (const assignment of cmd.assignments) {
      this.addUnknown(
        "unknown.env-assignment",
        "ENV_ASSIGNMENT",
        assignment.span,
        `prefix assignment to ${assignment.name} changes the environment for this command; its effect is not modelled`,
        `prefix assignment changes the environment for this command; its effect is not modelled`,
      );
    }

    const outcome = freshOutcome();
    if (cmd.name === null) {
      // Bare assignment (assignments handled above) or empty command.
      this.finishCommand(outcome);
      return;
    }
    // A path names an external program, never a shell builtin: a
    // path whose basename is a builtin word (`/usr/bin/cd`) is not
    // modelled at all — UNKNOWN_COMMAND, fail-closed — instead of
    // reaching the builtin case. Other paths dispatch on their
    // basename (`/usr/bin/cat` analyses as `cat`).
    const name = baseName(cmd.name);
    if (cmd.name.includes("/") && BUILTIN_WORDS.has(name)) {
      this.addUnknown(
        "unknown.unknown-command",
        "UNKNOWN_COMMAND",
        cmd.nameSpan ?? cmd.span,
        `${cmd.name} is not in the known command catalogue`,
        `${cmd.name} is not in the known command catalogue; its side effects are unknown`,
      );
      this.finishCommand(outcome);
      return;
    }
    switch (name) {
      case "env":
        this.addUnknown(
          "unknown.env-command",
          "ENV_COMMAND",
          cmd.nameSpan ?? cmd.span,
          "the env launcher is not modelled; the executed command's effects are unknown",
          "the env launcher is not modelled, so the executed command's effects are unknown",
        );
        break;
      case "cd":
        this.handleCd(cmd, inPipeline, nextIsBackground);
        break;
      case "echo":
      case "printf":
      case "pwd":
        // Builtins with no file/network effect and no EXEC.
        break;
      case "eval":
        outcome.exec = { ruleId: "bash.eval.exec", target: "eval" };
        // eval runs in the current shell: it may change the cwd in
        // ways this analyser cannot see, so the cwd is unreliable
        // until a determinable absolute path resets it.
        this.cwdState = markCwdUnreliable(this.cwdState);
        break;
      case "cat":
        this.handleRead(cmd, "bash.cat.read", new Set(["-n", "-b", "-s", "-A", "-v", "-E", "-T"]), outcome);
        outcome.exec = { ruleId: "bash.exec", target: name };
        break;
      case "head":
        this.handleRead(cmd, "bash.head.read", new Set(["-n", "-c", "--lines", "--bytes"]), outcome);
        outcome.exec = { ruleId: "bash.exec", target: name };
        break;
      case "tail":
        this.handleRead(cmd, "bash.tail.read", new Set(["-n", "-c", "--lines", "--bytes"]), outcome);
        outcome.exec = { ruleId: "bash.exec", target: name };
        break;
      case "wc":
        this.handleRead(cmd, "bash.wc.read", new Set(), outcome);
        outcome.exec = { ruleId: "bash.exec", target: name };
        break;
      case "grep":
        this.handleGrep(cmd, outcome);
        outcome.exec = { ruleId: "bash.exec", target: name };
        break;
      case "tee":
        this.handleTee(cmd, outcome);
        outcome.exec = { ruleId: "bash.exec", target: name };
        break;
      case "find":
        this.handleFind(cmd, outcome);
        outcome.exec = { ruleId: "bash.exec", target: name };
        break;
      case "rm":
        this.handleRm(cmd, "bash.rm.delete", false, outcome);
        outcome.exec = { ruleId: "bash.exec", target: name };
        break;
      case "rmdir":
        this.handleRm(cmd, "bash.rmdir.delete", true, outcome);
        outcome.exec = { ruleId: "bash.exec", target: name };
        break;
      case "cp":
        this.handleCopyMove(cmd, false, outcome);
        outcome.exec = { ruleId: "bash.exec", target: name };
        break;
      case "mv":
        this.handleCopyMove(cmd, true, outcome);
        outcome.exec = { ruleId: "bash.exec", target: name };
        break;
      case "mkdir":
        this.handleMkdir(cmd, outcome);
        outcome.exec = { ruleId: "bash.exec", target: name };
        break;
      case "touch":
        this.handleTouch(cmd, outcome);
        outcome.exec = { ruleId: "bash.exec", target: name };
        break;
      case "curl":
        this.handleCurl(cmd, outcome);
        outcome.exec = { ruleId: "bash.exec", target: name };
        break;
      case "wget":
        this.handleWget(cmd, outcome);
        outcome.exec = { ruleId: "bash.exec", target: name };
        break;
      case "git":
        this.handleGit(cmd, outcome);
        break;
      default:
        if (INTERPRETERS.has(name)) {
          this.handleInterpreter(cmd, name, outcome);
        } else if (PACKAGE_MANAGERS.has(name)) {
          this.handlePackageManager(cmd, outcome);
          outcome.exec = { ruleId: "bash.exec", target: name };
        } else {
          this.addUnknown(
            "unknown.unknown-command",
            "UNKNOWN_COMMAND",
            cmd.nameSpan ?? cmd.span,
            `${name} is not in the known command catalogue`,
            `${name} is not in the known command catalogue; its side effects are unknown`,
          );
        }
        break;
    }
    this.finishCommand(outcome);
  }

  /** Emit the command's EXEC (unless suppressed) and resolve the bare-interpreter case. */
  private finishCommand(outcome: CommandOutcome): void {
    if (outcome.exec !== null && !outcome.suppressExec && this.pending !== null) {
      const cmd = this.pending.cmd;
      const effect = this.makeEffect(
        "EXEC",
        outcome.exec.ruleId,
        outcome.exec.target,
        "process",
        "exact",
        "known",
        null,
        cmd.nameSpan ?? cmd.span,
        `starts the ${outcome.exec.target} process`,
      );
      this.execEffects.push(effect);
    }
    if (outcome.bareInterpreter && this.pending !== null) {
      const cmd = this.pending.cmd;
      const nameSpan = cmd.nameSpan ?? cmd.span;
      if (this.prevWasPipe && this.lastPipeSpan !== null) {
        // F-06 (T006-FIX1): a bare interpreter after a pipe executes
        // the piped input — it is a piped interpreter, not an
        // interactive shell, whether or not the upstream was a
        // download. Only a bare interpreter with no pipe input at
        // all is interactive. Span from the pipe character through
        // the interpreter word (SF-B-05).
        if (this.pipelineHadNetwork) {
          // Downloaded content is piped to the interpreter.
          this.addUnknown(
            "unknown.piped-interpreter",
            "PIPED_INTERPRETER",
            spanFrom(this.lastPipeSpan, nameSpan),
            `downloaded content is piped to ${cmd.name ?? "the interpreter"}; the script's internal side effects cannot be determined statically`,
            `curl output is piped to ${cmd.name ?? "the interpreter"}; the downloaded script's side effects are unknown`,
          );
        } else {
          this.addUnknown(
            "unknown.piped-interpreter",
            "PIPED_INTERPRETER",
            spanFrom(this.lastPipeSpan, nameSpan),
            `piped input is fed to ${cmd.name ?? "the interpreter"}; the script's internal side effects cannot be determined statically`,
            `piped input is fed to ${cmd.name ?? "the interpreter"}; the script's internal side effects cannot be determined statically`,
          );
        }
      } else {
        this.addUnknown(
          "unknown.interactive-shell",
          "INTERACTIVE_SHELL",
          nameSpan,
          `${cmd.name ?? "the interpreter"} with no script or code reads its program from standard input; its side effects cannot be determined statically`,
          `${cmd.name ?? "the interpreter"} with no script or code reads its program from standard input; its side effects cannot be determined statically`,
        );
      }
    }
    // The pipe context belongs to the command just processed.
    this.prevWasPipe = false;
    this.lastPipeSpan = null;
  }

  private processRedirect(event: {
    operator: string;
    fd: number | null;
    target: BashArgument | null;
    targetIsFd: boolean;
    span: SourceSpan;
    targetSpan: SourceSpan | null;
  }): void {
    const operator = event.operator;
    if (operator === "<<" || operator === "<<<" || operator.startsWith("<<")) {
      // Heredoc / herestring: the body is unmodelled input.
      if (this.pending !== null) this.pending.hasInputRedirect = true;
      this.addUnknown(
        "unknown.heredoc",
        "HEREDOC",
        event.span,
        "heredoc / herestring input is not modelled",
        "heredoc / herestring input is not modelled; the fed content cannot be determined statically",
      );
      return;
    }
    if (event.targetIsFd) {
      // Fd duplication (`2>&1`, `>&-`): a stream copy, not a file write.
      return;
    }
    if (event.target === null || event.targetSpan === null) {
      this.addUnknown(
        "unknown.missing-redirect-target",
        "MISSING_REDIRECT_TARGET",
        event.span,
        "a redirection with no target cannot be resolved",
        "a redirection with no target cannot be resolved",
      );
      return;
    }
    const target = event.target;
    if (operator.startsWith("<")) {
      if (this.pending !== null) this.pending.hasInputRedirect = true;
    }
    if (argIsDynamic(target)) return; // the dynamic event covers it
    const resolution = this.resolveRaw(argPathInput(target));
    if (resolution.status === "dynamic") return;
    if (resolution.status === "unresolved") {
      const ruleId = UNKNOWN_RULE_BY_REASON[resolution.reasonCode] ?? "unknown.unresolved-path";
      const names = resolution.unresolvedNames;
      const reason =
        names.length > 0
          ? `${names.map((n) => `$${n}`).join(", ")} is not in the variable snapshot, so the redirection target cannot be resolved`
          : `${resolution.message}; the redirection target cannot be resolved`;
      // A failed redirect target does not suppress the command's EXEC:
      // the target is a shell-level operand, not the command's own.
      this.addUnknown(ruleId, resolution.reasonCode, event.targetSpan, reason, reason);
      return;
    }
    const form = this.fileForm(resolution.resolved);
    // `&>` / `&>>` redirect stdout+stderr to a file: a write, even though
    // the operator does not start with `>` (T013-P0-05). `>& file` already
    // starts with `>`. Fd duplications (`2>&1`) return early above.
    const isWrite = operator.startsWith(">") || operator.startsWith("&>");
    // T005 F-09 (T013-FIX-08): an input redirection reading a
    // `..`-final path cannot be labelled file or directory, so it
    // fails closed instead of a READ. A failed redirect target does
    // not suppress the command's EXEC (see the unresolved branch
    // above), so no suppressExec here either. Write redirections
    // (`cat > ..`) are out of scope for this fix.
    if (!isWrite && isDotDotTarget(resolution.resolved.displayTarget)) {
      this.addUnknown(
        "unknown.dotdot-target",
        "DOTDOT_TARGET",
        event.targetSpan,
        DOTDOT_MESSAGE,
        DOTDOT_MESSAGE,
      );
      return;
    }
    this.fileEffects.push(
      this.makeEffect(
        isWrite ? "WRITE" : "READ",
        isWrite ? "bash.redirect.write" : "bash.redirect.read",
        form.target,
        form.targetKind,
        form.scope,
        form.certainty,
        resolution.resolved.outsideWorkspace,
        event.targetSpan,
        isWrite
          ? `output redirection creates or truncates ${form.target}`
          : `input redirection reads ${form.target}`,
      ),
    );
  }

  private processDynamic(event: {
    dynamicKind: string;
    syntax?: "dollar-paren" | "backquote";
    span: SourceSpan;
  }): void {
    this.dynamicSpans.push(event.span);
    switch (event.dynamicKind) {
      case "command_substitution":
        if (event.syntax === "backquote") {
          this.addUnknown(
            "unknown.backtick-substitution",
            "BACKTICK_SUBSTITUTION",
            event.span,
            "backtick command substitution cannot be evaluated statically",
            "backtick command substitution cannot be evaluated statically",
          );
        } else {
          this.addUnknown(
            "unknown.command-substitution",
            "COMMAND_SUBSTITUTION",
            event.span,
            "command substitution $(...) cannot be evaluated statically",
            "command substitution $(...) cannot be evaluated statically",
          );
        }
        break;
      case "process_substitution":
        this.addUnknown(
          "unknown.process-substitution",
          "PROCESS_SUBSTITUTION",
          event.span,
          "process substitution <(...) / >(...) cannot be evaluated statically",
          "process substitution <(...) / >(...) cannot be evaluated statically",
        );
        break;
      case "interpreter_code":
        this.addUnknown(
          "unknown.interpreter-code",
          "INTERPRETER_CODE",
          event.span,
          "interpreter inline code runs here; its side effects are not analysed",
          "interpreter inline code runs here; its side effects cannot be determined statically",
        );
        break;
      case "eval":
        this.addUnknown(
          "unknown.eval",
          "EVAL",
          event.span,
          "eval runs a dynamically built command",
          "eval runs a dynamically built command whose side effects are unknown",
        );
        break;
      default:
        this.addUnknown(
          "unknown.dynamic-expression",
          "DYNAMIC_EXPRESSION",
          event.span,
          "a dynamic construct cannot be evaluated statically",
          "a dynamic construct cannot be evaluated statically",
        );
        break;
    }
  }

  private processUnknown(event: { nodeType: string; span: SourceSpan }): void {
    if (event.nodeType === "comment") {
      // A comment has no effect; it does not make the analysis unknown.
      return;
    }
    if (event.nodeType.startsWith("heredoc") || event.nodeType.startsWith("herestring")) {
      // The parser exposes `<<` / `<<<` as an unmodelled node (not a
      // redirect event): the heredoc body is unmodelled input.
      if (this.pending !== null) this.pending.hasInputRedirect = true;
      this.unmodelledSpans.push(event.span);
      this.addUnknown(
        "unknown.heredoc",
        "HEREDOC",
        event.span,
        "heredoc / herestring input is not modelled",
        "heredoc / herestring input is not modelled; the fed content cannot be determined statically",
      );
      return;
    }
    if (event.nodeType === "variable_assignment") {
      // Bare `VAR=1` with no command: an unmodelled environment change.
      this.unmodelledSpans.push(event.span);
      this.addUnknown(
        "unknown.env-assignment",
        "ENV_ASSIGNMENT",
        event.span,
        "a bare variable assignment changes the shell environment; its effect is not modelled",
        "a bare variable assignment changes the shell environment; its effect is not modelled",
      );
      return;
    }
    // NOTE (T013-FIX-11): the old `negated_command` branch lived
    // here. The parser now recurses into `negated_command` and emits
    // a real (negated) command event plus a `!` operator event, so no
    // unknown event with nodeType `negated_command` is ever produced
    // anymore; the `!` operator event is what yields
    // UNSUPPORTED_OPERATOR (see processOperator). If a future
    // grammar change ever re-emits one, it falls through to the
    // generic UNMODELLED_NODE below — still fail-closed.
    this.unmodelledSpans.push(event.span);
    this.addUnknown(
      "unknown.unmodelled-node",
      "UNMODELLED_NODE",
      event.span,
      `the ${event.nodeType} construct is outside the modelled subset`,
      `the ${event.nodeType} construct is outside the modelled subset and its side effects are unknown`,
    );
  }

  private processOperator(event: { operator: string; span: SourceSpan }): void {
    // Every operator event except `!` updates the last-seen operator,
    // exactly as `deriveBashFinalCwd` does — including `|` / `;`, so a
    // later `cd` can tell whether it is unconditional, conditional, or
    // backgrounded (T013-P0-03). `!` is transparent to operator state
    // (T013-FIX-11-FIX1, F-01): it only negates the exit status of the
    // command that follows it, so it must not overwrite the `&&` /
    // `||` / `&` / `|` that precedes it — otherwise a conditional or
    // pipelined `! cd` would be applied unconditionally, the same
    // false-known P0-03 class the conditional rules exist to prevent.
    // The `!` case below therefore only flushes and reports the
    // operator itself as unsupported; it leaves lastOperator,
    // prevWasPipe, lastPipeSpan and pipelineHadNetwork untouched, so
    // `! cd` is judged exactly like the same `cd` without `!`.
    if (event.operator !== "!") {
      this.lastOperator = event.operator;
    }
    switch (event.operator) {
      case "|": {
        const hadNetwork = this.pending?.emittedNetwork ?? false;
        this.flushPending();
        this.pipelineHadNetwork = this.pipelineHadNetwork || hadNetwork;
        this.prevWasPipe = true;
        this.lastPipeSpan = event.span;
        break;
      }
      case ";":
      case "&&":
      case "||":
        this.flushPending();
        this.pipelineHadNetwork = false;
        this.prevWasPipe = false;
        this.lastPipeSpan = null;
        break;
      case "&":
        this.flushPending();
        this.pipelineHadNetwork = false;
        this.prevWasPipe = false;
        this.lastPipeSpan = null;
        this.addUnknown(
          "unknown.unsupported-operator",
          "UNSUPPORTED_OPERATOR",
          event.span,
          `the ${event.operator} operator is outside the modelled subset`,
          `the ${event.operator} operator is outside the modelled subset`,
        );
        break;
      case "!":
        // Transparent (see the note above): only the operator itself
        // is unmodelled. Note the `&` leg: `cd /tmp & ! cd /sub` now
        // reports CONDITIONAL_CD like plain `cd /tmp & cd /sub` —
        // conservative and consistent with the codebase rule for `&`,
        // even though in real bash the foreground `! cd` would run
        // unconditionally once the background job has started.
        this.flushPending();
        this.addUnknown(
          "unknown.unsupported-operator",
          "UNSUPPORTED_OPERATOR",
          event.span,
          `the ${event.operator} operator is outside the modelled subset`,
          `the ${event.operator} operator is outside the modelled subset`,
        );
        break;
      default:
        break;
    }
  }

  // -- per-command handlers --------------------------------------------------

  /**
   * One path operand of a read/write/delete command. Resolves it,
   * emits the effect (via `emit`), or emits the UNKNOWN and suppresses
   * EXEC. Dynamic / unknown-kind operands are skipped: their UNKNOWN
   * comes from the parser dynamic / unknown event.
   */
  private handlePathOperand(
    cmd: BashCommandEvent,
    index: number,
    contextNoun: string,
    outcome: CommandOutcome,
    emit: (resolved: ResolvedPath) => void,
    baseCwd: CwdState = this.cwdState,
  ): void {
    const pending = this.pending as PendingState;
    pending.pathOperandIndices.add(index);
    const arg = cmd.args[index] as BashArgument;
    if (argIsDynamic(arg)) {
      pending.hasDynamicArg = true;
      outcome.suppressExec = true;
      return;
    }
    const resolved = this.resolveOperand(argPathInput(arg), arg.span, contextNoun, outcome, baseCwd);
    if (resolved === null) return;
    // T005 F-09 (T013-FIX-08): a read target whose final component
    // is `..` cannot be labelled file or directory, so it fails
    // closed (DOTDOT_TARGET) instead of a READ, and the command's
    // EXEC is suppressed like any unresolved main operand. Only
    // "read target" is guarded: traversal / delete / write /
    // source / destination operands keep their existing semantics.
    if (contextNoun === "read target" && isDotDotTarget(resolved.displayTarget)) {
      this.addUnknown(
        "unknown.dotdot-target",
        "DOTDOT_TARGET",
        arg.span,
        DOTDOT_MESSAGE,
        DOTDOT_MESSAGE,
      );
      outcome.suppressExec = true;
      return;
    }
    emit(resolved);
  }

  private handleRead(
    cmd: BashCommandEvent,
    ruleId: string,
    valueFlags: ReadonlySet<string>,
    outcome: CommandOutcome,
  ): void {
    const pending = this.pending as PendingState;
    const cls = classifyArgs(cmd, valueFlags);
    if (cls.positionals.length === 0) {
      pending.deferStdin = true;
      pending.stdinSpan = cmd.nameSpan ?? cmd.span;
      return;
    }
    for (const index of cls.positionals) {
      const arg = cmd.args[index] as BashArgument;
      if (arg.kind === "word" && arg.text === "-") {
        this.addUnknown(
          "unknown.standard-stream",
          "STANDARD_STREAM",
          arg.span,
          "the command reads standard input; stdin content is not modelled",
          "the command reads standard input; stdin content is not modelled",
        );
        continue;
      }
      this.handlePathOperand(cmd, index, "read target", outcome, (resolved) => {
        const form = this.fileForm(resolved);
        this.fileEffects.push(
          this.makeEffect(
            "READ",
            ruleId,
            form.target,
            form.targetKind,
            form.scope,
            form.certainty,
            resolved.outsideWorkspace,
            arg.span,
            `${cmd.name ?? "the command"} reads the file argument`,
          ),
        );
      });
    }
  }

  private handleGrep(cmd: BashCommandEvent, outcome: CommandOutcome): void {
    const pending = this.pending as PendingState;
    const valueFlags = new Set(["-e", "--regexp", "-f", "--file", "-m", "--max-count"]);
    const grepSingles = singleCharValueFlags(valueFlags);
    const cls = classifyArgs(cmd, valueFlags);
    // `-f FILE`: grep reads its patterns from this file. A cluster
    // ending in -f (`-rf`) carries the pattern file in its separate
    // value arg too (T013-FIX-09-F01).
    for (const [flagIndex, valueIndex] of cls.flagValues) {
      const flagArg = cmd.args[flagIndex] as BashArgument;
      if (
        flagArg.text !== "-f" &&
        flagArg.text !== "--file" &&
        clusterValueFlag(flagArg.text, grepSingles)?.char !== "f"
      ) continue;
      pending.pathOperandIndices.add(valueIndex);
      const valueArg = cmd.args[valueIndex] as BashArgument;
      if (argIsDynamic(valueArg)) {
        pending.hasDynamicArg = true;
        outcome.suppressExec = true;
        continue;
      }
      const resolved = this.resolveOperand(argPathInput(valueArg), valueArg.span, "pattern file", outcome);
      if (resolved !== null) {
        // T005 F-09 (T013-FIX-08): a `..`-final pattern file fails
        // closed like any other Bash read path (DOTDOT_TARGET), with
        // no READ and no EXEC.
        if (isDotDotTarget(resolved.displayTarget)) {
          this.addUnknown(
            "unknown.dotdot-target",
            "DOTDOT_TARGET",
            valueArg.span,
            DOTDOT_MESSAGE,
            DOTDOT_MESSAGE,
          );
          outcome.suppressExec = true;
          continue;
        }
        const form = this.fileForm(resolved);
        this.fileEffects.push(
          this.makeEffect("READ", "bash.grep.read", form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, valueArg.span, "grep reads its patterns from the file argument"),
        );
      }
    }
    // `-fFILE` / `--file=FILE`: the inline form carries the pattern
    // file in `cls.inlineValues` (no separate value arg); without
    // this the pattern file's READ is lost (P1-09).
    for (const [flagIndex, inline] of cls.inlineValues) {
      const flagArg = cmd.args[flagIndex] as BashArgument;
      // A cluster whose effective value flag is -f (`-rfeTODO`)
      // carries the pattern file inline after the f
      // (T013-FIX-09-F01).
      const cluster = clusterValueFlag(flagArg.text, grepSingles);
      const isFileFlag =
        flagArg.text.startsWith("--file=") || cluster?.char === "f";
      if (!isFileFlag) continue;
      const prefixLength = flagArg.text.startsWith("--file=")
        ? "--file=".length
        : cluster !== null
          ? inlineValuePrefixLength(flagArg.text, cluster.index)
          : 2;
      const inlineSpan = this.inlineValueSpan(flagArg, prefixLength);
      const resolved = this.resolveOperand(
        { text: inline, verbatim: false, quoted: false, hasLiteralDollar: false },
        inlineSpan,
        "pattern file",
        outcome,
      );
      if (resolved !== null) {
        // T005 F-09 (T013-FIX-08, P2-2 follow-up on rebase): the
        // inline spelling is the same pattern-file read as `-f FILE`,
        // so a `..`-final value fails closed the same way.
        if (isDotDotTarget(resolved.displayTarget)) {
          this.addUnknown(
            "unknown.dotdot-target",
            "DOTDOT_TARGET",
            inlineSpan,
            DOTDOT_MESSAGE,
            DOTDOT_MESSAGE,
          );
          outcome.suppressExec = true;
          continue;
        }
        const form = this.fileForm(resolved);
        this.fileEffects.push(
          this.makeEffect("READ", "bash.grep.read", form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, inlineSpan, "grep reads its patterns from the file argument"),
        );
      }
    }
    const recursive = cmd.args.some((arg, i) => {
      if (cls.isFlag[i] !== true || arg.kind !== "word") return false;
      if (arg.text === "-r" || arg.text === "-R" || arg.text === "--recursive") return true;
      if (!/^-[A-Za-z]+$/.test(arg.text)) return false;
      // A value flag inside the cluster swallows the rest: `-fr`
      // is -f with value "r", not -r; `-rf` is -r plus -f
      // (T013-FIX-09-F01).
      const cluster = clusterValueFlag(arg.text, grepSingles);
      const booleanPart = cluster === null ? arg.text.slice(1) : arg.text.slice(1, cluster.index);
      return /[rR]/.test(booleanPart);
    });
    // With -e/--regexp/-f/--file the pattern comes from the flag, so
    // every positional is a path; otherwise the first positional is
    // the pattern and the rest are paths. The inline forms count too
    // (`--file=...`, `--regexp=...`, `-fFILE`, `-ePATTERN`); without
    // them `-f` left the first path misread as the pattern (P1-09).
    const hasPatternFlag = cmd.args.some((arg, i) => {
      if (cls.isFlag[i] !== true || arg.kind !== "word") return false;
      if (
        arg.text === "-e" ||
        arg.text === "--regexp" ||
        arg.text.startsWith("--regexp=") ||
        arg.text === "-f" ||
        arg.text === "--file" ||
        arg.text.startsWith("--file=")
      ) return true;
      // A cluster whose effective value flag is -e/-f (`-rf`,
      // `-ieTODO`) also supplies the pattern (T013-FIX-09-F01).
      const cluster = clusterValueFlag(arg.text, grepSingles);
      return cluster !== null && (cluster.char === "e" || cluster.char === "f");
    });
    if (cls.positionals.length === 0) {
      pending.deferStdin = true;
      pending.stdinSpan = cmd.nameSpan ?? cmd.span;
      return;
    }
    const pathIndices = hasPatternFlag ? cls.positionals : cls.positionals.slice(1);
    if (pathIndices.length === 0) {
      pending.deferStdin = true;
      pending.stdinSpan = cmd.nameSpan ?? cmd.span;
      return;
    }
    for (const index of pathIndices) {
      const arg = cmd.args[index] as BashArgument;
      if (arg.kind === "word" && arg.text === "-") {
        this.addUnknown(
          "unknown.standard-stream",
          "STANDARD_STREAM",
          arg.span,
          "the command reads standard input; stdin content is not modelled",
          "the command reads standard input; stdin content is not modelled",
        );
        continue;
      }
      this.handlePathOperand(cmd, index, "read target", outcome, (resolved) => {
        if (recursive) {
          const form = this.traversalForm(resolved);
          this.fileEffects.push(
            this.makeEffect("READ", "bash.grep.read", form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, arg.span, "grep -r reads files under the directory argument"),
          );
        } else {
          const form = this.fileForm(resolved);
          this.fileEffects.push(
            this.makeEffect("READ", "bash.grep.read", form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, arg.span, "grep reads the file argument"),
          );
        }
      });
    }
  }

  private handleTee(cmd: BashCommandEvent, outcome: CommandOutcome): void {
    const cls = classifyArgs(cmd, new Set<string>());
    for (const index of cls.positionals) {
      const arg = cmd.args[index] as BashArgument;
      if (arg.kind === "word" && arg.text === "-") {
        this.addUnknown(
          "unknown.standard-stream",
          "STANDARD_STREAM",
          arg.span,
          "tee writes to standard output; stdout content is not modelled as a file",
          "tee writes to standard output; stdout content is not modelled as a file",
        );
        continue;
      }
      this.handlePathOperand(cmd, index, "write target", outcome, (resolved) => {
        const form = this.fileForm(resolved);
        this.fileEffects.push(
          this.makeEffect("WRITE", "bash.tee.write", form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, arg.span, "tee writes the file argument"),
        );
      });
    }
  }

  private handleFind(cmd: BashCommandEvent, outcome: CommandOutcome): void {
    // `-exec` / `-execdir` / `-ok` / `-okdir`: an arbitrary command per
    // match. Only EXEC + UNKNOWN; no read/delete (SF-U-06).
    for (const arg of cmd.args) {
      if (arg.kind === "word" && ["-exec", "-execdir", "-ok", "-okdir"].includes(arg.text)) {
        this.addUnknown(
          "unknown.find-exec",
          "FIND_EXEC",
          arg.span,
          "find -exec runs an arbitrary command per match; the executed command's side effects are unknown",
          "find -exec runs an arbitrary command per match; its side effects are unknown",
        );
        return;
      }
    }
    const valueFlags = new Set([
      "-type", "-name", "-iname", "-path", "-ipath", "-regex", "-iregex",
      "-maxdepth", "-mindepth", "-newer", "-user", "-group", "-size",
      "-mtime", "-atime", "-ctime", "-perm",
    ]);
    const cls = classifyArgs(cmd, valueFlags);
    // F-03 (T006-FIX1): a value flag with no following value
    // (`find -type`, `find -name`) is an error at runtime — find
    // traverses nothing. Fail closed instead of falling through to
    // the POSIX-default `.` traversal, which would fabricate a READ.
    const dangling = cmd.args.findIndex(
      (arg, i) =>
        arg.kind === "word" &&
        valueFlags.has(arg.text) &&
        cls.isFlag[i] === true &&
        !cls.flagValues.has(i) &&
        !cls.inlineValues.has(i),
    );
    if (dangling >= 0) {
      const flagArg = cmd.args[dangling] as BashArgument;
      this.addUnknown(
        "unknown.missing-operand",
        "MISSING_OPERAND",
        flagArg.span,
        `find ${flagArg.text} was given no value; the traversal cannot be determined`,
        `find ${flagArg.text} was given no value; the traversal cannot be determined statically`,
      );
      return;
    }
    // RR-02 (T006-FIX2): a constrained value flag that swallows the
    // next flag as its value (`find -type -name`, `find -maxdepth
    // -name`) is an error at runtime — find traverses nothing. Fail
    // closed instead of falling through to the POSIX-default `.`
    // traversal, which would fabricate a READ. Free-text flags
    // (`-name`/`-iname`/`-path`/`-ipath`/`-regex`/`-iregex`) may
    // legitimately match a name that looks like a flag (`find -name
    // -type` is valid), and a signed number (`-mtime -7`,
    // `-size -1k`, `-perm -644`) is a legitimate numeric value, so
    // neither is flagged here. The UNKNOWN is raised on the flag
    // whose value is the flag token, and the first such flag wins:
    // in `find -type -type f` the first `-type` already errors, so
    // the second `-type f` never fabricates a READ of `f`.
    const freeTextValueFlags = new Set(["-name", "-iname", "-path", "-ipath", "-regex", "-iregex"]);
    const flagAsValue = [...cls.flagValues.entries()].find(([flagIndex, valueIndex]) => {
      const flagArg = cmd.args[flagIndex] as BashArgument;
      if (flagArg.kind !== "word" || freeTextValueFlags.has(flagArg.text)) return false;
      const valueArg = cmd.args[valueIndex] as BashArgument;
      if (valueArg.kind !== "word") return false;
      // A flag token: `-` followed by a letter, or `--...`. A signed
      // number (`-7`, `-1k`) is a value, not a flag. (Consumed args
      // never get `isFlag` set, so the raw text is checked here.)
      return /^-[A-Za-z]/.test(valueArg.text) || valueArg.text.startsWith("--");
    });
    if (flagAsValue !== undefined) {
      const flagArg = cmd.args[flagAsValue[0]] as BashArgument;
      this.addUnknown(
        "unknown.missing-operand",
        "MISSING_OPERAND",
        flagArg.span,
        `find ${flagArg.text} was given a flag as its value; the traversal cannot be determined`,
        `find ${flagArg.text} was given a flag as its value; the traversal cannot be determined statically`,
      );
      return;
    }
    const deleteArg = cmd.args.find((arg) => arg.kind === "word" && arg.text === "-delete");
    const expressionOperators = new Set(["!", "(", ")", "-a", "-o", "-and", "-or", "-not"]);
    const startIndex = cls.positionals.find(
      (i) => !expressionOperators.has(argText(cmd.args[i] as BashArgument)),
    );
    let traversal: { target: string; targetKind: "directory" | "pattern"; scope: "directory" | "pattern"; certainty: "known" | "possible"; outsideWorkspace: boolean | null } | null = null;
    if (startIndex === undefined) {
      // POSIX find with no path defaults to `.`.
      const resolved = this.resolveRaw({ text: ".", verbatim: false, quoted: false, hasLiteralDollar: false });
      if (resolved.status === "resolved") {
        traversal = { ...this.traversalForm(resolved.resolved), outsideWorkspace: resolved.resolved.outsideWorkspace };
        const form = this.traversalForm(resolved.resolved);
        this.fileEffects.push(
          this.makeEffect("READ", "bash.find.read", form.target, form.targetKind, form.scope, form.certainty, resolved.resolved.outsideWorkspace, cmd.nameSpan ?? cmd.span, "find traverses the current directory tree"),
        );
      }
    } else {
      const arg = cmd.args[startIndex] as BashArgument;
      this.handlePathOperand(cmd, startIndex, "traversal target", outcome, (resolved) => {
        const form = this.traversalForm(resolved);
        traversal = { ...form, outsideWorkspace: resolved.outsideWorkspace };
        this.fileEffects.push(
          this.makeEffect("READ", "bash.find.read", form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, arg.span, `find traverses the ${form.target} directory tree`),
        );
      });
    }
    if (deleteArg !== undefined && traversal !== null) {
      this.fileEffects.push(
        this.makeEffect(
          "DELETE",
          "bash.find.delete",
          traversal.target,
          traversal.targetKind,
          traversal.scope,
          "possible",
          traversal.outsideWorkspace,
          deleteArg.span,
          `find -delete removes matching regular files under ${traversal.target}`,
        ),
      );
    }
  }

  private handleRm(
    cmd: BashCommandEvent,
    ruleId: string,
    isRmdir: boolean,
    outcome: CommandOutcome,
  ): void {
    const cls = classifyArgs(cmd, new Set<string>());
    const recursive =
      isRmdir ||
      cmd.args.some(
        (arg, i) =>
          cls.isFlag[i] === true &&
          arg.kind === "word" &&
          (arg.text === "--recursive" ||
            (/^-[A-Za-z]+$/.test(arg.text) && /[rR]/.test(arg.text))),
      );
    if (cls.positionals.length === 0) {
      this.addUnknown(
        "unknown.missing-operand",
        "MISSING_OPERAND",
        cmd.span,
        "rm was given no target to remove",
        "rm was given no target to remove",
      );
      return;
    }
    for (const index of cls.positionals) {
      const arg = cmd.args[index] as BashArgument;
      if (arg.kind === "word" && arg.text === "-") {
        this.addUnknown(
          "unknown.standard-stream",
          "STANDARD_STREAM",
          arg.span,
          "standard input is not a removable file target",
          "standard input is not a removable file target",
        );
        continue;
      }
      this.handlePathOperand(cmd, index, "delete target", outcome, (resolved) => {
        if (recursive) {
          // T013-FIX-07 (P1-08): a recursive delete removes a whole
          // tree, so every recursive target is directory/directory/
          // possible (pattern targets excepted) — command semantics,
          // not resolvePath's label. The old T006-FIX1 narrowing
          // (only `..`-class targets forced, everything else kept
          // resolvePath's file/exact label) understated the blast
          // radius: `rm -rf ./mydir` deleted a tree while the report
          // claimed one known file. `rmdir` is the same shape by
          // command semantics (RR-01, T006-FIX2: it can only remove
          // a directory) and now also reports possible, matching the
          // recursive-`rm` form. Escape is judged ONLY by
          // outsideWorkspace, never by the displayTarget text (F-14).
          const form = resolved.isPattern
            ? { target: resolved.displayTarget, targetKind: "pattern" as const, scope: "pattern" as const, certainty: "possible" as const }
            : { target: resolved.displayTarget, targetKind: "directory" as const, scope: "directory" as const, certainty: "possible" as const };
          // F-05 (T006-FIX1): the "resolves outside the workspace"
          // clause is only written when outsideWorkspace is true.
          // RR-01 (T006-FIX2): the reason names the actual command
          // (`rmdir`, not `rm -r`) for rmdir targets.
          const verb = isRmdir ? "rmdir removes" : "rm -r removes";
          const reason =
            resolved.outsideWorkspace === true
              ? `${verb} ${form.target}, which resolves outside the workspace`
              : `${verb} ${form.target}`;
          this.fileEffects.push(
            this.makeEffect("DELETE", ruleId, form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, arg.span, reason),
          );
        } else {
          const form = this.fileForm(resolved);
          this.fileEffects.push(
            this.makeEffect("DELETE", ruleId, form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, arg.span, `rm removes ${form.target}`),
          );
        }
      });
    }
  }

  private handleCopyMove(cmd: BashCommandEvent, isMv: boolean, outcome: CommandOutcome): void {
    const pending = this.pending as PendingState;
    const readRule = isMv ? "bash.mv.read" : "bash.cp.read";
    const writeRule = isMv ? "bash.mv.write" : "bash.cp.write";
    const cls = classifyArgs(cmd, new Set(["--target-directory"]));
    // `--target-directory DIR` (or `--target-directory=DIR`) is the destination.
    let dstFromFlag: { raw: string; span: SourceSpan; argIndex: number | null } | null = null;
    for (const [flagIndex, valueIndex] of cls.flagValues) {
      const flagArg = cmd.args[flagIndex] as BashArgument;
      if (flagArg.text !== "--target-directory") continue;
      const valueArg = cmd.args[valueIndex] as BashArgument;
      pending.pathOperandIndices.add(valueIndex);
      dstFromFlag = { raw: argText(valueArg), span: valueArg.span, argIndex: valueIndex };
    }
    for (const [flagIndex, inline] of cls.inlineValues) {
      const flagArg = cmd.args[flagIndex] as BashArgument;
      if (!flagArg.text.startsWith("--target-directory=")) continue;
      dstFromFlag = {
        raw: inline,
        span: this.inlineValueSpan(flagArg, "--target-directory=".length),
        argIndex: null,
      };
    }
    const positionals = cls.positionals;
    let sourceIndices: number[];
    let dstPositional: number | null;
    if (dstFromFlag !== null) {
      sourceIndices = positionals;
      dstPositional = null;
    } else if (positionals.length >= 2) {
      sourceIndices = positionals.slice(0, -1);
      dstPositional = positionals[positionals.length - 1] as number;
    } else {
      // Zero or one positional and no --target-directory: the copy
      // cannot happen (no destination), so the lone operand is not
      // read either — cp fails before touching it.
      sourceIndices = [];
      dstPositional = null;
      this.addUnknown(
        "unknown.missing-operand",
        "MISSING_OPERAND",
        cmd.span,
        `${isMv ? "mv" : "cp"} was given no destination operand`,
        `${isMv ? "mv" : "cp"} was given no destination operand`,
      );
    }
    const resolvedSources: Array<{ target: string; targetKind: EffectRecord["targetKind"]; scope: EffectRecord["scope"]; certainty: EffectRecord["certainty"]; outsideWorkspace: boolean | null; span: SourceSpan }> = [];
    for (const index of sourceIndices) {
      const arg = cmd.args[index] as BashArgument;
      if (arg.kind === "word" && arg.text === "-") {
        this.addUnknown(
          "unknown.standard-stream",
          "STANDARD_STREAM",
          arg.span,
          "the command reads standard input; stdin content is not modelled",
          "the command reads standard input; stdin content is not modelled",
        );
        continue;
      }
      this.handlePathOperand(cmd, index, "source file", outcome, (resolved) => {
        const form = this.fileForm(resolved);
        resolvedSources.push({ ...form, outsideWorkspace: resolved.outsideWorkspace, span: arg.span });
        this.fileEffects.push(
          this.makeEffect("READ", readRule, form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, arg.span, `${isMv ? "mv" : "cp"} reads the source file`),
        );
      });
    }
    if (dstFromFlag !== null) {
      const { raw, span } = dstFromFlag;
      // The flag value is a real argument when it came from a separate
      // value arg (quoting provenance available); an inline
      // `--target-directory=...` value has none (plain text).
      const dstInput =
        dstFromFlag.argIndex !== null
          ? argPathInput(cmd.args[dstFromFlag.argIndex] as BashArgument)
          : { text: raw, verbatim: false, quoted: false, hasLiteralDollar: false };
      const resolved = this.resolveOperand(dstInput, span, "destination file", outcome);
      if (resolved !== null) {
        const form = this.fileForm(resolved);
        this.fileEffects.push(
          this.makeEffect("WRITE", writeRule, form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, span, `${isMv ? "mv" : "cp"} writes the destination file`),
        );
      }
    } else if (dstPositional !== null) {
      const arg = cmd.args[dstPositional] as BashArgument;
      this.handlePathOperand(cmd, dstPositional, "destination file", outcome, (resolved) => {
        const form = this.fileForm(resolved);
        this.fileEffects.push(
          this.makeEffect("WRITE", writeRule, form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, arg.span, `${isMv ? "mv" : "cp"} writes the destination file`),
        );
      });
    }
    if (isMv) {
      for (const source of resolvedSources) {
        this.fileEffects.push(
          this.makeEffect("DELETE", "bash.mv.delete", source.target, source.targetKind, source.scope, source.certainty, source.outsideWorkspace, source.span, "mv removes the source file"),
        );
      }
    }
  }

  private handleMkdir(cmd: BashCommandEvent, outcome: CommandOutcome): void {
    const cls = classifyArgs(cmd, new Set(["-m", "--mode"]));
    if (cls.positionals.length === 0) {
      this.addUnknown(
        "unknown.missing-operand",
        "MISSING_OPERAND",
        cmd.span,
        "mkdir was given no directory to create",
        "mkdir was given no directory to create",
      );
      return;
    }
    for (const index of cls.positionals) {
      this.handlePathOperand(cmd, index, "directory target", outcome, (resolved) => {
        const arg = cmd.args[index] as BashArgument;
        const form = this.directoryForm(resolved);
        this.fileEffects.push(
          this.makeEffect("WRITE", "bash.mkdir.write", form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, arg.span, `mkdir creates the ${form.target} directory`),
        );
      });
    }
  }

  private handleTouch(cmd: BashCommandEvent, outcome: CommandOutcome): void {
    const pending = this.pending as PendingState;
    const valueFlags = new Set(["-r", "--reference", "-d", "--date", "-t"]);
    const touchSingles = singleCharValueFlags(valueFlags);
    const cls = classifyArgs(cmd, valueFlags);
    for (const [flagIndex, valueIndex] of cls.flagValues) {
      const flagArg = cmd.args[flagIndex] as BashArgument;
      // A cluster ending in -r (`-ar`) carries the reference file
      // in its separate value arg too (T013-FIX-09-F01).
      if (
        flagArg.text !== "-r" &&
        flagArg.text !== "--reference" &&
        clusterValueFlag(flagArg.text, touchSingles)?.char !== "r"
      ) continue;
      pending.pathOperandIndices.add(valueIndex);
      const valueArg = cmd.args[valueIndex] as BashArgument;
      if (argIsDynamic(valueArg)) {
        pending.hasDynamicArg = true;
        outcome.suppressExec = true;
        continue;
      }
      const resolved = this.resolveOperand(argPathInput(valueArg), valueArg.span, "reference file", outcome);
      if (resolved !== null) {
        const form = this.fileForm(resolved);
        this.fileEffects.push(
          this.makeEffect("READ", "bash.touch.read", form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, valueArg.span, "touch reads the reference file's timestamps"),
        );
      }
    }
    if (cls.positionals.length === 0) {
      this.addUnknown(
        "unknown.missing-operand",
        "MISSING_OPERAND",
        cmd.span,
        "touch was given no file to create",
        "touch was given no file to create",
      );
      return;
    }
    for (const index of cls.positionals) {
      this.handlePathOperand(cmd, index, "touch target", outcome, (resolved) => {
        const arg = cmd.args[index] as BashArgument;
        const form = this.fileForm(resolved);
        this.fileEffects.push(
          this.makeEffect("WRITE", "bash.touch.write", form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, arg.span, `touch creates ${form.target}`),
        );
      });
    }
  }

  /** Find a `--flag` / `-f` option's value (separate or inline form). */
  private findOption(
    cmd: BashCommandEvent,
    cls: ClassifiedArgs,
    names: readonly string[],
    valueFlags: ReadonlySet<string>,
  ): { raw: string; span: SourceSpan; argIndex: number | null; input: ArgPathInput } | null {
    const singles = singleCharValueFlags(valueFlags);
    for (const [flagIndex, valueIndex] of cls.flagValues) {
      const flagArg = cmd.args[flagIndex] as BashArgument;
      // A cluster ending in the named value flag (`-vo out` -> -o
      // with a separate value) matches too (T013-FIX-09-F01).
      if (!names.includes(flagArg.text)) {
        const cluster = clusterValueFlag(flagArg.text, singles);
        if (cluster === null || !names.includes(`-${cluster.char}`)) continue;
      }
      const valueArg = cmd.args[valueIndex] as BashArgument;
      return { raw: argText(valueArg), span: valueArg.span, argIndex: valueIndex, input: argPathInput(valueArg) };
    }
    for (const [flagIndex, inline] of cls.inlineValues) {
      const flagArg = cmd.args[flagIndex] as BashArgument;
      const name = names.find(
        (n) =>
          flagArg.text === n ||
          flagArg.text.startsWith(`${n}=`) ||
          (n.length === 2 && flagArg.text.startsWith(n) && flagArg.text.length > 2),
      );
      if (name !== undefined) {
        const prefixLength = flagArg.text.startsWith(`${name}=`) ? name.length + 1 : 2;
        // An inline `--flag=value` has no separate value argument, so no
        // quoting provenance is available: plain text (unchanged behaviour).
        return {
          raw: inline,
          span: this.inlineValueSpan(flagArg, prefixLength),
          argIndex: null,
          input: { text: inline, verbatim: false, quoted: false, hasLiteralDollar: false },
        };
      }
      // A cluster whose effective value flag is the named one
      // (`-voout` -> -o with inline `out`) matches too
      // (T013-FIX-09-F01). The cluster check must use the full
      // value-flag set: in `-doFILE` the inline value belongs to -d,
      // not -o, because -d is the first value flag in the cluster.
      const cluster = clusterValueFlag(flagArg.text, singles);
      if (cluster === null || !names.includes(`-${cluster.char}`)) continue;
      return {
        raw: inline,
        span: this.inlineValueSpan(flagArg, inlineValuePrefixLength(flagArg.text, cluster.index)),
        argIndex: null,
        input: { text: inline, verbatim: false, quoted: false, hasLiteralDollar: false },
      };
    }
    return null;
  }

  /** First http(s) URL: a positional, or the value of `--url` (separate or `--url=` inline form). */
  private findHttpUrl(cmd: BashCommandEvent, cls: ClassifiedArgs): { text: string; span: SourceSpan } | null {
    for (const index of cls.positionals) {
      const text = argText(cmd.args[index] as BashArgument);
      if (/^https?:\/\//.test(text)) return { text, span: (cmd.args[index] as BashArgument).span };
    }
    // `--url` is a value flag, so its URL never reaches the
    // positionals; without this `curl --url <URL>` reported
    // CURL_NO_URL instead of NETWORK (P1-10).
    for (const [flagIndex, valueIndex] of cls.flagValues) {
      const flagArg = cmd.args[flagIndex] as BashArgument;
      if (flagArg.text !== "--url") continue;
      const valueArg = cmd.args[valueIndex] as BashArgument;
      const text = argText(valueArg);
      if (/^https?:\/\//.test(text)) return { text, span: valueArg.span };
    }
    for (const [flagIndex, inline] of cls.inlineValues) {
      const flagArg = cmd.args[flagIndex] as BashArgument;
      if (!flagArg.text.startsWith("--url=")) continue;
      if (/^https?:\/\//.test(inline)) return { text: inline, span: this.inlineValueSpan(flagArg, "--url=".length) };
    }
    return null;
  }

  /**
   * First value flag with no value at all (no following arg, no inline
   * value). At runtime the command errors out before doing anything,
   * so callers fail closed with MISSING_OPERAND instead of reporting
   * the command's normal effects (P1-12). Precedent: find's dangling
   * value flag (T006-FIX1). A flag whose *value* is another flag token
   * (`curl -o -O`) is NOT dangling: getopt consumes the next arg as
   * the value, whatever it looks like.
   */
  private danglingValueFlag(
    cmd: BashCommandEvent,
    cls: ClassifiedArgs,
    valueFlags: ReadonlySet<string>,
  ): BashArgument | null {
    const singles = singleCharValueFlags(valueFlags);
    const index = cmd.args.findIndex((arg, i) => {
      if (arg.kind !== "word" || cls.isFlag[i] !== true) return false;
      if (cls.flagValues.has(i) || cls.inlineValues.has(i)) return false;
      if (valueFlags.has(arg.text)) return true;
      // A short-flag cluster ending in a value flag (`curl -vo`,
      // `wget -qO`): the last char takes the next arg as its value,
      // so with no next arg the flag is dangling
      // (T013-FIX-09-F01).
      const cluster = clusterValueFlag(arg.text, singles);
      return cluster !== null && cluster.index === arg.text.length - 1;
    });
    return index >= 0 ? (cmd.args[index] as BashArgument) : null;
  }

  private handleCurl(cmd: BashCommandEvent, outcome: CommandOutcome): void {
    const pending = this.pending as PendingState;
    const valueFlags = new Set([
      "-o", "--output", "-d", "--data", "--data-raw", "--data-binary", "--data-ascii",
      "-H", "--header", "-X", "--request", "-u", "--user", "-A", "--user-agent",
      "-e", "--referer", "--url", "-F", "--form", "--form-string",
      "-T", "--upload-file", "-C", "--continue-at", "--connect-timeout",
      "--max-time", "--retry", "--cacert", "--cert", "--key", "--resolve",
      "--proxy", "-x",
    ]);
    const cls = classifyArgs(cmd, valueFlags);
    // A dangling value flag (`curl https://... -o`) errors before any
    // request is made: fail closed and report nothing else (P1-12).
    const dangling = this.danglingValueFlag(cmd, cls, valueFlags);
    if (dangling !== null) {
      this.addUnknown(
        "unknown.missing-operand",
        "MISSING_OPERAND",
        dangling.span,
        `curl ${dangling.text} was given no value; the request cannot be made`,
        `curl ${dangling.text} was given no value; the request cannot be made`,
      );
      return;
    }
    const url = this.findHttpUrl(cmd, cls);
    const singles = singleCharValueFlags(valueFlags);
    const hasOutputFlag = cmd.args.some(
      (arg, i) =>
        cls.isFlag[i] === true &&
        arg.kind === "word" &&
        (arg.text === "-O" ||
          arg.text === "--remote-name" ||
          // A boolean flag inside a short-flag cluster (`curl -vO`,
          // `curl -LO`): the cluster scan stops at the first value
          // flag, so `-oO` / `-eO` do not count — `O` there is the
          // value, not a flag (T013-FIX-09-F01-F01).
          clusterHasBooleanFlag(arg.text, "O", singles)),
    );
    if (url !== null) {
      this.addNetwork("bash.curl.network", url.text, url.span, `curl fetches ${url.text}`);
    } else {
      // A positional that is dynamic or an unresolved variable is
      // covered by the dynamic event / post-scan; only a present but
      // non-URL positional (or no positional at all) gets this one.
      const firstPositional = cls.positionals[0];
      const firstArg = firstPositional === undefined ? undefined : (cmd.args[firstPositional] as BashArgument);
      if (firstArg === undefined || (!argIsDynamic(firstArg) && expandVariables(argText(firstArg), this.snapshot, "bash").status === "resolved")) {
        this.addUnknown(
          "unknown.curl-no-url",
          "CURL_NO_URL",
          cmd.nameSpan ?? cmd.span,
          "curl was given no http(s) URL; the network target is unknown",
          "curl was given no http(s) URL; the network target is unknown",
        );
      }
    }
    const output = this.findOption(cmd, cls, ["-o", "--output"], valueFlags);
    if (output !== null) {
      if (output.raw === "-") {
        // `-o -` writes the response to stdout, not to a file named
        // `-`; aligned with `tee -` (P1-11). NETWORK above still stands.
        this.addUnknown(
          "unknown.standard-stream",
          "STANDARD_STREAM",
          output.span,
          "curl -o - writes to standard output; stdout content is not modelled as a file",
          "curl -o - writes to standard output; stdout content is not modelled as a file",
        );
      } else {
        if (output.argIndex !== null) pending.pathOperandIndices.add(output.argIndex);
        const resolved = this.resolveOperand(output.input, output.span, "-o output target", outcome);
        if (resolved !== null) {
          const form = this.fileForm(resolved);
          this.fileEffects.push(
            this.makeEffect("WRITE", "bash.curl.write", form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, output.span, `curl -o writes ${form.target}`),
          );
        }
      }
    } else if (hasOutputFlag && url !== null) {
      // `-O`: the local filename is derived from the URL / server
      // headers and is not modelled.
      this.addUnknown(
        "unknown.curl-output",
        "CURL_OUTPUT",
        url.span,
        "curl -O derives the output filename from the URL; the local filename is not modelled",
        "curl -O derives the output filename from the URL; the local filename is not modelled",
      );
    }
    const upload = this.findOption(cmd, cls, ["-T", "--upload-file"], valueFlags);
    if (upload !== null) {
      if (upload.argIndex !== null) pending.pathOperandIndices.add(upload.argIndex);
      const resolved = this.resolveOperand(upload.input, upload.span, "upload file", outcome);
      if (resolved !== null) {
        const form = this.fileForm(resolved);
        this.fileEffects.push(
          this.makeEffect("READ", "bash.curl.read", form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, upload.span, `curl -T reads ${form.target}`),
        );
      }
    }
  }

  private handleWget(cmd: BashCommandEvent, outcome: CommandOutcome): void {
    const pending = this.pending as PendingState;
    const valueFlags = new Set([
      "-O", "--output-document", "--post-data", "--header", "--user",
      "--password", "--timeout", "--tries", "-e", "--execute",
      "--bind-address", "-P", "--directory-prefix", "-A", "--accept",
      "-R", "--reject", "--limit-rate", "--connect-timeout",
      "--read-timeout", "--dns-timeout", "--certificate", "--private-key",
    ]);
    const cls = classifyArgs(cmd, valueFlags);
    // A dangling value flag (`wget https://... -O`) errors before any
    // request is made: fail closed and report nothing else (P1-12).
    const dangling = this.danglingValueFlag(cmd, cls, valueFlags);
    if (dangling !== null) {
      this.addUnknown(
        "unknown.missing-operand",
        "MISSING_OPERAND",
        dangling.span,
        `wget ${dangling.text} was given no value; the request cannot be made`,
        `wget ${dangling.text} was given no value; the request cannot be made`,
      );
      return;
    }
    const url = this.findHttpUrl(cmd, cls);
    if (url !== null) {
      this.addNetwork("bash.wget.network", url.text, url.span, `wget fetches ${url.text}`);
    } else {
      const firstPositional = cls.positionals[0];
      const firstArg = firstPositional === undefined ? undefined : (cmd.args[firstPositional] as BashArgument);
      if (firstArg === undefined || (!argIsDynamic(firstArg) && expandVariables(argText(firstArg), this.snapshot, "bash").status === "resolved")) {
        this.addUnknown(
          "unknown.wget-no-url",
          "WGET_NO_URL",
          cmd.nameSpan ?? cmd.span,
          "wget was given no http(s) URL; the network target is unknown",
          "wget was given no http(s) URL; the network target is unknown",
        );
      }
    }
    const output = this.findOption(cmd, cls, ["-O", "--output-document"], valueFlags);
    if (output !== null) {
      if (output.raw === "-") {
        // `-O -` writes the response to stdout, not to a file named
        // `-`; aligned with `tee -` (P1-11). NETWORK above still stands.
        this.addUnknown(
          "unknown.standard-stream",
          "STANDARD_STREAM",
          output.span,
          "wget -O - writes to standard output; stdout content is not modelled as a file",
          "wget -O - writes to standard output; stdout content is not modelled as a file",
        );
      } else {
        if (output.argIndex !== null) pending.pathOperandIndices.add(output.argIndex);
        const resolved = this.resolveOperand(output.input, output.span, "-O output target", outcome);
        if (resolved !== null) {
          const form = this.fileForm(resolved);
          this.fileEffects.push(
            this.makeEffect("WRITE", "bash.wget.write", form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, output.span, `wget -O writes ${form.target}`),
          );
        }
      }
    } else if (url !== null) {
      // No `-O`: the local filename is decided by the URL / server
      // headers and is not modelled.
      this.addUnknown(
        "unknown.wget-output",
        "WGET_OUTPUT",
        url.span,
        "wget without -O derives the output filename from the URL; the local filename is not modelled",
        "wget without -O derives the output filename from the URL; the local filename is not modelled",
      );
    }
  }

  /**
   * Resolve git's global directory options (`-C <dir>`,
   * `--git-dir <dir>` / `--git-dir=<dir>`) that appear BEFORE the
   * subcommand, in source order, into the cwd subsequent paths
   * resolve against (T013-FIX-14, P1-07).
   *
   * - `-C` applies in order: each one re-roots the effective cwd,
   *   and a relative one chains off the previous `-C` (real git:
   *   "each subsequent non-absolute -C <path> is interpreted
   *   relative to the preceding -C <path>"). A `-C` whose directory
   *   cannot be resolved fails the whole command (real git dies at
   *   the chdir, before the subcommand runs): the resolution UNKNOWN
   *   is emitted, EXEC is suppressed via `resolveOperand`, and null
   *   is returned.
   * - `--git-dir` names the `.git` directory itself; per the task
   *   card the work tree is its parent. Only the LAST `--git-dir`
   *   takes effect (real git: last wins, verified against git
   *   2.43); earlier ones are skipped, their separate-form value
   *   args marked handled so the post-scan does not re-report them.
   *   A `--git-dir` that does not end in `/.git` (bare repository,
   *   custom name) has no derivable work tree: UNKNOWN
   *   `GIT_WORKTREE`, never a guess.
   * - The LAST directory option wins for the work tree / path base,
   *   whether it is `-C` or `--git-dir`.
   * - `-C<dir>` (attached) is NOT a git option: real git rejects it
   *   ("unknown option: -C<dir>", exit 129, verified against git
   *   2.43), so it is UNKNOWN `GIT_OPTION`, not a directory change.
   *   (The task card's "`-C<dir>` (if git supports it)" does not
   *   apply: git does not support it.)
   * - A dangling `-C` / `--git-dir` (no following argument) is
   *   UNKNOWN `MISSING_OPERAND` (reused: same shape as `git clone`
   *   with no source, which also keeps EXEC).
   * - `--` before the subcommand is UNKNOWN `GIT_OPTION` (real git
   *   rejects it, exit 129; T013-FIX-14-F01): it is not a flags
   *   terminator to skip past. `--` after the subcommand (pathspec
   *   separator) is outside this loop and unaffected.
   * - A `-C` / `--git-dir` AFTER the subcommand is not a global
   *   option (real git rejects it there) and is left alone, as with
   *   any other unmodelled subcommand flag.
   *
   * Returns null when the failure UNKNOWN was already emitted and
   * the caller must skip the subcommand; otherwise the effective cwd
   * and the work-tree target (null when no directory option was
   * given). The shell's own cwd (`this.cwdState`) is never moved:
   * `git -C` changes directory only for the git process.
   */
  private resolveGitDirectories(
    cmd: BashCommandEvent,
    cls: ClassifiedArgs,
    subIndex: number,
    outcome: CommandOutcome,
  ): GitDirectories | null {
    const pending = this.pending as PendingState;
    let effectiveCwd = this.cwdState;
    let baseCwd = this.cwdState;
    let worktree: { target: string; outsideWorkspace: boolean | null } | null = null;

    // Last --git-dir before the subcommand; earlier ones are
    // discarded by git (last wins), so only this one is resolved.
    let lastGitDirIndex = -1;
    for (let i = 0; i < subIndex; i++) {
      if (!cls.isFlag[i]) continue;
      const arg = cmd.args[i] as BashArgument;
      if (arg.kind !== "word") continue;
      if (arg.text === "--git-dir" || arg.text.startsWith("--git-dir=")) lastGitDirIndex = i;
    }

    const failWithExec = (ruleId: string, reasonCode: string, span: SourceSpan, message: string): null => {
      this.addUnknown(ruleId, reasonCode, span, message, message);
      outcome.exec = { ruleId: "native.git.exec", target: "git" };
      return null;
    };

    for (let i = 0; i < subIndex; i++) {
      if (!cls.isFlag[i]) continue;
      const arg = cmd.args[i] as BashArgument;
      if (arg.kind !== "word") continue;
      const text = arg.text;
      if (text === "-C") {
        const valueIndex = cls.flagValues.get(i);
        if (valueIndex === undefined) {
          return failWithExec(
            "unknown.missing-operand",
            "MISSING_OPERAND",
            arg.span,
            "git -C was given no directory; the directory to change to cannot be determined",
          );
        }
        const valueArg = cmd.args[valueIndex] as BashArgument;
        pending.pathOperandIndices.add(valueIndex);
        if (argIsDynamic(valueArg)) {
          pending.hasDynamicArg = true;
          outcome.suppressExec = true;
          return null;
        }
        const resolved = this.resolveOperand(argPathInput(valueArg), valueArg.span, "-C directory", outcome, effectiveCwd);
        if (resolved === null) return null;
        effectiveCwd = { status: "known", cwd: resolved.absolute, workspaceRoot: this.cwdState.workspaceRoot ?? resolved.absolute, platform: "posix" };
        baseCwd = effectiveCwd;
        worktree = { target: resolved.displayTarget, outsideWorkspace: resolved.outsideWorkspace };
        continue;
      }
      if (text === "--") {
        // "--" before the subcommand is not a git option: real git
        // rejects it ("unknown option: --", exit 129, verified
        // against git 2.43), so it is UNKNOWN `GIT_OPTION`, not a
        // flags terminator to skip past (T013-FIX-14-F01). A "--"
        // AFTER the subcommand (e.g. `git status -- file`) is a
        // pathspec separator and is out of this loop's range, so it
        // is unaffected.
        return failWithExec(
          "unknown.git-option",
          "GIT_OPTION",
          arg.span,
          "git does not accept -- before the subcommand; the option is rejected",
        );
      }
      if (text.length > 2 && text.startsWith("-C")) {
        // Attached -C<dir>: rejected by git (see header comment).
        return failWithExec(
          "unknown.git-option",
          "GIT_OPTION",
          arg.span,
          "git does not accept the attached -C<dir> form; the option is rejected",
        );
      }
      if (text === "--git-dir" || text.startsWith("--git-dir=")) {
        if (i !== lastGitDirIndex) {
          // Superseded by a later --git-dir: git discards it. Mark a
          // separate-form value handled so the post-scan does not
          // re-report it; an inline value has no separate argument.
          const supersededValue = cls.flagValues.get(i);
          if (supersededValue !== undefined) pending.pathOperandIndices.add(supersededValue);
          continue;
        }
        // Resolve the (last) --git-dir value against the effective
        // cwd at this point in the option order (preceding -C options
        // apply).
        let input: ArgPathInput;
        let valueSpan: SourceSpan;
        const valueIndex = cls.flagValues.get(i);
        if (valueIndex !== undefined) {
          const valueArg = cmd.args[valueIndex] as BashArgument;
          pending.pathOperandIndices.add(valueIndex);
          if (argIsDynamic(valueArg)) {
            pending.hasDynamicArg = true;
            outcome.suppressExec = true;
            return null;
          }
          input = argPathInput(valueArg);
          valueSpan = valueArg.span;
        } else {
          const inline = cls.inlineValues.get(i);
          if (inline === undefined) {
            return failWithExec(
              "unknown.missing-operand",
              "MISSING_OPERAND",
              arg.span,
              "git --git-dir was given no directory; the git directory cannot be determined",
            );
          }
          // An inline `--git-dir=value` has no separate value
          // argument, so no quoting provenance is available: plain
          // text (same convention as findOption).
          input = { text: inline, verbatim: false, quoted: false, hasLiteralDollar: false };
          valueSpan = this.inlineValueSpan(arg, "--git-dir=".length);
        }
        const resolved = this.resolveOperand(input, valueSpan, "--git-dir directory", outcome, effectiveCwd);
        if (resolved === null) return null;
        const gitDirAbs = resolved.absolute;
        let worktreeAbs: string;
        if (gitDirAbs === "/.git") {
          worktreeAbs = "/";
        } else if (gitDirAbs.endsWith("/.git")) {
          worktreeAbs = gitDirAbs.slice(0, -"/.git".length);
        } else {
          // Bare repository (or a custom git-dir name): no work tree
          // can be derived from the git dir alone — UNKNOWN, never a
          // guess.
          return failWithExec(
            "unknown.git-worktree",
            "GIT_WORKTREE",
            valueSpan,
            "the --git-dir value does not name a .git directory, so the work tree cannot be derived from it",
          );
        }
        // The work-tree display target mirrors the git-dir's own:
        // strip the trailing /.git component (".git" -> ".",
        // "/.git" -> "/").
        const dt = resolved.displayTarget;
        const worktreeTarget =
          dt === ".git" ? "." : dt === "/.git" ? "/" : dt.endsWith("/.git") ? dt.slice(0, -"/.git".length) : worktreeAbs;
        const root = this.cwdState.workspaceRoot;
        const outside = root === null ? null : !isInsideWorkspace(worktreeAbs, root, "posix");
        baseCwd = { status: "known", cwd: worktreeAbs, workspaceRoot: root ?? worktreeAbs, platform: "posix" };
        worktree = { target: worktreeTarget, outsideWorkspace: outside };
        continue;
      }
    }
    return { baseCwd, worktree };
  }

  private handleGit(cmd: BashCommandEvent, outcome: CommandOutcome): void {
    const cls = classifyArgs(
      cmd,
      new Set(["-C", "-c", "--git-dir", "--depth", "-b", "--branch", "--origin", "-o", "--template", "--config"]),
    );
    const nameSpan = cmd.nameSpan ?? cmd.span;
    // Global directory options come before the subcommand; with no
    // subcommand every arg is a global option (T013-FIX-14).
    const subIndex = cls.positionals.length > 0 ? (cls.positionals[0] as number) : cmd.args.length;
    const dirs = this.resolveGitDirectories(cmd, cls, subIndex, outcome);
    if (dirs === null) return;
    if (cls.positionals.length === 0) {
      this.addUnknown(
        "unknown.git-subcommand",
        "GIT_SUBCOMMAND",
        nameSpan,
        "git was given no subcommand; its effects are unknown",
        "git was given no subcommand; its effects are unknown",
      );
      outcome.exec = { ruleId: "native.git.exec", target: "git" };
      return;
    }
    const subArg = cmd.args[subIndex] as BashArgument;
    const subcommand = argText(subArg);
    if (subcommand === "status") {
      if (dirs.worktree !== null) {
        // -C / --git-dir selected another work tree: the read target
        // is that tree, not the shell's workspace (T013-FIX-14).
        this.fileEffects.push(
          this.makeEffect("READ", "native.git.read", dirs.worktree.target, "directory", "directory", "possible", dirs.worktree.outsideWorkspace, nameSpan, "git status reads the working tree"),
        );
      } else {
        const root = this.cwdState.workspaceRoot;
        const cwd = this.cwdState.status === "known" ? this.cwdState.cwd : null;
        const outside =
          root === null || cwd === null ? null : !isInsideWorkspace(cwd, root, "posix");
        this.fileEffects.push(
          this.makeEffect("READ", "native.git.read", ".", "directory", "directory", "possible", outside, nameSpan, "git status reads the working tree"),
        );
      }
      outcome.exec = { ruleId: "native.git.exec", target: "git" };
      return;
    }
    if (subcommand === "clone") {
      const rest = cls.positionals.slice(1);
      if (rest.length === 0) {
        this.addUnknown(
          "unknown.missing-operand",
          "MISSING_OPERAND",
          cmd.span,
          "git clone was given no source to clone",
          "git clone was given no source to clone",
        );
        outcome.exec = { ruleId: "native.git.exec", target: "git" };
        return;
      }
      const srcIndex = rest[0] as number;
      const srcArg = cmd.args[srcIndex] as BashArgument;
      const srcText = argText(srcArg);
      const isUrl = /^(https?|git|ssh|ftp):\/\//.test(srcText) || /^[^@\s]+@[^:\s]+:/.test(srcText);
      if (isUrl) {
        this.addNetwork("native.git.network", srcText, srcArg.span, `git clone fetches ${srcText}`);
      } else {
        this.handlePathOperand(cmd, srcIndex, "clone source", outcome, (resolved) => {
          const form = this.fileForm(resolved);
          this.fileEffects.push(
            this.makeEffect("READ", "native.git.read", form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, srcArg.span, "git clone reads the local source repository"),
          );
        }, dirs.baseCwd);
      }
      if (rest.length >= 2) {
        const dstIndex = rest[1] as number;
        this.handlePathOperand(cmd, dstIndex, "clone target", outcome, (resolved) => {
          const dstArg = cmd.args[dstIndex] as BashArgument;
          const form = this.directoryForm(resolved);
          this.fileEffects.push(
            this.makeEffect("WRITE", "native.git.write", form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, dstArg.span, `git clone writes the checkout under ${form.target}`),
          );
        }, dirs.baseCwd);
      } else {
        this.addUnknown(
          "unknown.git-clone-target",
          "GIT_CLONE_TARGET",
          srcArg.span,
          "git clone was given no target directory; the checkout location is derived from the URL and is not modelled",
          "git clone was given no target directory; the checkout location is derived from the URL and is not modelled",
        );
      }
      outcome.exec = { ruleId: "native.git.exec", target: "git" };
      return;
    }
    this.addUnknown(
      "unknown.git-subcommand",
      "GIT_SUBCOMMAND",
      subArg.span,
      `git ${subcommand} is outside the modelled subset`,
      `git ${subcommand} is outside the modelled subset; its side effects are unknown`,
    );
    outcome.exec = { ruleId: "native.git.exec", target: "git" };
  }

  private handleInterpreter(cmd: BashCommandEvent, name: string, outcome: CommandOutcome): void {
    const pending = this.pending as PendingState;
    const codeFlags = INTERPRETER_CODE_FLAGS[name] as readonly string[];
    const parserFlags = PARSER_CODE_FLAGS[name] as readonly string[];
    const moduleValueFlags = new Set(["-m", "--module"]);
    const cls = classifyArgs(cmd, moduleValueFlags);
    // Inline-code flag (`-c` / `-e` / `--eval`): the code is dynamic.
    for (let i = 0; i < cmd.args.length; i++) {
      const arg = cmd.args[i] as BashArgument;
      if (arg.kind !== "word" || !codeFlags.includes(arg.text)) continue;
      pending.pathOperandIndices.add(i);
      const codeArg = cmd.args[i + 1];
      if (codeArg !== undefined) pending.pathOperandIndices.add(i + 1);
      if (!parserFlags.includes(arg.text) && codeArg !== undefined) {
        // Long form (`node --eval`): the parser emits no dynamic
        // event for it, so the rule emits the UNKNOWN itself, with
        // the oracle's flag + argument span (P2-2).
        this.addUnknown(
          "unknown.interpreter-code",
          "INTERPRETER_CODE",
          spanFrom(arg.span, codeArg.span),
          `${name} ${arg.text} runs inline code; its side effects are not analysed`,
          `${name} ${arg.text} runs inline code whose side effects cannot be determined statically`,
        );
      }
      outcome.exec = { ruleId: "bash.exec", target: name };
      return;
    }
    // `python -m MODULE`: a module, not a file; its effects are unknown.
    // A cluster ending in -m (`python -um http.server`) is the same
    // flag (T013-FIX-09-F01).
    const moduleSingles = singleCharValueFlags(moduleValueFlags);
    const moduleFlag = cmd.args.findIndex((arg, i) => {
      if (cls.isFlag[i] !== true || arg.kind !== "word") return false;
      if (arg.text === "-m" || arg.text === "--module") return true;
      return clusterValueFlag(arg.text, moduleSingles)?.char === "m";
    });
    if (moduleFlag >= 0) {
      const moduleArg = cmd.args[cls.flagValues.get(moduleFlag) ?? -1];
      outcome.exec = { ruleId: "bash.exec", target: name };
      if (moduleArg !== undefined) {
        pending.pathOperandIndices.add(cls.flagValues.get(moduleFlag) as number);
        this.addUnknown(
          "unknown.python-module",
          "PYTHON_MODULE",
          moduleArg.span,
          `${name} -m runs a module whose side effects are not modelled`,
          `${name} -m runs a module whose side effects are not modelled`,
        );
      } else {
        // F-02 (T006-FIX1): `-m` / `--module` with no module
        // argument is a dangling value flag — the module is unknown,
        // not absent. Fail closed with the same python-module
        // UNKNOWN (ruleId reused; no new id), spanned on the flag.
        const flagArg = cmd.args[moduleFlag] as BashArgument;
        this.addUnknown(
          "unknown.python-module",
          "PYTHON_MODULE",
          flagArg.span,
          `${name} ${flagArg.text} was given no module; the module's side effects are not modelled`,
          `${name} ${flagArg.text} was given no module; the module's side effects are not modelled`,
        );
      }
      return;
    }
    if (cls.positionals.length === 0) {
      // Bare interpreter: its program comes from stdin (or, after a
      // pipe from a download, from the pipe — decided in finishCommand).
      outcome.exec = { ruleId: "bash.exec", target: name };
      outcome.bareInterpreter = true;
      return;
    }
    // First positional is the script file; the rest are its argv.
    const scriptIndex = cls.positionals[0] as number;
    const scriptArg = cmd.args[scriptIndex] as BashArgument;
    if (argIsDynamic(scriptArg)) {
      pending.hasDynamicArg = true;
      outcome.suppressExec = true;
      return;
    }
    pending.pathOperandIndices.add(scriptIndex);
    const resolved = this.resolveOperand(argPathInput(scriptArg), scriptArg.span, "script file", outcome);
    if (resolved !== null) {
      const form = this.fileForm(resolved);
      this.fileEffects.push(
        this.makeEffect("READ", "bash.script.read", form.target, form.targetKind, form.scope, form.certainty, resolved.outsideWorkspace, scriptArg.span, `${name} reads the script file`),
      );
      this.addUnknown(
        "unknown.script-file",
        "SCRIPT_FILE",
        scriptArg.span,
        `${name} runs ${form.target}; the script's internal side effects are not analysed`,
        `${name} runs a script file; the script's internal side effects are not analysed`,
      );
    }
    outcome.exec = { ruleId: "bash.exec", target: name };
  }

  private handlePackageManager(cmd: BashCommandEvent, outcome: CommandOutcome): void {
    const cls = classifyArgs(cmd, new Set(["--prefix", "--cache", "--config"]));
    if (cls.positionals.length === 0) {
      this.addUnknown(
        "unknown.package-subcommand",
        "PACKAGE_SUBCOMMAND",
        cmd.nameSpan ?? cmd.span,
        `${cmd.name ?? "the package manager"} was given no subcommand; its effects are unknown`,
        `${cmd.name ?? "the package manager"} was given no subcommand; its effects are unknown`,
      );
      return;
    }
    const subIndex = cls.positionals[0] as number;
    const subArg = cmd.args[subIndex] as BashArgument;
    const subcommand = argText(subArg);
    if (subcommand === "install" || subcommand === "i" || subcommand === "add") {
      // No NETWORK target is fabricated: the registry address and the
      // installed file set are unmodelled (see module header).
      this.addUnknown(
        "unknown.package-install",
        "PACKAGE_INSTALL",
        subArg.span,
        `${cmd.name ?? "the package manager"} install fetches and writes packages; the registry address and installed files are not modelled`,
        `${cmd.name ?? "the package manager"} install fetches and writes packages; the registry address and installed files are not modelled`,
      );
    } else {
      this.addUnknown(
        "unknown.package-subcommand",
        "PACKAGE_SUBCOMMAND",
        subArg.span,
        `${cmd.name ?? "the package manager"} ${subcommand} is outside the modelled subset`,
        `${cmd.name ?? "the package manager"} ${subcommand} is outside the modelled subset; its side effects are unknown`,
      );
    }
    void outcome;
  }

  /**
   * Apply one `cd`. Only an unconditional `cd` moves the engine cwd
   * (book §6.4, T013-P0-03, mirroring `deriveBashFinalCwd` in
   * `src/core/analyze.ts`):
   * - in a pipeline: runs in a subshell, cwd left alone (PIPELINE_CD);
   * - followed by `&`: backgrounded, runs in a subshell, cwd left
   *   alone — the `&` operator itself is already reported as
   *   UNSUPPORTED_OPERATOR, so no second UNKNOWN is emitted here;
   * - after `&&` / `||` / `&`: may or may not run, so the cwd becomes
   *   indeterminate (CONDITIONAL_CD) and later relative paths are
   *   not resolved as known.
   */
  private handleCd(cmd: BashCommandEvent, inPipeline: boolean, nextIsBackground: boolean): void {
    const pending = this.pending as PendingState;
    const cls = classifyArgs(cmd, new Set<string>());
    if (inPipeline) {
      // A `cd` in a pipeline runs in a subshell: it cannot change the
      // parent shell's cwd (book §6.4), so the cwd is left alone and
      // the attempt is UNKNOWN rather than silently applied.
      this.addUnknown(
        "unknown.pipeline-cd",
        "PIPELINE_CD",
        cmd.nameSpan ?? cmd.span,
        "cd in a pipeline runs in a subshell; its effect on the parent shell cwd is not modelled",
        "cd in a pipeline runs in a subshell; its effect on the parent shell cwd is not modelled",
      );
      return;
    }
    if (nextIsBackground) {
      // A `cd` followed by `&` runs in a background subshell: it
      // cannot change the parent shell's cwd (book §6.4), so the cwd
      // is left alone — and, unlike the conditional case below, it is
      // not marked indeterminate either, because the backgrounding
      // provably prevents the move (same rule as deriveBashFinalCwd).
      return;
    }
    if (this.lastOperator === "&&" || this.lastOperator === "||" || this.lastOperator === "&") {
      // A `cd` after `&&` / `||` / `&` runs only if the preceding
      // command allows it (or, after `&`, after a backgrounded
      // command): the cwd is indeterminate until a later
      // determinable absolute `cd` resets it, and later relative
      // paths fail closed with UNKNOWN_CWD instead of being resolved
      // as if the branch were taken.
      this.cwdState = markCwdUnreliable(this.cwdState);
      const op = this.lastOperator;
      const reason =
        op === "&&"
          ? "cd after && runs only when the preceding command succeeds; its effect on the cwd is not modelled"
          : op === "||"
            ? "cd after || runs only when the preceding command fails; its effect on the cwd is not modelled"
            : "cd after & follows a backgrounded command; its effect on the cwd is not modelled";
      this.addUnknown(
        "unknown.conditional-cd",
        "CONDITIONAL_CD",
        cmd.nameSpan ?? cmd.span,
        reason,
        reason,
      );
      return;
    }
    const targetIndex = cls.positionals[0];
    if (targetIndex === undefined) {
      this.cwdState = applyCd(this.cwdState, "", {
        shell: "bash",
        platform: "posix",
        variables: this.variables,
      });
      this.addUnknown(
        "unknown.unknown-cwd",
        "UNKNOWN_CWD",
        cmd.nameSpan ?? cmd.span,
        "cd with no target changes to the home directory, which is not in the variable snapshot",
        "cd with no target changes to the home directory, which is not in the variable snapshot",
      );
      return;
    }
    const targetArg = cmd.args[targetIndex] as BashArgument;
    pending.pathOperandIndices.add(targetIndex);
    const input = argPathInput(targetArg);
    const before = this.cwdState;
    if (input.hasLiteralDollar) {
      // A literal `$` in single quotes (e.g. `cd '$D'`): the target
      // is a literal directory name, not the snapshot value — the cwd
      // becomes indeterminate (never the falsely expanded location),
      // aligned with the PowerShell engine's LITERAL_DOLLAR.
      this.cwdState = applyCd(this.cwdState, "", {
        shell: "bash",
        platform: "posix",
        variables: this.variables,
      });
      this.addUnknown(
        "unknown.literal-dollar",
        "LITERAL_DOLLAR",
        targetArg.span,
        `${LITERAL_DOLLAR_MESSAGE}; the cd target cannot be resolved`,
        `${LITERAL_DOLLAR_MESSAGE}; the cd target cannot be resolved`,
      );
      void before;
      return;
    }
    this.cwdState = applyCd(this.cwdState, input.text, {
      shell: "bash",
      platform: "posix",
      variables: this.variables,
      verbatim: input.verbatim,
      quoted: input.quoted,
      // The target comes from a Bash shell word: honour its backslash
      // escapes (T013-FIX-01, P2-02).
      shellEscapes: true,
    });
    if (this.cwdState.status !== "known") {
      if (argIsDynamic(targetArg)) {
        // The dynamic event covers the UNKNOWN; cwd is already unknown.
        return;
      }
      // Expand the same escape-encoded text `applyCd` expanded, so an
      // escaped `\$` is not misreported as an unresolved variable
      // (double-quoted input uses the double-quote table, FIX1 P1-2).
      const encodeForDiagnosis = input.quoted ? encodeDoubleQuotedEscapes : encodePosixEscapes;
      const expansion = expandVariables(encodeForDiagnosis(input.text), this.snapshot, "bash");
      if (expansion.status === "unresolved") {
        const names = expansion.unresolvedNames;
        const reason = `${names.map((n) => `$${n}`).join(", ")} is not in the variable snapshot, so the cd target cannot be resolved`;
        this.addUnknown("unknown.unresolved-variable", "UNRESOLVED_VARIABLE", targetArg.span, reason, reason);
      } else {
        this.addUnknown(
          "unknown.unknown-cwd",
          "UNKNOWN_CWD",
          targetArg.span,
          "the cd target cannot be resolved to a known directory",
          "the cd target cannot be resolved to a known directory",
        );
      }
      void before;
    }
  }
}

/**
 * Apply the Bash finite semantic rules to a T003 parse result.
 *
 * Pure static analysis: never executes anything, never reads
 * process.env or the filesystem. `options.variables` is the only
 * variable source. Returns effects in oracle order (non-EXEC, then
 * EXEC, then UNKNOWN) with ids `<fixtureId>-e<n>`.
 */
export function applyBashRules(
  parse: BashParseResult,
  options: ApplyBashRulesOptions,
): BashRuleResult {
  return new BashRuleEngine(parse, options).run();
}
