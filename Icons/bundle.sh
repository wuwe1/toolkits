#!/bin/sh
# Keep CLI entry points synchronous, with their original arguments, cwd and standard streams.
set -eu
binary=$1
app="$out/$2.app/Contents"
name=$(basename "$binary")
mkdir -p "$app/MacOS" "$app/Resources" "$out/bin"
install -m755 "$binary" "$app/MacOS/$name"
install -m644 "$3" "$app/Info.plist"
install -m644 "$4" "$app/Resources/AppIcon.icns"
# Foundation resolves Bundle.main against argv[0]. A symlink in bin hides the resources.
{
  echo '#!/bin/sh'
  if [ "$name" = skydive-reader ]; then
    printf 'if [ "$#" -eq 0 ]; then exec /usr/bin/open "%s"; fi\n' "$out/$2.app"
  fi
  printf 'exec "%s" "$@"\n' "$app/MacOS/$name"
} > "$out/bin/$name.tmp"
chmod +x "$out/bin/$name.tmp"
mv -f "$out/bin/$name.tmp" "$out/bin/$name"
