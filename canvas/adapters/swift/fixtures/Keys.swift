// The source of Keys.symbols.json, for what Mochi's code has no example of yet: a function that
// produces what flows into the root. Regenerate with
//   xcrun swiftc -emit-module -emit-module-path "$TMPDIR/Keys.swiftmodule" -emit-symbol-graph -emit-symbol-graph-dir "$TMPDIR" -module-name Keys Keys.swift
//   jq --argjson keep null -f trim.jq "$TMPDIR/Keys.symbols.json" > Keys.symbols.json

/// What the store takes.
public enum Input { case typed(Keystroke), pasted(Clipboard) }
public struct Keystroke {}
public struct Clipboard {}
/// Turns presses into keystrokes.
public struct Keyboard {
    public func press() -> Keystroke { Keystroke() }
}
public struct Store {
    public func apply(_ input: Input) -> Int { 0 }
}
