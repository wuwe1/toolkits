{
  lib,
  runCommand,
  makeWrapper,
  nodejs_24,
}:
runCommand "skypipe"
  {
    nativeBuildInputs = [ makeWrapper ];
    meta.mainProgram = "skypipe";
    # Drives Skydive, a macOS app, through System Events
    meta.platforms = lib.platforms.darwin;
  }
  ''
    mkdir -p $out/share/skypipe
    cp ${./skypipe.ts} $out/share/skypipe/skypipe.ts
    cp ${./message.ts} $out/share/skypipe/message.ts
    cp ${./paste.js} $out/share/skypipe/paste.js
    makeWrapper ${nodejs_24}/bin/node $out/bin/skypipe --add-flags $out/share/skypipe/skypipe.ts
  ''
