{
  description = "Pick Ghostty's light and dark theme, and see it at once";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
  outputs =
    { nixpkgs, ... }:
    let
      each = f: nixpkgs.lib.genAttrs [ "aarch64-darwin" "x86_64-darwin" ] (s: f nixpkgs.legacyPackages.${s});
    in
    {
      packages = each (pkgs: {
        default = pkgs.stdenv.mkDerivation {
          name = "ghostty-theme-picker";
          src = ./main.swift;
          dontUnpack = true;
          nativeBuildInputs = [ pkgs.swift ];
          buildPhase = "swiftc -parse-as-library -O -o ghostty-theme-picker $src";
          installPhase = "install -Dm755 ghostty-theme-picker $out/bin/ghostty-theme-picker";
          meta.mainProgram = "ghostty-theme-picker";
        };
      });
    };
}
