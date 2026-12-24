{ buildGoModule, syncthing }:
buildGoModule {
  pname = "mirror";
  version = "1.0.0";
  src = ./.;
  vendorHash = "sha256-dGae6+OEMUJTnDg+nUNumzgIuAt27Okuew4u4z+EVrI=";
  # The tests run two of them, on loopback
  nativeCheckInputs = [ syncthing ];
  preCheck = "export HOME=$TMPDIR";
  __darwinAllowLocalNetworking = true;
  ldflags = [ "-s" "-w" ];
  meta.mainProgram = "mirror";
}
