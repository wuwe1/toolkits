{ stdenv, lib, swift }:
stdenv.mkDerivation {
  name = "ghostty-theme-picker";
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [ ./main.swift ./Choice.swift ];
  };
  nativeBuildInputs = [ swift ];
  buildPhase = "swiftc -parse-as-library -swift-version 6 -warnings-as-errors -target ${stdenv.hostPlatform.darwinArch}-apple-macos14.0 -O -o ghostty-theme-picker *.swift";
  installPhase = "install -Dm755 ghostty-theme-picker $out/bin/ghostty-theme-picker";
  meta.mainProgram = "ghostty-theme-picker";
  meta.platforms = lib.platforms.darwin;
}
