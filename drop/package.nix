{ buildGoModule, esbuild, typescript }:
buildGoModule {
  pname = "drop";
  version = "1.0.0";
  src = ./server;
  vendorHash = null;
  nativeBuildInputs = [ esbuild typescript ];
  preBuild = ''
    tsc -p .
    esbuild page.ts --bundle --minify --format=esm --outfile=page.js
  '';
  # The tests ask a server they start on loopback
  __darwinAllowLocalNetworking = true;
  ldflags = [ "-s" "-w" ];
  meta.mainProgram = "drop";
}
