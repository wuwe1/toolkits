{
  stdenv,
  lib,
  swift,
}:
stdenv.mkDerivation {
  name = "backstage";
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      # the tests are flake.nix's check, not part of the app
      (lib.fileset.difference (lib.fileset.fileFilter (f: f.hasExt "swift") ./.) ./Tests)
      ./Info.plist
      ./zh-Hans.lproj
    ];
  };
  nativeBuildInputs = [ swift ];
  # As peek: Swift 6's concurrency findings are errors. macOS 14 for SwiftUI's Observation, Table
  # and ContentUnavailableView.
  buildPhase = "swiftc -parse-as-library -O -swift-version 6 -warnings-as-errors -target ${stdenv.hostPlatform.darwinArch}-apple-macos14.0 -o backstage *.swift";
  # An app bundle, so macOS gives it a Dock icon and a menu bar, and SwiftUI finds the translations
  installPhase = ''
    app=$out/Applications/Backstage.app/Contents
    install -Dm755 backstage $app/MacOS/backstage
    install -Dm644 Info.plist $app/Info.plist
    install -Dm644 zh-Hans.lproj/Localizable.strings $app/Resources/zh-Hans.lproj/Localizable.strings
    mkdir -p $out/bin
    printf '#!/bin/sh\nexec /usr/bin/open "%s" --args "$@"\n' "$out/Applications/Backstage.app" > $out/bin/backstage
    chmod +x $out/bin/backstage
  '';
  meta.mainProgram = "backstage";
  meta.platforms = lib.platforms.darwin;
}
