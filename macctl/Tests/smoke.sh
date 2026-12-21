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

# restore: with another app in front, Probe comes forward for the click alone, and the pointer and
# that app are put back. A second Probe stands in for the app in front.
"$tmp/Probe.app/Contents/MacOS/Probe" > /dev/null &
other=$!
sleep .6
"$binary" local.macctl.probe --pid "$other" activate | grep -q '"front":true'
at=$(tool tree | python3 -c '
import json, sys
nodes = json.load(sys.stdin)["result"]["nodes"]
box = next(n for n in nodes if n.get("role") == "AXCheckBox" and n.get("title") == "Finish")
print(json.dumps([box["x"] + box["width"] / 2 - nodes[0]["x"], box["y"] + box["height"] / 2 - nodes[0]["y"]]))')
pointer() { swift -e 'import CoreGraphics; let p = CGEvent(source: nil)!.location; print(Int(p.x), Int(p.y))'; }
start=$(pointer)
echo "{\"op\":\"click\",\"at\":$at,\"restore\":true}" | tool > "$tmp/result"
kill "$other"
grep -q '"borrowed":true' "$tmp/result"
grep -q '"frontRestored":true' "$tmp/result"
test "$start" = "$(pointer)"
test "$(grep -c '^clicked Finish$' "$tmp/log")" -eq 2  # press above, then this click
if echo '{"op":"key","key":"a","restore":true}' | tool > "$tmp/result"; then exit 1; fi
grep -q '"error":"bad_restore"' "$tmp/result"
echo "macctl smoke passed"
