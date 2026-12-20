#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
xcrun swiftc -swift-version 6 -warnings-as-errors -o "$tmp/draw" Icons/make-icons.swift
"$tmp/draw"
