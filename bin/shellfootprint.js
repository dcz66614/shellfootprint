#!/usr/bin/env node
/**
 * P036 ShellFootprint — CLI launcher (T009).
 *
 * Thin entry only: register the TypeScript import hook, then hand
 * over to `src/cli/main.ts`. All logic lives in `src/cli/*.ts`.
 *
 * Why a hook, and why the flags on `npm run cli`:
 * - Node 24 type stripping resolves only explicit `.ts`
 *   specifiers. The frozen core imports its siblings as
 *   `*.js` (TypeScript `moduleResolution: bundler` style) and
 *   sometimes extensionless (`./variables`, `../core/types`),
 *   so a plain `node bin/shellfootprint.js` dies with
 *   ERR_MODULE_NOT_FOUND before any analysis runs (verified
 *   2026-12-01 on Node v24.22.1).
 * - `bin/ts-resolve-hooks.mjs` remaps a relative `.js`
 *   specifier to the sibling `.ts` file (and an extensionless
 *   one to `<name>.ts`) whenever that file exists; everything
 *   else falls through to Node's default resolution.
 * - The core also uses non-erasable syntax (constructor
 *   parameter properties in `src/rules/bash.ts`), which
 *   strip-only mode rejects, so the process must run with
 *   `--experimental-transform-types` (see the `cli` script in
 *   `package.json`). `--no-warnings` keeps the experimental
 *   warning off stderr so CLI stderr stays clean.
 *
 * Run it directly (`node --no-warnings --experimental-transform-types
 * bin/shellfootprint.js analyze ...`) or as `npm run cli --silent --
 * analyze ...`. Plain `npm run cli` prepends npm's own banner lines
 * to stdout — including an echo of the full argv, i.e. the raw
 * command text — so its stdout is NOT pure JSON; only the CLI's own
 * stdout (direct node invocation, or npm with `--silent`) is exactly
 * one report document. Never execute the analysed command: this
 * launcher only analyses text.
 */
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);

await import("../src/cli/main.ts");
