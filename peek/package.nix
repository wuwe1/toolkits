{
  stdenv,
  lib,
  swift,
}:
stdenv.mkDerivation {
  name = "peek";
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      # the tests are flake.nix's check, not part of the tool
      (lib.fileset.difference (lib.fileset.fileFilter (f: f.hasExt "swift") ./.) ./Tests)
      ./Info.plist
    ];
  };
  nativeBuildInputs = [ swift ];
  # Swift 6 checks concurrency; AppKit comes in as preconcurrency, so its findings are warnings,
  # made errors here. -target: the oldest macOS nixpkgs builds for; swiftc would otherwise target
  # the SDK's own. A command-line tool has no bundle: macOS reads the camera's usage string from an
  # __info_plist section in the binary.
  buildPhase = "swiftc -parse-as-library -O -swift-version 6 -warnings-as-errors -target ${stdenv.hostPlatform.darwinArch}-apple-macos${stdenv.hostPlatform.darwinMinVersion} -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker Info.plist -o peek *.swift";
  installPhase = "install -Dm755 peek $out/bin/peek";
  meta.mainProgram = "peek";
  meta.platforms = lib.platforms.darwin;
}
