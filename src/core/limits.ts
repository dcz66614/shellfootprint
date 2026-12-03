/**
 * P036 ShellFootprint — frozen limits (T002).
 *
 * Source of truth: IMPLEMENTATION_PLAN.md §5.3 and PROJECT_BOOK.md §7.4
 * / §12.1 (SPEC_VERSION 1.0.0). These values are frozen; changing any
 * of them is a spec change and needs an ADR.
 */

/** Maximum size of a single command input, in bytes (64 KiB). */
export const MAX_COMMAND_BYTES = 64 * 1024;

/** Maximum HTTP request size, in bytes (64 KiB). */
export const MAX_REQUEST_BYTES = 64 * 1024;

/** Maximum number of entries in the explicit variable snapshot. */
export const MAX_VARIABLES = 32;

/** The local HTTP API listens on loopback only. Never 0.0.0.0. */
export const API_LISTEN_HOST = "127.0.0.1" as const;

/** CORS wildcard is forbidden. No Access-Control-Allow-Origin: *. */
export const CORS_WILDCARD_ALLOWED = false as const;

/**
 * Privacy: what the server must never log or persist.
 * The report carries a SHA-256 of the command, never the command text.
 */
export const PRIVACY = {
  /** Never log the request body. */
  logRequestBody: false,
  /** Never log the raw command text. */
  logCommandText: false,
  /** Never log the working directory. */
  logCwd: false,
  /** Never log variable values (names only, when needed). */
  logVariableValues: false,
} as const;

/**
 * Runtime prohibitions for the analyser core and the local server:
 * static analysis only — no shell, no child process, no network.
 */
export const RUNTIME = {
  /** Never invoke a shell to analyse a command. */
  invokeShell: false,
  /** Never start a child process. */
  spawnChildProcess: false,
  /** Never access the network at analysis/runtime. */
  networkAccess: false,
} as const;
