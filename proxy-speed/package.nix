{ buildGoModule }:
buildGoModule {
  pname = "proxy-speed";
  version = "0.1.0";
  src = ./.;
  vendorHash = "sha256-xkIRJj0Yce1yoHdN1RooGpJ1SGyO5FLQkmMKtqzryGU=";
  # The tests measure servers they start on loopback
  __darwinAllowLocalNetworking = true;
  ldflags = [ "-s" "-w" ];
  meta.mainProgram = "proxy-speed";
}
