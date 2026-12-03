#!/bin/bash
# T013-FIX-11-FIX1 post-fix probe: F-01 shapes + controls + F-02/F-03 repro.
# Run from the worktree root. Uses the built launcher directly (no npm banner).
CLI="node --no-warnings --experimental-transform-types bin/shellfootprint.js analyze --shell bash --cwd /tmp/ws --format json --command"
probe() {
  echo "=== $1"
  echo "--- cmd: $2"
  # shellcheck disable=SC2086
  $CLI "$2"
  echo
}
probe "F-01 shape 1: cd /tmp && ! cd /sub; cat ./x" 'cd /tmp && ! cd /sub; cat ./x'
probe "F-01 shape 1 control (no !): cd /tmp && cd /sub; cat ./x" 'cd /tmp && cd /sub; cat ./x'
probe "F-01 shape 2: false && ! cd /tmp; cat ./x" 'false && ! cd /tmp; cat ./x'
probe "F-01 shape 2 control (no !): false && cd /tmp; cat ./x" 'false && cd /tmp; cat ./x'
probe "F-01 shape 3: cd /tmp || ! cd /sub; cat ./x" 'cd /tmp || ! cd /sub; cat ./x'
probe "F-01 shape 3 control (no !): cd /tmp || cd /sub; cat ./x" 'cd /tmp || cd /sub; cat ./x'
probe "F-01 shape 4: cat ./a.txt | ! cd /tmp; cat ./x" 'cat ./a.txt | ! cd /tmp; cat ./x'
probe "F-01 shape 4 control (no !): cat ./a.txt | cd /tmp; cat ./x" 'cat ./a.txt | cd /tmp; cat ./x'
probe "& leg (negated): cd /tmp & ! cd /sub; cat ./x" 'cd /tmp & ! cd /sub; cat ./x'
probe "& leg control (plain): cd /tmp & cd /sub; cat ./x" 'cd /tmp & cd /sub; cat ./x'
probe "P1-04 pin: ! cd /tmp; cat ./x" '! cd /tmp; cat ./x'
probe "P1-04 pin: ! cd /tmp && cat ./x" '! cd /tmp && cat ./x'
probe "P1-04 pin: ! cd /tmp & cat ./x" '! cd /tmp & cat ./x'
probe "P1-04 pin: ! cd /tmp | cat ./x" '! cd /tmp | cat ./x'
probe "P2-08 pin: ! cat ./a.txt" '! cat ./a.txt'
probe "P2-08 pin: ! cat ./a.txt | wc -l" '! cat ./a.txt | wc -l'
probe "F-02: cat foo\\<LF>\"bar\".txt" 'cat foo\
"bar".txt'
probe "F-03: ! ! cat ./a.txt" '! ! cat ./a.txt'
