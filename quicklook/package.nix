{ stdenv, lib }:
stdenv.mkDerivation {
  name = "quicklook";
  src = ./quicklook.m;
  dontUnpack = true;
  buildPhase = "$CC -fobjc-arc -framework Cocoa -framework Quartz -o quicklook $src";
  installPhase = ''
    sh ${../Icons/bundle.sh} quicklook libexec/QuickLook ${./Info.plist} ${./Icon/AppIcon.icns}
  '';
  meta.mainProgram = "quicklook";
  meta.platforms = lib.platforms.darwin;
}
