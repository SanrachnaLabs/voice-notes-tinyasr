#!/bin/sh
# Builds the Mac installer without home-folder paths inside the binary.
set -eu
cd "$(dirname "$0")/.."
export RUSTFLAGS="--remap-path-prefix=$HOME=/build"
export CFLAGS="-ffile-prefix-map=$HOME=/build"
# CI=true skips the Finder window styling, which needs Automation permission.
CI=true npm run tauri -- build --bundles app,dmg
