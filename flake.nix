{
  description = "Small tools, each in its own directory";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
  # Python environments from a uv.lock (asr)
  inputs.pyproject-nix.url = "github:pyproject-nix/pyproject.nix";
  inputs.pyproject-nix.inputs.nixpkgs.follows = "nixpkgs";
  inputs.uv2nix.url = "github:pyproject-nix/uv2nix";
  inputs.uv2nix.inputs.nixpkgs.follows = "nixpkgs";
  inputs.uv2nix.inputs.pyproject-nix.follows = "pyproject-nix";
  inputs.pyproject-build-systems.url = "github:pyproject-nix/build-system-pkgs";
  inputs.pyproject-build-systems.inputs.nixpkgs.follows = "nixpkgs";
  inputs.pyproject-build-systems.inputs.pyproject-nix.follows = "pyproject-nix";
  inputs.pyproject-build-systems.inputs.uv2nix.follows = "uv2nix";
  outputs =
    { nixpkgs, pyproject-nix, uv2nix, pyproject-build-systems, ... }:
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
          # A package.nix may also ask for the uv.lock builders
          lib.mapAttrs (name: _: lib.callPackageWith (pkgs // { inherit pyproject-nix uv2nix pyproject-build-systems; }) ./${name}/package.nix { }) tools
        )
      );
      devShells = each (pkgs: lib.optionalAttrs pkgs.stdenv.hostPlatform.isDarwin {
        drop = pkgs.mkShell {
          packages = [ pkgs.xcodegen pkgs.uv pkgs.ffmpeg-headless ];
        };
      });
      checks = each (
        pkgs:
        {
          sessions = pkgs.runCommand "sessions-tests" { nativeBuildInputs = [ pkgs.nodejs_24 ]; } ''
            cd ${./sessions} && node --test && touch $out
          '';
          skypipe = pkgs.runCommand "skypipe-tests" { nativeBuildInputs = [ pkgs.nodejs_24 ]; } ''
            cd ${./skypipe} && node --test && touch $out
          '';
        }
        // lib.optionalAttrs pkgs.stdenv.hostPlatform.isDarwin (
          lib.mapAttrs (name: model:
            pkgs.runCommand ("${name}-tests") { nativeBuildInputs = [ pkgs.swift ]; } ''
              cp ${model} Model.swift
              cp ${./. + "/${name}/Tests/main.swift"} main.swift
              swiftc -swift-version 6 -warnings-as-errors -module-cache-path $TMPDIR/cache -o tests Model.swift main.swift
              ./tests && touch $out
            ''
          ) {
            backstage = ./backstage/Model.swift;
            peek = ./peek/Model.swift;
            skydive-reader = ./skydive-reader/Model.swift;
            ghostty-theme-picker = ./ghostty-theme-picker/Choice.swift;
          }
        )
      );
    };
}
