{ stdenv, lib }:
let
  frameworks = [ "Cocoa" "ScreenCaptureKit" "AVKit" "AVFoundation" "CoreMedia" "CoreVideo" "QuartzCore" ];
in
stdenv.mkDerivation {
  name = "peek";
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [ ./peek.m ./Info.plist ];
  };
  # A command-line tool has no bundle: macOS reads the camera's usage string from an __info_plist
  # section in the binary
  buildPhase = "$CC -fobjc-arc ${lib.concatMapStringsSep " " (f: "-framework ${f}") frameworks} -sectcreate __TEXT __info_plist Info.plist -o peek peek.m";
  installPhase = "install -Dm755 peek $out/bin/peek";
  meta.mainProgram = "peek";
  meta.platforms = lib.platforms.darwin;
}
