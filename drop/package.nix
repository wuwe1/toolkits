{ lib, runCommand, makeWrapper, uv, ffmpeg-headless }:
runCommand "drop" {
  nativeBuildInputs = [ makeWrapper ];
  meta.mainProgram = "drop";
  meta.platforms = [ "aarch64-darwin" ];
} ''
  mkdir -p $out/share/drop
  cp ${./server/drop.py} $out/share/drop/drop.py
  cp ${./server/index.html} $out/share/drop/index.html
  makeWrapper ${uv}/bin/uv $out/bin/drop \
    --prefix PATH : ${lib.makeBinPath [ ffmpeg-headless ]} \
    --add-flags "run --no-project --script $out/share/drop/drop.py"
''
