{
  lib,
  runCommand,
  makeWrapper,
  nodejs_24,
}:
runCommand "sky-in"
  {
    nativeBuildInputs = [ makeWrapper ];
    meta.mainProgram = "sky-in";
    # Drives Skydive, a macOS app, through System Events
    meta.platforms = lib.platforms.darwin;
  }
  ''
    mkdir -p $out/share/sky-in
    cp ${./sky-in.ts} $out/share/sky-in/sky-in.ts
    cp ${./message.ts} $out/share/sky-in/message.ts
    cp ${./paste.js} $out/share/sky-in/paste.js
    makeWrapper ${nodejs_24}/bin/node $out/bin/sky-in --add-flags $out/share/sky-in/sky-in.ts
  ''
