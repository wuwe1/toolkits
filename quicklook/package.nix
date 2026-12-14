{ stdenv, lib }:
stdenv.mkDerivation {
  name = "quicklook";
  src = ./quicklook.m;
  dontUnpack = true;
  buildPhase = "$CC -fobjc-arc -framework Cocoa -framework Quartz -o quicklook $src";
  installPhase = "install -Dm755 quicklook $out/bin/quicklook";
  meta.mainProgram = "quicklook";
  meta.platforms = lib.platforms.darwin;
}
