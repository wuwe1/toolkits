{ stdenv, lib, swift }:
stdenv.mkDerivation {
  name = "ghostty-theme-picker";
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [ ./main.swift ./Choice.swift ];
  };
  nativeBuildInputs = [ swift ];
  buildPhase = "swiftc -parse-as-library -swift-version 6 -warnings-as-errors -target ${stdenv.hostPlatform.darwinArch}-apple-macos14.0 -O -o ghostty-theme-picker *.swift";
  installPhase = ''
    sh ${../Icons/bundle.sh} ghostty-theme-picker Applications/GhosttyThemePicker ${./Info.plist} ${./Icon/AppIcon.icns}
  '';
  meta.mainProgram = "ghostty-theme-picker";
  meta.platforms = lib.platforms.darwin;
}
