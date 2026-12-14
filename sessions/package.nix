{
  lib,
  runCommand,
  makeWrapper,
  nodejs_24,
  fzf,
  herdr,
  pandoc,
  typst,
}:
runCommand "sessions"
  {
    nativeBuildInputs = [ makeWrapper ];
    meta.mainProgram = "sessions";
  }
  ''
    mkdir -p $out/share
    cp -r ${lib.fileset.toSource {
      root = ./.;
      fileset = lib.fileset.difference (lib.fileset.fileFilter (f: f.hasExt "ts" || f.hasExt "tmTheme") ./.) (lib.fileset.fileFilter (f: lib.hasSuffix ".test.ts" f.name) ./.);
    }} $out/share/sessions
    # --suffix: a herdr or claude already on PATH wins, since a herdr client has to match its server
    makeWrapper ${nodejs_24}/bin/node $out/bin/sessions \
      --add-flags $out/share/sessions/sessions.ts \
      --suffix PATH : ${lib.makeBinPath [ fzf herdr pandoc typst ]}
  ''
