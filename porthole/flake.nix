{
  description = "Your camera in a floating circle, above every window (macOS)";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
  outputs =
    { nixpkgs, ... }:
    let
      each = f: nixpkgs.lib.genAttrs [ "aarch64-darwin" "x86_64-darwin" ] (s: f nixpkgs.legacyPackages.${s});
    in
    {
      packages = each (pkgs: {
        default = pkgs.stdenv.mkDerivation {
          name = "porthole";
          src = ./Sources/porthole;
          nativeBuildInputs = [ pkgs.swift ];
          # A command-line tool has no bundle; macOS reads the camera usage string from an
          # __info_plist section in the binary
          buildPhase = "swiftc -O -o porthole main.swift -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker Info.plist";
          installPhase = "install -Dm755 porthole $out/bin/porthole";
          meta.mainProgram = "porthole";
        };
      });
    };
}
