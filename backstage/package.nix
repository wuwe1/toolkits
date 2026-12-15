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
      # the tests are flake.nix's check and the icon is drawn ahead (Icon/make-icon.sh), not part of the app
      (lib.fileset.difference (lib.fileset.fileFilter (f: f.hasExt "swift") ./.) (lib.fileset.unions [ ./Tests ./Icon/make-icon.swift ]))
      ./Info.plist
      ./Icon/AppIcon.icns
    ];
  };
  nativeBuildInputs = [ swift ];
  # As peek: Swift 6's concurrency findings are errors. macOS 14 for SwiftUI's Observation, Table
  # and ContentUnavailableView.
  buildPhase = "swiftc -parse-as-library -O -swift-version 6 -warnings-as-errors -target ${stdenv.hostPlatform.darwinArch}-apple-macos14.0 -o backstage *.swift";
  # An app bundle, so macOS gives it a Dock icon and a menu bar
  installPhase = ''
    app=$out/Applications/Backstage.app/Contents
    install -Dm755 backstage $app/MacOS/backstage
    install -Dm644 Info.plist $app/Info.plist
    install -Dm644 Icon/AppIcon.icns $app/Resources/AppIcon.icns
    mkdir -p $out/bin
    printf '#!/bin/sh\nexec /usr/bin/open "%s" --args "$@"\n' "$out/Applications/Backstage.app" > $out/bin/backstage
    chmod +x $out/bin/backstage
  '';
  meta.mainProgram = "backstage";
  meta.platforms = lib.platforms.darwin;
}
