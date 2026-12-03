/**
 * P036 ShellFootprint — TypeScript import hook for the CLI (T009).
 *
 * Registered by `bin/shellfootprint.js` via `module.register`
 * before any project module loads. It exists for one reason:
 * Node 24 type stripping resolves only explicit `.ts`
 * specifiers, while the frozen core was written with TypeScript
 * `moduleResolution: bundler` imports (`./report.js`,
 * `../core/types`, `./variables`). Without this hook the CLI
 * entry cannot load the core at all (ERR_MODULE_NOT_FOUND,
 * verified 2026-12-01 on Node v24.22.1).
 *
 * Behaviour: for a relative specifier only, try the sibling
 * `.ts` file — `.js` becomes `.ts`, an extensionless specifier
 * gains `.ts` (or `/index.ts`) — and short-circuit to it when
 * the file exists. Bare specifiers (`tree-sitter`, `node:*`)
 * and anything without an on-disk `.ts` sibling fall through
 * to Node's default resolution untouched. No code is executed
 * here; this only rewrites module URLs.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Map a relative specifier to an existing on-disk file URL, or null. */
function toExistingFileUrl(specifier, parentURL) {
  try {
    const url = new URL(specifier, parentURL).href;
    if (existsSync(fileURLToPath(url))) return url;
  } catch {
    // Not a file URL — fall through to default resolution.
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const candidates = [];
    if (specifier.endsWith(".js")) {
      candidates.push(`${specifier.slice(0, -3)}.ts`);
    } else if (!/\.[A-Za-z0-9]+$/.test(specifier)) {
      // Extensionless relative import (e.g. "./variables").
      candidates.push(`${specifier}.ts`, `${specifier}/index.ts`);
    }
    for (const candidate of candidates) {
      const url = toExistingFileUrl(candidate, context.parentURL);
      if (url !== null) return { url, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
