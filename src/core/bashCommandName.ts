/**
 * P036 ShellFootprint — Bash command-name normalisation (T013-FIX-04).
 *
 * Single shared implementation of the effective command identity
 * (N-01, N-04), used by both layers that judge what a Bash command
 * word means:
 *
 * - `src/core/analyze.ts` — the top-level cwd scan, which decides
 *   whether a command may move the parent cwd; and
 * - `src/rules/bash.ts` — the Bash semantic engine, which dispatches
 *   each command event to its rule handler.
 *
 * Before this module the logic lived only in `analyze.ts` while the
 * engine used a bare `baseName` reduction, so the two layers
 * disagreed: `/usr/bin/cd` moved the cwd in the engine but not at
 * the top level, and `builtin cd` / `"cd"` / `\cd` moved it at the
 * top level but were UNKNOWN_COMMAND in the engine (T013 P0-04,
 * P1-05, P2-09). Both layers now import this one implementation,
 * so their judgements agree by construction. Do not duplicate this
 * logic anywhere else.
 *
 * Static analysis only: pure string functions, no execution, no
 * filesystem, no network.
 */
import type { BashArgument, BashCommandEvent } from "../parsers/bash.js";
import type { SourceSpan } from "./types.js";

/** Raw text of a Bash argument, with quotes stripped for `string` args. */
export function bashArgText(arg: BashArgument): string {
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
 * Strip shell quoting/escaping from one word, so `"cd"`, `\cd`,
 * `'cd'`, `"c"d` and `$'cd'` all read as `cd` (N-01). Inside
 * double quotes a backslash only escapes the next character;
 * inside single quotes it is literal. Case is preserved: `CD`
 * is not `cd` in Bash.
 */
export function normalizeBashWord(word: string): string {
  let out = "";
  for (let i = 0; i < word.length; i += 1) {
    const ch = word[i] as string;
    if (ch === "$" && (word[i + 1] === "'" || word[i + 1] === '"')) {
      // `$'...'` / `$"..."`: the `$` is quoting syntax, not content.
      continue;
    }
    if (ch === "\\" && i + 1 < word.length) {
      out += word[i + 1] as string;
      i += 1;
    } else if (ch === "'" || ch === '"') {
      const quote = ch;
      let j = i + 1;
      while (j < word.length && word[j] !== quote) {
        if (quote === '"' && word[j] === "\\" && j + 1 < word.length) {
          out += word[j + 1] as string;
          j += 2;
        } else {
          out += word[j] as string;
          j += 1;
        }
      }
      i = j; // at the closing quote (or end of word); the loop steps past it
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Effective command identity of a Bash `command` event (N-01,
 * N-04): the command name with quoting/escapes stripped and any
 * `command`/`builtin`/`time` prefix peeled (possibly quoted,
 * possibly repeated), plus the arguments that remain after the
 * peel. Only `-p` (still executes the named command) and `--` may
 * be skipped between the prefix and the name — `--` only for
 * `command`/`builtin`, since `time` takes no `--` (mirrors the
 * fragment scan in `scanCurrentShellFragmentForCd`, so the top
 * level and unmodelled constructs agree). Any other leading flag
 * (`command -v cd`, which only describes `cd`) stops the peel, so
 * the word after it is never mistaken for the executed command.
 * A command word containing `/` names an external program, never
 * a shell builtin: `/usr/bin/cd` runs in a child process and
 * cannot move the parent cwd, so it is never reduced to `cd`
 * (N-04; the old `baseName` reduction did exactly that). The
 * name is compared case-sensitively. Normalisation changes
 * identity only, never other semantics, and the returned args
 * are the real `cd` arguments. The returned `nameSpan` is the
 * span of the word that provided the resolved name (the original
 * name span when nothing was peeled, the peeled argument's span
 * otherwise), so effects and unknowns point at the word that
 * actually names the executed command, not at a peeled prefix.
 */
export function resolveBashCommandName(event: BashCommandEvent): {
  name: string;
  args: readonly BashArgument[];
  nameSpan: SourceSpan | null;
} {
  let name = normalizeBashWord(event.name ?? "");
  let args: readonly BashArgument[] = event.args;
  let nameSpan: SourceSpan | null = event.nameSpan;
  if (name.includes("/")) return { name, args, nameSpan };
  while (name === "command" || name === "builtin" || name === "time") {
    let idx = 0;
    while (idx < args.length) {
      const text = bashArgText(args[idx] as BashArgument);
      if (text === "-p" || (name !== "time" && text === "--")) {
        idx += 1;
        continue;
      }
      break;
    }
    if (idx >= args.length) break;
    const nextArg = args[idx] as BashArgument;
    const next = bashArgText(nextArg);
    if (next.startsWith("-") && next.length > 1) break;
    name = normalizeBashWord(next);
    nameSpan = nextArg.span;
    args = args.slice(idx + 1);
    if (name.includes("/")) break; // a path after the prefix is still external
  }
  return { name, args, nameSpan };
}
