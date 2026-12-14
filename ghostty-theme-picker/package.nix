{ stdenv, lib, swift }:
stdenv.mkDerivation {
  name = "ghostty-theme-picker";
  src = ./main.swift;
  dontUnpack = true;
  nativeBuildInputs = [ swift ];
  buildPhase = "swiftc -parse-as-library -O -o ghostty-theme-picker $src";
  installPhase = "install -Dm755 ghostty-theme-picker $out/bin/ghostty-theme-picker";
  meta.mainProgram = "ghostty-theme-picker";
  meta.platforms = lib.platforms.darwin;
}
