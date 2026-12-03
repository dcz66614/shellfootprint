# P036 T003 — Bash node coverage table

Generated 2026-12-01 from the real tree-sitter-bash 0.25.1 trees of all
35 Bash fixture commands (SF-B-01..20, SF-U-01..08, SF-U-09, SF-U-10,
SF-U-11, SF-U-15, SF-U-16, SF-U-19, SF-U-20) plus 20 inline test
commands in `tests/parser/bash.test.ts` (55 commands total).
Inventory script: `/tmp/inventory.cjs` (ephemeral; re-runnable against
`fixtures/commands/*.json` + the test file's inline commands).

Rule: every named node type observed is either mapped to a typed event
or exposed as an `unknown` event. Nothing is silently dropped.
The executable form of this invariant is `tests/parser/bash.test.ts`
(no `unknown` event for SF-B-01..20 except the two dynamic samples;
explicit `unknown` assertions for `if` / `for` / subshell / arithmetic
expansion / comment).

## Mapped to typed events

| tree-sitter node | Adapter event / field | Seen in |
|---|---|---|
| `program` | root; children walked in source order | all |
| `command` | `command` event (name, args, assignments, span) | all SF-B, SF-U-01..11/15/16/19/20 |
| `command_name` | `command.name` + `nameSpan` | all commands |
| `word` | `word` arg | all commands |
| `number` | `word` arg (literal); fd target in `2>&1` | `VAR=1 …`, `2>&1` |
| `string` | `string` arg (raw slice, quotes kept); inner `$VAR` / `$(…)` recorded in `expansions` | SF-B-08/14, SF-U-03/04/05/15/16 |
| `raw_string` | `string` arg (single quotes, no expansions) | SF-B-06 |
| `string_content` | structural part of `string`; no separate event | strings |
| `simple_expansion` | `variable` arg (`$VAR`, `$?`, `$#`, `$@`) | SF-B-07, SF-U-07/08/19/20 |
| `expansion` | `variable` arg (`${VAR}`, `hasDefault` for `${VAR:-def}`) | `${HOME}/x`, `${VAR:-def}` |
| `variable_name` | `variableName` of a `variable` arg / assignment name | many |
| `special_variable_name` | `variableName` (`?`, `#`, `@`) | `echo $? $# $@` |
| `variable_assignment` | `assignments[]` on the `command` event | `VAR=1 git status`, `FOO=bar BAZ=1 cmd` |
| `concatenation` | `concatenation` arg with `parts[]` | SF-U-06/07/08/19, `${HOME}/x` |
| `list` | `operator` events for `&&` / `||` between children | SF-B-16, `&&`/`||`/`;` chain |
| `pipeline` | `operator` event for `|` between children | SF-B-05/20, SF-U-16 |
| `redirected_statement` | transparent: inner command + `redirect` events | SF-B-02/13/14/15 |
| `file_redirect` | `redirect` event (operator, fd, target, `targetIsFd`) | SF-B-02/13/14/15, `2>&1`, `2>>` |
| `file_descriptor` | `redirect.fd` (`2` in `2>`) | SF-B-13, `2>>`, `2>&1` |
| `command_substitution` | `dynamic` event (`dollar-paren` / `backquote`) + `dynamic` arg | SF-U-01/02/15 |
| `process_substitution` | `dynamic` event + `dynamic` arg | `diff <(sort a.txt) <(sort b.txt)` |
| `ERROR` | `parse_error` event (`missing: false`) | SF-U-11 (`echo "unclosed`, span 5–14) |
| `word` (MISSING) | `parse_error` event (`missing: true`, empty span) | `echo a \|` (span 8–8) |

Anonymous tokens consumed as structure (no separate event unless noted):
`;` `&&` `||` `|` `&` `!` → `operator` events; `>` `>>` `<` `>&`
(and `<<`, `<&` generically) → `redirect.operator`; `"` `` ` `` `$`
`${` `$(` `<(` `=` `:-` `}` `)` → parts of the enclosing arg/node span.

## Explicitly dynamic (not ordinary commands)

| Construct | `dynamicKind` | Span convention (oracle-pinned) |
|---|---|---|
| `$(…)` | `command_substitution`, `syntax: dollar-paren` | whole substitution (SF-U-01: 5–24) |
| `` `…` `` | `command_substitution`, `syntax: backquote` | whole substitution (SF-U-02: 5–11) |
| `<(…)` / `>(…)` | `process_substitution` | whole substitution (5–18, 19–32) |
| `python3 -c` / `node -e` / `bash -c` / `sh -c` | `interpreter_code` | flag + code arg (SF-B-06: 8–42; SF-U-04: 5–24; SF-U-05: 5–21) |
| `eval …` | `eval` | code args only (SF-U-03: 5–19) |

Inner commands of a substitution are never emitted as `command` events.
A piped interpreter (`curl … | bash`, SF-B-05) is a plain pipeline at
parse level; the `unknown.piped-interpreter` judgement is T006's
semantic step, not a parser dynamic node.

## Unmodelled → `unknown` event (whole-subtree span, no recursion)

| tree-sitter node | Seen in | Note |
|---|---|---|
| `if_statement` | `if true; then echo x; fi` | inner commands not emitted |
| `for_statement` | `for i in x; do echo $i; done` | inner commands not emitted |
| `subshell` | `(echo hi)` | inner `echo` not emitted |
| `arithmetic_expansion` | `echo $((1+2))` | also an `unknown` arg |
| `comment` | `# just a comment` | whole line |
| `do_group`, `binary_expression` | only inside `for_statement` / `arithmetic_expansion` subtrees | never visited separately (parent is unknown) |

Any other named node type the grammar can produce (e.g.
`while_statement`, `case_statement`, `function_definition`,
`heredoc_*`, `test_expression`) falls through to the same default arm:
one `unknown` event for its whole span, no recursion. No grammar
expansion was done (T003 failure fallback: keep UNKNOWN).

## Operators outside the MVP subset

`&` (background) and `!` (pipeline negation) are exposed as `operator`
events so they stay visible, but they are NOT in the supported subset
(book §4.3). Downstream (T006/T008) must treat them as unmodelled
(PARTIAL_UNKNOWN), not as supported connectors.

## Known limitations

- Spans are byte offsets; `startColumn`/`endColumn` are tree-sitter
  byte columns (equal to byte offsets on single-line ASCII input, which
  is what the frozen oracle pins). Multi-line input is not part of the
  fixture set; rows/columns are still reported per tree-sitter points.
- `find -exec` (SF-U-06) parses as plain words; the UNKNOWN judgement
  for `-exec` is T006's rule, not a parser dynamic node.
- Bare `VAR=1` with no command name yields a `command` event with
  `name: null` and the assignment; T006 decides its effect.
- Heredoc (`<<`) is exposed generically as a `redirect` event with
  operator `<<`; heredoc body semantics are unmodelled (downstream
  UNKNOWN).
