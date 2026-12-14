{
  description = "Small tools, each in its own directory";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
  outputs =
    { nixpkgs, ... }:
    let
      lib = nixpkgs.lib;
      systems = [ "aarch64-darwin" "x86_64-darwin" "aarch64-linux" "x86_64-linux" ];
      each = f: lib.genAttrs systems (s: f nixpkgs.legacyPackages.${s});
      # Every directory with a package.nix is a tool, under the directory's name
      tools = lib.filterAttrs (name: type: type == "directory" && builtins.pathExists ./${name}/package.nix) (builtins.readDir ./.);
    in
    {
      packages = each (
        pkgs:
        lib.filterAttrs (_: p: lib.meta.availableOn pkgs.stdenv.hostPlatform p) (
          lib.mapAttrs (name: _: pkgs.callPackage ./${name}/package.nix { }) tools
        )
      );
      checks = each (pkgs: {
        sessions = pkgs.runCommand "sessions-tests" { nativeBuildInputs = [ pkgs.nodejs_24 ]; } ''
          cd ${./sessions} && node --test && touch $out
        '';
      });
    };
}
