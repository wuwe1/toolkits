#!/bin/bash
# Interactive, opt-in. Run in a logged-in macOS session with Accessibility access.
set -euo pipefail
binary=$(command -v "$1")
[[ "$binary" = /* ]] || binary="$PWD/$binary"
cd "$(dirname "$0")"
tmp=$(mktemp -d)
cleanup() {
    if [[ -n "${pid:-}" ]]; then kill "$pid" 2>/dev/null || true; fi
    rm -rf "$tmp"
}
trap cleanup EXIT
mkdir -p "$tmp/Probe.app/Contents/MacOS"
cp Info.plist "$tmp/Probe.app/Contents/"
/usr/bin/xcrun swiftc -swift-version 6 -warnings-as-errors Probe.swift -o "$tmp/Probe.app/Contents/MacOS/Probe"
"$tmp/Probe.app/Contents/MacOS/Probe" "${2:-}" > "$tmp/log" &
pid=$!
sleep .6
tool() { "$binary" local.macctl.probe --pid "$pid" "$@"; }
if [[ "${2:-}" = --background ]]; then
    id=$(head -n 1 "$tmp/log")
    background() { tool --background "$id" --allow-focus-change "$@"; }
    background status | grep -q '"front":false'
    if background > "$tmp/result" <<'EOF'
{"op":"activate"}
{"op":"status"}
EOF
    then exit 1; fi
    grep -q '"error":"unsupported_background_op"' "$tmp/result"
    test "$(wc -l < "$tmp/result")" -eq 1
    if background > "$tmp/result" <<'EOF'
{"op":"press","match":{"title":"Missing"}}
EOF
    then exit 1; fi
    grep -q '"error":"match_not_unique"' "$tmp/result"
    background > "$tmp/result" <<'EOF'
{"op":"press","match":{"role":"AXCheckBox","title":"Finish"}}
{"op":"status"}
EOF
    grep -q '"xRatio":' "$tmp/result"
    grep -q '"front":false' "$tmp/result"
    grep -q '^checked$' "$tmp/log"
    compose='{"op":"compose","match":{"identifier":"probe"},"text":"本地测试","ready":{"role":"AXButton","title":"Submit"}}'
    clear='{"op":"clear","match":{"identifier":"probe"},"text":"本地测试","ready":{"role":"AXButton","title":"Submit"}}'
    echo "$compose" | background | grep -q '"ready":true'
    if echo "$compose" | background > "$tmp/result"; then exit 1; fi
    grep -q 'unexpected_button_state' "$tmp/result"
    if echo "$clear" | sed 's/本地测试/另一条/' | background > "$tmp/result"; then exit 1; fi
    grep -q 'draft_changed' "$tmp/result"
    echo "$clear" | background | grep -q '"ready":false'
    background > "$tmp/result" <<EOF
$compose
{"op":"press","match":{"role":"AXButton","title":"Submit"},"expectTitle":"Submitted"}
{"op":"status"}
EOF
    grep -q '^submitted 本地测试$' "$tmp/log"
    echo "macctl background smoke passed"
    exit
fi
tool activate | grep -q '"front":true'
tool tree | grep -q '"identifier":"probe"'
before=$(pbpaste | shasum)
tool > "$tmp/result" <<'EOF'
{"op":"pin"}
{"op":"focus","match":{"role":"AXTextField"}}
{"op":"click","at":[75,88]}
{"op":"paste","text":"验证 Test 013"}
{"op":"key","key":"cmd+a"}
{"op":"copy"}
{"op":"press","match":{"role":"AXCheckBox","title":"Finish"}}
EOF
grep -q '"text":"验证 Test 013"' "$tmp/result"
test "$before" = "$(pbpaste | shasum)"
if tool > "$tmp/result" <<'EOF'
{"op":"click","at":[-1,0]}
{"op":"status"}
EOF
then exit 1; fi
grep -q '"error":"bad_point"' "$tmp/result"
test "$(wc -l < "$tmp/result")" -eq 1
echo "macctl smoke passed"
