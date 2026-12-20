#!/bin/sh
# Local build for a Mac without access to the Nix daemon.
set -eu
cd "$(dirname "$0")"
export out="$PWD/build"
mkdir -p "$out"
xcrun swiftc -parse-as-library -O -swift-version 6 -warnings-as-errors \
  -target arm64-apple-macos14.0 -o "$out/skydive-reader" ./*.swift
sh ../Icons/bundle.sh "$out/skydive-reader" Applications/SkydiveReader Info.plist Icon/AppIcon.icns
app="$out/Applications/SkydiveReader.app"
install -m644 reader.py "$app/Contents/Resources/reader.py"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
