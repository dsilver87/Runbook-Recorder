#!/bin/sh
# Parse every script the way the browser loads it (modules). Run before packaging.
cd "$(dirname "$0")/.." || exit 1
bad=0
for f in *.js; do cp "$f" /tmp/_chk.mjs; node --check /tmp/_chk.mjs >/dev/null 2>&1 || { echo "SYNTAX ERROR: $f"; bad=1; }; done
[ $bad = 0 ] && echo "all scripts parse"; exit $bad
