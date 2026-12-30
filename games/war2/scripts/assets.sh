#!/bin/bash

# Warcraft 2's own pictures, maps and sounds, which this machine's dev server then uses in place of what stands in for them (vite.config.ts).
cd "$(dirname "$0")/.." || exit 1

NEW="assets/original.new"

rm -rf "$NEW"
git clone --no-checkout --depth 1 --filter=tree:0 --sparse https://github.com/brianjenkins94/assets.git "$NEW" || exit 1
git -C "$NEW" sparse-checkout set docs/war2/ && git -C "$NEW" checkout || exit 1

# (copied, as Windows may refuse to move what was just written)
rm -rf assets/original
cp -r "$NEW/docs/war2" assets/original || exit 1
rm -rf "$NEW"
