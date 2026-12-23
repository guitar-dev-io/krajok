#!/bin/bash
# Builds core/assets/icons.dex from core/icons/Icons.java. Only needed after a change there: the result is in the repo.
# Needs: a JDK and the Android SDK (platform and build-tools).
set -euo pipefail
cd "$(dirname "$0")/.."
sdk=${ANDROID_HOME:-$HOME/Library/Android/sdk}
jar=$(ls -d "$sdk"/platforms/android-*/android.jar | sort -V | tail -1) d8=$(ls -d "$sdk"/build-tools/*/d8 | sort -V | tail -1)
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
javac -nowarn --release 11 -cp "$jar" -d "$tmp" core/icons/Icons.java
"$d8" --release --min-api 21 --lib "$jar" --output "$tmp" "$tmp"/Icons.class
cp "$tmp/classes.dex" core/assets/icons.dex
