#!/bin/bash
# Interactive, opt-in. Run in a logged-in macOS session with Accessibility access.
set -euo pipefail
binary=$(command -v "$1")
[[ "$binary" = /* ]] || binary="$PWD/$binary"
cd "$(dirname "$0")"
tmp=$(mktemp -d)
cleanup() {
    for started in "${pid:-}" "${other:-}"; do
        if [[ -n "$started" ]]; then kill "$started" 2>/dev/null || true; fi
    done
    rm -rf "$tmp"
}
trap cleanup EXIT
trap 'echo "macctl smoke failed at line $LINENO: $(cat "$tmp/result" 2>/dev/null)" >&2' ERR
mkdir -p "$tmp/Probe.app/Contents/MacOS"
cp Info.plist "$tmp/Probe.app/Contents/"
/usr/bin/xcrun swiftc -swift-version 6 -warnings-as-errors Probe.swift -o "$tmp/Probe.app/Contents/MacOS/Probe"
/usr/bin/xcrun swiftc -swift-version 6 -warnings-as-errors Person.swift -o "$tmp/person"
"$tmp/Probe.app/Contents/MacOS/Probe" "${2:-}" > "$tmp/log" &
pid=$!
sleep .6
tool() { "$binary" local.macctl.probe --pid "$pid" "$@"; }
# center FIELD VALUE: the middle of the one node with that field, in points from the window's top left.
center() {
    tool tree | python3 -c '
import json, sys
nodes = json.load(sys.stdin)["result"]["nodes"]
[node] = [n for n in nodes if n.get(sys.argv[1]) == sys.argv[2]]
print(json.dumps([node["x"] + node["width"] / 2 - nodes[0]["x"], node["y"] + node["height"] / 2 - nodes[0]["y"]]))' "$@"
}
# windows: Probe's window among every app's, by its CG ID, owner and frame. Prints the ID.
window_id() {
    "$binary" windows | python3 -c '
import json, sys
result, (pid, frame) = json.load(sys.stdin)["result"], json.loads(sys.argv[1])
mine = [w for w in result["windows"] if w["pid"] == pid and w["title"] != "Spare"]
assert result["titles"] and len(mine) == 1, mine
w = mine[0]
assert w["bundle"] == "local.macctl.probe" and w["title"] == "Test macctl" and w["onScreen"], w
assert [w[k] for k in ("x", "y", "width", "height")] == [frame[k] for k in ("x", "y", "width", "height")], w
print(w["id"])' "[$pid, $(tool status | python3 -c 'import json, sys; print(json.dumps(json.load(sys.stdin)["result"]["main"]))')]"
}
# capture: a PNG of the window at the display's pixel scale, in points times scale. Prints the scale.
capture() {
    python3 -c '
import json, subprocess, sys
shot, frame = json.loads(sys.argv[1])["result"], json.loads(sys.argv[2])["result"]
frame = frame.get("frame") or frame["main"]
sips = subprocess.run(["sips", "-g", "pixelWidth", "-g", "pixelHeight", shot["path"]], capture_output=True, text=True)
size = [int(line.split()[-1]) for line in sips.stdout.splitlines()[1:]]
assert size == [shot["width"], shot["height"]] == [round(frame["width"] * shot["scale"]), round(frame["height"] * shot["scale"])], (shot, frame, size)
print(shot["scale"])' "$1" "$2"
}
if "$binary" windows local.macctl.probe > "$tmp/result"; then exit 1; fi
grep -q '"error":"usage"' "$tmp/result"
if [[ "${2:-}" = --background ]]; then
    id=$(head -n 1 "$tmp/log")
    test "$(window_id)" = "$id"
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
    if echo '{"op":"press","match":{"title":"Finish"},"action":"AXRaise"}' | background > "$tmp/result"; then exit 1; fi
    grep -q '"error":"unsupported_background_op"' "$tmp/result"
    background > "$tmp/result" <<'EOF'
{"op":"press","match":{"role":"AXCheckBox","title":"Finish"}}
{"op":"status"}
EOF
    grep -q '"xRatio":' "$tmp/result"
    grep -q '"front":false' "$tmp/result"
    grep -q '^checked$' "$tmp/log"
    compose='{"op":"compose","match":{"identifier":"probe"},"text":"本地测试","ready":{"role":"AXButton","title":"Submit"}}'
    clear='{"op":"clear","match":{"identifier":"probe"},"text":"本地测试","ready":{"role":"AXButton","title":"Submit"}}'
    submit='{"op":"get","match":{"role":"AXButton","title":"Submit"}}'
    echo "$submit" | background | grep -q '"enabled":false'
    echo "$compose" | background | grep -q '"ready":true'
    echo '{"op":"wait","match":{"role":"AXButton","title":"Submit"},"field":"enabled","equals":true}' \
        | background | grep -q '"waited":'
    echo '{"op":"get","match":{"identifier":"probe"}}' | background | grep -q '"value":"本地测试"'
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
    echo '{"op":"scroll","match":{"identifier":"scroller"},"fraction":1}' | background | grep -q '"fraction":1'
    test "$(grep '^scrolled ' "$tmp/log" | tail -n 1)" = "scrolled 1876"
    if echo '{"op":"scroll","match":{"identifier":"probe"},"fraction":1}' | background > "$tmp/result"; then exit 1; fi
    grep -q '"error":"not_scroll_area"' "$tmp/result"
    shot=$(echo "{\"op\":\"capture\",\"path\":\"$tmp/back.png\"}" | background)
    echo "$shot" | grep -q "\"window\":$id"
    capture "$shot" "$(background status)" > /dev/null
    background status | grep -q '"front":false'
    echo "macctl background smoke passed"
    exit
fi
tool activate | grep -q '"front":true'
window_id > /dev/null
tool tree | grep -q '"identifier":"probe"'
before=$(pbpaste | shasum)
tool > "$tmp/result" <<'EOF'
{"op":"pin"}
{"op":"focus","match":{"identifier":"probe"}}
{"op":"click","at":[75,88]}
{"op":"paste","text":"验证 Test 013"}
{"op":"key","key":"cmd+a"}
{"op":"copy"}
{"op":"press","match":{"role":"AXCheckBox","title":"Finish"}}
EOF
grep -q '"text":"验证 Test 013"' "$tmp/result"
test "$before" = "$(pbpaste | shasum)"
# key: forward delete takes the character after the caret; every key reaches Probe as its physical key code.
tool > "$tmp/result" <<'EOF'
{"op":"focus","match":{"identifier":"probe"}}
{"op":"key","key":"cmd+a"}
{"op":"paste","text":"abc"}
{"op":"key","key":"left"}
{"op":"key","key":"forwarddelete"}
{"op":"key","key":"f1"}
{"op":"key","key":"f5"}
{"op":"key","key":"f12"}
{"op":"key","key":"home"}
{"op":"key","key":"end"}
{"op":"key","key":"pageup"}
{"op":"key","key":"pagedown"}
{"op":"key","key":"shift+/"}
{"op":"key","key":"`"}
{"op":"key","key":"\\"}
EOF
grep -q '^text ab$' "$tmp/log"
test "$(grep '^key ' "$tmp/log" | tail -n 12 | cut -d ' ' -f 2 | tr '\n' ' ')" = "123 117 122 96 111 115 119 116 121 44 50 42 "
if echo '{"op":"key","key":"f13"}' | tool > "$tmp/result"; then exit 1; fi
grep -q '"error":"bad_key"' "$tmp/result"

# type: Unicode text on key events, whatever the input source, in chunks of whole characters.
typed='中文 and emoji 👍🏽👨‍👩‍👧‍👦, typed past twenty UTF-16 units'
tool > "$tmp/result" <<EOF
{"op":"key","key":"cmd+a"}
{"op":"type","text":"$typed"}
EOF
test "$(grep '^text ' "$tmp/log" | tail -n 1)" = "text $typed"
for bad in '{"op":"type","text":"line\nbreak"}' '{"op":"type","text":""}' '{"op":"type"}'; do
    if echo "$bad" | tool > "$tmp/result"; then exit 1; fi
    grep -q '"error":"bad_text"' "$tmp/result"
done
test "$(grep '^text ' "$tmp/log" | tail -n 1)" = "text $typed"

# get: one element's value and state, read back through AX; tree carries value and enabled.
tool > "$tmp/result" <<'EOF'
{"op":"get","match":{"identifier":"probe"}}
{"op":"get","match":{"identifier":"pad"}}
{"op":"get","match":{"role":"AXCheckBox","title":"Finish"}}
{"op":"tree"}
EOF
python3 -c '
import json, sys
field, pad, box, tree = [json.loads(line)["result"] for line in open(sys.argv[1])]
assert field["role"] == "AXTextField" and field["value"] == sys.argv[2] and field["focused"] and field["enabled"], field
assert pad["description"] == "Pad" and pad["role"] == "AXGroup", pad
assert box["value"] in (0, 1) and box["enabled"] and not box["focused"], box
[node] = [n for n in tree["nodes"] if n.get("identifier") == "probe"]
assert node["value"] == sys.argv[2] and node["enabled"], node' "$tmp/result" "$typed"
if echo '{"op":"get","match":{"name":"Finish"}}' | tool > "$tmp/result"; then exit 1; fi
grep -q '"error":"bad_match"' "$tmp/result"
if echo '{"op":"get","match":{"title":"Missing"}}' | tool > "$tmp/result"; then exit 1; fi
grep -q '"error":"match_not_unique"' "$tmp/result"

# wait: Later shows a label 0.6 s after the press and takes it away 0.6 s after that.
tool > "$tmp/result" <<'EOF'
{"op":"press","match":{"role":"AXButton","title":"Later"}}
{"op":"wait","match":{"identifier":"later"},"until":"present","timeout":3}
{"op":"wait","match":{"identifier":"later"},"field":"value","equals":"ready","timeout":1}
{"op":"wait","match":{"identifier":"later"},"until":"absent","timeout":3}
EOF
python3 -c '
import json, sys
_, shown, ready, gone = [json.loads(line)["result"] for line in open(sys.argv[1])]
assert 0.4 < shown["waited"] < 1.5 and shown["element"]["value"] == "ready", shown
assert ready["waited"] < 0.5 and gone["waited"] > 0.3, (ready, gone)' "$tmp/result"
if echo '{"op":"wait","match":{"identifier":"later"},"until":"present","timeout":0.3}' | tool > "$tmp/result"; then exit 1; fi
grep -q '"error":"wait_timeout"' "$tmp/result"
for bad in '"until":"soon"' '"field":"color","equals":1' '"until":"present","equals":1' '"field":"value"'; do
    if echo "{\"op\":\"wait\",\"match\":{\"identifier\":\"later\"},$bad}" | tool > "$tmp/result"; then exit 1; fi
    grep -q '"error":"bad_wait"' "$tmp/result"
done
if echo '{"op":"wait","match":{"identifier":"later"},"until":"absent","timeout":61}' | tool > "$tmp/result"; then exit 1; fi
grep -q '"error":"bad_timeout"' "$tmp/result"

# press with an action: the stepper steps both ways, the pad's context menu opens (escape closes it),
# and the field confirms its text; the result carries the value read back.
tool > "$tmp/result" <<'EOF'
{"op":"press","match":{"identifier":"stepper"},"action":"AXIncrement"}
{"op":"press","match":{"identifier":"stepper"},"action":"AXIncrement"}
{"op":"press","match":{"identifier":"stepper"},"action":"AXDecrement"}
{"op":"press","match":{"identifier":"pad"},"action":"AXShowMenu"}
EOF
test "$(head -n 3 "$tmp/result" | cut -d '{' -f 3)" = "$(printf '"value":1}}\n"value":2}}\n"value":1}}')"
test "$(grep '^stepper ' "$tmp/log" | tr '\n' ' ')" = "stepper 1 stepper 2 stepper 1 "
# The menu opens after the action returns and takes keys a moment after it says so; an escape
# before that is lost.
for _ in 1 2 3 4 5 6 7 8 9 10; do grep -q '^menu opened$' "$tmp/log" && break; sleep .1; done
sleep .4
tool > "$tmp/result" <<'EOF'
{"op":"key","key":"escape"}
{"op":"press","match":{"identifier":"probe"},"action":"AXConfirm"}
{"op":"press","match":{"role":"AXWindow"},"action":"AXRaise"}
EOF
grep -q '^menu opened$' "$tmp/log"
for _ in 1 2 3 4 5 6 7 8 9 10; do grep -q '^menu closed$' "$tmp/log" && break; sleep .1; done
grep -q '^menu closed$' "$tmp/log"
grep -q "^confirmed $typed\$" "$tmp/log"
if echo '{"op":"press","match":{"identifier":"stepper"},"action":"AXCancel"}' | tool > "$tmp/result"; then exit 1; fi
grep -q '"error":"action_unsupported"' "$tmp/result"
if echo '{"op":"press","match":{"identifier":"stepper"},"action":"AXZoom"}' | tool > "$tmp/result"; then exit 1; fi
grep -q '"error":"bad_action"' "$tmp/result"
test "$(grep -c '^stepper ' "$tmp/log")" -eq 3

# menu: items of the menu bar by their titles, nested too, without opening the menus.
tool > "$tmp/result" <<'EOF'
{"op":"menu","path":["Tools","Log"]}
{"op":"menu","path":["Tools","More","Deep"]}
EOF
grep -q '^menu Log$' "$tmp/log"
grep -q '^menu Deep$' "$tmp/log"
for bad in 'menu_disabled:["Tools","Off"]' 'menu_not_found:["Tools","Missing"]' 'bad_path:["Tools"]' 'bad_path:"Tools"'; do
    if echo "{\"op\":\"menu\",\"path\":${bad#*:}}" | tool > "$tmp/result"; then exit 1; fi
    grep -q "\"error\":\"${bad%%:*}\"" "$tmp/result"
done
test "$(grep -c '^menu ' "$tmp/log")" -eq 4  # opened and closed above, Log and Deep

# A password field takes no keys, typed text or paste; once focus moves on, typing works again.
echo '{"op":"focus","match":{"identifier":"secret"}}' | tool | grep -q '"ok":true'
for bad in '{"op":"key","key":"a"}' '{"op":"type","text":"hunter2"}' '{"op":"paste","text":"hunter2"}' \
    '{"op":"type","text":"hunter2","restore":true,"idle":0}'; do
    if echo "$bad" | tool > "$tmp/result"; then exit 1; fi
    grep -q '"error":"secure_field"' "$tmp/result"
done
if grep -q '^secret ' "$tmp/log"; then exit 1; fi
test "$before" = "$(pbpaste | shasum)"
tool > "$tmp/result" <<EOF
{"op":"focus","match":{"identifier":"probe"}}
{"op":"key","key":"cmd+a"}
{"op":"type","text":"$typed"}
EOF
test "$(grep '^text ' "$tmp/log" | tail -n 1)" = "text $typed"

# Right click, double click, a press held 0.8 s, and 120 px of wheel down, as Probe receives them.
pad=$(center identifier pad)
scroller=$(center identifier scroller)
tool > "$tmp/result" <<EOF
{"op":"click","at":$pad,"button":"right"}
{"op":"click","at":$pad,"count":2}
{"op":"click","at":$pad,"hold":0.8}
{"op":"scroll","at":$scroller,"dy":120}
EOF
grep -q '^pad right$' "$tmp/log"
grep -q '^pad down 2$' "$tmp/log"
grep '^pad up ' "$tmp/log" | tail -n 1 | awk '{ exit !($3 >= 0.8 && $3 < 1.2) }'
test "$(grep '^scrolled ' "$tmp/log" | tail -n 1)" = "scrolled 120"
pads=$(grep -c '^pad ' "$tmp/log")
for bad in "bad_button:\"button\":\"middle\"" "bad_hold:\"count\":2,\"hold\":1" "bad_count:\"count\":4" "bad_scroll:\"dy\":3"; do
    if echo "{\"op\":\"click\",\"at\":$pad,${bad#*:}}" | tool > "$tmp/result"; then exit 1; fi
    grep -q "\"error\":\"${bad%%:*}\"" "$tmp/result"
done
if echo "{\"op\":\"scroll\",\"at\":$scroller}" | tool > "$tmp/result"; then exit 1; fi
grep -q '"error":"bad_scroll"' "$tmp/result"
test "$(grep -c '^pad ' "$tmp/log")" -eq "$pads"
test "$(grep '^scrolled ' "$tmp/log" | tail -n 1)" = "scrolled 120"

# scroll by the scroll bar: half way down the 2,000-point page in a 124-point view is 938.
echo '{"op":"scroll","match":{"identifier":"scroller"},"fraction":0.5}' | tool | grep -q '"fraction":0.5'
test "$(grep '^scrolled ' "$tmp/log" | tail -n 1)" = "scrolled 938"
for bad in 'not_scroll_area:"match":{"identifier":"pad"},"fraction":0' 'bad_fraction:"match":{"identifier":"scroller"},"fraction":2' \
    'bad_axis:"match":{"identifier":"scroller"},"fraction":0,"axis":"diagonal"' \
    'no_scrollbar:"match":{"identifier":"scroller"},"fraction":0,"axis":"horizontal"' \
    'bad_scroll:"match":{"identifier":"scroller"},"fraction":0,"dy":10'; do
    if echo "{\"op\":\"scroll\",${bad#*:}}" | tool > "$tmp/result"; then exit 1; fi
    grep -q "\"error\":\"${bad%%:*}\"" "$tmp/result"
done
test "$(grep '^scrolled ' "$tmp/log" | tail -n 1)" = "scrolled 938"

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
at=$(center title Finish)
clicks() { grep -c '^clicked Finish$' "$tmp/log"; }
test "$(clicks)" -eq 1  # press above
click="{\"op\":\"click\",\"at\":$at,\"restore\":true"

# user_active: input from someone else a moment ago means the person is at work. Nothing is borrowed.
"$tmp/person" nudge
if echo "$click}" | tool > "$tmp/result"; then exit 1; fi
grep -q '"error":"user_active"' "$tmp/result"
test "$(clicks)" -eq 1
"$binary" local.macctl.probe --pid "$other" status | grep -q '"front":true'
if echo "$click,\"idle\":-1}" | tool > "$tmp/result"; then exit 1; fi
grep -q '"error":"bad_idle"' "$tmp/result"
if echo '{"op":"key","key":"a","idle":1}' | tool > "$tmp/result"; then exit 1; fi
grep -q '"error":"bad_idle"' "$tmp/result"

# macctl's own click a moment ago is not the person's: the second borrow goes ahead. A real
# person moving the pointer meanwhile also refuses it, so try again a few times.
expected=1
for attempt in 1 2 3; do
    sleep 2
    start=$("$tmp/person")
    if tool > "$tmp/result" <<EOF
$click,"idle":0}
$click,"idle":2}
EOF
    then break; fi
    grep -q '"error":"user_active"' "$tmp/result"
    expected=$((expected + 1))
done
test "$(grep -c '"borrowed":true,"frontRestored":true' "$tmp/result")" -eq 2
test "$start" = "$("$tmp/person")"
# key and paste borrow the front the same way, into Probe's focused field; the clipboard is put back.
tool > "$tmp/result" <<EOF
{"op":"key","key":"f6","restore":true,"idle":0}
{"op":"paste","text":"借用","restore":true,"idle":0}
{"op":"type","text":"打字","restore":true,"idle":0}
{"op":"click","at":$pad,"button":"right","restore":true,"idle":0}
{"op":"scroll","at":$scroller,"dy":-40,"restore":true,"idle":0}
EOF
test "$(grep -c '"borrowed":true,"frontRestored":true' "$tmp/result")" -eq 5
test "$(grep -c '^pad right$' "$tmp/log")" -eq 2
test "$(grep '^scrolled ' "$tmp/log" | tail -n 1)" = "scrolled 898"
grep -q '^key 97$' "$tmp/log"
grep '^text ' "$tmp/log" | tail -n 1 | grep -q '借用打字$'
test "$before" = "$(pbpaste | shasum)"
"$binary" local.macctl.probe --pid "$other" status | grep -q '"front":true'
kill "$other"
test "$(clicks)" -eq $((expected + 2))
if echo '{"op":"press","match":{"title":"Finish"},"restore":true}' | tool > "$tmp/result"; then exit 1; fi
grep -q '"error":"bad_restore"' "$tmp/result"

# capture, then click the checkbox by its pixels in that capture.
tool activate | grep -q '"front":true'
shot=$(echo "{\"op\":\"capture\",\"path\":\"$tmp/front.png\"}" | tool)
scale=$(capture "$shot" "$(tool status)")
px=$(python3 -c 'import json, sys; print(json.dumps([v * float(sys.argv[2]) for v in json.loads(sys.argv[1])]))' "$at" "$scale")
echo "{\"op\":\"click\",\"px\":$px}" | tool | grep -q '"ok":true'
test "$(clicks)" -eq $((expected + 3))
for bad in '{"op":"capture","path":"front.png"}' '{"op":"capture","path":"/nonexistent/front.png"}'; do
    if echo "$bad" | tool > "$tmp/result"; then exit 1; fi
    grep -q '"error":"bad_path"' "$tmp/result"
done
for bad in "{\"op\":\"click\",\"at\":$at,\"px\":$px}" '{"op":"click","px":[100000,10]}'; do
    if echo "$bad" | tool > "$tmp/result"; then exit 1; fi
    grep -q '"error":"bad_point"' "$tmp/result"
done
test "$(clicks)" -eq $((expected + 3))

# window: Probe's Spare window moves, resizes, minimizes, comes back and closes, as CG and Probe see it.
spare() {
    "$binary" windows | python3 -c '
import json, sys
found = [w for w in json.load(sys.stdin)["result"]["windows"] if w["pid"] == int(sys.argv[1]) and w["title"] == "Spare"]
for w in found:
    print(*(round(w[k]) for k in ("x", "y", "width", "height")), "on" if w["onScreen"] else "off")
if not found:
    print("gone")' "$pid"
}
echo '{"op":"window","title":"Spare","move":[300,200]}' | tool | grep -q '"x":300,"y":200'
echo '{"op":"window","title":"Spare","size":[320,180]}' | tool | grep -q '"height":180,"width":320'
test "$(spare)" = "300 200 320 180 on"
echo '{"op":"window","title":"Spare","minimize":true}' | tool | grep -q '"minimized":true'
test "$(spare)" = "300 200 320 180 off"
echo '{"op":"window","title":"Spare","minimize":false}' | tool | grep -q '"minimized":false'
test "$(spare)" = "300 200 320 180 on"
echo '{"op":"window","title":"Spare","close":true}' | tool | grep -q '"closed":true'
case "$(spare)" in gone | *off) ;; *) exit 1 ;; esac  # the window server may keep it off screen
tool status | python3 -c 'import json, sys; assert len(json.load(sys.stdin)["result"]["windows"]) == 1'
test "$(grep '^spare ' "$tmp/log" | tr '\n' ' ')" = "spare minimized spare restored spare closed "
main=$(tool status | python3 -c 'import json, sys; print(json.load(sys.stdin)["result"]["main"])')
for bad in 'not_writable:"size":[500,300]' 'not_writable:"minimize":true' 'window_not_found:"title":"Spare","close":true' \
    'bad_window_op:"move":[1,2],"size":[3,4]' 'bad_window_op:"move":[1]' 'bad_window_op:"size":[0,10]' 'bad_window_op:'; do
    if echo "{\"op\":\"window\",${bad#*:}}" | sed 's/,}/}/' | tool > "$tmp/result"; then exit 1; fi
    grep -q "\"error\":\"${bad%%:*}\"" "$tmp/result"
done
test "$main" = "$(tool status | python3 -c 'import json, sys; print(json.load(sys.stdin)["result"]["main"])')"

# quit asks the app, which may refuse; launch opens it by bundle ID without bringing it forward.
"$binary" local.macctl.probe launch | grep -q "\"launched\":false,\"pid\":$pid"
if tool launch > "$tmp/result"; then exit 1; fi
grep -q '"error":"usage"' "$tmp/result"
if "$binary" local.macctl.missing launch > "$tmp/result"; then exit 1; fi
grep -q '"error":"not_installed"' "$tmp/result"
tool activate | grep -q '"front":true'
tool > "$tmp/result" <<'EOF'
{"op":"focus","match":{"identifier":"probe"}}
{"op":"key","key":"cmd+a"}
{"op":"type","text":"keep"}
EOF
if echo '{"op":"quit","timeout":1}' | tool > "$tmp/result"; then exit 1; fi
grep -q '"error":"quit_refused"' "$tmp/result"
grep -q '^quit refused$' "$tmp/log"
kill -0 "$pid"
if echo '{"op":"quit","timeout":61}' | tool > "$tmp/result"; then exit 1; fi
grep -q '"error":"bad_timeout"' "$tmp/result"
tool > "$tmp/result" <<'EOF'
{"op":"key","key":"cmd+a"}
{"op":"type","text":"done"}
{"op":"quit"}
EOF
grep -q '"quit":true' "$tmp/result"
grep -q '^quit$' "$tmp/log"
if kill -0 "$pid" 2>/dev/null; then exit 1; fi
# LaunchServices does not give out a bundle in a temporary folder by its ID, so name the path.
if "$binary" local.macctl.other launch "$tmp/Probe.app" > "$tmp/result"; then exit 1; fi
grep -q '"error":"bad_app"' "$tmp/result"
pid=$("$binary" local.macctl.probe launch "$tmp/Probe.app" | python3 -c '
import json, sys
result = json.load(sys.stdin)["result"]
assert result["launched"], result
print(result["pid"])')
kill -0 "$pid"
tool status | grep -q '"front":false'
"$binary" local.macctl.probe quit | grep -q '"quit":true'
if kill -0 "$pid" 2>/dev/null; then exit 1; fi
echo "macctl smoke passed"
