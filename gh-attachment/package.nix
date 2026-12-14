{
  writeShellApplication,
  gh,
  curl,
  jq,
  file,
  coreutils,
}:
# writeShellApplication runs shellcheck on the script at build time
writeShellApplication {
  name = "gh-attachment";
  runtimeInputs = [ gh curl jq file coreutils ];
  text = builtins.readFile ./gh-attachment.sh;
}
