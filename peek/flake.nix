{
  description = "Keep a window or a video in a small panel above everything (macOS)";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
  outputs =
    { nixpkgs, ... }:
    let
      each = f: nixpkgs.lib.genAttrs [ "aarch64-darwin" "x86_64-darwin" ] (s: f nixpkgs.legacyPackages.${s});
      frameworks = [ "Cocoa" "ScreenCaptureKit" "AVKit" "AVFoundation" "CoreMedia" "CoreVideo" "QuartzCore" ];
    in
    {
      packages = each (pkgs: {
        default = pkgs.stdenv.mkDerivation {
          name = "peek";
          src = ./peek.m;
          dontUnpack = true;
          buildPhase = "$CC -fobjc-arc ${pkgs.lib.concatMapStringsSep " " (f: "-framework ${f}") frameworks} -o peek $src";
          installPhase = "install -Dm755 peek $out/bin/peek";
          meta.mainProgram = "peek";
        };
      });
    };
}
