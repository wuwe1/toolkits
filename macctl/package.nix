{ stdenv, lib, swift }:
stdenv.mkDerivation {
  name = "macctl";
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.difference (lib.fileset.fileFilter (f: f.hasExt "swift") ./.) ./Tests;
  };
  nativeBuildInputs = [ swift ];
  buildPhase = ''
    swiftc -swift-version 6 -warnings-as-errors -O -module-cache-path "$TMPDIR/cache" \
      -target ${stdenv.hostPlatform.darwinArch}-apple-macos${stdenv.hostPlatform.darwinMinVersion} \
      -o macctl *.swift
  '';
  installPhase = "install -Dm755 macctl $out/bin/macctl";
  meta.mainProgram = "macctl";
  meta.platforms = lib.platforms.darwin;
}
