#!/bin/sh
# Builds the adapter the first time and whenever main.swift changes, then runs it.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
bin="${XDG_CACHE_HOME:-$HOME/.cache}/canvas/swift-adapter"
if [ ! -x "$bin" ] || [ "$here/main.swift" -nt "$bin" ]; then
  mkdir -p "$(dirname "$bin")"
  xcrun swiftc -swift-version 6 -warnings-as-errors -O -module-cache-path "$(dirname "$bin")/cache" -o "$bin" "$here/main.swift" >&2
fi
exec "$bin" "$@"
