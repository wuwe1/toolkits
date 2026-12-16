# Swift in toolkits

Review in this order. Start with Drop for the iPhone and Backstage for a Mac collection window.

1. **Architecture.** Keep one owner for each piece of mutable state. Separate the value model, system I/O and presentation. Keep SwiftUI views declarative. Isolate UI state to the main actor and keep blocking work off it. Check that a late completion still belongs to the active operation. Pass a function for a single replaceable effect. Add a protocol when there are distinct implementations to support.
2. **Types.** Use Swift 6 with warnings as errors. Parse strings and untyped dictionaries at the boundary. Represent mutually exclusive states with an enum and its associated values. Use exhaustive switches, stable IDs, value types and checked Sendable conformance. Keep unsafe interop local and document the invariant the compiler cannot verify.
3. **Native UI.** Follow the [Human Interface Guidelines](https://developer.apple.com/design/human-interface-guidelines/). Start with system controls, styles, navigation and commands. Use platform frameworks for recording, playback, file access and networking. Check large text, dark mode, accessibility labels and actions, and Mac keyboard navigation. Give custom gestures an accessible equivalent.
4. **Lint.** Run `./swift-check lint` before tests. Stage new Swift files so the check includes them. Use `xcrun swift-format format -i <files>` for mechanical fixes. Resolve unsafe unwraps at their source.
5. **Tests.** Run `./swift-check` on a Mac with Xcode, an iPhone simulator runtime and Nix. Include success, invalid input, interruption and recovery where applicable. Use Swift Testing for Xcode targets. Keep standalone model checks runnable in the flake. Exercise the actual persistence or wire boundary with temporary data.
6. **Comments.** Explain only constraints or decisions that the code cannot express.
7. **Reference.** Run `./swift-check docs` to generate DocC archives and command help under `.swift-docs/`. Keep generated output out of Git.
