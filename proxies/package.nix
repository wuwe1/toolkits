{ buildGoModule }:
buildGoModule {
  pname = "proxies";
  version = "0.2.0";
  src = ./.;
  vendorHash = "sha256-xkIRJj0Yce1yoHdN1RooGpJ1SGyO5FLQkmMKtqzryGU=";
  # The tests measure servers they start on loopback
  __darwinAllowLocalNetworking = true;
  ldflags = [ "-s" "-w" ];
  meta.mainProgram = "proxies";
}
