{
  description = "Upload images or videos as GitHub user attachments and print their URLs";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
  outputs =
    { nixpkgs, ... }:
    let
      each =
        f:
        nixpkgs.lib.genAttrs [
          "aarch64-darwin"
          "x86_64-darwin"
          "aarch64-linux"
          "x86_64-linux"
        ] (s: f nixpkgs.legacyPackages.${s});
    in
    {
      packages = each (pkgs: {
        # writeShellApplication runs shellcheck on the script at build time
        default = pkgs.writeShellApplication {
          name = "gh-attachment";
          runtimeInputs = [
            pkgs.gh
            pkgs.curl
            pkgs.jq
            pkgs.file
            pkgs.coreutils
          ];
          text = builtins.readFile ./gh-attachment.sh;
        };
      });
    };
}
