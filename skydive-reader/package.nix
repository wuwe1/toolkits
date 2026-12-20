{ stdenv, lib, swift }:
stdenv.mkDerivation {
  name = "skydive-reader";
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      (lib.fileset.difference (lib.fileset.fileFilter (f: f.hasExt "swift") ./.) ./Tests)
      ./reader.py
    ];
  };
  nativeBuildInputs = [ swift ];
  buildPhase = ''
    swiftc -parse-as-library -O -swift-version 6 -warnings-as-errors \
      -target arm64-apple-macos14.0 -o skydive-reader *.swift
  '';
  installPhase = ''
    sh ${../Icons/bundle.sh} skydive-reader Applications/SkydiveReader ${./Info.plist} ${./Icon/AppIcon.icns}
    install -m644 reader.py "$out/Applications/SkydiveReader.app/Contents/Resources/reader.py"
  '';
  meta.mainProgram = "skydive-reader";
  meta.platforms = [ "aarch64-darwin" ];
}
