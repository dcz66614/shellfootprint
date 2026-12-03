/**
 * P036 ShellFootprint — CLI argument parsing (T009).
 *
 * Pure: no I/O, no `process.env`, no filesystem access. The caller
 * supplies the startup working directory (captured once as
 * `process.cwd()` by `main.ts`, per PROJECT_BOOK.md §6.3) so the
 * parser itself never touches ambient state.
 *
 * Accepted shape:
 *   shellfootprint analyze --shell bash|pwsh --command <text>
 *     [--cwd <absolute-path>] [--format json|text]
 *     [--platform posix|windows] [--var NAME=VALUE ...]
 *   shellfootprint --help | --version
 *
 * - `--shell` is mandatory and never guessed (book FR-01).
 *   `powershell` is accepted as an alias for `pwsh`.
 * - `--command` is mandatory. The value is passed verbatim to
 *   `analyzeCommand`; it is never executed and never echoed back
 *   in any error message.
 * - `--cwd` defaults to the startup working directory; the source
 *   (explicit vs default) is reported so the caller can annotate
 *   the output (book §6.3). An explicit `--cwd` must be an
 *   absolute path (POSIX or Windows flavour); the defaulted value
 *   is passed through as-is (it is already absolute on the host).
 * - `--platform` defaults to `posix` for bash and `windows` for
 *   pwsh. `--format` defaults to `text`.
 * - `--var` may repeat; values are never echoed anywhere. At most
 *   32 entries (the frozen `MAX_VARIABLES` limit, core/limits.ts);
 *   the 33rd is a usage error, not a silent truncation.
 */

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

export type ShellArg = "bash" | "pwsh";

export interface AnalyzeOptions {
  shell: ShellArg;
  command: string;
  /** Effective cwd handed to `analyzeCommand`. */
  cwd: string;
  /** Whether the cwd came from `--cwd` or from the startup directory. */
  cwdSource: "explicit" | "default";
  platform: "posix" | "windows";
  format: "json" | "text";
  /** Explicit variable snapshot only; values are never printed. */
  variables: Record<string, string>;
}

export type ParsedArgs =
  | { kind: "analyze"; options: AnalyzeOptions }
  | { kind: "help" }
  | { kind: "version" };

export const CLI_VERSION = "0.1.0";

export const USAGE = [
  "Usage: shellfootprint analyze --shell bash|pwsh --command <text> [options]",
  "",
  "Analyse a shell command (static analysis only — the command is never executed).",
  "",
  "Options:",
  "  --shell bash|pwsh       Shell grammar to parse with (required; 'powershell' = pwsh).",
  "  --command <text>        Command text to analyse (required).",
  "  --cwd <path>            Absolute working directory; default: the startup directory.",
  "  --format json|text      Output format (default: text).",
  "  --platform posix|windows",
  "                          Path flavour; default: bash -> posix, pwsh -> windows.",
  "  --var NAME=VALUE        Explicit variable snapshot entry; repeatable, max 32.",
  "                          Values are never echoed to any output.",
  "  --help                  Show this help.",
  "",
  "Exit codes: 0 = a report was produced (including PARTIAL_UNKNOWN and",
  "PARSE_ERROR reports); 2 = usage error; 1 = internal error.",
  "JSON output is exactly one shellfootprint.report/v1 report on the",
  "CLI's own stdout. When run through npm, npm prepends its own",
  "banner lines to stdout — including an echo of the full argv, i.e.",
  "the raw command text — so plain `npm run cli` stdout is NOT pure",
  "JSON. For machine-readable output run the launcher directly",
  "(node --no-warnings --experimental-transform-types",
  "bin/shellfootprint.js ...) or use `npm run cli --silent -- ...`,",
  "which suppresses npm's banner.",
  "Text output is a human-readable summary; neither format contains the",
  "raw command text or any variable value — only the command SHA-256.",
].join("\n");

export const MAX_CLI_VARIABLES = 32;

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** True for an absolute path in either flavour the CLI accepts. */
export function isAbsolutePathLike(path: string): boolean {
  if (path.startsWith("/")) return true;
  if (/^[A-Za-z]:[\\/]/.test(path)) return true;
  if (path.startsWith("\\\\")) return true;
  return false;
}

interface RawFlags {
  shell?: string;
  command?: string;
  cwd?: string;
  format?: string;
  platform?: string;
  vars: Array<{ name: string; value: string }>;
  help: boolean;
}

function fail(message: string): never {
  throw new CliUsageError(message);
}

/**
 * Parse the flags after the `analyze` subcommand. `argv` must not
 * include the subcommand word itself.
 */
