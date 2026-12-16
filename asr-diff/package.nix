{ writeShellApplication, python3 }:
writeShellApplication {
  name = "asr-diff";
  runtimeInputs = [ python3 ];
  text = ''
    exec python3 ${./asr_diff.py} "$@"
  '';
}
