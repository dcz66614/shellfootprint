/**
 * P036 ShellFootprint — CLI runner (T009).
 *
 * Owns the exit-code contract and the I/O boundary; all parsing
 * lives in `args.ts`, all rendering in `format.ts`, all analysis in
 * `analyzeCommand` (core, T008). The runner never executes the
 * analysed command, never writes it to any file, never reads
 * `process.env`, never touches the network — the only writes are
 * the report text handed to the injected `stdout`/`stderr` sinks.
 * As for the filesystem: the analysis itself never stats,
 * realpaths, or enumerates the analysed paths (book §6.3.5) —
 * module loading excepted: the import-resolution hook
 * (`bin/ts-resolve-hooks.mjs`) checks, at load time only, whether
 * a sibling `.ts` file exists for a relative import, and Node's
 * module loader itself necessarily reads files. That load-time
 * check never touches a path from the analysed command.
 *
 * Exit codes (documented in the `--help` text):
 * - 0: a report was produced — including PARTIAL_UNKNOWN and
 *   PARSE_ERROR reports. An unanalysable command is still a
 *   successful analysis run, not a CLI failure.
 * - 2: usage error (bad flags, missing `--shell`/`--command`,
 *   non-absolute `--cwd`, too many `--var` entries, or an
 *   `analyzeCommand` TypeError/RangeError for malformed input).
 * - 1: internal error (anything else, or a report that fails
 *   `validateReport`, which must never happen for a core report).
 *
 * Error messages go to stderr and never contain the command text
 * or any variable value. JSON mode writes exactly one report
 * document to stdout; the cwd-source annotation (book §6.3) then
 * goes to stderr so stdout stays pure JSON.
 */

import { analyzeCommand } from "../core/analyze.js";
import { validateReport } from "../core/report.js";
import {
  CLI_VERSION,
  CliUsageError,
  USAGE,
  parseArgs,
} from "./args.js";
import { formatCwdSourceNote, formatJsonReport, formatTextReport } from "./format.js";

export const EXIT_OK = 0;
export const EXIT_INTERNAL = 1;
export const EXIT_USAGE = 2;

/**
 * Injectable dependencies for `runCli`. `analyze` defaults to the
 * core `analyzeCommand`; tests inject a replacement to drive the
 * internal-error (exit 1) path, which no real input reaches — a
 * core report always passes `validateReport`, and malformed input
 * surfaces as TypeError/RangeError (exit 2).
 */
export interface CliDeps {
  analyze?: typeof analyzeCommand;
}

/** Minimal I/O surface, injectable so tests need no child process. */
export interface CliIo {
  stdout: { write(text: string): void };
  stderr: { write(text: string): void };
  /** Startup working directory (`process.cwd()`), captured by `main.ts`. */
  cwd: string;
}

export async function runCli(
  argv: readonly string[],
  io: CliIo,
  deps: CliDeps = {},
): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs(argv, io.cwd);
  } catch (err) {
    if (err instanceof CliUsageError) {
      io.stderr.write(`shellfootprint: error: ${err.message}\n`);
      io.stderr.write(`${USAGE}\n`);
      return EXIT_USAGE;
    }
    throw err;
  }

  if (parsed.kind === "help") {
    io.stdout.write(`${USAGE}\n`);
    return EXIT_OK;
  }
  if (parsed.kind === "version") {
    io.stdout.write(`shellfootprint ${CLI_VERSION}\n`);
    return EXIT_OK;
  }

  const options = parsed.options;
  const analyze = deps.analyze ?? analyzeCommand;
  let report;
  try {
    report = await analyze({
      shell: options.shell,
      command: options.command,
      cwd: options.cwd,
      platform: options.platform,
      variables: options.variables,
    });
  } catch (err) {
    // Malformed input (unknown shell/platform shape, non-string
    // fields, oversize variable snapshot) is the caller's fault.
    if (err instanceof TypeError || err instanceof RangeError) {
      io.stderr.write(`shellfootprint: error: ${err.message}\n`);
      return EXIT_USAGE;
    }
    io.stderr.write(
      `shellfootprint: internal error: ${err instanceof Error ? err.message : "unknown error"}\n`,
    );
    return EXIT_INTERNAL;
  }

  const violations = validateReport(report);
  if (violations.length > 0) {
    io.stderr.write(
      `shellfootprint: internal error: produced report failed validation: ${violations.join("; ")}\n`,
    );
    return EXIT_INTERNAL;
  }

  if (options.format === "json") {
    // stdout: the report document and nothing else. The cwd-source
    // annotation (book §6.3) is stderr-only in this mode.
    io.stderr.write(`shellfootprint: ${formatCwdSourceNote(options)}\n`);
    io.stdout.write(`${formatJsonReport(report)}\n`);
  } else {
    io.stdout.write(`${formatTextReport(report, options)}\n`);
  }
  return EXIT_OK;
}