function parseAnalyzeFlags(argv: readonly string[]): RawFlags {
  const raw: RawFlags = { vars: [], help: false };
  let i = 0;
  while (i < argv.length) {
    const token = argv[i] as string;
    i += 1;
    if (token === "--help" || token === "-h") {
      raw.help = true;
      continue;
    }
    if (token === "--") {
      fail("unexpected positional argument after '--'");
    }
    if (!token.startsWith("--")) {
      fail(`unexpected positional argument ${JSON.stringify(token)}`);
    }
    const eq = token.indexOf("=");
    const name = eq === -1 ? token : token.slice(0, eq);
    const inlineValue = eq === -1 ? undefined : token.slice(eq + 1);
    const takeValue = (flag: string): string => {
      if (inlineValue !== undefined) return inlineValue;
      if (i >= argv.length) fail(`${flag} requires a value`);
      const value = argv[i] as string;
      i += 1;
      return value;
    };
    switch (name) {
      case "--shell":
        raw.shell = takeValue(name);
        break;
      case "--command":
        raw.command = takeValue(name);
        break;
      case "--cwd":
        raw.cwd = takeValue(name);
        break;
      case "--format":
        raw.format = takeValue(name);
        break;
      case "--platform":
        raw.platform = takeValue(name);
        break;
      case "--var": {
        const entry = takeValue(name);
        const sep = entry.indexOf("=");
        if (sep <= 0) {
          // Never echo the offending value: it may hold a secret.
          fail("--var expects NAME=VALUE");
        }
        const varName = entry.slice(0, sep);
        if (!VARIABLE_NAME.test(varName)) {
          fail(`--var name ${JSON.stringify(varName)} is not a valid variable name`);
        }
        raw.vars.push({ name: varName, value: entry.slice(sep + 1) });
        break;
      }
      default:
        fail(`unknown option ${JSON.stringify(name)}`);
    }
  }
  return raw;
}

/**
 * Parse a full argv (without the program name). `defaultCwd` is the
 * startup working directory, supplied by the caller.
 */
export function parseArgs(argv: readonly string[], defaultCwd: string): ParsedArgs {
  if (argv.length === 0) {
    fail("missing subcommand (expected 'analyze')");
  }
  const first = argv[0] as string;
  if (first === "--help" || first === "-h") {
    return { kind: "help" };
  }
  if (first === "--version") {
    return { kind: "version" };
  }
  if (first !== "analyze") {
    fail(`unknown subcommand ${JSON.stringify(first)} (expected 'analyze')`);
  }
  const raw = parseAnalyzeFlags(argv.slice(1));
  if (raw.help) return { kind: "help" };

  if (raw.shell === undefined) {
    fail("--shell is required (bash or pwsh; the shell is never guessed)");
  }
  const shellLower = raw.shell.toLowerCase();
  let shell: ShellArg;
  if (shellLower === "bash") {
    shell = "bash";
  } else if (shellLower === "pwsh" || shellLower === "powershell") {
    shell = "pwsh";
  } else {
    fail(`unsupported --shell ${JSON.stringify(raw.shell)} (expected bash or pwsh)`);
  }

  if (raw.command === undefined) {
    fail("--command is required");
  }

  let format: "json" | "text" = "text";
  if (raw.format !== undefined) {
    const f = raw.format.toLowerCase();
    if (f === "json" || f === "text") {
      format = f;
    } else {
      fail(`unsupported --format ${JSON.stringify(raw.format)} (expected json or text)`);
    }
  }

  let platform: "posix" | "windows" =
    shell === "bash" ? "posix" : "windows";
  if (raw.platform !== undefined) {
    const p = raw.platform.toLowerCase();
    if (p === "posix" || p === "windows") {
      platform = p;
    } else {
      fail(`unsupported --platform ${JSON.stringify(raw.platform)} (expected posix or windows)`);
    }
  }

  let cwd = defaultCwd;
  let cwdSource: "explicit" | "default" = "default";
  if (raw.cwd !== undefined) {
    if (!isAbsolutePathLike(raw.cwd)) {
      fail("--cwd must be an absolute path");
    }
    cwd = raw.cwd;
    cwdSource = "explicit";
  }

  if (raw.vars.length > MAX_CLI_VARIABLES) {
    fail(`at most ${MAX_CLI_VARIABLES} --var entries are accepted`);
  }
  const variables: Record<string, string> = {};
  for (const entry of raw.vars) {
    variables[entry.name] = entry.value;
  }

  return {
    kind: "analyze",
    options: {
      shell,
      command: raw.command,
      cwd,
      cwdSource,
      platform,
      format,
      variables,
    },
  };
}
