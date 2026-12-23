{ buildGoModule, esbuild, librsvg, nodejs, typescript }:
buildGoModule {
  pname = "drop";
  version = "1.1.0";
  src = ./server;
  vendorHash = null;
  nativeBuildInputs = [ esbuild librsvg nodejs typescript ];
  preBuild = ''
    tsc -p .
    node --test page/*.test.ts
    esbuild page/main.ts --bundle --minify --format=esm --outfile=page.js
    rsvg-convert -w 180 icon.svg -o icon.png
  '';
  # The tests ask a server they start on loopback
  __darwinAllowLocalNetworking = true;
  ldflags = [ "-s" "-w" ];
  meta.mainProgram = "drop";
}
