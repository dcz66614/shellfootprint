/**
 * P036 ShellFootprint — CLI entry point (T009).
 *
 * Thin by design: capture the startup working directory once and
 * hand over to `runCli`. No `process.env` reads, no filesystem
 * access, no command execution — analysis lives in the core.
 */

import { runCli } from "./run.js";

try {
  process.exitCode = await runCli(process.argv.slice(2), {
    stdout: process.stdout,
    stderr: process.stderr,
    cwd: process.cwd(),
  });
} catch (err) {
  // Last-resort guard: `runCli` already maps every expected failure
  // to an exit code, so reaching here is a bug, not a usage error.
  // The message comes from our own code paths and never embeds the
  // command text or a variable value.
  process.stderr.write(
    `shellfootprint: internal error: ${err instanceof Error ? err.message : "unknown error"}\n`,
  );
  process.exitCode = 1;
}
